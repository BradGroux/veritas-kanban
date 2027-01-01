//! Workspace-scoped connection policies, receipts and decisions.

mod demo;
mod events;
mod executor;
mod files;
mod guide;
mod inbound;
mod legacy;
mod local_worker;
mod model;
mod prd;
mod quorum;
pub mod reservation;
mod runs;
mod workflow;

use rusqlite::{
    Connection, OpenFlags, OptionalExtension, Transaction, TransactionBehavior, params,
};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Actor, MAX_NUMBER, TaskError, records, session};
use crate::Store;
pub(super) use executor::ensure_approved;
pub use files::ConnectionFiles;
pub(crate) use legacy::import;
pub(super) use local_worker::active_worker_slots;
pub use local_worker::{CHECKLIST_READER, approved_checklist_adapter};
pub use model::{Caller, Owner};
pub(crate) use runs::{workflow_input, workflow_watch};

pub(crate) struct WebhookWatch {
    pub grant: Uuid,
    pub project: i64,
    pub actor: Uuid,
    pub due: Option<i64>,
    pub generation: Option<i64>,
}
use model::{Grant, Policy, page_before, parse, safe_number};

const INVALID: TaskError = TaskError::InvalidInput("Could not process this request.");
const OWNER: TaskError = TaskError::Denied("Owner required.");
fn reconnect() -> TaskError {
    TaskError::Board(401, "Reconnect the caller.".into())
}
const PAUSED: TaskError = TaskError::Denied("Caller paused or revoked.");
const UNAVAILABLE: TaskError = TaskError::Missing("Receipt unavailable.");

const TABLES: &str = "
CREATE TABLE IF NOT EXISTS preview_connection_control(
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    paused INTEGER NOT NULL CHECK(paused IN(0,1))
) STRICT;
INSERT OR IGNORE INTO preview_connection_control VALUES(1,0);
CREATE TABLE IF NOT EXISTS preview_connection_grants(
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    workspace TEXT NOT NULL REFERENCES preview_workspace(id),
    policy TEXT NOT NULL CHECK(json_valid(policy)),
    state TEXT NOT NULL CHECK(state IN('active','paused','revoked')),
    generation INTEGER NOT NULL,
    used INTEGER NOT NULL DEFAULT 0,
    cents INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE IF NOT EXISTS preview_connection_jobs(
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    grant_id TEXT NOT NULL REFERENCES preview_connection_grants(id),
    request_key TEXT NOT NULL,
    fingerprint BLOB NOT NULL,
    edition TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN('pending approval','queued','running','uncertain','cancelled','succeeded','failed')),
    created INTEGER NOT NULL,
    deadline INTEGER,
    cents INTEGER NOT NULL DEFAULT 0,
    result TEXT,
    request TEXT NOT NULL CHECK(json_valid(request)),
    decision TEXT CHECK(decision IS NULL OR json_valid(decision)),
    worker_attempt TEXT,
    UNIQUE(grant_id,request_key)
) STRICT;
CREATE INDEX IF NOT EXISTS preview_connection_job_status ON preview_connection_jobs(grant_id,status,seq);
CREATE INDEX IF NOT EXISTS preview_connection_running_deadline ON preview_connection_jobs(deadline) WHERE status='running';
";

const ACTIVE_FOR_GRANT: &str = "SELECT count(*) FROM preview_connection_jobs
    WHERE grant_id=?1 AND status IN('running','uncertain')";
const EXPIRE_RUNNING: &str = "UPDATE preview_connection_jobs SET status='uncertain'
    WHERE status='running' AND deadline<=?1";

pub(super) fn initialize(tx: &Transaction<'_>) -> Result<(), TaskError> {
    tx.execute_batch(TABLES)?;
    Ok(())
}

pub(super) fn pause_restored(tx: &Transaction<'_>, now: i64) -> Result<(), TaskError> {
    tx.execute("UPDATE preview_connection_control SET paused=1", [])?;
    tx.execute(
        "UPDATE preview_connection_grants SET state='paused',generation=generation+1 WHERE state<>'revoked'",
        [],
    )?;
    tx.execute(
        "UPDATE preview_connection_jobs SET status='uncertain',deadline=min(coalesce(deadline,?1),?1) WHERE status='running'",
        [now],
    )?;
    Ok(())
}

fn conflict(message: &'static str) -> TaskError {
    TaskError::AccountChanged(message)
}

fn owner(tx: &Connection, identity: &Owner, now: i64) -> Result<Actor, TaskError> {
    let actor = session(tx, &identity.session, now)?
        .filter(|actor| actor.id == identity.id)
        .ok_or(TaskError::Unauthenticated)?;
    if actor.role != "owner" {
        return Err(OWNER);
    }
    Ok(actor)
}

fn paused(tx: &Connection) -> Result<bool, TaskError> {
    Ok(
        tx.query_row("SELECT paused FROM preview_connection_control", [], |row| {
            row.get(0)
        })?,
    )
}

fn active(tx: &Connection, grant: Option<Uuid>) -> Result<i64, TaskError> {
    // Use a direct grant constraint so admission can seek past settled jobs.
    if let Some(grant) = grant {
        return Ok(tx.query_row(ACTIVE_FOR_GRANT, [grant.to_string()], |row| row.get(0))?);
    }
    Ok(tx.query_row(
        "SELECT count(*) FROM preview_connection_jobs WHERE status IN('running','uncertain')",
        [],
        |row| row.get(0),
    )?)
}

fn expire(tx: &Connection, now: i64) -> Result<(), TaskError> {
    tx.execute(EXPIRE_RUNNING, [now])?;
    Ok(())
}

fn workspace(tx: &Connection) -> Result<String, TaskError> {
    Ok(tx.query_row("SELECT id FROM preview_workspace", [], |row| row.get(0))?)
}

fn revision(tx: &Connection) -> Result<i64, TaskError> {
    Ok(
        tx.query_row("SELECT revision FROM preview_workspace", [], |row| {
            row.get(0)
        })?,
    )
}

fn project(board: &Value, index: i64) -> Option<&str> {
    let index = usize::try_from(index).ok()?;
    board.get("projects")?.get(index)?.as_str().filter(|name| {
        !name.is_empty()
            && !board["archived"]
                .as_array()
                .is_some_and(|list| list.contains(&json!(index)))
    })
}

fn grant(tx: &Connection, id: Uuid) -> Result<Grant, TaskError> {
    let (policy, state, generation, used, cents) = tx
        .query_row(
            "SELECT policy,state,generation,used,cents FROM preview_connection_grants WHERE id=?1",
            [id.to_string()],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| conflict("Connection unavailable."))?;
    let policy = serde_json::from_str(&policy).map_err(|_| crate::Error::InvalidIdentity)?;
    Ok(Grant {
        id,
        policy,
        state,
        generation,
        used,
        cents,
    })
}

fn public_grant(tx: &Connection, id: Uuid) -> Result<Grant, TaskError> {
    let grant = grant(tx, id)?;
    if reservation::internal(&grant.policy) {
        return Err(conflict("Connection unavailable."));
    }
    Ok(grant)
}

fn create_grant(tx: &Connection, policy: &Policy) -> Result<Grant, TaskError> {
    let id = Uuid::new_v4();
    tx.execute(
        "INSERT INTO preview_connection_grants(id,workspace,policy,state,generation) VALUES(?1,?2,?3,'paused',1)",
        params![id.to_string(), workspace(tx)?, json!(policy).to_string()],
    )?;
    grant(tx, id)
}

fn grant_status(tx: &Connection, grant: &Grant) -> Result<Value, TaskError> {
    let mut value = json!(&grant.policy);
    value["grantId"] = json!(grant.id);
    value["generation"] = json!(grant.generation);
    value["state"] = json!(grant.state);
    value["used"] = json!(grant.used);
    value["cents"] = json!(grant.cents);
    value["pausedAll"] = json!(paused(tx)?);
    value["active"] = json!(active(tx, Some(grant.id))?);
    Ok(value)
}

fn id(input: &Value, field: &str) -> Result<Uuid, TaskError> {
    input[field]
        .as_str()
        .and_then(|v| Uuid::parse_str(v).ok())
        .ok_or(INVALID)
}

impl Store {
    pub fn preview_connection_owner(
        &self,
        identity: &Owner,
        input: Value,
        now: i64,
    ) -> Result<Value, TaskError> {
        self.preview_connection_owner_with_routes(identity, input, now, &[])
    }

    pub fn preview_connection_owner_with_routes(
        &self,
        identity: &Owner,
        input: Value,
        now: i64,
        routes: &[String],
    ) -> Result<Value, TaskError> {
        self.preview_connection_owner_with_worker_slot(identity, input, now, routes, true)
    }

    /// The transport can withhold new local dispatch while a previous child is
    /// stopping. Already admitted requests can still replay their receipts.
    pub fn preview_connection_owner_with_worker_slot(
        &self,
        identity: &Owner,
        input: Value,
        now: i64,
        routes: &[String],
        worker_slot: bool,
    ) -> Result<Value, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let actor = owner(&tx, identity, now)?;
        expire(&tx, now)?;
        let command = input["command"].as_str().ok_or(INVALID)?;
        let demos = routes.iter().any(|name| name == "demo.record");
        let mut result = match command {
            "capabilities" => {
                let board = records::read(&tx)?.unwrap_or(Value::Null);
                let mut caller = model::ACTIONS.to_vec();
                if demos {
                    caller.push("demo.record");
                }
                if workflow::eligible(&board) {
                    caller.push("workflow.start");
                }
                json!({"version":1,"caller":caller,"subscriber":["events.read"],"worker":[],"reviewer":[]})
            }
            "workers" | "addWorker" | "previewWorker" | "runWorker" => {
                local_worker::owner(&tx, identity, &input, now, routes, worker_slot)?
            }
            "pauseAll" | "resumeAll" => {
                let paused = command == "pauseAll";
                tx.execute("UPDATE preview_connection_control SET paused=?1", [paused])?;
                if paused {
                    runs::stop_workers(&tx, None)?;
                    reservation::interrupt(&tx, None)?;
                }
                json!({ "paused":paused, "active": active(&tx, None)? })
            }
            "list" => list(&tx, page_before(&input)?)?,
            "create" => {
                let mut policy: Policy = parse(input["policy"].clone())?;
                policy.validate(now)?;
                if policy.action == "demo.record" && !demos {
                    return Err(TaskError::InvalidInput(
                        "Enable local recording and review each demo request.",
                    ));
                }
                if policy.extra.get("executor").is_some_and(|value| {
                    value
                        .as_str()
                        .is_none_or(|executor| !routes.iter().any(|route| route == executor))
                }) {
                    return Err(TaskError::InvalidInput(
                        "Choose an available task agent for direct creation requests.",
                    ));
                }
                if policy.action == "events.read" {
                    policy
                        .extra
                        .insert("subscription".into(), events::start(&tx, &input)?);
                }
                let board = records::read(&tx)?.unwrap_or(Value::Null);
                if policy.action == "workflow.start" {
                    policy
                        .extra
                        .insert("workflow".into(), workflow::pin(&tx, &board, &input)?);
                }
                if project(&board, safe_number(&policy.project)?).is_none() {
                    return Err(TaskError::InvalidInput("Select an active project."));
                }
                let created = create_grant(&tx, &policy)?;
                grant_status(&tx, &created)?
            }
            "inspect" | "pause" | "resume" | "revoke" | "rotate" => {
                let grant_id = id(&input, "grantId")?;
                let existing = public_grant(&tx, grant_id)?;
                if command != "inspect" {
                    if matches!(command, "resume" | "rotate")
                        && existing.policy.action == "demo.record"
                        && !demos
                    {
                        return Err(conflict("The local demo runner is unavailable."));
                    }
                    if command == "rotate" && existing.policy.action == "work.run" {
                        return Err(conflict("Workers have no connection code."));
                    }
                    if matches!(command, "rotate" | "resume")
                        && existing.policy.action == "workflow.start"
                    {
                        let board = records::read(&tx)?.unwrap_or(Value::Null);
                        workflow::check(&board, &existing)?;
                    }
                    if existing.state == "revoked" {
                        return Err(conflict("Access was revoked."));
                    }
                    let state = match command {
                        "resume" => "active",
                        "revoke" => "revoked",
                        _ => "paused",
                    };
                    tx.execute(
                        "UPDATE preview_connection_grants SET state=?2,generation=generation+?3 WHERE id=?1",
                        params![grant_id.to_string(), state, command == "rotate"],
                    )?;
                    if command == "revoke" {
                        tx.execute(
                            "UPDATE preview_connection_jobs SET status='cancelled' WHERE grant_id=?1 AND status IN('pending approval','queued')",
                            [grant_id.to_string()],
                        )?;
                    }
                    if matches!(command, "pause" | "revoke" | "rotate") {
                        runs::stop_workers(&tx, Some(grant_id))?;
                    }
                }
                grant_status(&tx, &grant(&tx, grant_id)?)?
            }
            "workflowInput" => {
                let item = workflow_input(
                    &tx,
                    id(&input, "grantId")?,
                    id(&input, "job")?,
                    actor.id,
                    now,
                )?;
                if input["includeSource"] == true {
                    item
                } else {
                    item["fields"].clone()
                }
            }
            "resend" => events::resend(
                &tx,
                &public_grant(&tx, id(&input, "grantId")?)?,
                &input,
                now,
            )?,
            "requests" => runs::requests(&tx, id(&input, "grantId")?, page_before(&input)?)?,
            "approvals" => runs::approvals(&tx, &input, actor.id, now)?,
            "preview" | "accept" | "reject" | "return" | "cancel" | "reconcile" => {
                runs::owner_action(&tx, actor.id, command, &input, now, routes)?
            }
            _ => return Err(TaskError::InvalidInput("Choose a connection action.")),
        };
        if command == "list" && demos {
            result["demoRunner"] = json!(true);
        }
        tx.commit()?;
        let save = result
            .as_object_mut()
            .and_then(|result| result.remove("_workspaceSave"));
        if let Some(op) = result
            .as_object_mut()
            .and_then(|result| result.remove("_workspaceCommand"))
        {
            let grant = id(&input, "grantId")?;
            let job = id(&input, "job")?;
            let route = if op["action"] == "edit" {
                "tasks"
            } else {
                "workspace"
            };
            // The board mutation is bound to this exact receipt ID. We do
            // not repeat an uncertain write; reconciliation checks its proof.
            let write = self.board_request(identity.id, &identity.session, now, route, op);
            let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let outcome = runs::finish_task(&tx, grant, job, identity.id, write);
            tx.commit()?;
            return outcome;
        }
        if let Some(save) = save {
            let grant = id(&input, "grantId")?;
            let job = id(&input, "job")?;
            let save: super::Save = parse(save)?;
            let write = if let Some(scope) = result
                .as_object_mut()
                .and_then(|result| result.remove("_executorScope"))
            {
                self.apply_edit(
                    identity.id,
                    &identity.session,
                    now,
                    super::Edit::ConnectionSave(save, parse(scope)?),
                    |_| Ok(()),
                )
            } else {
                self.preview_save(identity.id, &identity.session, now, save)
            }
            .map(|receipt| json!(receipt));
            let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let outcome = runs::finish_task(&tx, grant, job, identity.id, write);
            tx.commit()?;
            return outcome;
        }
        Ok(result)
    }

    pub fn preview_connection_worker_active(
        &self,
        identity: &Owner,
        grant_id: Uuid,
        job_id: Uuid,
        generation: i64,
        now: i64,
    ) -> Result<bool, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        let authorized = session(&tx, &identity.session, now)?
            .is_some_and(|actor| actor.id == identity.id && actor.role == "owner");
        let grant = grant(&tx, grant_id)?;
        let job = runs::job(&tx, grant_id, job_id)?;
        Ok(authorized
            && grant.state == "active"
            && !paused(&tx)?
            && grant.generation == generation
            && grant.policy.expires > now
            && job.status() == "running"
            && job.receipt["deadline"]
                .as_i64()
                .is_some_and(|deadline| deadline > now)
            && job.request["owner"] == identity.id.to_string())
    }

    pub fn preview_connection_worker_finish(
        &self,
        owner: &Owner,
        grant: Uuid,
        job: Uuid,
        generation: i64,
        output: Option<String>,
        now: i64,
    ) -> Result<Value, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let result = local_worker::finish(&tx, owner, grant, job, generation, output, now)?;
        tx.commit()?;
        Ok(result)
    }

    pub fn preview_connection_worker(
        &self,
        caller: &Caller,
        job: Uuid,
        input: Value,
        now: i64,
    ) -> Result<Value, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if input["workspace"] != workspace(&tx)? || input["version"].as_f64() != Some(1.0) {
            return Err(TaskError::Denied("Worker access ended."));
        }
        let (value, error) = runs::worker_exchange(&tx, caller, job, &input, now)?;
        tx.commit()?;
        error.map_or(Ok(value), Err)
    }

    pub fn preview_connection_call(
        &self,
        identity: &Caller,
        input: Value,
        signing_key: &str,
        now: i64,
    ) -> Result<Value, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let actor = owner(&tx, &identity.owner, now).map_err(|error| match error {
            TaskError::Denied(_) | TaskError::Unauthenticated => reconnect(),
            other => other,
        })?;
        expire(&tx, now)?;
        let grant = public_grant(&tx, identity.grant)?;
        let command = input["command"].as_str().ok_or(INVALID)?;
        let testing = command == "testReceipt";
        let state_matches = if testing {
            grant.state == "paused" && identity.test_receipt.is_some()
        } else {
            grant.state == "active"
        };
        if grant.policy.expires <= now {
            return Err(reconnect());
        }
        if !state_matches || paused(&tx)? || grant.generation != identity.generation {
            return Err(PAUSED);
        }
        let board = records::read(&tx)?.unwrap_or(Value::Null);
        let project_id = safe_number(&grant.policy.project)?;
        if project(&board, project_id).is_none() {
            return Err(TaskError::Denied("Project unavailable."));
        }
        if grant.policy.action == "events.read" {
            let output = events::deliver(&tx, &board, &grant, &input, identity, signing_key, now)?;
            tx.commit()?;
            return Ok(output);
        }
        if matches!(command, "testReceipt" | "discover") {
            workflow::check(&board, &grant)?;
        }
        let result = match command {
            "testReceipt" => {
                if input.as_object().is_none_or(|input| input.len() != 3) {
                    return Err(TaskError::InvalidInput(
                        "A setup check takes no task details.",
                    ));
                }
                json!({ "version":1,"testReceipt":identity.test_receipt,"status":"paused" })
            }
            "discover" => {
                let mut result = json!({
                    "version":1, "grantId": grant.id, "expires": grant.policy.expires,
                    "project": grant.policy.project, "revision": revision(&tx)?,
                    "caller": [grant.policy.action], "fields": grant.policy.fields,
                    "approval": grant.policy.approval, "subscriber":[], "worker":[], "reviewer":[]
                });
                if let Some(source) = grant.policy.extra.get("source") {
                    result["source"] = source.clone();
                }
                if let Some(executor) = grant.policy.extra.get("executor") {
                    result["executor"] = executor.clone();
                }
                if let Some(pin) = grant.policy.extra.get("workflow") {
                    result["workflow"] = json!({"name":pin["name"],"version":pin["version"]});
                }
                result
            }
            _ => runs::caller_action(&tx, &grant, command, &input, &board, actor.id, now)?,
        };
        tx.commit()?;
        Ok(result)
    }
}

fn list(tx: &Transaction<'_>, before: i64) -> Result<Value, TaskError> {
    let mut query = tx.prepare(
        "SELECT seq,id FROM preview_connection_grants WHERE seq<?1
           AND json_extract(policy,'$.trustedReviewV1') IS NOT 1 ORDER BY seq DESC LIMIT 26",
    )?;
    let rows = query
        .query_map([before], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    // A procedure can change without modifying its grants. Use the same
    // snapshot as the list, loading the board only once for a workflow page.
    let mut board = None;
    let mut entries = Vec::new();
    for (_, id) in rows.iter().take(25) {
        let id = Uuid::parse_str(id).map_err(|_| crate::Error::InvalidIdentity)?;
        let grant = grant(tx, id)?;
        let mut entry = grant_status(tx, &grant)?;
        if grant.policy.action == "workflow.start" {
            let current = match &board {
                Some(value) => value,
                None => board.insert(records::read(tx)?.unwrap_or(Value::Null)),
            };
            if workflow::current(current, &grant).is_none() {
                entry["workflowBlocked"] = json!(true);
            }
        }
        entries.push(entry);
    }
    Ok(
        json!({ "entries": entries, "paused": paused(tx)?, "next": rows.get(25).map(|_| rows[24].0) }),
    )
}

#[cfg(test)]
mod tests;
