//! Workspace storage for the native service. It never opens or converts a Node workspace.

pub mod backup;
pub mod collaboration;
mod commands;
pub mod connections;
pub mod feed;
pub mod git;
pub mod jobs;
pub mod media;
mod plans;
pub mod providers;
mod reports;
pub mod retention;
pub mod reviews;
pub mod settings;
pub mod workflows;
mod workspace_audit;
pub use commands::Command;
use veritas_core::board;
mod records;
pub use records::{StandaloneSnapshot, read_standalone_snapshot};
mod edits;
mod identity;
pub mod team;
use edits::Edit;
pub use edits::Restore;
use identity::session;
pub use identity::{
    AccountFence, Actor, Admin, AuditCursor, AuditOutcome, AuditPage, AuditQuery,
    AuthorityWatermark, BrowserSession, Invitation, Join, Joined, Login, Team,
};
use std::fmt;
use std::os::unix::fs::MetadataExt;

use rusqlite::{Connection, OpenFlags, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;
use veritas_core::task::changes;

use crate::pool::Pooled;
use crate::{
    APPLICATION_ID, DATABASE, Error, Store, VERSION, connect, private_file_exists, reject_legacy,
    sqlite_error, supported, validate_directory,
};

const MAX_NUMBER: i64 = 9_007_199_254_740_991;
const DEFAULT_PREFS: &str = r#"{"dark":false,"notify":true,"views":[],"alerts":[]}"#;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum TaskError {
    Storage(Error),
    Board(u16, String),
    AlreadySetup,
    Unauthenticated,
    Conflict,
    MutationUsed,
    InvalidInput(&'static str),
    Denied(&'static str),
    Missing(&'static str),
    AccountChanged(&'static str),
}

impl fmt::Display for TaskError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Board(_, message) => formatter.write_str(message),
            Self::Storage(error) => fmt::Display::fmt(error, formatter),
            Self::AlreadySetup => formatter.write_str("This workspace already has an owner."),
            Self::Unauthenticated => formatter.write_str("Sign in again."),
            Self::Conflict => {
                formatter.write_str("A newer version is available. Reload before editing again.")
            }
            Self::MutationUsed => formatter.write_str("This request ID has been used."),
            Self::InvalidInput(message)
            | Self::Denied(message)
            | Self::Missing(message)
            | Self::AccountChanged(message) => formatter.write_str(message),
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

pub struct Snapshot {
    pub room_unread: Value,
    pub task_unread: Value,
    pub chat_revision: i64,
    pub revision: i64,
    pub version: i64,
    pub cursor: i64,
    pub shared: Option<Value>,
    pub actor: Actor,
    pub accounts: Vec<Actor>,
    pub photos: serde_json::Map<String, Value>,
    pub invites: Vec<Invitation>,
    pub team: Option<Team>,
    pub prefs: Value,
}

pub struct LiveState {
    pub role: String,
    pub revision: i64,
    pub version: i64,
    pub chat_revision: i64,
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

pub type PresenceSnapshot = (Vec<Option<Actor>>, Option<Value>);
impl Store {
    /// Use one read snapshot for membership and board visibility in a pulse.
    pub fn preview_presence(
        &self,
        sessions: &[String],
        now: i64,
    ) -> Result<PresenceSnapshot, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        let actors = sessions
            .iter()
            .map(|hash| session(&tx, hash, now))
            .collect::<Result<Vec<_>, _>>()?;
        let board = records::read(&tx)?;
        tx.commit()?;
        Ok((actors, board))
    }

    /// Upgrade an earlier workspace, then return its persistent identity. A
    /// current workspace is only read. Callers hold the writer lock.
    pub fn preview_workspace(&self) -> Result<Uuid, TaskError> {
        if self.snapshot_before_upgrade()?.is_some() {
            let mut db = connect(
                &self.directory.join(DATABASE),
                OpenFlags::SQLITE_OPEN_READ_WRITE,
            )?;
            crate::schema::upgrade(&mut db)?;
        }
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        crate::schema::check(&db)?;
        let ready: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM workspace w JOIN record_snapshots r ON r.workspace=w.id)
                AND EXISTS(SELECT 1 FROM event_stream)",
            [],
            |row| row.get(0),
        )?;
        if !ready {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            tx.execute(
                "INSERT OR IGNORE INTO workspace VALUES (1, ?1, 0, NULL)",
                [Uuid::new_v4().to_string()],
            )?;
            tx.execute(
                "INSERT INTO event_stream SELECT ?1 WHERE NOT EXISTS(SELECT 1 FROM event_stream)",
                [Uuid::new_v4().to_string()],
            )?;
            records::initialize(&tx)?;
            tx.commit()?;
        }
        read_uuid(db.query_row("SELECT id FROM workspace", [], |row| row.get(0))?)
    }

    pub fn preview_state(&self, actor: Uuid) -> Result<Snapshot, TaskError> {
        self.read_state(actor, None, 0, false)
    }

    pub fn preview_state_authorized(
        &self,
        actor: Uuid,
        hash: &str,
        now: i64,
    ) -> Result<Snapshot, TaskError> {
        self.read_state(actor, Some(hash), now, false)
    }

    /// Read live counters and current access in one snapshot.
    pub fn preview_live_state(
        &self,
        actor: Uuid,
        hash: &str,
        now: i64,
    ) -> Result<LiveState, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        let current = session(&tx, hash, now)?
            .filter(|user| user.id == actor && user.role != "removed")
            .ok_or(TaskError::Unauthenticated)?;
        let (revision, version) = tx
            .query_row(
                "SELECT w.revision, u.version
                 FROM workspace w CROSS JOIN accounts u
                 WHERE w.singleton = 1 AND u.id = ?1",
                [actor.to_string()],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
            .ok_or(TaskError::Unauthenticated)?;
        let chat_revision = collaboration::revision(&tx)?;
        tx.commit()?;
        Ok(LiveState {
            role: current.role,
            revision,
            version,
            chat_revision,
        })
    }

    /// Only the browser board response needs the other members’ profile images.
    pub fn preview_browser_state(
        &self,
        actor: Uuid,
        hash: &str,
        now: i64,
    ) -> Result<Snapshot, TaskError> {
        self.read_state(actor, Some(hash), now, true)
    }

    fn read_state(
        &self,
        actor: Uuid,
        hash: Option<&str>,
        now: i64,
        with_photos: bool,
    ) -> Result<Snapshot, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        let current = if let Some(hash) = hash {
            session(&tx, hash, now)?
        } else {
            identity::account_by_id(&tx, actor)?
        };
        let current = current
            .filter(|user| user.id == actor && user.role != "removed")
            .ok_or(TaskError::Unauthenticated)?;
        let (revision, version, prefs, cursor) = tx
            .query_row(
                "SELECT w.revision, u.version, u.prefs,
                (SELECT coalesce(max(seq), 0) FROM journal)
                FROM workspace w CROSS JOIN accounts u WHERE u.id = ?1",
                [actor.to_string()],
                |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, String>(2)?, r.get(3)?)),
            )
            .optional()?
            .ok_or(TaskError::Unauthenticated)?;
        let shared = records::read(&tx)?;
        let rooms = collaboration::summary(&tx, actor, shared.as_ref())?;
        Ok(Snapshot {
            room_unread: rooms.unread,
            task_unread: rooms.threads,
            chat_revision: collaboration::revision(&tx)?,
            revision,
            version,
            cursor,
            accounts: identity::accounts(&tx)?,
            photos: if with_photos {
                identity::profile_photos(&tx, current.slot)?
            } else {
                Default::default()
            },
            invites: identity::invitations(&tx, &current.role, now)?,
            team: identity::state_team(&tx)?,
            actor: current,
            shared,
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

    pub fn preview_local_save(
        &self,
        actor: Uuid,
        session_hash: &str,
        now: i64,
        input: Save,
        configured_agents: Vec<String>,
    ) -> Result<Receipt, TaskError> {
        self.apply_edit(
            actor,
            session_hash,
            now,
            Edit::LocalSave(input, configured_agents),
            |_| Ok(()),
        )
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

        let agent = match &input {
            Edit::Agent(create) => {
                let agent = team::agents::principal(&tx, session_hash, now)?;
                if team::agents::replayed(&tx, &agent, create, &fingerprint)? {
                    return Ok(Receipt {
                        revision: 0,
                        version: 0,
                    });
                }
                Some((agent, create.request))
            }
            _ => None,
        };
        let current = match &agent {
            Some((agent, _)) => Some(agent.owner.clone()),
            None => session(&tx, session_hash, now)?,
        }
        .filter(|current| current.id == actor)
        .ok_or(TaskError::Unauthenticated)?;
        let existing = tx.query_row(
            "SELECT fingerprint, revision, version, role FROM mutations WHERE actor = ?1 AND request = ?2",
            params![actor_id, request_id],
            |row| Ok((row.get::<_, Vec<u8>>(0)?, Receipt { revision: row.get(1)?, version: row.get(2)? }, row.get::<_,String>(3)?)),
        ).optional()?;
        if let Some((previous, receipt, role)) = existing {
            if !identity::may_replay(&current.role, &role, &input) {
                return Err(TaskError::Denied("Access changed."));
            }
            if previous.as_slice() != &fingerprint[..] {
                return Err(TaskError::MutationUsed);
            }
            identity::touch(&tx, session_hash, now)?;
            tx.commit()?;
            return Ok(receipt);
        }

        let (revision, version, name, prefs) = tx.query_row(
            "SELECT w.revision, u.version, u.name, u.prefs
             FROM workspace w CROSS JOIN accounts u WHERE u.id = ?1",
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
        if agent.is_none() && (base_revision != revision || base_version != version) {
            return Err(TaskError::Conflict);
        }
        let old_board = records::read(&tx)?;
        let connection_scope = if let Edit::ConnectionSave(_, scope) = &input {
            let board = old_board.as_ref().ok_or(TaskError::Conflict)?;
            connections::ensure_approved(&tx, &current, scope, mutation, board, now)?;
            Some(scope.clone())
        } else {
            None
        };
        let old_prefs = decode_json(&prefs)?;
        let old_avatar = old_prefs["avatar"].clone();
        let users = identity::accounts(&tx)?;
        let people = commands::people(&users);
        let scope = plans::Scope::read(&tx, &users)?;
        let planning = matches!(&input,Edit::Command(command) if matches!(command.body["action"].as_str(),Some("apply-plan"|"undo-plan")));
        let evidence = matches!(&input, Edit::Git(..));
        let local = matches!(&input, Edit::LocalSave(..)).then_some(session_hash);
        let routes = match &input {
            Edit::LocalSave(_, configured)
                if !configured.is_empty()
                    && current.role == "owner"
                    && identity::state_team(&tx)?.is_none() =>
            {
                providers::assignment_routes(&tx, configured, now)?
            }
            _ => Vec::new(),
        };
        let validated_by_command = !planning && matches!(&input, Edit::Command(_) | Edit::Agent(_));
        let (mut board, mut prefs, next_name) = match input {
            Edit::Coding(edit) => (
                edit.apply(&tx, &current, old_board.as_ref(), now)?,
                old_prefs,
                name.clone(),
            ),
            Edit::Git(edit, _) => (
                edit.apply(&tx, &current, old_board.as_ref(), now)?,
                old_prefs,
                name.clone(),
            ),
            Edit::Agent(create) => (
                board::apply(old_board.as_ref(), &create.body, &people, current.slot, now)?,
                old_prefs,
                name.clone(),
            ),
            Edit::Command(command) => {
                let action = command.body["action"].as_str();
                if !veritas_core::access::allowed(&current.role, "edit") {
                    return Err(identity::command_edit_denial(&current.role, action));
                }
                let board = if planning {
                    scope.change(&current, now, old_board.as_ref(), &command)?
                } else {
                    // Link writes on an existing board treat an unavailable
                    // endpoint as invalid input. Reads and an empty board use 404.
                    let link = matches!(action, Some("add" | "remove"));
                    if link && old_board.is_none() {
                        return Err(TaskError::Missing("Task unavailable."));
                    }
                    board::apply(
                        old_board.as_ref(),
                        &command.body,
                        &people,
                        current.slot,
                        now,
                    )
                    .map_err(|error| match error.status {
                        404 if link => TaskError::Board(400, error.message),
                        _ => error.into(),
                    })?
                };
                (board, old_prefs, name.clone())
            }
            Edit::Save(save) | Edit::LocalSave(save, _) | Edit::ConnectionSave(save, _) => {
                let (mut board, mut prefs) = split_board(&old_prefs, save.data.clone())?;
                board::preserve_omitted(old_board.as_ref(), &mut board, &current.role)?;
                // A viewer cannot modify shared goals. Reject that operation
                // before checking evidence that only a writer can submit.
                if current.role == "viewer"
                    && old_board.as_ref().and_then(|old| old.get("goalEvents"))
                        != board.get("goalEvents")
                {
                    identity::authorize_board(&current, old_board.as_ref(), &board)?;
                }
                collaboration::save_preferences(
                    &current, &old_prefs, &mut prefs, &board, &save.data,
                )?;
                (board, prefs, display_name(&save.name)?.to_owned())
            }
            Edit::Restore(restore) => {
                if !veritas_core::access::allowed(&current.role, "edit") {
                    return Err(TaskError::Denied("Editing access required."));
                }
                (
                    restore.apply(&tx, old_board.as_ref())?,
                    old_prefs,
                    name.clone(),
                )
            }
        };
        providers::evidence::protect(&tx, old_board.as_ref(), &board, local, now)?;
        if !evidence {
            git::protect(old_board.as_ref(), &board)?;
        }
        if let Some(previous) = &old_board {
            reviews::check(&tx, previous, &board, &users, &actor_id, now)?;
        }
        if !validated_by_command {
            let executor = connection_scope
                .as_ref()
                .and_then(|scope| match &scope.change {
                    edits::ConnectionChange::Executor(name) => Some(board::ConnectionExecutor {
                        task: scope.task,
                        project: scope.project,
                        name,
                    }),
                    edits::ConnectionChange::InitialBrief => None,
                });
            let agents = match executor {
                Some(executor) => board::TaskAgentAuthority::Connection(executor),
                None => board::TaskAgentAuthority::Local(&routes),
            };
            board::validate_with_agents(
                old_board.as_ref(),
                &mut board,
                &people,
                current.slot,
                now,
                agents,
            )?;
        }
        let initial_brief = connection_scope
            .as_ref()
            .filter(|scope| matches!(scope.change, edits::ConnectionChange::InitialBrief))
            .map(|scope| scope.task);
        scope.validate(&current, now, old_board.as_ref(), &mut board, initial_brief)?;
        board::prune_pins(&mut prefs, &board);
        identity::authorize_board(&current, old_board.as_ref(), &board)?;
        // An agent's work doesn't touch its owner's preferences or open edits.
        let next_version = if agent.is_some() {
            version
        } else {
            increment(version)?
        };
        let mut next_revision = revision;
        let profile_changed = name != next_name || old_avatar != prefs["avatar"];
        if old_board.as_ref() != Some(&board) || profile_changed {
            workspace_audit::record(
                &tx,
                &actor_id,
                old_board.as_ref(),
                &board,
                profile_changed,
                now,
            )?;
            next_revision = increment(revision)?;
            tx.execute("UPDATE workspace SET revision = ?1", [next_revision])?;
            records::commit(&tx, next_revision, &board)?;
            if old_board.as_ref() != Some(&board) {
                jobs::board_saved(&tx, &board, now)?;
            }
            for change in changes(old_board.as_ref(), &board, &actor_id, next_revision, now)
                .map_err(|_| Error::StoreUnavailable)?
            {
                let task = change["task"].as_i64().ok_or(Error::StoreUnavailable)?;
                let created = change["created"].as_bool().ok_or(Error::StoreUnavailable)?;
                let delta = change["delta"].as_object().ok_or(Error::StoreUnavailable)?;
                tx.execute(
                    "INSERT INTO journal(task, revision, actor, at, created, delta, origin)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![
                        task,
                        next_revision,
                        actor_id,
                        now,
                        created,
                        serde_json::to_string(delta).map_err(|_| Error::StoreUnavailable)?,
                        if agent.is_some() { "agent" } else { "human" }
                    ],
                )?;
                if let Some((agent, request)) = agent.as_ref().filter(|_| created) {
                    let entry = tx.last_insert_rowid();
                    team::agents::record(
                        &tx,
                        &agent.id,
                        "task",
                        entry,
                        task,
                        *request,
                        &fingerprint,
                    )?;
                }
            }
        }
        tx.execute(
            "UPDATE accounts SET name = ?1, prefs = ?2, version = ?3 WHERE id = ?4",
            params![next_name, prefs.to_string(), next_version, actor_id],
        )?;
        if next_revision != revision && old_board.is_some() {
            let name = agent.as_ref().map(|(agent, _)| agent.name.as_str());
            collaboration::notify_board(&tx, &current, name, &board, old_board.as_ref(), now)?;
        }
        let receipt = Receipt {
            revision: next_revision,
            version: next_version,
        };
        tx.execute(
            "INSERT INTO mutations VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                actor_id,
                request_id,
                &fingerprint[..],
                receipt.revision,
                receipt.version,
                current.role
            ],
        )?;
        tx.execute(
            "INSERT INTO pending_mutations(actor, request) VALUES (?1,?2)",
            params![actor_id, request_id],
        )?;
        identity::touch(&tx, session_hash, now)?;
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
            db.query_row("SELECT max(seq) FROM pending_mutations", [], |r| r.get(0))?;
        if let Some(seq) = through {
            wake();
            db.execute("DELETE FROM pending_mutations WHERE seq<=?1", [seq])?;
        }
        Ok(())
    }

    pub fn preview_history(
        &self,
        actor: Uuid,
        task: i64,
        before: Option<i64>,
    ) -> Result<History, TaskError> {
        self.read_history(actor, None, 0, task, before)
    }

    pub fn preview_history_authorized(
        &self,
        actor: Uuid,
        hash: &str,
        now: i64,
        task: i64,
        before: Option<i64>,
    ) -> Result<History, TaskError> {
        self.read_history(actor, Some(hash), now, task, before)
    }

    fn read_history(
        &self,
        actor: Uuid,
        hash: Option<&str>,
        now: i64,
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
        if let Some(hash) = hash {
            session(&tx, hash, now)?
                .filter(|user| user.id == actor)
                .ok_or(TaskError::Unauthenticated)?;
        }
        let revision = tx.query_row(
            "SELECT w.revision FROM workspace w CROSS JOIN accounts u WHERE u.id = ?1 AND u.role<>'removed'",
            [actor.to_string()],
            |row| row.get(0),
        ).optional()?.ok_or(TaskError::Unauthenticated)?;
        let mut statement = tx.prepare(
            "SELECT seq, revision, actor, at, created, delta, origin,
             (SELECT g.name FROM agent_entries e JOIN agents g ON g.id=e.agent
              WHERE e.kind='task' AND e.entry=journal.seq) FROM journal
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
            let mut entry = json!({
                "seq": row.get::<_, i64>(0)?, "revision": row.get::<_, i64>(1)?, "task": task,
                "actor": row.get::<_, String>(2)?, "at": row.get::<_, i64>(3)?,
                "created": row.get::<_, bool>(4)?, "delta": decode_json(&row.get::<_, String>(5)?)?,
                "origin": row.get::<_,String>(6)?,
            });
            if let Some(agent) = row.get::<_, Option<String>>(7)? {
                entry["agent"] = json!(agent);
            }
            rows.push(entry);
        }
        Ok(History {
            revision,
            rows,
            more,
        })
    }

    /// Check the folder and file on every call. Reuse a connection only while it
    /// still points at the file that is there now.
    fn preview_connection(&self, flags: OpenFlags) -> Result<Pooled, TaskError> {
        validate_directory(&self.directory)?;
        reject_legacy(&self.directory)?;
        let path = self.directory.join(DATABASE);
        if !private_file_exists(&path)? {
            return Err(Error::StoreUnavailable.into());
        }
        let file = std::fs::symlink_metadata(&path).map_err(|_| Error::StoreUnavailable)?;
        let connection = self.pool.take((file.dev(), file.ino()), flags, || {
            let connection = connect(&path, flags)?;
            let application_id: i64 = connection
                .pragma_query_value(None, "application_id", |row| row.get(0))
                .map_err(sqlite_error)?;
            if application_id != APPLICATION_ID {
                return Err(Error::InvalidIdentity);
            }
            connection
                .pragma_update(None, "foreign_keys", "ON")
                .map_err(sqlite_error)?;
            Ok(connection)
        })?;
        // A newer release can upgrade the file while this one is running.
        let version: i64 = connection.pragma_query_value(None, "user_version", |row| row.get(0))?;
        supported(version)?;
        if version < VERSION {
            return Err(Error::UpgradeRequired.into());
        }
        Ok(connection)
    }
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
    let prefs = board::preferences(old_prefs, &data)?;
    let Value::Object(data) = data else {
        return Err(TaskError::InvalidInput("Check the task and board fields."));
    };
    // Evidence guards compare task lists. An invalid full save is a bad
    // request, even on the first write when there is no earlier board.
    if !data.get("tasks").is_some_and(Value::is_array) {
        return Err(TaskError::InvalidInput("Check the task and board fields."));
    }
    let mut board = serde_json::Map::new();
    for (key, mut value) in data {
        match key.as_str() {
            "projects" | "types" | "templates" | "messages" | "tasks" | "demoIds" | "order"
            | "projectInfo" | "archived" | "swatches" | "actions" | "removedActions"
            | "resources" | "resourceArchive" | "templateArchive" | "sops" | "helperProfiles"
            | "recurring" | "workflows" | "workNotes" | "gallery" | "deliveries" | "goalEvents" => {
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
            _ => {}
        }
    }
    Ok((Value::Object(board), prefs))
}

#[cfg(test)]
mod tests {
    mod recovery;
    mod scheduling;
    mod workspace_audit;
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

    pub(super) fn save(revision: i64, version: i64, title: &str) -> Save {
        Save {
            revision,
            version,
            mutation: Uuid::new_v4(),
            name: "Reference Owner".to_owned(),
            data: board(title),
        }
    }

    pub(super) fn setup() -> (tempfile::TempDir, Store, Uuid, Uuid) {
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
    fn local_save_routes_configured_agents_only_when_they_are_available() {
        let (_directory, store, workspace, actor) = setup();
        let hash = "opaque session hash";
        let mut input = save(1, 0, "Assign a helper");
        input.data["tasks"][0]["executor"] = json!("Veritas");
        let configured = vec!["Veritas".to_owned()];
        assert!(store.preview_save(actor, hash, 1, input.clone()).is_err());

        let access = providers::Access {
            workspace,
            actor,
            hash,
            now: 2,
        };
        let (receipt, _) = store
            .provider_start(
                &access,
                providers::Launch {
                    request: Uuid::new_v4(),
                    thread: Uuid::new_v4(),
                    attempt: Uuid::new_v4(),
                    task: None,
                    engine: "Veritas".to_owned(),
                    mode: "start".to_owned(),
                    signature: "1".repeat(64),
                    billing: providers::Billing::Actor,
                    monthly_limit: 2,
                    synthetic: true,
                    model_revision: None,
                },
            )
            .unwrap();
        assert_eq!(receipt.status, "running");
        assert!(
            store
                .preview_local_save(actor, hash, 3, input.clone(), configured.clone())
                .is_err()
        );
        assert!(store.preview_state(actor).unwrap().shared.is_none());
        store
            .provider_cancel_route(&access, "Veritas", || Some(()))
            .unwrap();

        let assigned = store
            .preview_local_save(actor, hash, 4, input.clone(), configured)
            .unwrap();
        assert_eq!(
            store.preview_state(actor).unwrap().shared.unwrap()["tasks"][0]["executor"],
            "Veritas"
        );
        assert_eq!(
            store
                .preview_local_save(actor, hash, 5, input, Vec::new())
                .unwrap(),
            assigned
        );
    }

    #[test]
    fn browser_photos_exclude_self_removed_invalid_and_private_fields() {
        let (_dir, store, _, owner) = setup();
        let db = store
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
            .unwrap();
        let jpeg = "data:image/jpeg;base64,/9j/YQ==";
        db.execute(
            "UPDATE accounts SET prefs=?1 WHERE slot=0",
            [json!({"avatar":jpeg}).to_string()],
        )
        .unwrap();
        for (slot, role, photo) in [
            (1, "member", jpeg),
            (2, "removed", jpeg),
            (3, "viewer", "other"),
            (4, "reviewer", jpeg),
        ] {
            db.execute("INSERT INTO accounts(slot,id,username,name,role,prefs) VALUES(?1,?2,?3,'Profile',?4,?5)",
                params![slot,Uuid::new_v4().to_string(),format!("member{slot}"),role,json!({"avatar":photo,"taskDraft":{"title":"Private"}}).to_string()]).unwrap();
        }
        let state = store
            .preview_browser_state(owner, "opaque session hash", 1)
            .unwrap();
        assert_eq!(Value::Object(state.photos), json!({"1":jpeg,"4":jpeg}));
        assert_eq!(state.prefs, json!({"avatar":jpeg}));
        assert!(
            store
                .preview_state_authorized(owner, "opaque session hash", 1)
                .unwrap()
                .photos
                .is_empty()
        );
        assert!(store.preview_browser_state(owner, "invalid", 1).is_err());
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
        input.data.as_object_mut().unwrap().remove("tasks");
        for invalid in [None, Some(json!("not a task array"))] {
            if let Some(value) = invalid {
                input.data["tasks"] = value;
            }
            assert_eq!(
                store.preview_save(actor, "opaque session hash", 1, input.clone()),
                Err(TaskError::InvalidInput("Check the task and board fields.")),
            );
        }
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
