//! Private agent attempts. A waiting local turn holds its reviewed messages
//! only until promotion or cancellation. Portable backups exclude both tables.
mod controls;
pub(super) mod evidence;
mod models;
mod oversight;
mod pi_export;
mod pi_journal;
pub use pi_journal::{MAX_PI_EVENTS, PiEvent, PiPhase, PiStep, PiUpdate, PiUsage};
mod queue;
#[cfg(test)]
mod queue_tests;
#[cfg(test)]
mod queued_handoff_test;
pub use queue::{Dispatch, Pending};
mod rex;
#[cfg(test)]
mod tests;
use super::*;
pub use models::ApprovedModels;
pub(super) use models::selected as approved_snapshot;
pub(super) use models::valid_names as valid_managed_models;
pub use rex::{RexLaunchOutcome, RexOperation, RexReservation, RexView};

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS native_provider_attempts (
    request TEXT PRIMARY KEY, queue TEXT NOT NULL UNIQUE, attempt TEXT NOT NULL UNIQUE,
    workspace TEXT NOT NULL REFERENCES preview_workspace(id),
    actor TEXT NOT NULL, session TEXT NOT NULL, signature TEXT NOT NULL,
    thread TEXT NOT NULL, task INTEGER, engine TEXT NOT NULL, mode TEXT NOT NULL,
    created INTEGER NOT NULL, deadline INTEGER NOT NULL, revision INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('queued','running','completed','cancelled','interrupted','failed','timeout','unavailable')),
    reply TEXT, synthetic INTEGER NOT NULL DEFAULT 1 CHECK(synthetic IN (0,1)), notice TEXT, executor_attempt TEXT, executor_session TEXT
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS native_provider_active_thread ON native_provider_attempts(workspace,actor,thread) WHERE status IN ('queued','running');
CREATE UNIQUE INDEX IF NOT EXISTS native_provider_active_task ON native_provider_attempts(workspace,task) WHERE status IN ('queued','running') AND task IS NOT NULL;
CREATE TABLE IF NOT EXISTS native_provider_usage (
    workspace TEXT NOT NULL REFERENCES preview_workspace(id), actor TEXT NOT NULL,
    month TEXT NOT NULL, billing TEXT NOT NULL CHECK(billing IN ('actor','workspace')),
    used INTEGER NOT NULL CHECK(used > 0 AND used <= 9007199254740991),
    PRIMARY KEY(workspace,actor,month,billing)
) STRICT;
CREATE TABLE IF NOT EXISTS native_provider_monitors (
    attempt TEXT PRIMARY KEY, terminal_session TEXT NOT NULL, window TEXT NOT NULL, block TEXT NOT NULL
) STRICT;
";

pub(super) fn initialize(tx: &rusqlite::Transaction<'_>) -> Result<(), TaskError> {
    tx.execute_batch(SCHEMA)?;
    controls::initialize(tx)?;
    tx.execute_batch(models::SCHEMA)?;
    tx.execute_batch(rex::SCHEMA)?;
    if !tx.prepare("SELECT 1 FROM pragma_table_info('native_provider_attempts') WHERE name='executor_attempt'")?.exists([])?{
        tx.execute_batch("ALTER TABLE native_provider_attempts ADD COLUMN executor_attempt TEXT;ALTER TABLE native_provider_attempts ADD COLUMN executor_session TEXT;")?;
    }
    if !tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('native_provider_attempts') WHERE name='synthetic')",
        [],
        |row| row.get::<_, bool>(0),
    )? {
        tx.execute_batch(
            "ALTER TABLE native_provider_attempts ADD COLUMN synthetic INTEGER NOT NULL DEFAULT 1 CHECK(synthetic IN (0,1));
             ALTER TABLE native_provider_attempts ADD COLUMN notice TEXT;",
        )?;
    }
    queue::initialize(tx)?;
    if !tx
        .prepare(
            "SELECT 1 FROM pragma_table_info('native_provider_attempts') WHERE name='endpoint_id'",
        )?
        .exists([])?
    {
        tx.execute_batch("ALTER TABLE native_provider_attempts ADD COLUMN endpoint_id TEXT;")?;
    }
    tx.execute_batch(oversight::SCHEMA)?;
    tx.execute_batch(pi_journal::SCHEMA)?;
    Ok(())
}

/// Restored data cannot authorize dispatch with a prior installation's profile.
pub(super) fn pause_restored(db: &Connection) -> Result<(), TaskError> {
    db.execute(
        "INSERT INTO native_provider_controls(workspace,revision,paused,hard,monthly_limit,profiles)
         SELECT id,1,1,0,0,'{}' FROM preview_workspace WHERE singleton=1
         ON CONFLICT(workspace) DO UPDATE SET paused=1,revision=revision+1",
        [],
    )?;
    Ok(())
}

const AGENT_ACCESS: &str = "Agent access is unavailable for this account.";
const REQUEST_UNAVAILABLE: &str = "Request unavailable. Check your session before sending again.";
const TASK_UNAVAILABLE: &str = "Task chat unavailable.";
const TASK_BUSY: &str = "Another agent session already holds this task.";
const THREAD_BUSY: &str = "A reply is already pending for this chat.";
const SIGNATURE_CONFLICT: &str = "Request ID already used for another message.";
const CANCEL_IDS: &str = "Both queue and attempt IDs are required.";
const LIMIT: &str = "Monthly run limit reached.";
const MAX_PENDING: u32 = 20;
const FULL: &str = "Agent queue full. Try later.";

pub(super) fn assignment_routes(
    tx: &Connection,
    configured: &[String],
    now: i64,
) -> Result<Vec<String>, TaskError> {
    if configured.is_empty() {
        return Ok(Vec::new());
    }
    let attempts = tx
        .prepare(
            "SELECT p.engine,p.status='queued' FROM native_provider_attempts p
             WHERE p.status IN ('queued','running') AND p.deadline>?1 AND EXISTS(
                 SELECT 1 FROM preview_sessions s JOIN preview_accounts a
                 ON a.id=s.actor AND a.credential=s.credential
                 WHERE s.id=p.session AND s.actor=p.actor AND s.expires>?1 AND s.idle>?1
                   AND (a.role='owner' OR (p.status='running' AND a.role IN ('admin','member')))
             )",
        )?
        .query_map([now], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, bool>(1)?))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    if attempts.iter().filter(|(_, queued)| *queued).count() >= MAX_PENDING as usize {
        return Ok(Vec::new());
    }
    Ok(configured
        .iter()
        .filter(|engine| !attempts.iter().any(|(busy, _)| busy == *engine))
        .cloned()
        .collect())
}

pub struct Access<'a> {
    pub workspace: Uuid,
    pub actor: Uuid,
    pub hash: &'a str,
    pub now: i64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Billing {
    Actor,
    Workspace,
}

impl Billing {
    fn name(self) -> &'static str {
        match self {
            Self::Actor => "actor",
            Self::Workspace => "workspace",
        }
    }
}

pub struct Launch {
    pub request: Uuid,
    pub thread: Uuid,
    pub attempt: Uuid,
    pub task: Option<i64>,
    pub engine: String,
    pub mode: String,
    pub signature: String,
    pub billing: Billing,
    pub monthly_limit: u32,
    pub synthetic: bool,
    pub model_revision: Option<i64>,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Lookup {
    pub request_id: Uuid,
    pub thread_id: Uuid,
    pub queue_id: Option<Uuid>,
    pub attempt_id: Option<Uuid>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Outcome {
    Completed,
    Cancelled,
    Interrupted,
    Failed,
    Timeout,
    Unavailable,
    Quota,
}

impl Outcome {
    fn name(self) -> &'static str {
        match self {
            Self::Completed => "completed",
            Self::Cancelled => "cancelled",
            Self::Interrupted => "interrupted",
            Self::Failed => "failed",
            Self::Timeout => "timeout",
            Self::Unavailable => "unavailable",
            Self::Quota => "failed",
        }
    }
}

#[derive(Debug, Eq, PartialEq)]
pub enum Error {
    Task(TaskError),
    Conflict(&'static str),
    Quota(&'static str),
}

impl From<TaskError> for Error {
    fn from(error: TaskError) -> Self {
        Self::Task(error)
    }
}

impl From<rusqlite::Error> for Error {
    fn from(error: rusqlite::Error) -> Self {
        TaskError::from(error).into()
    }
}

impl From<crate::Error> for Error {
    fn from(error: crate::Error) -> Self {
        TaskError::from(error).into()
    }
}

pub type Result<T, E = Error> = std::result::Result<T, E>;

#[derive(Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    pub queue_id: Uuid,
    pub attempt_id: Uuid,
    pub agent: String,
    pub thread_id: Uuid,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub task: Option<i64>,
    pub mode: String,
    pub status: &'static str,
    pub synthetic: bool,
    pub revision: i64,
    pub enqueued_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retry_after_ms: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limiting_scopes: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reply: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notice: Option<&'static str>,
}

impl Receipt {
    pub fn lookup(&self, request_id: Uuid) -> Lookup {
        Lookup {
            request_id,
            thread_id: self.thread_id,
            queue_id: Some(self.queue_id),
            attempt_id: Some(self.attempt_id),
        }
    }
}

struct Bound {
    actor: Actor,
    session: String,
}

fn access(db: &Connection, claim: &Access<'_>) -> Result<Bound> {
    let actor = session(db, claim.hash, claim.now)?
        .filter(|actor| actor.id == claim.actor)
        .ok_or(TaskError::Unauthenticated)?;
    let session: String = db.query_row(
        "SELECT id FROM preview_sessions WHERE digest=?1",
        [claim.hash],
        |row| row.get(0),
    )?;
    let workspace: String =
        db.query_row("SELECT id FROM preview_workspace", [], |row| row.get(0))?;
    let team: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM preview_team)", [], |row| {
        row.get(0)
    })?;
    if workspace != claim.workspace.to_string()
        || (!team && actor.role != "owner")
        || (team && !matches!(actor.role.as_str(), "owner" | "admin" | "member"))
    {
        return Err(TaskError::Denied(AGENT_ACCESS).into());
    }
    Ok(Bound { actor, session })
}

fn linked_task(db: &Connection, actor: Uuid, thread: Uuid) -> Result<Option<i64>> {
    let prefs: String = db.query_row(
        "SELECT prefs FROM preview_accounts WHERE id=?1",
        [actor.to_string()],
        |row| row.get(0),
    )?;
    let prefs = decode_json(&prefs)?;
    let id = thread.to_string();
    let chat = prefs["chats"]
        .as_array()
        .and_then(|chats| chats.iter().find(|chat| chat["id"] == id));
    if chat.is_some_and(|chat| chat["archived"] == true) {
        return Err(Error::Conflict(TASK_UNAVAILABLE));
    }
    Ok(chat.and_then(|chat| chat["task"].as_i64()))
}

fn check_task(db: &rusqlite::Transaction<'_>, actor: Uuid, thread: Uuid, task: i64) -> Result<()> {
    if linked_task(db, actor, thread)? != Some(task) {
        return Err(Error::Conflict(TASK_UNAVAILABLE));
    }
    let board = records::read(db)?.ok_or(Error::Conflict(TASK_UNAVAILABLE))?;
    let task = board["tasks"]
        .as_array()
        .and_then(|tasks| tasks.iter().find(|row| row["id"] == task))
        .ok_or(Error::Conflict(TASK_UNAVAILABLE))?;
    if task["bin"].as_str().is_some_and(|bin| !bin.is_empty())
        || task["block"]
            .as_str()
            .is_some_and(|text| !text.trim().is_empty())
        || task["s"] == 3
        || board["archived"]
            .as_array()
            .is_some_and(|archived| archived.contains(&task["p"]))
        || task["procedure"]["allowed"]
            .as_array()
            .is_some_and(|allowed| !allowed.is_empty())
    {
        return Err(Error::Conflict(
            "Resolve task or provider restrictions before sending.",
        ));
    }
    Ok(())
}

struct Row {
    queue: String,
    attempt: String,
    thread: String,
    engine: String,
    mode: String,
    created: String,
    status: String,
    revision: i64,
    reply: Option<String>,
    actor: String,
    session: String,
    signature: String,
    task: Option<i64>,
    synthetic: bool,
    notice: Option<String>,
}

impl Row {
    fn receipt(self) -> Result<Receipt> {
        let (status, notice) = match self.status.as_str() {
            "queued" => ("queued", None),
            "running" => ("running", None),
            "completed" => ("completed", None),
            "cancelled" => ("cancelled", None),
            "interrupted" => ("interrupted", None),
            "timeout" => ("failed", Some("Agent request timed out.")),
            "failed" if self.notice.as_deref() == Some("quota") => (
                "failed",
                Some("The provider reported a quota or rate limit."),
            ),
            "failed" | "unavailable" => (
                "failed",
                Some("Agent unavailable. Check the connection and try again."),
            ),
            _ => return Err(crate::Error::InvalidIdentity.into()),
        };
        Ok(Receipt {
            queue_id: read_uuid(self.queue)?,
            attempt_id: read_uuid(self.attempt)?,
            task: self.task.filter(|_| self.engine == "Pi"),
            agent: self.engine,
            thread_id: read_uuid(self.thread)?,
            mode: self.mode,
            status,
            synthetic: self.synthetic,
            revision: self.revision,
            enqueued_at: self.created,
            retry_after_ms: (status == "queued").then_some(1000),
            limiting_scopes: (status == "queued")
                .then(|| json!([{"scope":"global","scopeId":"global"}])),
            reply: self.reply.filter(|_| status == "completed"),
            notice,
        })
    }
}

fn lookup(db: &Connection, workspace: Uuid, key: Uuid) -> Result<Option<Row>> {
    Ok(db.query_row(
        "SELECT queue,attempt,thread,engine,mode,strftime('%Y-%m-%dT%H:%M:%fZ',created/1000.0,'unixepoch'),
         status,revision,reply,actor,session,signature,task,synthetic,notice
         FROM native_provider_attempts WHERE workspace=?1 AND request=?2",
        params![workspace.to_string(), key.to_string()],
        |r| Ok(Row {
            queue: r.get(0)?, attempt: r.get(1)?, thread: r.get(2)?, engine: r.get(3)?,
            mode: r.get(4)?, created: r.get(5)?, status: r.get(6)?, revision: r.get(7)?,
            reply: r.get(8)?, actor: r.get(9)?, session: r.get(10)?, signature: r.get(11)?,
            task: r.get(12)?, synthetic: r.get(13)?, notice: r.get(14)?,
        })
    ).optional()?)
}

fn matching(row: Row, user: &Bound, key: Lookup) -> Result<Row> {
    if row.session != user.session
        || row.actor != user.actor.id.to_string()
        || row.thread != key.thread_id.to_string()
        || key.queue_id.is_some_and(|id| row.queue != id.to_string())
        || key
            .attempt_id
            .is_some_and(|id| row.attempt != id.to_string())
    {
        return Err(TaskError::Missing(REQUEST_UNAVAILABLE).into());
    }
    Ok(row)
}

fn refresh(db: &Connection, now: i64) -> Result<()> {
    db.execute(
        "UPDATE native_provider_attempts SET status='cancelled',revision=revision+1
         WHERE status='queued' AND NOT EXISTS (
           SELECT 1 FROM preview_sessions s JOIN preview_accounts a ON a.id=s.actor AND a.credential=s.credential
           WHERE s.id=native_provider_attempts.session AND s.actor=native_provider_attempts.actor
           AND s.expires>?1 AND s.idle>?1 AND a.role='owner'
         )",[now])?;
    db.execute(
        "UPDATE native_provider_attempts SET status='interrupted',reply=NULL,revision=revision+1
         WHERE status='running' AND (deadline<=?1 OR NOT EXISTS (
           SELECT 1 FROM preview_sessions s JOIN preview_accounts a ON a.id=s.actor AND a.credential=s.credential
           WHERE s.id=native_provider_attempts.session AND s.actor=native_provider_attempts.actor
           AND s.expires>?1 AND s.idle>?1 AND a.role IN ('owner','admin','member')
         ))",
        [now],
    )?;
    Ok(())
}

impl Store {
    pub fn provider_monitor(
        &self,
        claim: &Access<'_>,
        task: i64,
        reference: &str,
        terminal_session: Uuid,
        expected_pane: Option<(Uuid, Uuid)>,
    ) -> Result<Monitor> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let user = access(&tx, claim)?;
        if user.actor.role != "owner"
            || tx.prepare("SELECT 1 FROM preview_team")?.exists([])?
            || !(1..=MAX_NUMBER).contains(&task)
            || terminal_session.is_nil()
        {
            return Err(TaskError::Denied("Local viewer unavailable.").into());
        }
        refresh(&tx, claim.now)?;
        let row = tx
            .query_row(
                "SELECT attempt,thread,session,status FROM native_provider_attempts
             WHERE workspace=?1 AND actor=?2 AND task=?3 ORDER BY rowid DESC LIMIT 1",
                params![claim.workspace.to_string(), claim.actor.to_string(), task],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                    ))
                },
            )
            .optional()?;
        let unavailable =
            || Error::Conflict("Viewer unavailable. Check the Rex session and current attempt.");
        let (attempt, thread, session, status) = row.ok_or_else(unavailable)?;
        if session != user.session
            || reference != format!("{:x}", Sha256::digest(attempt.as_bytes()))
        {
            return Err(unavailable());
        }
        check_task(&tx, claim.actor, read_uuid(thread)?, task)?;
        let saved = tx.query_row(
            "SELECT terminal_session,window,block FROM native_provider_monitors WHERE attempt=?1",
            [&attempt],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?)),
        ).optional()?;
        let (window, block) = match saved {
            Some((terminal, window, block)) => {
                let pane = (read_uuid(window)?, read_uuid(block)?);
                if terminal != terminal_session.to_string()
                    || expected_pane.is_some_and(|expected| expected != pane)
                {
                    return Err(unavailable());
                }
                pane
            }
            None => {
                if expected_pane.is_some() {
                    return Err(unavailable());
                }
                let pane = (Uuid::new_v4(), Uuid::new_v4());
                tx.execute(
                    "INSERT INTO native_provider_monitors VALUES (?1, ?2, ?3, ?4)",
                    params![
                        attempt,
                        terminal_session.to_string(),
                        pane.0.to_string(),
                        pane.1.to_string()
                    ],
                )?;
                pane
            }
        };
        let status = rex::monitor_status(&tx, &attempt, status)?;
        let monitor = Monitor {
            attempt: read_uuid(attempt)?,
            window,
            block,
            status,
        };
        tx.commit()?;
        Ok(monitor)
    }

    pub fn provider_interrupt_pending(
        &self,
        workspace: Uuid,
        _now: i64,
    ) -> std::result::Result<(), TaskError> {
        let db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        db.execute(
            "UPDATE native_provider_attempts SET status='interrupted',reply=NULL,revision=revision+1
             WHERE workspace=?1 AND status='running'",
            [workspace.to_string()],
        )?;
        Ok(())
    }

    pub fn provider_session(&self, claim: &Access<'_>) -> Result<Uuid> {
        let db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        Ok(read_uuid(access(&db, claim)?.session)?)
    }

    pub fn provider_thread_task(&self, claim: &Access<'_>, thread: Uuid) -> Result<Option<i64>> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        access(&tx, claim)?;
        let task = linked_task(&tx, claim.actor, thread)?;
        tx.commit()?;
        Ok(task)
    }

    pub fn provider_cancel_route<G>(
        &self,
        claim: &Access<'_>,
        engine: &str,
        disconnected: impl FnOnce() -> Option<G>,
    ) -> Result<()> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let user = access(&tx, claim)?;
        let Some(_connection) = disconnected() else {
            return Ok(());
        };
        tx.execute(
            "UPDATE native_provider_attempts SET status='cancelled',reply=NULL,revision=revision+1
             WHERE workspace=?1 AND actor=?2 AND session=?3 AND engine=?4 AND status='running'",
            params![
                claim.workspace.to_string(),
                claim.actor.to_string(),
                user.session,
                engine
            ],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Exact retry has priority over model configuration and quota changes.
    pub fn provider_replay(
        &self,
        claim: &Access<'_>,
        key: Lookup,
        signature: &str,
    ) -> Result<Option<Receipt>> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let user = access(&tx, claim)?;
        refresh(&tx, claim.now)?;
        let row = lookup(&tx, claim.workspace, key.request_id)?;
        let receipt = row
            .map(|row| {
                let row = matching(row, &user, key)?;
                if row.signature != signature {
                    return Err(Error::Conflict(SIGNATURE_CONFLICT));
                }
                row.receipt()
            })
            .transpose()?;
        tx.commit()?;
        Ok(receipt)
    }

    pub fn provider_start(&self, claim: &Access<'_>, launch: Launch) -> Result<(Receipt, bool)> {
        self.provider_start_guarded(claim, launch, || Some(()))
    }

    /// One durable reservation holds the task and consumes the allowance.
    /// The caller may dispatch only when the returned created flag is true.
    /// A private connection guard must be acquired after SQLite takes its write
    /// lock and remain held through commit. Exact replay needs no live connection.
    pub fn provider_start_guarded<G>(
        &self,
        claim: &Access<'_>,
        launch: Launch,
        connection: impl FnOnce() -> Option<G>,
    ) -> Result<(Receipt, bool)> {
        self.provider_start_reviewed(claim, launch, 0, None, connection)
    }

    /// Resolve only the local profile selected for this launch. Admission checks
    /// the same revision again under the write lock after the adapter review.
    pub fn provider_profile(&self, claim: &Access<'_>, engine: &str) -> Result<(u64, String)> {
        let db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let user = access(&db, claim)?;
        if user.actor.role != "owner" || db.prepare("SELECT 1 FROM preview_team")?.exists([])? {
            return Err(TaskError::Denied(AGENT_ACCESS).into());
        }
        let config = controls::settings(&db, claim.workspace)?;
        Ok((
            config["revision"]
                .as_u64()
                .ok_or(TaskError::InvalidInput("Invalid agent settings."))?,
            config["profiles"][engine]
                .as_str()
                .unwrap_or_default()
                .to_owned(),
        ))
    }

    pub fn provider_start_reviewed<G>(
        &self,
        claim: &Access<'_>,
        launch: Launch,
        revision: u64,
        pending: Option<Pending>,
        connection: impl FnOnce() -> Option<G>,
    ) -> Result<(Receipt, bool)> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let user = access(&tx, claim)?;
        refresh(&tx, claim.now)?;
        if let Some(row) = lookup(&tx, claim.workspace, launch.request)? {
            let key = Lookup {
                request_id: launch.request,
                thread_id: launch.thread,
                queue_id: None,
                attempt_id: None,
            };
            let row = matching(row, &user, key)?;
            if row.signature != launch.signature {
                return Err(Error::Conflict(SIGNATURE_CONFLICT));
            }
            let receipt = row.receipt()?;
            tx.commit()?;
            return Ok((receipt, false));
        }
        if launch.monthly_limit == 0
            || launch.request.is_nil()
            || launch.thread.is_nil()
            || launch.attempt.is_nil()
            || launch
                .task
                .is_some_and(|task| !(1..=MAX_NUMBER).contains(&task))
            || launch.signature.len() != 64
            || launch.engine.is_empty()
            || launch.engine.len() > 180
            || launch.mode.len() > 12
        {
            return Err(TaskError::InvalidInput("Invalid request.").into());
        }
        if launch.billing == Billing::Workspace
            && launch.model_revision != Some(models::selected(&tx, claim.workspace)?.revision)
        {
            return Err(Error::Conflict(
                "Provider settings changed. Review the message again.",
            ));
        }
        let mut hold = false;
        let waiting: u32 =
            tx.query_row("SELECT count(*) FROM native_provider_pending", [], |r| {
                r.get(0)
            })?;
        let local = !tx.prepare("SELECT 1 FROM preview_team")?.exists([])?;
        if local {
            let config = controls::settings(&tx, claim.workspace)?;
            if config["revision"] != revision {
                return Err(Error::Conflict(controls::CHANGED));
            }
            if config["paused"] == true {
                return Err(Error::Conflict(controls::PAUSED));
            }
            hold = config["approve"] == true;
            if hold && pending.as_ref().is_none_or(|p| p.legacy) {
                return Err(Error::Conflict("Use the approval-aware launch endpoint."));
            }
            if config["hard"] == true
                && let Some(limit) = config["limit"].as_u64()
                && limit > 0
                && controls::used(&tx, claim)? + u64::from(waiting) >= limit
            {
                return Err(Error::Quota(LIMIT));
            }
        }
        if linked_task(&tx, claim.actor, launch.thread)? != launch.task {
            return Err(Error::Conflict(TASK_UNAVAILABLE));
        }
        if let Some(task) = launch.task {
            check_task(&tx, claim.actor, launch.thread, task)?;
            let busy: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM native_jobs WHERE workspace=?1 AND task=?2 AND status IN ('leased','running','uncertain'))
                 OR EXISTS(SELECT 1 FROM native_provider_attempts WHERE workspace=?1 AND task=?2 AND status IN ('running','queued'))",
                params![claim.workspace.to_string(), task], |row| row.get(0),
            )?;
            if busy {
                return Err(Error::Conflict(TASK_BUSY));
            }
        }
        let busy: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM native_provider_attempts WHERE workspace=?1 AND actor=?2 AND thread=?3 AND status IN ('running','queued'))",
            params![claim.workspace.to_string(), claim.actor.to_string(), launch.thread.to_string()], |row| row.get(0),
        )?;
        if busy {
            return Err(Error::Conflict(THREAD_BUSY));
        }
        let active: u32 = tx.query_row(
            "SELECT count(*) FROM native_provider_attempts WHERE status='running'",
            [],
            |row| row.get(0),
        )?;
        let queue = if let Some(ref data) = pending {
            if !local
                || !matches!(launch.engine.as_str(), "My harness" | "Veritas")
                || launch.billing != Billing::Actor
                || launch.synthetic
                || data.payload.len() > 196608
                || data.endpoint.len() != 64
                || !data.endpoint.bytes().all(|b| b.is_ascii_hexdigit())
            {
                return Err(TaskError::InvalidInput("Invalid request.").into());
            }
            if waiting >= MAX_PENDING {
                return Err(Error::Quota(FULL));
            }
            if controls::used(&tx, claim)? + u64::from(waiting) >= u64::from(launch.monthly_limit) {
                return Err(Error::Quota(LIMIT));
            }
            hold || active != 0 || waiting != 0
        } else {
            if active >= 4 {
                return Err(Error::Quota(FULL));
            }
            false
        };
        if !queue {
            spend(&tx, claim, launch.billing, launch.monthly_limit)?;
        }
        tx.execute(
            "INSERT INTO native_provider_attempts
             (request,queue,attempt,workspace,actor,session,signature,thread,task,engine,mode,created,deadline,revision,status,synthetic,endpoint_id)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,CASE WHEN ?15='queued' THEN 0 ELSE 1 END,?15,?14,?16)",
            params![launch.request.to_string(), Uuid::new_v4().to_string(), launch.attempt.to_string(),
                claim.workspace.to_string(), claim.actor.to_string(), user.session,
                launch.signature, launch.thread.to_string(), launch.task, launch.engine, launch.mode,
                claim.now, if queue {i64::MAX}else{claim.now.saturating_add(31_000)}, launch.synthetic, if queue {"queued"}else{"running"},pending.as_ref().map(|data|&data.endpoint)],
        )?;
        if queue && let Some(data) = pending {
            tx.execute(
                "INSERT INTO native_provider_pending(request,payload,endpoint) VALUES(?1,?2,?3)",
                params![launch.request.to_string(), data.payload, data.endpoint],
            )?;
        }
        let receipt = lookup(&tx, claim.workspace, launch.request)?
            .ok_or(TaskError::Missing(REQUEST_UNAVAILABLE))?
            .receipt()?;
        let _connection = connection().ok_or(Error::Conflict(
            "Provider settings changed. Review the message again.",
        ))?;
        tx.commit()?;
        Ok((receipt, !queue))
    }

    pub fn provider_status(
        &self,
        claim: &Access<'_>,
        key: Lookup,
        cancel: bool,
    ) -> Result<Receipt> {
        self.provider_inspect(claim, key, cancel, false)
            .map(|(receipt, _)| receipt)
    }

    pub fn provider_inspect(
        &self,
        claim: &Access<'_>,
        key: Lookup,
        cancel: bool,
        include_activity: bool,
    ) -> Result<(Receipt, Option<Value>)> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let user = access(&tx, claim)?;
        refresh(&tx, claim.now)?;
        let row = lookup(&tx, claim.workspace, key.request_id)?
            .ok_or(TaskError::Missing(REQUEST_UNAVAILABLE))?;
        let row = matching(row, &user, key)?;
        if cancel && (key.queue_id.is_none() || key.attempt_id.is_none()) {
            return Err(Error::Conflict(CANCEL_IDS));
        }
        let stopped = match (row.status.as_str(), row.task, cancel) {
            ("running" | "queued", _, true) => true,
            ("running" | "queued", Some(task), false) => {
                match check_task(&tx, claim.actor, key.thread_id, task) {
                    Ok(()) => false,
                    Err(Error::Conflict(_)) => true,
                    Err(error) => return Err(error),
                }
            }
            _ => false,
        };
        let row = if stopped {
            finish(
                &tx,
                claim.workspace,
                key.request_id,
                &row.attempt,
                Outcome::Cancelled,
                None,
            )?;
            lookup(&tx, claim.workspace, key.request_id)?
                .ok_or(TaskError::Missing(REQUEST_UNAVAILABLE))?
        } else {
            row
        };
        let receipt = row.receipt()?;
        let activity = if include_activity && receipt.agent == "Pi" {
            pi_journal::read(&tx, claim, receipt.lookup(key.request_id))?
        } else {
            None
        };
        tx.commit()?;
        Ok((receipt, activity))
    }

    pub fn provider_finish(
        &self,
        claim: &Access<'_>,
        key: Lookup,
        outcome: Outcome,
        reply: Option<&str>,
    ) -> Result<()> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        refresh(&tx, claim.now)?;
        let user = match access(&tx, claim) {
            Ok(user) => user,
            Err(error) => {
                tx.commit()?;
                return Err(error);
            }
        };
        let row = lookup(&tx, claim.workspace, key.request_id)?
            .ok_or(TaskError::Missing(REQUEST_UNAVAILABLE))?;
        let row = matching(row, &user, key)?;
        if key.queue_id.is_none() || key.attempt_id.is_none() {
            return Err(Error::Conflict(CANCEL_IDS));
        }
        let outcome = if let Some(task) = row.task {
            match check_task(&tx, claim.actor, key.thread_id, task) {
                Ok(()) => outcome,
                Err(Error::Conflict(_)) => Outcome::Cancelled,
                Err(error) => return Err(error),
            }
        } else {
            outcome
        };
        finish(
            &tx,
            claim.workspace,
            key.request_id,
            &row.attempt,
            outcome,
            reply,
        )?;
        tx.commit()?;
        Ok(())
    }
}

pub struct Monitor {
    pub attempt: Uuid,
    pub window: Uuid,
    pub block: Uuid,
    pub status: String,
}

fn finish(
    db: &Connection,
    workspace: Uuid,
    key: Uuid,
    attempt: &str,
    outcome: Outcome,
    reply: Option<&str>,
) -> Result<()> {
    let reply = if outcome == Outcome::Completed {
        Some(
            reply
                .filter(|value| usable_reply(value))
                .ok_or(TaskError::InvalidInput(
                    "The model did not return a usable reply.",
                ))?,
        )
    } else {
        None
    };
    let notice = (outcome == Outcome::Quota).then_some("quota");
    db.execute(
        "UPDATE native_provider_attempts SET status=?1,reply=?2,revision=revision+1,notice=?3
         WHERE workspace=?4 AND request=?5 AND attempt=?6 AND (status='running' OR (status='queued' AND ?1='cancelled'))",
        params![
            outcome.name(),
            reply,
            notice,
            workspace.to_string(),
            key.to_string(),
            attempt
        ],
    )?;
    Ok(())
}

fn usable_reply(value: &str) -> bool {
    value.len() <= 50_000 && !value.trim().is_empty()
}

fn spend(db: &Connection, claim: &Access<'_>, billing: Billing, limit: u32) -> Result<()> {
    let month: String = db.query_row(
        "SELECT strftime('%Y-%m',?1/1000.0,'unixepoch')",
        [claim.now],
        |row| row.get(0),
    )?;
    let used: u32 = db.query_row(
        "SELECT coalesce(sum(used),0) FROM native_provider_usage WHERE workspace=?1 AND month=?2 AND billing=?3
         AND (billing='workspace' OR actor=?4)",
        params![claim.workspace.to_string(), month, billing.name(), claim.actor.to_string()],
        |row| row.get(0),
    )?;
    if used >= limit {
        return Err(Error::Quota(LIMIT));
    }
    db.execute(
        "INSERT INTO native_provider_usage (workspace,actor,month,billing,used) VALUES (?1,?2,?3,?4,1)
         ON CONFLICT(workspace,actor,month,billing) DO UPDATE SET used=used+1",
        params![claim.workspace.to_string(), claim.actor.to_string(), month, billing.name()],
    )?;
    Ok(())
}
