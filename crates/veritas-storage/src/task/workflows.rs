//! Pinned runs share one SQLite write lock with the board, account roles and
//! connection receipts. Only the scheduler may act on unheld runs.
use super::*;
use rusqlite::Transaction;
type Result<T> = std::result::Result<T, TaskError>;
pub(super) fn initialize(tx: &Connection) -> Result<()> {
    tx.execute_batch("CREATE TABLE IF NOT EXISTS preview_workflow_runs(
      id TEXT PRIMARY KEY, record TEXT NOT NULL CHECK(json_valid(record) AND json_extract(record,'$.id') IS id),
      due INTEGER NOT NULL CHECK(due>=0), held INTEGER NOT NULL CHECK(held IN(0,1))) STRICT;
      CREATE INDEX IF NOT EXISTS preview_workflow_due ON preview_workflow_runs(due)
         WHERE held=0 AND json_extract(record,'$.status') IN ('scheduled','armed','wait','approval','dispatching');
      CREATE INDEX IF NOT EXISTS preview_workflow_history ON preview_workflow_runs(json_extract(record,'$.workflow'));
      CREATE UNIQUE INDEX IF NOT EXISTS preview_workflow_receipt ON preview_workflow_runs(
         json_extract(record,'$.workflow'),json_extract(record,'$.webhook.grantId'),json_extract(record,'$.webhook.job'));")?;
    Ok(())
}
pub(super) fn hold(tx: &Transaction<'_>) -> Result<()> {
    tx.execute("UPDATE preview_workflow_runs SET held=1", [])?;
    Ok(())
}

use veritas_core::{library, workflow};
const DAY: i64 = 86_400_000;
const HOUR: i64 = 3_600_000;
const INVALID: TaskError = TaskError::InvalidInput("Check the workflow request.");
const DENIED: TaskError = TaskError::Denied("Workflow run access required.");
const MISSING: TaskError = TaskError::Missing("Run unavailable.");
fn conflict(message: &str) -> TaskError {
    TaskError::Board(409, message.into())
}
fn domain(error: library::Error) -> TaskError {
    TaskError::Board(error.status(), error.to_string())
}
fn text(v: &Value) -> Result<&str> {
    v.as_str().ok_or(INVALID)
}
fn uuid(v: &Value) -> Result<Uuid> {
    let s = text(v)?;
    Uuid::parse_str(s)
        .ok()
        .filter(|id| id.to_string() == s)
        .ok_or(INVALID)
}
fn number(v: &Value) -> Result<i64> {
    v.as_i64()
        .filter(|n| (0..=MAX_NUMBER).contains(n))
        .ok_or(INVALID)
}
fn workspace(tx: &Connection) -> Result<String> {
    Ok(tx.query_row("SELECT id FROM preview_workspace", [], |r| r.get(0))?)
}
fn role(tx: &Connection, id: &Value) -> Result<String> {
    Ok(identity::account_by_id(tx, uuid(id)?)?
        .map(|a| a.role)
        .unwrap_or_default())
}
fn manage(role: &str) -> bool {
    matches!(role, "owner" | "admin")
}
fn can_run(role: &str) -> bool {
    manage(role) || role == "member"
}
fn definition(board: &Value, request: &Value) -> Option<Value> {
    library::workflow_edition(board, uuid(&request["workflow"]).ok()?, None).ok()
}
fn task<'a>(board: &'a Value, r: &Value) -> Option<&'a Value> {
    board["tasks"]
        .as_array()?
        .iter()
        .find(|t| t["id"] == r["task"])
}
fn has_source(board: &Value, r: &Value) -> bool {
    if let Some(project) = r.get("project")
        && (!project
            .as_u64()
            .and_then(|n| board["projects"].get(n as usize))
            .is_some_and(Value::is_string)
            || board["archived"]
                .as_array()
                .is_some_and(|ids| ids.contains(project)))
    {
        return false;
    }
    r.get("task").is_none()
        || task(board, r).is_some_and(|t| {
            workflow::workflow_input(board, "task", t, r["project"].as_i64().unwrap_or(-1))
                .is_some()
        })
}
fn observe(board: &Value, r: &Value) -> Result<(Option<Value>, Value)> {
    let task = task(board, r).ok_or(MISSING)?;
    let trigger = text(&r["definition"]["trigger"])?;
    let event = workflow::workflow_input(board, trigger, task, number(&r["project"])?);
    let fingerprint = if trigger == "agent" {
        task["agentNotices"]
            .as_array()
            .and_then(|items| items.last())
            .map(|n| n["ref"].clone())
            .unwrap_or(Value::Null)
    } else {
        json!(veritas_core::migration::personal::digest_json(&json!([
            event,
            task["desc"],
            task["checks"],
            task["date"],
            task["priority"],
            task["owner"],
            task["reviewer"]
        ])))
    };
    Ok((event, fingerprint))
}
fn used(tx: &Transaction<'_>, r: &Value, grant: Uuid, job: Uuid) -> Result<bool> {
    Ok(tx.prepare("SELECT 1 FROM preview_workflow_runs WHERE json_extract(record,'$.workflow')=? AND json_extract(record,'$.webhook.grantId')=? AND json_extract(record,'$.webhook.job')=?")?.exists(params![text(&r["workflow"])?,grant.to_string(),job.to_string()])?)
}
fn watch(tx: &Transaction<'_>, r: &Value, actor: Uuid, now: i64) -> Result<Value> {
    let grant = uuid(&r["watchGrant"])?;
    let generation = r["watchGeneration"].as_i64();
    let watch = connections::WebhookWatch {
        grant,
        actor,
        project: number(&r["project"])?,
        due: generation.and_then(|_| r["due"].as_i64()),
        generation,
    };
    connections::workflow_watch(tx, &watch, now, |job| used(tx, r, grant, job))
}
fn load(tx: &Transaction<'_>, key: &str) -> Result<Option<(Value, bool)>> {
    tx.query_row(
        "SELECT record,held FROM preview_workflow_runs WHERE id=?",
        [key],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, bool>(1)?)),
    )
    .optional()?
    .map(|(raw, held)| Ok((decode_json(&raw)?, held)))
    .transpose()
}
fn save(tx: &Transaction<'_>, r: &mut Value, change: bool) -> Result<()> {
    if change {
        r["revision"] = json!(increment(number(&r["revision"])?)?);
    }
    let due = match text(&r["status"])? {
        "armed" | "dispatching" => number(&r["checkAfter"])?,
        "approval" => number(&r["run"]["started"])? + HOUR,
        "wait" => number(&r["run"]["due"])?.min(number(&r["run"]["started"])? + HOUR),
        _ => number(&r["due"])?,
    };
    if tx.execute(
        "UPDATE preview_workflow_runs SET record=?,due=? WHERE id=? AND held=0",
        params![r.to_string(), due, text(&r["id"])?],
    )? != 1
    {
        return Err(MISSING);
    }
    Ok(())
}
fn log(r: &mut Value, now: i64, action: &str) -> Result<()> {
    r["events"]
        .as_array_mut()
        .ok_or(INVALID)?
        .push(json!({"at":now,"action":action}));
    Ok(())
}
fn stop(r: &mut Value, now: i64, status: &str, reason: &str) -> Result<()> {
    r["status"] = json!(status);
    log(r, now, reason)
}
fn advance(r: &mut Value, action: &str, now: i64, reply: Option<&str>) -> Result<()> {
    if action != "start" {
        r["run"] = workflow::act_on_exercise(&r["run"], &r["run"]["access"], action, now, reply)
            .map_err(domain)?;
    }
    while r["run"]["status"] == "agent" && r["liveAgent"] != true {
        r["run"] = workflow::act_on_exercise(&r["run"], &r["run"]["access"], "run", now, None)
            .map_err(domain)?;
    }
    r["status"] = r["run"]["status"].clone();
    Ok(())
}
mod commands;

mod tick;
pub use tick::Dispatch;
