//! Reserve the team identity before any account or activation secret exists.
pub mod admission;
pub mod tokens;
use super::*;
use veritas_core::access::valid_host;

pub(super) fn initialize(tx: &Connection) -> Result<(), TaskError> {
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS preview_team (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1),host TEXT NOT NULL,
        name TEXT NOT NULL,username TEXT NOT NULL,owner TEXT NOT NULL UNIQUE
    ) STRICT;",
    )?;
    admission::initialize(tx)?;
    tokens::initialize(tx)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Team {
    pub workspace: Uuid,
    pub host: String,
    pub name: String,
    pub username: String,
    pub owner: Uuid,
    pub enrolled: bool,
}

fn read(db: &Connection) -> Result<Option<Team>, TaskError> {
    let row = db
        .query_row(
            "SELECT w.id,t.host,t.name,t.username,t.owner,
        EXISTS(SELECT 1 FROM preview_accounts a WHERE a.slot=0 AND a.role='owner'
          AND a.id=t.owner AND a.username=t.username)
        FROM preview_workspace w CROSS JOIN preview_team t",
            [],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get::<_, String>(4)?,
                    r.get(5)?,
                ))
            },
        )
        .optional()?;
    row.map(|(id, host, name, username, owner, enrolled)| {
        Ok(Team {
            workspace: read_uuid(id)?,
            host,
            name,
            username,
            owner: read_uuid(owner)?,
            enrolled,
        })
    })
    .transpose()
}

impl Store {
    pub fn registered_team(&self) -> Result<Option<Team>, TaskError> {
        let db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        read(&db)
    }
    pub fn plan_team(&self, host: &str, name: &str, username: &str) -> Result<Team, TaskError> {
        let invalid = TaskError::InvalidInput("Invalid or conflicting team plan.");
        if !valid_host(host)
            || name.trim().is_empty()
            || name.encode_utf16().count() > 80
            || !(2..=48).contains(&username.len())
            || !username.as_bytes()[0].is_ascii_alphanumeric()
            || !username
                .bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"._-".contains(&c))
        {
            return Err(invalid);
        }
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Exclusive)?;
        if let Some(team) = read(&tx)? {
            return if team.host == host && team.name == name && team.username == username {
                Ok(team)
            } else {
                Err(invalid)
            };
        }
        let rows = tx.execute(
            "INSERT INTO preview_team SELECT 1,?1,?2,?3,?4 FROM preview_workspace
             WHERE revision=0 AND board IS NULL AND NOT EXISTS(SELECT 1 FROM preview_accounts)
             AND NOT EXISTS(SELECT 1 FROM preview_journal)
             AND NOT EXISTS(SELECT 1 FROM preview_mutations)
             AND NOT EXISTS(SELECT 1 FROM preview_identity_audit)
             AND NOT EXISTS(SELECT 1 FROM preview_invitations)
             AND NOT EXISTS(SELECT 1 FROM preview_sessions)
             AND NOT EXISTS(SELECT 1 FROM preview_record_snapshots WHERE has_board=1)",
            params![host, name, username, Uuid::new_v4().to_string()],
        )?;
        if rows != 1 {
            return Err(invalid);
        }
        let team = read(&tx)?.ok_or(Error::InvalidIdentity)?;
        tx.commit()?;
        Ok(team)
    }
}

#[cfg(test)]
mod rehearsal;
