//! One ordered list of workspace migrations.
//!
//! Each migration has a number, name and checksum, and commits in the same
//! transaction as its entry in `schema_migrations`. A released file never
//! changes. Workspaces saved before the list existed are converted to the
//! baseline once, in a single transaction.
mod prerelease;
#[cfg(test)]
mod tests;

pub(crate) use prerelease::former;

use rusqlite::{Connection, Transaction, TransactionBehavior, params};
use sha2::{Digest, Sha256};

use crate::{Error, sqlite_error};

pub(crate) struct Migration {
    pub number: i64,
    pub name: &'static str,
    pub sql: &'static str,
}

impl Migration {
    fn checksum(&self) -> String {
        format!("{:x}", Sha256::digest(self.sql.as_bytes()))
    }
}

pub(crate) const MIGRATIONS: &[Migration] = &[
    Migration {
        number: 1,
        name: "baseline",
        sql: include_str!("../schema/0001-baseline.sql"),
    },
    Migration {
        number: 2,
        name: "coding-workers",
        sql: include_str!("../schema/0002-coding-workers.sql"),
    },
    Migration {
        number: 3,
        name: "retention",
        sql: include_str!("../schema/0003-retention.sql"),
    },
    Migration {
        number: 4,
        name: "agents",
        sql: include_str!("../schema/0004-agents.sql"),
    },
    Migration {
        number: 5,
        name: "agent-inbox",
        sql: include_str!("../schema/0005-agent-inbox.sql"),
    },
    Migration {
        number: 6,
        name: "agent-reads",
        sql: include_str!("../schema/0006-agent-reads.sql"),
    },
    Migration {
        number: 7,
        name: "agent-wake",
        sql: include_str!("../schema/0007-agent-wake.sql"),
    },
    Migration {
        number: 8,
        name: "app-keys",
        sql: include_str!("../schema/0008-app-keys.sql"),
    },
];

/// Pre-release builds used versions 1 through 7 without recording each change.
const PRERELEASE: i64 = 7;
pub(crate) const VERSION: i64 = PRERELEASE + MIGRATIONS.len() as i64;

const LEDGER: &str = "CREATE TABLE schema_migrations (
    number INTEGER PRIMARY KEY CHECK(number > 0),
    name TEXT NOT NULL UNIQUE,
    checksum TEXT NOT NULL,
    applied INTEGER NOT NULL
) STRICT;";

#[derive(Debug, Eq, PartialEq)]
enum State {
    /// Saved by a build that predates the migration list.
    Prerelease,
    /// This many migrations match the list. Zero only while creating a file.
    Applied(usize),
}

fn inspect(db: &Connection, list: &[Migration]) -> Result<State, Error> {
    let version: i64 = db
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(sqlite_error)?;
    let recorded: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='schema_migrations')",
            [],
            |row| row.get(0),
        )
        .map_err(sqlite_error)?;
    if !recorded {
        return match version {
            1..=PRERELEASE => Ok(State::Prerelease),
            n if n > PRERELEASE + list.len() as i64 => Err(Error::NewerVersion),
            n if n > PRERELEASE => Err(Error::AlteredHistory),
            _ => Err(Error::UnsupportedVersion),
        };
    }
    let applied = db
        .prepare("SELECT number,name,checksum FROM schema_migrations ORDER BY number")
        .and_then(|mut query| {
            query
                .query_map([], |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                })?
                .collect::<Result<Vec<_>, _>>()
        })
        .map_err(sqlite_error)?;
    let matches = applied
        .iter()
        .zip(list)
        .all(|((number, name, checksum), known)| {
            *number == known.number && name == known.name && *checksum == known.checksum()
        });
    if !matches || applied.is_empty() || version != PRERELEASE + applied.len() as i64 {
        return Err(Error::AlteredHistory);
    }
    if applied.len() > list.len() {
        return Err(Error::NewerVersion);
    }
    Ok(State::Applied(applied.len()))
}

/// Refuse a newer or altered workspace without changing it.
pub(crate) fn check(db: &Connection) -> Result<(), Error> {
    inspect(db, MIGRATIONS).map(|_| ())
}

fn record(tx: &Transaction<'_>, migration: &Migration) -> Result<(), Error> {
    tx.execute(
        "INSERT INTO schema_migrations VALUES (?1,?2,?3,CAST(unixepoch('subsec')*1000 AS INTEGER))",
        params![migration.number, migration.name, migration.checksum()],
    )
    .map_err(sqlite_error)?;
    tx.pragma_update(None, "user_version", PRERELEASE + migration.number)
        .map_err(sqlite_error)
}

/// Install every migration in a new file, inside the caller's transaction.
pub(crate) fn install(tx: &Transaction<'_>) -> Result<(), Error> {
    tx.execute_batch(LEDGER).map_err(sqlite_error)?;
    for migration in MIGRATIONS {
        tx.execute_batch(migration.sql).map_err(sqlite_error)?;
        record(tx, migration)?;
    }
    Ok(())
}

/// Bring an existing workspace up to date. The caller holds the writer lock
/// and has saved a copy. An interruption leaves the last completed step.
pub(crate) fn upgrade(db: &mut Connection) -> Result<(), Error> {
    upgrade_with(db, MIGRATIONS, &mut |_| Ok(()))
}

fn upgrade_with(
    db: &mut Connection,
    list: &[Migration],
    checkpoint: &mut dyn FnMut(&str) -> Result<(), Error>,
) -> Result<(), Error> {
    // Conversion replaces referenced tables. Every foreign key is checked
    // before each commit instead of after each statement.
    db.pragma_update(None, "foreign_keys", "OFF")
        .map_err(sqlite_error)?;
    loop {
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(sqlite_error)?;
        let migration = match inspect(&tx, list)? {
            State::Applied(count) if count == list.len() => return Ok(()),
            State::Applied(count) => {
                let migration = &list[count];
                checkpoint(migration.name)?;
                tx.execute_batch(migration.sql).map_err(sqlite_error)?;
                migration
            }
            State::Prerelease => {
                tx.execute_batch(LEDGER).map_err(sqlite_error)?;
                prerelease::convert(&tx, list[0].sql, checkpoint)?;
                &list[0]
            }
        };
        checkpoint("check")?;
        if tx
            .prepare("PRAGMA foreign_key_check")
            .and_then(|mut query| query.exists([]))
            .map_err(sqlite_error)?
        {
            return Err(Error::AlteredHistory);
        }
        record(&tx, migration)?;
        checkpoint("commit")?;
        tx.commit().map_err(sqlite_error)?;
    }
}
