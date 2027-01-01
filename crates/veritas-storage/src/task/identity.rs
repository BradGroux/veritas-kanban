mod admin;
mod audit_page;
mod policy;
#[cfg(test)]
mod tests;
mod watermark;

pub(super) use admin::invitations;
pub use admin::{Admin, BrowserSession, Invitation};
pub use audit_page::{AuditCursor, AuditPage, AuditQuery};
pub(super) use policy::{authorize_board, command_edit_denial};
pub use watermark::{AccountFence, AuditOutcome, AuthorityWatermark};
pub(super) use watermark::{apply_fences, authority};

use rusqlite::{
    Connection, OpenFlags, OptionalExtension, Transaction, TransactionBehavior, params,
};
use serde::Serialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::{DEFAULT_PREFS, Edit, TaskError, display_name, increment, read_uuid, records};
use crate::Store;

pub(super) const DAY: i64 = 86_400_000;
const HARD_LIFETIME: i64 = 14 * DAY;
const ACCOUNT_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS preview_accounts (
    slot INTEGER PRIMARY KEY CHECK(slot >= 0),
    id TEXT NOT NULL UNIQUE,
    username TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    role TEXT NOT NULL CHECK(
        (slot = 0 AND role = 'owner') OR
        (slot > 0 AND role IN ('admin','member','reviewer','viewer','removed'))
    ),
    password_hash TEXT,
    recovery_hash TEXT,
    credential INTEGER NOT NULL DEFAULT 1 CHECK(credential > 0),
    prefs TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 0 CHECK(version >= 0)
) STRICT;
CREATE TABLE IF NOT EXISTS preview_sessions (
    digest TEXT PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    actor TEXT NOT NULL REFERENCES preview_accounts(id),
    credential INTEGER NOT NULL,
    idle INTEGER NOT NULL,
    expires INTEGER NOT NULL,
    client TEXT NOT NULL DEFAULT 'Browser'
) STRICT;
CREATE INDEX IF NOT EXISTS preview_session_actor ON preview_sessions(actor, idle);
CREATE TABLE IF NOT EXISTS preview_invitations (
    id TEXT PRIMARY KEY,
    digest TEXT UNIQUE,
    label TEXT NOT NULL,
    expires INTEGER NOT NULL,
    username TEXT,
    recipient TEXT,
    role TEXT,
    accepted INTEGER
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS preview_pending_username
    ON preview_invitations(username) WHERE accepted IS NULL;
CREATE TABLE IF NOT EXISTS preview_identity_audit (
    seq INTEGER PRIMARY KEY,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT,
    at INTEGER NOT NULL
) STRICT;
CREATE TRIGGER IF NOT EXISTS preview_identity_audit_update BEFORE UPDATE ON preview_identity_audit
BEGIN SELECT RAISE(ABORT, 'immutable identity audit'); END;
CREATE TRIGGER IF NOT EXISTS preview_identity_audit_delete BEFORE DELETE ON preview_identity_audit
BEGIN SELECT RAISE(ABORT, 'immutable identity audit'); END;";

pub(super) const EDIT_SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS preview_journal (
    seq INTEGER PRIMARY KEY,
    task INTEGER NOT NULL,
    revision INTEGER NOT NULL,
    actor TEXT NOT NULL REFERENCES preview_accounts(id),
    at INTEGER NOT NULL,
    created INTEGER NOT NULL CHECK (created IN (0, 1)),
    delta TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS preview_journal_task ON preview_journal(task, seq);
CREATE TRIGGER IF NOT EXISTS journal_update BEFORE UPDATE ON preview_journal
BEGIN SELECT RAISE(ABORT, 'immutable journal'); END;
CREATE TRIGGER IF NOT EXISTS journal_delete BEFORE DELETE ON preview_journal
BEGIN SELECT RAISE(ABORT, 'immutable journal'); END;
CREATE TABLE IF NOT EXISTS preview_mutations (
    actor TEXT NOT NULL REFERENCES preview_accounts(id),
    request TEXT NOT NULL,
    fingerprint BLOB NOT NULL,
    revision INTEGER NOT NULL,
    version INTEGER NOT NULL,
    role TEXT NOT NULL,
    PRIMARY KEY (actor, request)
) STRICT;
CREATE TABLE IF NOT EXISTS preview_pending (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    actor TEXT NOT NULL,
    request TEXT NOT NULL,
    UNIQUE(actor,request),
    FOREIGN KEY(actor,request) REFERENCES preview_mutations(actor,request)
) STRICT;";

pub(super) fn initialize(tx: &Transaction<'_>) -> Result<(), TaskError> {
    let old: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='preview_owner')",
        [],
        |row| row.get(0),
    )?;
    if old {
        tx.execute_batch(
            "CREATE TEMP TABLE former_pending(seq INTEGER, actor TEXT, request TEXT);",
        )?;
        let pending: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='preview_pending')",
            [],
            |r| r.get(0),
        )?;
        if pending {
            tx.execute(
                "INSERT INTO former_pending SELECT seq,actor,request FROM preview_pending",
                [],
            )?;
        }
        // Previous sessions did not store idle expiry or a credential generation.
        // Require sign-in again so startup cannot renew an older session.
        tx.execute_batch(
            "CREATE TEMP TABLE former_owner AS SELECT * FROM preview_owner;
             CREATE TEMP TABLE former_journal AS SELECT * FROM preview_journal;
             CREATE TEMP TABLE former_mutations AS SELECT * FROM preview_mutations;
             DROP TABLE preview_sessions;
             DROP TABLE IF EXISTS preview_pending;
             DROP TABLE preview_journal;
             DROP TABLE preview_mutations;
             DROP TABLE preview_owner;",
        )?;
    }
    tx.execute_batch(ACCOUNT_SCHEMA)?;
    tx.execute_batch(EDIT_SCHEMA)?;
    watermark::initialize(tx)?;
    if old {
        tx.execute_batch(
            "INSERT INTO preview_accounts(slot,id,username,name,role,password_hash,prefs,version)
             SELECT 0,id,username,name,'owner',password_hash,prefs,version FROM former_owner;
             INSERT INTO preview_journal SELECT * FROM former_journal;
             INSERT INTO preview_mutations
             SELECT actor,request,fingerprint,revision,version,'owner' FROM former_mutations;
             INSERT INTO preview_pending SELECT seq,actor,request FROM former_pending;
             DROP TABLE former_pending;
             DROP TABLE former_owner;
             DROP TABLE former_journal;
             DROP TABLE former_mutations;",
        )?;
    }
    Ok(())
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Actor {
    pub id: Uuid,
    pub slot: i64,
    pub username: String,
    pub name: String,
    pub role: String,
}

pub struct Login {
    pub actor: Actor,
    pub password_hash: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Team {
    pub host: String,
    pub name: String,
}

pub struct Join {
    pub username: String,
    pub name: String,
    pub password_hash: String,
    pub recovery_hash: String,
    pub invitation_hash: String,
    pub existing_password_hash: Option<String>,
    pub session_hash: Option<String>,
    pub now: i64,
    pub hard_expires: i64,
}

pub struct Joined {
    pub actor: Actor,
    pub accepted: bool,
    pub recovery_created: bool,
}

struct Account {
    actor: Actor,
    password: Option<String>,
    recovery: Option<String>,
}

fn actor_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Actor> {
    let raw: String = row.get(0)?;
    let id = Uuid::parse_str(&raw).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(error))
    })?;
    Ok(Actor {
        id,
        slot: row.get(1)?,
        username: row.get(2)?,
        name: row.get(3)?,
        role: row.get(4)?,
    })
}

pub(super) fn account_by_id(db: &Connection, id: Uuid) -> Result<Option<Actor>, TaskError> {
    Ok(db
        .query_row(
            "SELECT id,slot,username,name,role FROM preview_accounts WHERE id=?1",
            [id.to_string()],
            actor_row,
        )
        .optional()?)
}

fn account(db: &Connection, username: &str) -> Result<Option<Account>, TaskError> {
    Ok(db
        .query_row(
            "SELECT id,slot,username,name,role,password_hash,recovery_hash
         FROM preview_accounts WHERE username=?1",
            [username],
            |row| {
                Ok(Account {
                    actor: actor_row(row)?,
                    password: row.get(5)?,
                    recovery: row.get(6)?,
                })
            },
        )
        .optional()?)
}

pub(super) fn profile_photos(
    db: &Connection,
    slot: i64,
) -> Result<serde_json::Map<String, Value>, TaskError> {
    let mut query = db.prepare(
        "SELECT slot,json_extract(prefs,'$.avatar') FROM preview_accounts
         WHERE slot!=?1 AND role!='removed' AND json_type(prefs,'$.avatar')='text'",
    )?;
    let mut rows = query.query([slot])?;
    let mut photos = serde_json::Map::new();
    while let Some(row) = rows.next()? {
        let photo = Value::String(row.get(1)?);
        if veritas_core::board::valid_avatar(&photo) {
            photos.insert(row.get::<_, i64>(0)?.to_string(), photo);
        }
    }
    Ok(photos)
}

pub(super) fn accounts(db: &Connection) -> Result<Vec<Actor>, TaskError> {
    Ok(db
        .prepare("SELECT id,slot,username,name,role FROM preview_accounts ORDER BY slot")?
        .query_map([], actor_row)?
        .collect::<Result<_, _>>()?)
}

fn team(db: &Connection) -> Result<Option<Team>, TaskError> {
    Ok(db
        .query_row(
            "SELECT host,name FROM preview_team WHERE singleton=1",
            [],
            |row| {
                Ok(Team {
                    host: row.get(0)?,
                    name: row.get(1)?,
                })
            },
        )
        .optional()?)
}

pub(super) fn state_team(db: &Connection) -> Result<Option<Team>, TaskError> {
    team(db)
}

fn username(raw: &str) -> Result<String, TaskError> {
    let name = raw.trim().to_ascii_lowercase();
    if (2..=48).contains(&name.len())
        && name.as_bytes()[0].is_ascii_alphanumeric()
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
    {
        Ok(name)
    } else {
        Err(TaskError::InvalidInput(
            "Use 2–48 letters, numbers, periods, dashes or underscores.",
        ))
    }
}

pub(super) fn audit(
    tx: &Transaction<'_>,
    actor: &str,
    action: &str,
    target: Option<&str>,
    now: i64,
) -> Result<(), TaskError> {
    tx.execute(
        "INSERT INTO preview_identity_audit(actor,action,target,at) VALUES (?1,?2,?3,?4)",
        params![actor, action, target, now],
    )?;
    Ok(())
}

pub(super) fn bump(tx: &Transaction<'_>) -> Result<(), TaskError> {
    bump_after_revocations(tx, std::iter::empty(), false)
}

// Store withdrawn proof exceptions in the same board revision as the account
// change. Reopening a backup must replay the intervening authority changes.
fn bump_after_revocations<'a>(
    tx: &Transaction<'_>,
    changes: impl IntoIterator<Item = (&'a str, &'a str, i64)>,
    restoring: bool,
) -> Result<(), TaskError> {
    let revision: i64 = tx.query_row("SELECT revision FROM preview_workspace", [], |row| {
        row.get(0)
    })?;
    let board = records::read(tx)?;
    let next = increment(revision)?;
    tx.execute("UPDATE preview_workspace SET revision=?1", [next])?;
    if let Some(mut board) = board {
        if restoring {
            veritas_core::settings::pause(&mut board, None);
        }
        for (former_grantor, changed_by, at) in changes {
            // Retire the latest verdict by the actual decision maker, even if
            // the assigned reviewer subsequently changed. Preserve the evidence.
            let affected = tx
                .query_row(
                    "SELECT slot,role FROM preview_accounts WHERE id=?1",
                    [former_grantor],
                    |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
                )
                .optional()?;
            if let Some((slot, role)) = affected
                && (restoring || matches!(role.as_str(), "viewer" | "removed"))
            {
                for task in board["tasks"]
                    .as_array_mut()
                    .ok_or(crate::Error::InvalidIdentity)?
                {
                    let last = task["events"]
                        .as_array()
                        .and_then(|events| events.iter().rev().find(|e| e[3] == "decision"));
                    if task["decision"] == "Approved" && last.is_some_and(|e| e[0] == slot) {
                        let retired = "Earlier decision · review updated work";
                        task["decision"] = json!(retired);
                        // A watermark may name a moderator who did not exist
                        // in the older copy. Restore has a separate audit event.
                        if !restoring {
                            tx.execute("INSERT INTO preview_journal(task,revision,actor,at,created,delta) VALUES(?1,?2,?3,?4,0,?5)",
                                params![task["id"].as_i64(),next,changed_by,at,json!({"decision":["Approved",retired]}).to_string()])?;
                        }
                    }
                }
            }
            super::settings::pause_actor(tx, &mut board, former_grantor)?;
            veritas_core::planning::revoke_grants(&mut board, changed_by, former_grantor, at)?;
        }
        records::commit(tx, next, &board)?;
    }
    Ok(())
}

pub(super) fn session(db: &Connection, hash: &str, now: i64) -> Result<Option<Actor>, TaskError> {
    Ok(db
        .query_row(
            "SELECT a.id,a.slot,a.username,a.name,a.role FROM preview_sessions s
         JOIN preview_accounts a ON a.id=s.actor AND a.credential=s.credential
         WHERE s.digest=?1 AND s.idle>?2 AND s.expires>?2 AND a.role<>'removed'",
            params![hash, now],
            actor_row,
        )
        .optional()?)
}

pub(super) fn touch(db: &Connection, hash: &str, now: i64) -> Result<(), TaskError> {
    db.execute(
        "UPDATE preview_sessions SET idle=max(idle,?2) WHERE digest=?1",
        params![hash, now.saturating_add(DAY)],
    )?;
    Ok(())
}

fn issue(
    client: &str,
    db: &Connection,
    actor: Uuid,
    digest: &str,
    now: i64,
    expires: i64,
) -> Result<(), TaskError> {
    if expires <= now || digest.is_empty() {
        return Err(TaskError::Unauthenticated);
    }
    let expires = expires.min(now.saturating_add(HARD_LIFETIME));
    if db.execute(
        "INSERT INTO preview_sessions(digest,id,actor,credential,idle,expires,client)
         SELECT ?1,?2,id,credential,?3,?4,?6 FROM preview_accounts
         WHERE id=?5 AND role<>'removed' AND password_hash IS NOT NULL",
        params![
            digest,
            Uuid::new_v4().to_string(),
            now.saturating_add(DAY),
            expires,
            actor.to_string(),
            client
        ],
    )? != 1
    {
        return Err(TaskError::Unauthenticated);
    }
    Ok(())
}

fn new_account(
    tx: &Transaction<'_>,
    actor: &Actor,
    password: Option<&str>,
    recovery: Option<&str>,
) -> Result<(), TaskError> {
    watermark::check_username(tx, &actor.username)?;
    tx.execute(
        "INSERT INTO preview_accounts(slot,id,username,name,role,password_hash,recovery_hash,prefs)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
        params![
            actor.slot,
            actor.id.to_string(),
            actor.username,
            actor.name,
            actor.role,
            password,
            recovery,
            DEFAULT_PREFS
        ],
    )?;
    Ok(())
}

fn installed(db: &Connection) -> Result<bool, TaskError> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM preview_accounts WHERE slot=0 AND role='owner')",
        [],
        |row| row.get(0),
    )?)
}

fn replace_credentials(
    tx: &Transaction<'_>,
    actor: Uuid,
    password: Option<&str>,
    recovery: Option<&str>,
    preserve_recovery: bool,
) -> Result<(), TaskError> {
    let changed = tx.execute(
        "UPDATE preview_accounts SET password_hash=?2,
         recovery_hash=CASE WHEN ?4 THEN recovery_hash ELSE ?3 END,
         credential=credential+1 WHERE id=?1 AND role<>'removed'",
        params![actor.to_string(), password, recovery, preserve_recovery],
    )?;
    if changed != 1 {
        return Err(TaskError::Unauthenticated);
    }
    tx.execute(
        "DELETE FROM preview_sessions WHERE actor=?1",
        [actor.to_string()],
    )?;
    Ok(())
}

impl Store {
    /// Construct a request-local handle containing only recognizable labels.
    pub fn for_browser(&self, user_agent: &str) -> Self {
        let browser = [
            ("Edg", "Edge"),
            ("Firefox", "Firefox"),
            ("FxiOS", "Firefox"),
            ("Chrome", "Chrome"),
            ("CriOS", "Chrome"),
            ("Safari", "Safari"),
        ]
        .into_iter()
        .find_map(|(needle, label)| user_agent.contains(needle).then_some(label))
        .unwrap_or("Browser");
        let platform = [
            ("iPhone", "iOS"),
            ("iPad", "iOS"),
            ("Android", "Android"),
            ("Macintosh", "Mac"),
            ("Windows", "Windows"),
            ("Linux", "Linux"),
        ]
        .into_iter()
        .find_map(|(needle, label)| user_agent.contains(needle).then_some(label));
        Self {
            directory: self.directory.clone(),
            client_label: platform
                .map(|p| format!("{browser} on {p}"))
                .unwrap_or_else(|| browser.to_owned()),
        }
    }

    pub fn preview_team(&self) -> Result<Option<Team>, TaskError> {
        team(&self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?)
    }

    pub fn preview_setup_pending(&self) -> Result<bool, TaskError> {
        Ok(!installed(
            &self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?,
        )?)
    }

    /// Retain the original test/preview entry point. Production setup supplies a recovery digest.
    pub fn preview_setup(
        &self,
        raw_username: &str,
        name: &str,
        password_hash: &str,
        session_hash: &str,
        expires: i64,
    ) -> Result<Actor, TaskError> {
        self.setup_identity(
            raw_username,
            name,
            password_hash,
            None,
            session_hash,
            expires.saturating_sub(HARD_LIFETIME).max(0),
            expires,
        )
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "Owner registration commits the supplied credential, recovery and session together."
    )]
    pub fn preview_setup_with_recovery(
        &self,
        raw_username: &str,
        name: &str,
        password_hash: &str,
        recovery_hash: &str,
        session_hash: &str,
        now: i64,
        expires: i64,
    ) -> Result<Actor, TaskError> {
        self.setup_identity(
            raw_username,
            name,
            password_hash,
            Some(recovery_hash),
            session_hash,
            now,
            expires,
        )
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "Legacy and recovery-capable owner registration share the same transaction."
    )]
    fn setup_identity(
        &self,
        raw_username: &str,
        name: &str,
        password: &str,
        recovery: Option<&str>,
        hash: &str,
        now: i64,
        expires: i64,
    ) -> Result<Actor, TaskError> {
        let actor = Actor {
            id: Uuid::new_v4(),
            slot: 0,
            username: username(raw_username)?,
            name: display_name(name)?.to_owned(),
            role: "owner".into(),
        };
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if team(&tx)?.is_some() {
            return Err(TaskError::Denied(
                "Only the host operator can create team ownership.",
            ));
        }
        if installed(&tx)? {
            return Err(TaskError::AlreadySetup);
        }
        new_account(&tx, &actor, Some(password), recovery)?;
        issue(&self.client_label, &tx, actor.id, hash, now, expires)?;
        audit(
            &tx,
            &actor.id.to_string(),
            "setup",
            Some(&actor.id.to_string()),
            now,
        )?;
        bump(&tx)?;
        tx.commit()?;
        Ok(actor)
    }

    pub fn preview_enroll_team(
        &self,
        workspace: Uuid,
        host: &str,
        name: &str,
        raw_username: &str,
        recovery: &str,
        now: i64,
    ) -> Result<Actor, TaskError> {
        let username = username(raw_username)?;
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Exclusive)?;
        if installed(&tx)? {
            return Err(TaskError::AlreadySetup);
        }
        let empty: bool = tx.query_row(
            "SELECT revision=0 AND board IS NULL
             AND NOT EXISTS(SELECT 1 FROM preview_accounts)
             AND NOT EXISTS(SELECT 1 FROM preview_identity_audit)
             AND NOT EXISTS(SELECT 1 FROM preview_sessions)
             AND NOT EXISTS(SELECT 1 FROM preview_invitations)
             AND NOT EXISTS(SELECT 1 FROM preview_journal)
             AND NOT EXISTS(SELECT 1 FROM preview_mutations)
             FROM preview_workspace",
            [],
            |r| r.get(0),
        )?;
        if !empty {
            return Err(TaskError::Denied(
                "Only an empty workspace can be enrolled.",
            ));
        }
        let owner: Option<String> = tx
            .query_row(
                "SELECT owner FROM preview_team CROSS JOIN preview_workspace
             WHERE host=?1 AND name=?2 AND username=?3 AND preview_workspace.id=?4",
                params![host, name, username, workspace.to_string()],
                |row| row.get(0),
            )
            .optional()?;
        let owner = owner.ok_or(TaskError::Denied("Verify the enrollment plan."))?;
        let actor = Actor {
            id: read_uuid(owner)?,
            slot: 0,
            username,
            name: display_name(raw_username)?.to_owned(),
            role: "owner".into(),
        };
        new_account(&tx, &actor, None, Some(recovery))?;
        audit(&tx, "operator", "enroll", Some(&actor.id.to_string()), now)?;
        // Reserving the locked owner still leaves the shared board unopened.
        tx.commit()?;
        Ok(actor)
    }

    pub fn preview_login(&self, raw_username: &str) -> Result<Option<Login>, TaskError> {
        let db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        Ok(account(&db, &username(raw_username)?)?.and_then(|account| {
            (account.actor.role != "removed").then_some(())?;
            account.password.map(|password_hash| Login {
                actor: account.actor,
                password_hash,
            })
        }))
    }

    pub fn preview_sign_in_checked(
        &self,
        actor: Uuid,
        expected: &str,
        hash: &str,
        now: i64,
        expires: i64,
    ) -> Result<(), TaskError> {
        self.preview_sign_in_replacing(actor, expected, hash, None, now, expires)
    }

    pub fn preview_sign_in_replacing(
        &self,
        actor: Uuid,
        expected: &str,
        hash: &str,
        prior: Option<&str>,
        now: i64,
        expires: i64,
    ) -> Result<(), TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let matches:bool=tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM preview_accounts WHERE id=?1 AND password_hash=?2 AND role<>'removed')",
            params![actor.to_string(),expected],|row|row.get(0))?;
        if !matches {
            return Err(TaskError::Denied("Incorrect username or password."));
        }
        issue(&self.client_label, &tx, actor, hash, now, expires)?;
        if let Some(prior) = prior.filter(|value| *value != hash) {
            tx.execute("DELETE FROM preview_sessions WHERE digest=?1", [prior])?;
        }
        audit(
            &tx,
            &actor.to_string(),
            "login",
            Some(&actor.to_string()),
            now,
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn preview_session(&self, hash: &str, now: i64) -> Result<Option<Actor>, TaskError> {
        session(
            &self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?,
            hash,
            now,
        )
    }

    pub fn preview_touch_session(&self, hash: &str, now: i64) -> Result<Option<Actor>, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let actor = session(&tx, hash, now)?;
        if actor.is_some() {
            touch(&tx, hash, now)?;
        }
        tx.commit()?;
        Ok(actor)
    }

    #[cfg(test)]
    pub fn preview_sign_in(&self, actor: Uuid, hash: &str, expires: i64) -> Result<(), TaskError> {
        let db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        issue(&self.client_label, &db, actor, hash, 0, expires)
    }

    pub fn preview_auth_denied(&self, now: i64) -> Result<(), TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        audit(&tx, "anonymous", "denied", None, now)?;
        tx.commit()?;
        Ok(())
    }

    pub fn preview_logout_authorized(
        &self,
        actor: Uuid,
        hash: &str,
        now: i64,
    ) -> Result<Uuid, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        session(&tx, hash, now)?
            .filter(|current| current.id == actor)
            .ok_or(TaskError::Unauthenticated)?;
        let removed = read_uuid(tx.query_row(
            "DELETE FROM preview_sessions WHERE digest=?1 RETURNING id",
            [hash],
            |row| row.get(0),
        )?)?;
        audit(
            &tx,
            &actor.to_string(),
            "logout",
            Some(&actor.to_string()),
            now,
        )?;
        tx.commit()?;
        Ok(removed)
    }

    pub fn preview_logout(&self, hash: &str) -> Result<(), TaskError> {
        let db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        db.execute("DELETE FROM preview_sessions WHERE digest=?1", [hash])?;
        Ok(())
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "Credential validation, rotation and replacement session must share one transaction."
    )]
    pub fn preview_change_password(
        &self,
        actor: Uuid,
        old_hash: &str,
        expected_password: &str,
        password: &str,
        new_hash: &str,
        now: i64,
        expires: i64,
    ) -> Result<(), TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let current = session(&tx, old_hash, now)?
            .filter(|current| current.id == actor)
            .ok_or(TaskError::Unauthenticated)?;
        let account = account(&tx, &current.username)?.ok_or(TaskError::Unauthenticated)?;
        if account.password.as_deref() != Some(expected_password) {
            return Err(TaskError::Denied("Current password is incorrect."));
        }
        replace_credentials(&tx, actor, Some(password), None, true)?;
        issue(&self.client_label, &tx, actor, new_hash, now, expires)?;
        audit(
            &tx,
            &actor.to_string(),
            "password",
            Some(&actor.to_string()),
            now,
        )?;
        tx.commit()?;
        Ok(())
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "Consuming recovery must rotate both credentials and issue the replacement session atomically."
    )]
    pub fn preview_recover(
        &self,
        raw_username: &str,
        provided: &str,
        password: &str,
        recovery: &str,
        hash: &str,
        now: i64,
        expires: i64,
    ) -> Result<Actor, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let user = account(&tx, &username(raw_username)?)?
            .filter(|user| {
                user.actor.role != "removed" && user.recovery.as_deref() == Some(provided)
            })
            .ok_or(TaskError::Denied("Invalid username or recovery key."))?;
        let actor = user.actor;
        replace_credentials(&tx, actor.id, Some(password), Some(recovery), false)?;
        issue(&self.client_label, &tx, actor.id, hash, now, expires)?;
        audit(
            &tx,
            &actor.id.to_string(),
            "recover",
            Some(&actor.id.to_string()),
            now,
        )?;
        tx.commit()?;
        Ok(actor)
    }

    pub fn preview_reset_credentials(
        &self,
        raw_username: &str,
        recovery: &str,
        now: i64,
    ) -> Result<Actor, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let user = account(&tx, &username(raw_username)?)?
            .filter(|user| user.actor.role != "removed")
            .ok_or(TaskError::Missing("Account unavailable."))?;
        replace_credentials(&tx, user.actor.id, None, Some(recovery), false)?;
        audit(
            &tx,
            "operator",
            "reset",
            Some(&user.actor.id.to_string()),
            now,
        )?;
        tx.commit()?;
        Ok(user.actor)
    }

    pub fn preview_join(&self, input: Join) -> Result<Joined, TaskError> {
        let username = username(&input.username)?;
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let team = team(&tx)?.is_some();
        let invalid = TaskError::Denied("Invalid or expired invitation.");
        let invitation = tx
            .query_row(
                "SELECT id,username,recipient,role FROM preview_invitations
             WHERE digest=?1 AND accepted IS NULL AND expires>?2",
                params![input.invitation_hash, input.now],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, Option<String>>(2)?,
                        row.get::<_, Option<String>>(3)?,
                    ))
                },
            )
            .optional()?
            .ok_or(invalid.clone())?;
        if team && invitation.1.as_deref() != Some(username.as_str()) {
            return Err(invalid);
        }
        if !installed(&tx)? {
            return Err(TaskError::Denied("Owner unavailable."));
        }
        let (actor, created) = if let Some(account) = account(&tx, &username)? {
            if !team {
                return Err(TaskError::AccountChanged("Username already in use."));
            }
            if invitation.2.as_deref() != Some(account.actor.id.to_string().as_str())
                || invitation.3.as_deref() != Some(account.actor.role.as_str())
                || account.password.is_none()
                || account.password != input.existing_password_hash
            {
                return Err(invalid);
            }
            (account.actor, false)
        } else {
            let id = if team {
                read_uuid(invitation.2.ok_or(invalid.clone())?)?
            } else {
                Uuid::new_v4()
            };
            let slot = tx.query_row("SELECT max(slot)+1 FROM preview_accounts", [], |row| {
                row.get(0)
            })?;
            let actor = Actor {
                id,
                slot,
                username,
                name: display_name(&input.name)?.into(),
                role: invitation.3.unwrap_or_else(|| "member".into()),
            };
            new_account(
                &tx,
                &actor,
                Some(&input.password_hash),
                Some(&input.recovery_hash),
            )?;
            (actor, true)
        };
        if team {
            tx.execute(
                "UPDATE preview_invitations SET accepted=?2,digest=NULL WHERE id=?1",
                params![invitation.0, input.now],
            )?;
        } else {
            tx.execute(
                "DELETE FROM preview_invitations WHERE id=?1",
                [&invitation.0],
            )?;
            let hash = input
                .session_hash
                .as_deref()
                .ok_or(TaskError::Unauthenticated)?;
            issue(
                &self.client_label,
                &tx,
                actor.id,
                hash,
                input.now,
                input.hard_expires,
            )?;
        }
        audit(
            &tx,
            &actor.id.to_string(),
            "join",
            Some(&invitation.0),
            input.now,
        )?;
        bump(&tx)?;
        tx.commit()?;
        Ok(Joined {
            actor,
            accepted: team,
            recovery_created: created,
        })
    }
}

pub(super) fn may_replay(role: &str, recorded: &str, edit: &Edit) -> bool {
    role == recorded
        && (!matches!(edit, Edit::Restore(_)) || veritas_core::access::allowed(role, "edit"))
}
