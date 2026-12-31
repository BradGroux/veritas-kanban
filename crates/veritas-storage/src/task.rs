//! Isolated native task preview. These tables do not open or migrate a Node workspace.

pub mod feed;
mod records;
pub use records::{StandaloneSnapshot, read_standalone_snapshot};
mod edits;
use edits::Edit;
pub use edits::Restore;
use std::fmt;

use rusqlite::{Connection, OpenFlags, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;
use veritas_core::task::{changes, validate_board_change};

use crate::{
    APPLICATION_ID, DATABASE, Error, Store, VERSION, connect, private_file_exists, reject_legacy,
    sqlite_error, validate_directory,
};

const MAX_NUMBER: i64 = 9_007_199_254_740_991;
const DEFAULT_PREFS: &str = r#"{"dark":false,"notify":true,"views":[],"alerts":[]}"#;
const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS preview_workspace (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    id TEXT NOT NULL UNIQUE,
    revision INTEGER NOT NULL,
    board TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS preview_stream (epoch TEXT PRIMARY KEY) STRICT;
CREATE TABLE IF NOT EXISTS preview_owner (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    id TEXT NOT NULL UNIQUE,
    username TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    prefs TEXT NOT NULL,
    version INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS preview_sessions (
    digest TEXT PRIMARY KEY,
    actor TEXT NOT NULL REFERENCES preview_owner(id),
    expires INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS preview_journal (
    seq INTEGER PRIMARY KEY,
    task INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    actor TEXT NOT NULL REFERENCES preview_owner(id),
    at INTEGER NOT NULL,
    created INTEGER NOT NULL CHECK (created IN (0, 1)),
    delta TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS preview_journal_task ON preview_journal(task, seq);
CREATE TRIGGER IF NOT EXISTS journal_update BEFORE UPDATE ON preview_journal
BEGIN SELECT RAISE(ABORT, 'immutable journal'); END;
CREATE TRIGGER IF NOT EXISTS journal_delete BEFORE DELETE ON preview_journal
BEGIN SELECT RAISE(ABORT, 'immutable journal'); END;
CREATE TABLE IF NOT EXISTS preview_pending (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    actor TEXT NOT NULL,
    request TEXT NOT NULL,
    UNIQUE(actor,request),
    FOREIGN KEY(actor,request) REFERENCES preview_mutations(actor,request)
) STRICT;
CREATE TABLE IF NOT EXISTS preview_mutations (
    actor TEXT NOT NULL REFERENCES preview_owner(id),
    request TEXT NOT NULL,
    fingerprint BLOB NOT NULL,
    revision INTEGER NOT NULL,
    version INTEGER NOT NULL,
    PRIMARY KEY (actor, request)
) STRICT;";

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum TaskError {
    Storage(Error),
    AlreadySetup,
    Unauthenticated,
    Conflict,
    MutationUsed,
    InvalidInput(&'static str),
}

impl fmt::Display for TaskError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Storage(error) => fmt::Display::fmt(error, formatter),
            Self::AlreadySetup => formatter.write_str("This workspace already has an owner."),
            Self::Unauthenticated => formatter.write_str("Sign in again."),
            Self::Conflict => {
                formatter.write_str("A newer version is available. Reload before editing again.")
            }
            Self::MutationUsed => formatter.write_str("This request ID has been used."),
            Self::InvalidInput(message) => formatter.write_str(message),
        }
    }
}

impl std::error::Error for TaskError {}

impl From<Error> for TaskError {
    fn from(error: Error) -> Self {
        Self::Storage(error)
    }
}

impl From<rusqlite::Error> for TaskError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Storage(sqlite_error(error))
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Actor {
    pub id: Uuid,
    pub username: String,
    pub name: String,
}

pub struct Login {
    pub actor: Actor,
    pub password_hash: String,
}

pub struct Snapshot {
    pub revision: i64,
    pub version: i64,
    pub cursor: i64,
    pub shared: Option<Value>,
    pub actor: Actor,
    pub prefs: Value,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Save {
    pub revision: i64,
    pub version: i64,
    pub mutation: Uuid,
    pub name: String,
    pub data: Value,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
pub struct Receipt {
    pub revision: i64,
    pub version: i64,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct History {
    pub revision: i64,
    pub rows: Vec<Value>,
    pub more: bool,
}

impl Store {
    /// Prepare the preview schema and return its persistent workspace identity.
    pub fn preview_workspace(&self) -> Result<Uuid, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch(SCHEMA)?;
        tx.execute(
            "INSERT OR IGNORE INTO preview_workspace VALUES (1, ?1, 0, NULL)",
            [Uuid::new_v4().to_string()],
        )?;
        tx.execute(
            "INSERT INTO preview_stream SELECT ?1 WHERE NOT EXISTS(SELECT 1 FROM preview_stream)",
            [Uuid::new_v4().to_string()],
        )?;
        records::initialize(&tx)?;
        if tx.pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0))? < VERSION {
            tx.pragma_update(None, "user_version", VERSION)?;
        }
        let workspace =
            read_uuid(tx.query_row("SELECT id FROM preview_workspace", [], |row| row.get(0))?)?;
        tx.commit()?;
        Ok(workspace)
    }

    pub fn preview_setup_pending(&self) -> Result<bool, TaskError> {
        let db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        Ok(db.query_row(
            "SELECT NOT EXISTS (SELECT 1 FROM preview_owner)",
            [],
            |row| row.get(0),
        )?)
    }

    /// Register one preview owner. Password and session arguments are hashes
    /// prepared by the transport authentication boundary.
    pub fn preview_setup(
        &self,
        username: &str,
        name: &str,
        password_hash: &str,
        session_hash: &str,
        expires_at: i64,
    ) -> Result<Actor, TaskError> {
        let name = display_name(name)?;
        let actor = Actor {
            id: Uuid::new_v4(),
            username: username.to_owned(),
            name: name.to_owned(),
        };
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if tx.query_row("SELECT EXISTS (SELECT 1 FROM preview_owner)", [], |row| {
            row.get::<_, bool>(0)
        })? {
            return Err(TaskError::AlreadySetup);
        }
        tx.execute(
            "INSERT INTO preview_owner VALUES (1, ?1, ?2, ?3, ?4, ?5, 0)",
            params![
                actor.id.to_string(),
                username,
                name,
                password_hash,
                DEFAULT_PREFS
            ],
        )?;
        tx.execute("UPDATE preview_workspace SET revision = 1", [])?;
        insert_session(&tx, actor.id, session_hash, expires_at)?;
        tx.commit()?;
        Ok(actor)
    }

    pub fn preview_login(&self, username: &str) -> Result<Option<Login>, TaskError> {
        let db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let row = db
            .query_row(
                "SELECT id, name, password_hash FROM preview_owner WHERE username = ?1",
                [username],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                },
            )
            .optional()?;
        row.map(|(id, name, password_hash)| {
            Ok(Login {
                actor: Actor {
                    id: read_uuid(id)?,
                    username: username.to_owned(),
                    name,
                },
                password_hash,
            })
        })
        .transpose()
    }

    pub fn preview_sign_in(
        &self,
        actor: Uuid,
        session_hash: &str,
        expires_at: i64,
    ) -> Result<(), TaskError> {
        let db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        insert_session(&db, actor, session_hash, expires_at)
    }

    pub fn preview_session(
        &self,
        session_hash: &str,
        now: i64,
    ) -> Result<Option<Actor>, TaskError> {
        let db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        session(&db, session_hash, now)
    }

    pub fn preview_logout(&self, session_hash: &str) -> Result<(), TaskError> {
        let db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        db.execute(
            "DELETE FROM preview_sessions WHERE digest = ?1",
            [session_hash],
        )?;
        Ok(())
    }

    pub fn preview_state(&self, actor: Uuid) -> Result<Snapshot, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        let (revision, version, username, name, prefs, cursor) = tx
            .query_row(
                "SELECT w.revision, u.version, u.username, u.name, u.prefs,
                (SELECT coalesce(max(seq), 0) FROM preview_journal)
             FROM preview_workspace w CROSS JOIN preview_owner u WHERE u.id = ?1",
                [actor.to_string()],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get::<_, String>(4)?,
                        r.get(5)?,
                    ))
                },
            )
            .optional()?
            .ok_or(TaskError::Unauthenticated)?;
        Ok(Snapshot {
            revision,
            version,
            cursor,
            actor: Actor {
                id: actor,
                username,
                name,
            },
            shared: records::read(&tx)?,
            prefs: decode_json(&prefs)?,
        })
    }

    pub fn preview_save(
        &self,
        actor: Uuid,
        session_hash: &str,
        now: i64,
        input: Save,
    ) -> Result<Receipt, TaskError> {
        self.apply_edit(actor, session_hash, now, Edit::Save(input), |_| Ok(()))
    }

    pub fn preview_restore(
        &self,
        actor: Uuid,
        session_hash: &str,
        now: i64,
        input: Restore,
    ) -> Result<Receipt, TaskError> {
        self.apply_edit(actor, session_hash, now, Edit::Restore(input), |_| Ok(()))
    }

    fn apply_edit(
        &self,
        actor: Uuid,
        session_hash: &str,
        now: i64,
        input: Edit,
        checkpoint: impl Fn(bool) -> Result<(), TaskError>,
    ) -> Result<Receipt, TaskError> {
        let fingerprint = input.fingerprint()?;
        let actor_id = actor.to_string();
        let (base_revision, base_version, mutation) = input.base();
        let request_id = mutation.to_string();
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;

        if session(&tx, session_hash, now)?.is_none_or(|current| current.id != actor) {
            return Err(TaskError::Unauthenticated);
        }
        let existing = tx.query_row(
            "SELECT fingerprint, revision, version FROM preview_mutations WHERE actor = ?1 AND request = ?2",
            params![actor_id, request_id],
            |row| Ok((row.get::<_, Vec<u8>>(0)?, Receipt { revision: row.get(1)?, version: row.get(2)? })),
        ).optional()?;
        if let Some((previous, receipt)) = existing {
            if previous.as_slice() != &fingerprint[..] {
                return Err(TaskError::MutationUsed);
            }
            return Ok(receipt);
        }

        let (revision, version, name, prefs) = tx.query_row(
            "SELECT w.revision, u.version, u.name, u.prefs
             FROM preview_workspace w CROSS JOIN preview_owner u WHERE u.id = ?1",
            [&actor_id],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            },
        )?;
        if base_revision != revision || base_version != version {
            return Err(TaskError::Conflict);
        }
        let old_board = records::read(&tx)?;
        let old_prefs = decode_json(&prefs)?;
        let (board, prefs, next_name) = match input {
            Edit::Save(save) => {
                let (board, prefs) = split_board(&old_prefs, save.data)?;
                (board, prefs, display_name(&save.name)?.to_owned())
            }
            Edit::Restore(restore) => (
                restore.apply(&tx, old_board.as_ref())?,
                old_prefs,
                name.clone(),
            ),
        };
        validate_board_change(old_board.as_ref(), &board)
            .map_err(|_| TaskError::InvalidInput("Check the task and board fields."))?;
        let next_version = increment(version)?;
        let mut next_revision = revision;
        if old_board.as_ref() != Some(&board) || name != next_name {
            next_revision = increment(revision)?;
            tx.execute(
                "UPDATE preview_workspace SET revision = ?1",
                [next_revision],
            )?;
            records::commit(&tx, next_revision, &board)?;
            for change in changes(old_board.as_ref(), &board, &actor_id, next_revision, now)
                .map_err(|_| Error::StoreUnavailable)?
            {
                let task = change["task"].as_i64().ok_or(Error::StoreUnavailable)?;
                let created = change["created"].as_bool().ok_or(Error::StoreUnavailable)?;
                let delta = change["delta"].as_object().ok_or(Error::StoreUnavailable)?;
                tx.execute(
                    "INSERT INTO preview_journal(task, revision, actor, at, created, delta)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![
                        task,
                        next_revision,
                        actor_id,
                        now,
                        created,
                        serde_json::to_string(delta).map_err(|_| Error::StoreUnavailable)?
                    ],
                )?;
            }
        }
        tx.execute(
            "UPDATE preview_owner SET name = ?1, prefs = ?2, version = ?3 WHERE id = ?4",
            params![next_name, prefs.to_string(), next_version, actor_id],
        )?;
        let receipt = Receipt {
            revision: next_revision,
            version: next_version,
        };
        tx.execute(
            "INSERT INTO preview_mutations VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                actor_id,
                request_id,
                &fingerprint[..],
                receipt.revision,
                receipt.version
            ],
        )?;
        tx.execute(
            "INSERT INTO preview_pending(actor, request) VALUES (?1,?2)",
            params![actor_id, request_id],
        )?;
        checkpoint(false)?;
        tx.commit()?;
        checkpoint(true)?;
        Ok(receipt)
    }

    /// Publish a coalesced wake-up. Readers always re-read authorized state.
    /// A crash before acknowledgement can repeat the wake-up, never the edit.
    pub fn publish_pending(&self, wake: impl FnOnce()) -> Result<(), TaskError> {
        let db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let through: Option<i64> =
            db.query_row("SELECT max(seq) FROM preview_pending", [], |r| r.get(0))?;
        if let Some(seq) = through {
            wake();
            db.execute("DELETE FROM preview_pending WHERE seq<=?1", [seq])?;
        }
        Ok(())
    }

    pub fn preview_history(
        &self,
        actor: Uuid,
        task: i64,
        before: Option<i64>,
    ) -> Result<History, TaskError> {
        let before = before.unwrap_or(MAX_NUMBER);
        if !(0..=MAX_NUMBER).contains(&task) || !(0..=MAX_NUMBER).contains(&before) {
            return Err(TaskError::InvalidInput(
                "Choose a valid task and history position.",
            ));
        }
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        let revision = tx.query_row(
            "SELECT w.revision FROM preview_workspace w CROSS JOIN preview_owner u WHERE u.id = ?1",
            [actor.to_string()],
            |row| row.get(0),
        ).optional()?.ok_or(TaskError::Unauthenticated)?;
        let mut statement = tx.prepare(
            "SELECT seq, revision, actor, at, created, delta FROM preview_journal
             WHERE task = ?1 AND seq < ?2 ORDER BY seq DESC LIMIT 51",
        )?;
        let mut results = statement.query(params![task, before])?;
        let mut rows = Vec::new();
        let mut more = false;
        while let Some(row) = results.next()? {
            if rows.len() == 50 {
                more = true;
                break;
            }
            rows.push(json!({
                "seq": row.get::<_, i64>(0)?, "revision": row.get::<_, i64>(1)?, "task": task,
                "actor": row.get::<_, String>(2)?, "at": row.get::<_, i64>(3)?,
                "created": row.get::<_, bool>(4)?, "delta": decode_json(&row.get::<_, String>(5)?)?,
                "origin": "human",
            }));
        }
        Ok(History {
            revision,
            rows,
            more,
        })
    }

    fn preview_connection(&self, flags: OpenFlags) -> Result<Connection, TaskError> {
        validate_directory(&self.directory)?;
        reject_legacy(&self.directory)?;
        let path = self.directory.join(DATABASE);
        if !private_file_exists(&path)? {
            return Err(Error::StoreUnavailable.into());
        }
        let connection = connect(&path, flags)?;
        let application_id: i64 =
            connection.pragma_query_value(None, "application_id", |row| row.get(0))?;
        if application_id != APPLICATION_ID {
            return Err(Error::InvalidIdentity.into());
        }
        let version: i64 = connection.pragma_query_value(None, "user_version", |row| row.get(0))?;
        if !(1..=VERSION).contains(&version) {
            return Err(Error::UnsupportedVersion.into());
        }
        connection.pragma_update(None, "foreign_keys", "ON")?;
        Ok(connection)
    }
}

fn insert_session(
    db: &Connection,
    actor: Uuid,
    digest: &str,
    expires: i64,
) -> Result<(), TaskError> {
    if db.execute(
        "INSERT INTO preview_sessions SELECT ?1, id, ?3 FROM preview_owner WHERE id = ?2",
        params![digest, actor.to_string(), expires],
    )? != 1
    {
        return Err(TaskError::Unauthenticated);
    }
    Ok(())
}

fn session(db: &Connection, hash: &str, now: i64) -> Result<Option<Actor>, TaskError> {
    let row = db
        .query_row(
            "SELECT u.id, u.username, u.name FROM preview_sessions s JOIN preview_owner u
         ON s.actor = u.id WHERE s.digest = ?1 AND s.expires > ?2",
            params![hash, now],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    row.map(|(id, username, name)| {
        Ok(Actor {
            id: read_uuid(id)?,
            username,
            name,
        })
    })
    .transpose()
}

fn display_name(name: &str) -> Result<&str, TaskError> {
    let name = name.trim();
    if name.is_empty() || name.encode_utf16().count() > 100 {
        return Err(TaskError::InvalidInput("Enter a display name."));
    }
    Ok(name)
}

fn increment(current: i64) -> Result<i64, TaskError> {
    current
        .checked_add(1)
        .filter(|value| *value <= MAX_NUMBER)
        .ok_or(TaskError::InvalidInput("Workspace version limit reached."))
}

fn read_uuid(raw: String) -> Result<Uuid, TaskError> {
    Uuid::parse_str(&raw).map_err(|_| Error::StoreUnavailable.into())
}

fn decode_json(raw: &str) -> Result<Value, TaskError> {
    serde_json::from_str(raw).map_err(|_| Error::StoreUnavailable.into())
}

fn split_board(old_prefs: &Value, data: Value) -> Result<(Value, Value), TaskError> {
    let Value::Object(data) = data else {
        return Err(TaskError::InvalidInput("Check the task and board fields."));
    };
    let mut board = serde_json::Map::new();
    let mut prefs = old_prefs
        .as_object()
        .ok_or(Error::StoreUnavailable)?
        .clone();
    // A full save omits the draft after the task is created.
    prefs.remove("taskDraft");
    for (key, mut value) in data {
        match key.as_str() {
            "projects" | "types" | "templates" | "messages" | "tasks" | "demoIds" | "order"
            | "projectInfo" | "archived" | "swatches" => {
                if key == "tasks"
                    && let Some(tasks) = value.as_array_mut()
                {
                    for task in tasks.iter_mut().filter_map(Value::as_object_mut) {
                        for reserved in [
                            "holder",
                            "holders",
                            "lease",
                            "claimToken",
                            "attemptId",
                            "queueId",
                            "sessionId",
                        ] {
                            task.remove(reserved);
                        }
                    }
                }
                board.insert(key, value);
            }
            "dark" | "systemTheme" | "notify" | "hideDemos" | "hideHelp" | "collapsed"
                if value.is_boolean() =>
            {
                prefs.insert(key, value);
            }
            "views" | "pins" if value.is_array() => {
                prefs.insert(key, value);
            }
            "boardDefaults" | "projectViews" | "taskDraft" if value.is_object() => {
                prefs.insert(key, value);
            }
            _ => {}
        }
    }
    Ok((Value::Object(board), Value::Object(prefs)))
}

#[cfg(test)]
mod tests {
    mod recovery;
    use super::*;
    use std::sync::Barrier;
    use std::thread;

    fn board(title: &str) -> Value {
        json!({
            "projects": ["Launch"],
            "types": ["Work"],
            "tasks": [{
                "id": 1, "p": 0, "type": 0, "title": title, "desc": "", "date": "",
                "priority": 2, "bin": "", "s": 0, "owner": -1, "reviewer": -1,
                "events": [], "checks": [], "minutes": 0, "output": "",
            }],
            "messages": [], "templates": [],
            "dark": false, "notify": true, "views": [], "alerts": [],
        })
    }

    fn save(revision: i64, version: i64, title: &str) -> Save {
        Save {
            revision,
            version,
            mutation: Uuid::new_v4(),
            name: "Reference Owner".to_owned(),
            data: board(title),
        }
    }

    fn setup() -> (tempfile::TempDir, Store, Uuid, Uuid) {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::open(directory.path()).unwrap();
        let workspace = store.preview_workspace().unwrap();
        assert!(store.preview_setup_pending().unwrap());
        let actor = store
            .preview_setup(
                "owner",
                "Reference Owner",
                "opaque password hash",
                "opaque session hash",
                10_000,
            )
            .unwrap()
            .id;
        assert!(!store.preview_setup_pending().unwrap());
        (directory, store, workspace, actor)
    }

    #[test]
    fn drafts_are_private_and_execution_state_is_server_owned() {
        let mut data = board("Shared");
        data["taskDraft"] = json!({"title":"Private"});
        data["tasks"][0]["claimToken"] = json!("must disappear");
        let (shared, prefs) = split_board(&json!({}), data).unwrap();
        assert!(shared.get("taskDraft").is_none());
        assert!(shared["tasks"][0].get("claimToken").is_none());
        assert_eq!(prefs["taskDraft"]["title"], "Private");
        let (_, cleared) = split_board(&prefs, board("Saved")).unwrap();
        assert!(cleared.get("taskDraft").is_none());
    }

    #[test]
    fn concurrent_writes_and_restart_keep_one_effect_per_mutation() {
        let (directory, store, workspace, actor) = setup();
        let create = store
            .preview_save(actor, "opaque session hash", 1, save(1, 0, "Launch"))
            .unwrap();
        assert_eq!(
            create,
            Receipt {
                revision: 2,
                version: 1
            }
        );
        let changes = [save(2, 1, "Approved one"), save(2, 1, "Approved two")];
        let barrier = Barrier::new(2);
        let [left, right] = thread::scope(|threads| {
            let run = |request: Save| {
                barrier.wait();
                store.preview_save(actor, "opaque session hash", 2, request)
            };
            let first_request = changes[0].clone();
            let first = threads.spawn(move || run(first_request));
            let second = run(changes[1].clone());
            [first.join().unwrap(), second]
        });
        let (won, receipt) = match (left, right) {
            (Ok(receipt), Err(TaskError::Conflict)) => (0, receipt),
            (Err(TaskError::Conflict), Ok(receipt)) => (1, receipt),
            outcomes => panic!("expected precisely one saved edit, got {outcomes:?}"),
        };
        drop(store);
        let reopened = Store::open(directory.path()).unwrap();
        assert_eq!(reopened.preview_workspace().unwrap(), workspace);
        assert_eq!(
            reopened
                .preview_session("opaque session hash", 3)
                .unwrap()
                .unwrap()
                .id,
            actor
        );
        assert_eq!(
            reopened.preview_save(actor, "opaque session hash", 3, changes[won].clone()),
            Ok(receipt)
        );
        let mut changed = changes[won].clone();
        changed.data = board("Different body");
        assert_eq!(
            reopened.preview_save(actor, "opaque session hash", 3, changed),
            Err(TaskError::MutationUsed)
        );
        assert_eq!(
            reopened.preview_save(actor, "opaque session hash", 3, changes[1 - won].clone()),
            Err(TaskError::Conflict)
        );
        let state = reopened.preview_state(actor).unwrap();
        assert_eq!((state.revision, state.version, state.cursor), (3, 2, 2));
        assert_eq!(
            state.shared.unwrap()["tasks"][0]["title"],
            changes[won].data["tasks"][0]["title"]
        );
        let history = reopened.preview_history(actor, 1, None).unwrap();
        assert_eq!(history.revision, 3);
        assert_eq!(history.rows.len(), 2);
        assert_eq!(history.rows[0]["seq"], 2);
        assert_eq!(history.rows[0]["created"], false);
        assert_eq!(
            history.rows[0]["delta"],
            json!({"title": ["Launch", changes[won].data["tasks"][0]["title"]]}),
        );
        let earlier = reopened.preview_history(actor, 1, Some(2)).unwrap();
        assert_eq!(earlier.rows.len(), 1);
        assert_eq!(earlier.rows[0]["seq"], 1);
        assert_eq!(earlier.rows[0]["created"], true);
    }

    #[test]
    fn authentication_is_rechecked_before_receipt_lookup() {
        let (_directory, store, _workspace, actor) = setup();
        let input = save(1, 0, "Launch");
        store
            .preview_save(actor, "opaque session hash", 1, input.clone())
            .unwrap();
        assert_eq!(
            store.preview_save(actor, "opaque session hash", 10_000, input.clone()),
            Err(TaskError::Unauthenticated)
        );
        store.preview_logout("opaque session hash").unwrap();
        assert_eq!(
            store.preview_save(actor, "opaque session hash", 2, input.clone()),
            Err(TaskError::Unauthenticated)
        );
        store
            .preview_sign_in(actor, "second session", 20_000)
            .unwrap();
        assert_eq!(
            store.preview_save(actor, "second session", 3, input),
            Ok(Receipt {
                revision: 2,
                version: 1
            })
        );
        let login = store.preview_login("owner").unwrap().unwrap();
        assert_eq!(login.actor.id, actor);
        assert_eq!(login.password_hash, "opaque password hash");
    }

    #[test]
    fn an_invalid_write_does_not_advance_counters_or_consume_its_key() {
        let (_directory, store, _workspace, actor) = setup();
        let mut input = save(1, 0, "Launch");
        input.data["tasks"] = json!("not a task array");
        assert!(matches!(
            store.preview_save(actor, "opaque session hash", 1, input.clone()),
            Err(TaskError::InvalidInput(_)),
        ));
        let state = store.preview_state(actor).unwrap();
        assert_eq!((state.revision, state.version, state.cursor), (1, 0, 0));
        input.data = board("Launch");
        assert_eq!(
            store.preview_save(actor, "opaque session hash", 2, input),
            Ok(Receipt {
                revision: 2,
                version: 1
            }),
        );
    }

    #[test]
    fn a_preferences_only_save_advances_version_without_a_task_change() {
        let (_directory, store, _workspace, actor) = setup();
        store
            .preview_save(actor, "opaque session hash", 1, save(1, 0, "Launch"))
            .unwrap();
        let mut input = save(2, 1, "Launch");
        input.data["dark"] = json!(true);
        input.data["accounts"] = json!([{"username": "spoofed"}]);
        assert_eq!(
            store.preview_save(actor, "opaque session hash", 2, input),
            Ok(Receipt {
                revision: 2,
                version: 2
            })
        );
        let state = store.preview_state(actor).unwrap();
        assert_eq!(state.cursor, 1);
        assert_eq!(state.prefs["dark"], true);
        assert_eq!(state.actor.username, "owner");
        assert!(
            !state
                .shared
                .unwrap()
                .as_object()
                .unwrap()
                .contains_key("accounts")
        );
    }
}
