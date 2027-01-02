use super::*;
use crate::{DATABASE, Store, connect, task::TaskError};
use rusqlite::{OpenFlags, types::Value};
use std::{collections::BTreeMap, fs, os::unix::fs::PermissionsExt, path::Path};

type Objects = Vec<(String, String, Option<String>)>;
type Rows = BTreeMap<String, Vec<Vec<(String, Value)>>>;

/// Workspaces written by real builds of each earlier version, in order. Builds
/// of version 7 kept adding tables, so its first and last forms both appear.
const SAVED: &[(&str, &str, &str)] = &[
    ("v1", include_str!("prerelease/v1.sql"), ""),
    (
        "v2",
        include_str!("prerelease/v2.sql"),
        "INSERT INTO preview_pending SELECT 18,actor,request FROM preview_mutations ORDER BY rowid LIMIT 1;",
    ),
    ("v3", include_str!("prerelease/v3.sql"), ""),
    ("v4", include_str!("prerelease/v4.sql"), ""),
    ("v5", include_str!("prerelease/v5.sql"), ""),
    ("v6", include_str!("prerelease/v6.sql"), ""),
    ("v7 first", include_str!("prerelease/v7-first.sql"), ""),
    ("v7 queue", include_str!("prerelease/v7-queue.sql"), ""),
    (
        "v7 last",
        include_str!("prerelease/v7.sql"),
        include_str!("prerelease/v7-rows.sql"),
    ),
];

fn saved(directory: &Path, schema: &str, extra: &str) {
    fs::set_permissions(directory, fs::Permissions::from_mode(0o700)).unwrap();
    let path = directory.join(DATABASE);
    let db = Connection::open(&path).unwrap();
    db.execute_batch("PRAGMA foreign_keys=OFF").unwrap();
    db.execute_batch(schema).unwrap();
    db.execute_batch("PRAGMA foreign_keys=ON").unwrap();
    db.execute_batch(extra).unwrap();
    drop(db);
    fs::set_permissions(path, fs::Permissions::from_mode(0o600)).unwrap();
}

fn open(directory: &Path) -> Connection {
    connect(
        &directory.canonicalize().unwrap().join(DATABASE),
        OpenFlags::SQLITE_OPEN_READ_WRITE,
    )
    .unwrap()
}

fn schema(db: &Connection) -> Objects {
    db.prepare("SELECT type,name,sql FROM sqlite_schema ORDER BY type,name")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

fn contents(db: &Connection) -> Rows {
    let tables = schema(db)
        .into_iter()
        .filter(|(kind, _, _)| kind == "table");
    tables
        .map(|(_, table, _)| {
            let mut query = db
                .prepare(&format!("SELECT * FROM {table} ORDER BY rowid"))
                .unwrap();
            let names: Vec<String> = query.column_names().map(String::from).collect();
            let rows = query
                .query_map([], |row| {
                    names
                        .iter()
                        .enumerate()
                        .map(|(i, name)| Ok((name.clone(), row.get(i)?)))
                        .collect()
                })
                .unwrap()
                .collect::<Result<_, _>>()
                .unwrap();
            (table, rows)
        })
        .collect()
}

fn version(db: &Connection) -> i64 {
    db.pragma_query_value(None, "user_version", |row| row.get(0))
        .unwrap()
}

/// Everything a failed upgrade must leave exactly as it was.
fn image(directory: &Path) -> (i64, Objects, Rows) {
    let db = open(directory);
    (version(&db), schema(&db), contents(&db))
}

#[test]
fn every_saved_version_keeps_its_records_and_matches_a_new_workspace() {
    let new = tempfile::tempdir().unwrap();
    Store::open(new.path())
        .unwrap()
        .preview_workspace()
        .unwrap();
    let expected = schema(&open(new.path()));
    for &(label, sql, extra) in SAVED {
        let directory = tempfile::tempdir().unwrap();
        saved(directory.path(), sql, extra);
        let (from, _, before) = image(directory.path());
        assert!((1..=PRERELEASE).contains(&from), "{label}");

        let store = Store::open(directory.path()).unwrap();
        assert!(
            matches!(
                store.preview_login("fixture-owner"),
                Err(TaskError::Storage(Error::UpgradeRequired))
            ),
            "{label} was read before its upgrade"
        );
        let id = store.preview_workspace().unwrap();
        let (to, schema, after) = image(directory.path());
        assert_eq!((to, &schema), (VERSION, &expected), "{label}");

        for (former, table) in prerelease::TABLES {
            let Some(rows) = before.get(*former) else {
                continue;
            };
            if *table == "sessions" && before.contains_key(prerelease::OWNER) {
                assert!(after[*table].is_empty(), "{label} kept an unsafe session");
                continue;
            }
            assert_eq!(rows.len(), after[*table].len(), "{label} {table}");
            for (old, new) in rows.iter().zip(&after[*table]) {
                for cell in old {
                    assert!(new.contains(cell), "{label} {table} changed {}", cell.0);
                }
            }
        }
        let owner = store.preview_login("fixture-owner").unwrap().unwrap().actor;
        let board = store.preview_state(owner.id).unwrap().shared.unwrap();
        assert_eq!(
            board["tasks"][0]["title"], "Check the upgrade twice",
            "{label}"
        );
        assert_eq!(after["workspace"][0][1].1, Value::Text(id.to_string()));
        assert_eq!((owner.slot, owner.role.as_str()), (0, "owner"));
        let history = store.preview_history(owner.id, 1, None).unwrap();
        assert!(history.rows.len() >= 2, "{label} lost history");

        // The saved original opens with the build that wrote it.
        let copies: Vec<_> = fs::read_dir(directory.path())
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .filter(|path| {
                path.file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with("before-schema-")
            })
            .collect();
        assert_eq!(copies.len(), 1, "{label}");
        let copy = Connection::open(&copies[0]).unwrap();
        assert_eq!((version(&copy), contents(&copy)), (from, before), "{label}");
    }
}

#[test]
fn the_last_prerelease_fixture_covers_every_table() {
    let directory = tempfile::tempdir().unwrap();
    let (_, sql, extra) = SAVED[SAVED.len() - 1];
    saved(directory.path(), sql, extra);
    let (_, _, rows) = image(directory.path());
    for (former, _) in prerelease::TABLES {
        assert!(
            rows.get(*former).is_some_and(|rows| !rows.is_empty()),
            "{former} has no record"
        );
    }
    Store::open(directory.path())
        .unwrap()
        .preview_workspace()
        .unwrap();
    let sequence: i64 = open(directory.path())
        .query_row(
            "SELECT seq FROM sqlite_sequence WHERE name='record_items'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(sequence, 500, "a deleted record's number could be reused");
}

#[test]
fn an_interruption_at_any_point_leaves_the_saved_version() {
    for &(label, sql, extra) in SAVED {
        let directory = tempfile::tempdir().unwrap();
        saved(directory.path(), sql, extra);
        let before = image(directory.path());
        let mut stopped = 0;
        loop {
            let mut remaining = stopped;
            let mut db = open(directory.path());
            // The next test stops between later migrations.
            let result = upgrade_with(&mut db, &MIGRATIONS[..1], &mut |_| {
                if remaining == 0 {
                    return Err(Error::StoreUnavailable);
                }
                remaining -= 1;
                Ok(())
            });
            drop(db);
            if result.is_ok() {
                break;
            }
            assert_eq!(image(directory.path()), before, "{label} point {stopped}");
            stopped += 1;
        }
        // Creation, at least four saved tables, removal, check and commit.
        assert!(stopped >= 8, "{label} stopped only {stopped} times");
        Store::open(directory.path())
            .unwrap()
            .preview_workspace()
            .unwrap();
    }
}

#[test]
fn later_migrations_resume_after_the_last_completed_step() {
    let known = MIGRATIONS.len();
    let mut list: Vec<Migration> = MIGRATIONS.iter().map(|m| Migration { ..*m }).collect();
    list.extend([
        Migration {
            number: known as i64 + 1,
            name: "first-addition",
            sql: "CREATE TABLE first_addition(id INTEGER PRIMARY KEY) STRICT;
                  INSERT INTO first_addition VALUES (1);",
        },
        Migration {
            number: known as i64 + 2,
            name: "second-addition",
            sql: "ALTER TABLE first_addition ADD COLUMN note TEXT;",
        },
    ]);
    for &(label, sql, extra) in SAVED {
        let directory = tempfile::tempdir().unwrap();
        saved(directory.path(), sql, extra);
        for (stop, reached) in [
            ("commit", 0),
            ("first-addition", known),
            ("second-addition", known + 1),
        ] {
            let mut db = open(directory.path());
            let interrupted = upgrade_with(&mut db, &list, &mut |point| {
                if point == stop {
                    Err(Error::StoreUnavailable)
                } else {
                    Ok(())
                }
            });
            assert_eq!(interrupted, Err(Error::StoreUnavailable));
            let state = inspect(&db, &list).unwrap();
            if reached == 0 {
                assert_eq!(state, State::Prerelease, "{label}");
            } else {
                assert_eq!(state, State::Applied(reached), "{label}");
            }
        }
        let mut db = open(directory.path());
        upgrade_with(&mut db, &list, &mut |_| Ok(())).unwrap();
        assert_eq!(inspect(&db, &list), Ok(State::Applied(known + 2)));
        // This release refuses what a later one saved, and changes nothing.
        let before = image(directory.path());
        assert_eq!(
            Store::open(directory.path()).err(),
            Some(Error::NewerVersion)
        );
        assert_eq!(image(directory.path()), before);
    }
}

#[test]
fn an_altered_history_is_refused_without_changes() {
    for change in [
        "UPDATE schema_migrations SET checksum='other'",
        "UPDATE schema_migrations SET name='other' WHERE number=1",
        "DELETE FROM schema_migrations",
        "DROP TABLE schema_migrations",
        "INSERT INTO schema_migrations VALUES (99,'unknown','other',1)",
        "PRAGMA user_version=7",
    ] {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::open(directory.path()).unwrap();
        store.preview_workspace().unwrap();
        open(directory.path()).execute_batch(change).unwrap();
        let before = image(directory.path());
        assert_eq!(
            Store::open(directory.path()).err(),
            Some(Error::AlteredHistory),
            "{change}"
        );
        assert!(matches!(
            store.preview_workspace(),
            Err(TaskError::Storage(Error::AlteredHistory))
        ));
        assert_eq!(image(directory.path()), before, "{change}");
    }
}

#[test]
fn an_unknown_table_or_column_is_never_dropped() {
    let (_, sql, _) = SAVED[SAVED.len() - 1];
    for extra in [
        "CREATE TABLE someone_elses_notes(body TEXT) STRICT;",
        "ALTER TABLE preview_journal ADD COLUMN unknown TEXT;",
    ] {
        let directory = tempfile::tempdir().unwrap();
        saved(directory.path(), sql, extra);
        let before = image(directory.path());
        let store = Store::open(directory.path()).unwrap();
        for _ in 0..3 {
            assert!(matches!(
                store.preview_workspace(),
                Err(TaskError::Storage(Error::AlteredHistory))
            ));
        }
        assert_eq!(image(directory.path()), before);
        // The workspace and one copy, however often the server retries.
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 2);
    }
}

#[test]
fn opening_a_current_workspace_writes_nothing() {
    let directory = tempfile::tempdir().unwrap();
    Store::open(directory.path())
        .unwrap()
        .preview_workspace()
        .unwrap();
    let bytes = || fs::read(directory.path().join(DATABASE)).unwrap();
    let before = bytes();
    Store::open(directory.path())
        .unwrap()
        .preview_workspace()
        .unwrap();
    assert!(bytes() == before);
    assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
}

#[test]
fn released_migrations_keep_their_order_and_text() {
    // A changed checksum locks every saved workspace out. Add a new numbered
    // file for a schema change, then add its checksum here.
    let recorded = [
        (
            1,
            "baseline",
            "94bc6a749eb1acfe8f0e2b1ca63e3e7dede713fb9d4e1243ddb941a5eacbb40f",
        ),
        (
            2,
            "coding-workers",
            "437a9fb3e4b767f40a977ebc64a96778e283a01be1cb76fbbe0ce2ddf93638cb",
        ),
        (
            3,
            "retention",
            "0ee3f6ffffc843c9a3a3b0496733e99974a0827823085709b9ea655c293c6466",
        ),
        (
            4,
            "agents",
            "726709db4ffd7797a19dd22cb2e5b843108be5a7db736d1ba8138bb668c2046d",
        ),
        (
            5,
            "agent-inbox",
            "ba90a0da626d68f9c8928ec604b892b7bcdb987699f3f6f43d6797b6ee3c7b44",
        ),
        (
            6,
            "agent-reads",
            "b898eb815958bbc518bb8128d478d3b245232591a6c15083d6ce8668d03a3f0e",
        ),
        (
            7,
            "agent-wake",
            "70a89824b6c9d5b79ddb0207d69f3b25e775c283b8b98e9ba8c9e6be29ceb2b5",
        ),
        (
            8,
            "app-keys",
            "c750266e955283e8d21e5ee0bd6e8fdce3fd7e6e5aa5a09db216923ca2654100",
        ),
    ];
    assert_eq!(MIGRATIONS.len(), recorded.len());
    for (migration, (number, name, checksum)) in MIGRATIONS.iter().zip(recorded) {
        assert_eq!(
            (migration.number, migration.name, migration.checksum()),
            (number, name, checksum.to_owned())
        );
    }
}
