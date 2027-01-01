//! The preview's board representation. Revisions belong to record values;
//! order is tracked separately so moving an item cannot rewrite its version.

use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io;
use std::path::Path;

use rusqlite::{Connection, OpenFlags, OptionalExtension, Row, Transaction, params};
use serde_json::{Map, Value};
use uuid::Uuid;

use super::{MAX_NUMBER, TaskError, decode_json};
use crate::{Error, connect};

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS preview_record_snapshots (
    workspace TEXT PRIMARY KEY REFERENCES preview_workspace(id),
    revision INTEGER NOT NULL CHECK (revision >= 0),
    has_board INTEGER NOT NULL CHECK (has_board IN (0, 1))
) STRICT;
CREATE TABLE IF NOT EXISTS preview_record_fields (
    workspace TEXT NOT NULL REFERENCES preview_record_snapshots(workspace) ON DELETE CASCADE,
    name TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    revision INTEGER NOT NULL CHECK (revision >= 0),
    value TEXT,
    item_count INTEGER CHECK (item_count >= 0),
    CHECK ((value IS NULL) != (item_count IS NULL)),
    PRIMARY KEY (workspace, name)
) STRICT;
CREATE INDEX IF NOT EXISTS preview_record_fields_order
    ON preview_record_fields(workspace, position);
CREATE INDEX IF NOT EXISTS preview_record_fields_revision
    ON preview_record_fields(workspace, revision);
CREATE TABLE IF NOT EXISTS preview_record_items (
    record INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace TEXT NOT NULL,
    field TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0),
    revision INTEGER NOT NULL CHECK (revision >= 0),
    value TEXT NOT NULL,
    FOREIGN KEY (workspace, field) REFERENCES preview_record_fields(workspace, name) ON DELETE CASCADE
) STRICT;
CREATE INDEX IF NOT EXISTS preview_record_items_order
    ON preview_record_items(workspace, field, position);
CREATE INDEX IF NOT EXISTS preview_record_items_revision
    ON preview_record_items(workspace, revision);";

struct Workspace {
    id: String,
    revision: i64,
}

struct Field {
    position: usize,
    value: Option<String>,
    item_count: Option<usize>,
}

struct Item {
    id: i64,
    position: usize,
    value: String,
}

type FieldRows = Vec<(String, Field)>;
type ItemRows = HashMap<String, Vec<Item>>;

fn workspace(tx: &Transaction<'_>) -> Result<Workspace, TaskError> {
    Ok(tx.query_row(
        "SELECT id, revision FROM preview_workspace WHERE singleton = 1",
        [],
        |row| {
            Ok(Workspace {
                id: row.get(0)?,
                revision: row.get(1)?,
            })
        },
    )?)
}

fn marker(tx: &Transaction<'_>, id: &str) -> Result<Option<(i64, bool)>, TaskError> {
    Ok(tx
        .query_row(
            "SELECT revision, has_board FROM preview_record_snapshots WHERE workspace = ?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?)
}

/// Ingest the previous preview as it stood at its last committed revision.
/// The original snapshot stays intact for inspection. Presence of the marker,
/// including for an empty board, makes the conversion once-only.
pub(super) fn initialize(tx: &Transaction<'_>) -> Result<(), TaskError> {
    tx.execute_batch(SCHEMA)?;
    let workspace = workspace(tx)?;
    if marker(tx, &workspace.id)?.is_some() {
        return Ok(());
    }

    let raw: Option<String> = tx.query_row(
        "SELECT board FROM preview_workspace WHERE singleton = 1",
        [],
        |row| row.get(0),
    )?;
    let legacy = raw.as_deref().map(decode_json).transpose()?;
    tx.execute(
        "INSERT INTO preview_record_snapshots VALUES (?1, ?2, ?3)",
        params![workspace.id, workspace.revision, legacy.is_some()],
    )?;
    if let Some(board) = legacy {
        write_board(tx, &workspace.id, workspace.revision, &board)?;
    }
    Ok(())
}

pub(super) fn commit(tx: &Transaction<'_>, revision: i64, board: &Value) -> Result<(), TaskError> {
    let workspace = workspace(tx)?;
    let (previous, _) = marker(tx, &workspace.id)?.ok_or(Error::InvalidIdentity)?;
    if workspace.revision != revision || revision <= previous {
        return Err(Error::InvalidIdentity.into());
    }
    write_board(tx, &workspace.id, revision, board)?;
    tx.execute(
        "UPDATE preview_record_snapshots SET revision = ?2, has_board = 1 WHERE workspace = ?1",
        params![workspace.id, revision],
    )?;
    Ok(())
}

pub(super) fn read(tx: &Transaction<'_>) -> Result<Option<Value>, TaskError> {
    let workspace = workspace(tx)?;
    let (revision, has_board) = marker(tx, &workspace.id)?.ok_or(Error::InvalidIdentity)?;
    if !has_board {
        // Setup can advance the revision before the browser saves the first board.
        return Ok(None);
    }
    if revision != workspace.revision {
        return Err(Error::InvalidIdentity.into());
    }
    let (fields, mut items) = load(tx, &workspace.id)?;
    let mut board = Map::new();
    for (name, field) in fields {
        let value = match (field.value, field.item_count, items.remove(&name)) {
            (Some(value), None, None) => decode_json(&value)?,
            (None, Some(0), None) => Value::Array(Vec::new()),
            (None, Some(count), Some(items)) if items.len() == count => Value::Array(
                items
                    .into_iter()
                    .map(|item| decode_json(&item.value))
                    .collect::<Result<_, _>>()?,
            ),
            _ => return Err(Error::InvalidIdentity.into()),
        };
        board.insert(name, value);
    }
    if !items.is_empty() {
        return Err(Error::InvalidIdentity.into());
    }
    Ok(Some(Value::Object(board)))
}

fn ordinals(row: &Row<'_>, column: usize) -> rusqlite::Result<Option<usize>> {
    row.get::<_, Option<i64>>(column)?
        .map(|value| {
            usize::try_from(value)
                .map_err(|_| rusqlite::Error::IntegralValueOutOfRange(column, value))
        })
        .transpose()
}

fn ordinal(row: &Row<'_>, column: usize) -> rusqlite::Result<usize> {
    ordinals(row, column)?.ok_or(rusqlite::Error::InvalidQuery)
}

fn sql_ordinal(value: usize) -> Result<i64, TaskError> {
    i64::try_from(value).map_err(|_| Error::InvalidIdentity.into())
}

fn load(tx: &Transaction<'_>, workspace: &str) -> Result<(FieldRows, ItemRows), TaskError> {
    let mut fields = tx.prepare(
        "SELECT name, position, value, item_count FROM preview_record_fields
         WHERE workspace = ?1 ORDER BY position",
    )?;
    let fields = fields
        .query_map([workspace], |row| {
            Ok((
                row.get(0)?,
                Field {
                    position: ordinal(row, 1)?,
                    value: row.get(2)?,
                    item_count: ordinals(row, 3)?,
                },
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    if fields
        .iter()
        .enumerate()
        .any(|(position, (_, field))| field.position != position)
    {
        return Err(Error::InvalidIdentity.into());
    }
    let mut statement = tx.prepare(
        "SELECT field, record, position, value FROM preview_record_items
         WHERE workspace = ?1 ORDER BY field, position",
    )?;
    let mut rows = statement.query([workspace])?;
    let mut items: ItemRows = HashMap::new();
    while let Some(row) = rows.next()? {
        let field: String = row.get(0)?;
        let collection = items.entry(field).or_default();
        let position = ordinal(row, 2)?;
        if collection.len() != position {
            return Err(Error::InvalidIdentity.into());
        }
        collection.push(Item {
            id: row.get(1)?,
            position,
            value: row.get(3)?,
        });
    }
    Ok((fields, items))
}

fn write_board(
    tx: &Transaction<'_>,
    workspace: &str,
    revision: i64,
    board: &Value,
) -> Result<(), TaskError> {
    let board = board.as_object().ok_or(Error::InvalidIdentity)?;
    let (fields, mut items) = load(tx, workspace)?;
    let mut fields: HashMap<_, _> = fields.into_iter().collect();
    for (position, (name, value)) in board.iter().enumerate() {
        let array = value.as_array();
        let count = array.map(Vec::len);
        let scalar = array.is_none().then(|| value.to_string());
        let previous = fields.remove(name);
        let prior_items = items.remove(name).unwrap_or_default();
        let location = sql_ordinal(position)?;
        let item_count = count.map(sql_ordinal).transpose()?;
        match previous {
            None => {
                tx.execute(
                    "INSERT INTO preview_record_fields
                     (workspace, name, position, revision, value, item_count)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![workspace, name, location, revision, scalar, item_count],
                )?;
            }
            Some(old) if old.value != scalar || old.item_count != count => {
                tx.execute(
                    "UPDATE preview_record_fields
                     SET position = ?3, revision = ?4, value = ?5, item_count = ?6
                     WHERE workspace = ?1 AND name = ?2",
                    params![workspace, name, location, revision, scalar, item_count],
                )?;
            }
            Some(old) if old.position != position => {
                tx.execute(
                    "UPDATE preview_record_fields SET position = ?3
                     WHERE workspace = ?1 AND name = ?2",
                    params![workspace, name, location],
                )?;
            }
            _ => {}
        }
        if let Some(values) = array {
            write_items(tx, workspace, name, revision, prior_items, values)?;
        } else if !prior_items.is_empty() {
            tx.execute(
                "DELETE FROM preview_record_items WHERE workspace = ?1 AND field = ?2",
                params![workspace, name],
            )?;
        }
    }
    for name in fields.keys() {
        tx.execute(
            "DELETE FROM preview_record_items WHERE workspace = ?1 AND field = ?2",
            params![workspace, name],
        )?;
        tx.execute(
            "DELETE FROM preview_record_fields WHERE workspace = ?1 AND name = ?2",
            params![workspace, name],
        )?;
    }
    Ok(())
}

fn identity(value: &Value) -> Option<String> {
    value
        .get("id")
        .filter(|id| id.is_number() || id.is_string())
        .map(Value::to_string)
}

fn write_items(
    tx: &Transaction<'_>,
    workspace: &str,
    field: &str,
    revision: i64,
    old: Vec<Item>,
    values: &[Value],
) -> Result<(), TaskError> {
    let mut old: Vec<_> = old.into_iter().map(Some).collect();
    let serialized: Vec<_> = values.iter().map(Value::to_string).collect();
    let mut exact = HashMap::<&str, VecDeque<usize>>::new();
    for (index, item) in old.iter().flatten().enumerate() {
        exact.entry(&item.value).or_default().push_back(index);
    }
    let mut matches: Vec<_> = serialized
        .iter()
        .map(|value| exact.get_mut(value.as_str()).and_then(VecDeque::pop_front))
        .collect();
    drop(exact);

    // Match unchanged items first, including duplicate anonymous rows. That
    // preserves their versions across insertions and reordering. For edits use
    // the model ID, or the original index where the model has no stable ID.
    let mut matched = vec![false; old.len()];
    for index in matches.iter().flatten() {
        matched[*index] = true;
    }
    let mut by_id = HashMap::<String, VecDeque<usize>>::new();
    let mut by_position = HashMap::new();
    for (index, item) in old.iter().enumerate() {
        if !matched[index] {
            let item = item.as_ref().ok_or(Error::InvalidIdentity)?;
            match identity(&decode_json(&item.value)?) {
                Some(id) => by_id.entry(id).or_default().push_back(index),
                None => {
                    by_position.insert(item.position, index);
                }
            }
        }
    }
    for (position, (value, previous)) in values.iter().zip(&mut matches).enumerate() {
        if previous.is_none() {
            *previous = match identity(value) {
                Some(id) => by_id.get_mut(&id).and_then(VecDeque::pop_front),
                None => by_position.remove(&position),
            };
        }
    }
    for (position, (value, previous)) in serialized.iter().zip(matches).enumerate() {
        let prior = previous.and_then(|index| old[index].take());
        let location = sql_ordinal(position)?;
        match prior {
            Some(prior) if prior.value != *value => {
                tx.execute(
                    "UPDATE preview_record_items SET position = ?2, revision = ?3, value = ?4
                     WHERE record = ?1",
                    params![prior.id, location, revision, value],
                )?;
            }
            Some(prior) if prior.position != position => {
                tx.execute(
                    "UPDATE preview_record_items SET position = ?2 WHERE record = ?1",
                    params![prior.id, location],
                )?;
            }
            Some(_) => {}
            None => {
                tx.execute(
                    "INSERT INTO preview_record_items
                     (workspace, field, position, revision, value) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![workspace, field, location, revision, value],
                )?;
            }
        }
    }
    for item in old.into_iter().flatten() {
        tx.execute(
            "DELETE FROM preview_record_items WHERE record = ?1",
            [item.id],
        )?;
    }
    Ok(())
}

/// A board snapshot from a closed, independently copied standalone database.
/// This reads no account credentials, preferences, or private session data.
#[derive(Debug, Eq, PartialEq)]
pub struct StandaloneSnapshot {
    pub workspace: Uuid,
    pub revision: i64,
    pub shared: Option<Value>,
}

const STANDALONE_SCHEMA: i64 = 9;

/// Read the integrated standalone schema from an absolute file path. The
/// caller must supply an isolated, fully checkpointed copy. Refuse SQLite
/// sidecars rather than discarding transactions or creating shared-memory
/// files beside the copied database.
pub fn read_standalone_snapshot(path: &Path) -> Result<StandaloneSnapshot, TaskError> {
    if !path.is_absolute()
        || path.file_name().is_none_or(|name| name != "veritas.sqlite")
        || !fs::symlink_metadata(path).is_ok_and(|file| file.is_file())
    {
        return Err(Error::InvalidIdentity.into());
    }
    for name in [
        "veritas.sqlite-wal",
        "veritas.sqlite-shm",
        "veritas.sqlite-journal",
    ] {
        match fs::symlink_metadata(path.with_file_name(name)) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            _ => return Err(Error::StoreUnavailable.into()),
        }
    }
    let parent = path
        .parent()
        .ok_or(Error::InvalidIdentity)?
        .canonicalize()
        .map_err(|_| Error::DirectoryUnavailable)?;
    let database = connect(
        Path::new(&immutable_uri(&parent.join("veritas.sqlite"))),
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
    )?;
    read_legacy(&database)
}

pub(super) fn immutable_uri(path: &Path) -> String {
    use std::fmt::Write as _;

    let mut uri = "file:".to_owned();
    for &byte in path.as_os_str().as_encoded_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'/' | b'-' | b'_' | b'.') {
            uri.push(char::from(byte));
        } else {
            let _ = write!(uri, "%{byte:02X}");
        }
    }
    uri.push_str("?mode=ro&immutable=1");
    uri
}

fn read_legacy(database: &Connection) -> Result<StandaloneSnapshot, TaskError> {
    let version: i64 = database.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if version != STANDALONE_SCHEMA {
        return Err(Error::UnsupportedVersion.into());
    }
    let (workspace, revision, data): (String, i64, Option<String>) = database.query_row(
        "SELECT installation.id, board.revision, board.data
         FROM installation CROSS JOIN board
         WHERE board.id = 1
           AND (SELECT count(*) FROM installation) = 1
           AND (SELECT count(*) FROM board) = 1",
        [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?;
    let workspace = Uuid::parse_str(&workspace).map_err(|_| Error::InvalidIdentity)?;
    if !(0..=MAX_NUMBER).contains(&revision) {
        return Err(Error::InvalidIdentity.into());
    }
    let shared = data.as_deref().map(decode_json).transpose()?;
    if shared.as_ref().is_some_and(|board| !board.is_object()) {
        return Err(Error::InvalidIdentity.into());
    }
    Ok(StandaloneSnapshot {
        workspace,
        revision,
        shared,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::os::unix::fs::{PermissionsExt, symlink};

    const WORKSPACE: &str = "a01859a4-93ed-4ec2-a364-c803720bd1d4";

    fn preview(board: Option<&Value>) -> Connection {
        let database = Connection::open_in_memory().unwrap();
        database
            .execute_batch(
                "PRAGMA foreign_keys=ON;
                 CREATE TABLE preview_workspace (
                     singleton INTEGER PRIMARY KEY,
                     id TEXT NOT NULL UNIQUE,
                     revision INTEGER NOT NULL,
                     board TEXT
                 ) STRICT;",
            )
            .unwrap();
        database
            .execute(
                "INSERT INTO preview_workspace VALUES (1, ?1, 7, ?2)",
                params![WORKSPACE, board.map(Value::to_string)],
            )
            .unwrap();
        database
    }

    fn set_revision(tx: &Transaction<'_>, revision: i64) {
        tx.execute("UPDATE preview_workspace SET revision=?1", [revision])
            .unwrap();
    }

    fn identities(tx: &Transaction<'_>, field: &str) -> Vec<(i64, i64)> {
        tx.prepare(
            "SELECT record, revision FROM preview_record_items WHERE field=?1 ORDER BY position",
        )
        .unwrap()
        .query_map([field], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
    }

    #[test]
    fn migrates_frozen_preview_once_and_keeps_each_value_version() {
        let legacy = json!({
            "projects": ["Alpha", "Beta", "Beta"],
            "tasks": [{ "id": 11, "title": "First" }, { "id": 12, "title": "Second" }],
            "optional": null, "empty": [], "labels": {"paused":true}
        });
        let mut database = preview(Some(&legacy));
        let tx = database.transaction().unwrap();
        initialize(&tx).unwrap();
        assert_eq!(read(&tx).unwrap(), Some(legacy.clone()));
        let project_rows = identities(&tx, "projects");
        let task_rows = identities(&tx, "tasks");
        assert!(
            task_rows
                .iter()
                .chain(project_rows.iter())
                .all(|(_, revision)| *revision == 7)
        );
        tx.commit().unwrap();

        let updated = json!({
            "tasks": [{ "id": 12, "title": "Second revised" }, { "id": 11, "title": "First" }],
            "projects": ["Beta", "Alpha", "Beta", "Gamma"],
            "empty": [1], "labels": [], "newFlag": true
        });
        let tx = database.transaction().unwrap();
        set_revision(&tx, 8);
        commit(&tx, 8, &updated).unwrap();
        assert_eq!(read(&tx).unwrap(), Some(updated.clone()));
        assert_eq!(
            identities(&tx, "tasks"),
            [(task_rows[1].0, 8), task_rows[0]]
        );
        let reordered = identities(&tx, "projects");
        assert_eq!(
            &reordered[..3],
            &[project_rows[1], project_rows[0], project_rows[2]]
        );
        assert_eq!(reordered[3].1, 8);
        tx.commit().unwrap();

        let tx = database.transaction().unwrap();
        initialize(&tx).unwrap();
        assert_eq!(read(&tx).unwrap(), Some(updated));
        let frozen: String = tx
            .query_row("SELECT board FROM preview_workspace", [], |r| r.get(0))
            .unwrap();
        assert_eq!(decode_json(&frozen).unwrap(), legacy);
    }

    #[test]
    fn rolls_back_records_with_the_transaction_and_retries_an_empty_migration() {
        let mut database = preview(None);
        {
            let tx = database.transaction().unwrap();
            initialize(&tx).unwrap();
            set_revision(&tx, 8);
            assert_eq!(read(&tx).unwrap(), None);
            commit(&tx, 8, &json!({"tasks":[]})).unwrap();
            assert_eq!(read(&tx).unwrap(), Some(json!({"tasks":[]})));
        }
        let tx = database.transaction().unwrap();
        initialize(&tx).unwrap();
        assert_eq!(read(&tx).unwrap(), None);
        set_revision(&tx, 8);
        commit(&tx, 8, &json!({"tasks":[{"id":1}]})).unwrap();
        assert_eq!(read(&tx).unwrap(), Some(json!({"tasks":[{"id":1}]})));
    }

    #[test]
    fn standalone_reader_leaves_a_checkpointed_database_unchanged() {
        let temp = tempfile::tempdir().unwrap();
        let directory = temp.path().join("copy #%?");
        fs::create_dir(&directory).unwrap();
        let path = directory.join("veritas.sqlite");
        let shared =
            json!({"tasks":[{"id":1,"title":"Fictional task"}],"projects":["Fictional project"]});
        {
            let database = Connection::open(&path).unwrap();
            database
                .execute_batch(
                    "PRAGMA user_version=9;
                 PRAGMA journal_mode=WAL;
                 CREATE TABLE installation(id TEXT PRIMARY KEY);
                 CREATE TABLE board(id INTEGER PRIMARY KEY, revision INTEGER, data TEXT);",
                )
                .unwrap();
            database
                .execute("INSERT INTO installation VALUES (?1)", [WORKSPACE])
                .unwrap();
            database
                .execute("INSERT INTO board VALUES (1, 12, ?1)", [shared.to_string()])
                .unwrap();
        }
        fs::set_permissions(&path, fs::Permissions::from_mode(0o400)).unwrap();
        let before = fs::read(&path).unwrap();
        assert_eq!(
            read_standalone_snapshot(&path).unwrap(),
            StandaloneSnapshot {
                workspace: WORKSPACE.parse().unwrap(),
                revision: 12,
                shared: Some(shared),
            }
        );
        assert_eq!(fs::read(&path).unwrap(), before);
        assert_eq!(fs::read_dir(&directory).unwrap().count(), 1);

        fs::write(
            directory.join("veritas.sqlite-wal"),
            b"uncheckpointed fixture",
        )
        .unwrap();
        assert_eq!(
            read_standalone_snapshot(&path),
            Err(Error::StoreUnavailable.into())
        );
        let link = temp.path().join("veritas.sqlite");
        symlink(&path, &link).unwrap();
        assert_eq!(
            read_standalone_snapshot(&link),
            Err(Error::InvalidIdentity.into())
        );
    }
}
