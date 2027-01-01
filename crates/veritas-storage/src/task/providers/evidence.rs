//! Validate shared status references while the board write lock is held.
//! Only the submitting local browser can cite its private session's receipts.
use super::*;
use rusqlite::Transaction;
use std::collections::HashMap;

const NOTICE: &str = "Check the project and the selected agent session before sharing its status.";
const RESERVED: &str = "Finish or cancel the agent session before moving or archiving this task.";

fn conflict(reason: &str) -> TaskError {
    TaskError::Board(409, reason.into())
}

fn verifies(
    tx: &Transaction<'_>,
    digest: Option<&str>,
    task: &Value,
    reference: &Value,
    status: &str,
) -> Result<bool, TaskError> {
    let Some(hash) = digest else { return Ok(false) };
    let Some(reference) = reference.as_str().filter(|v| v.len() == 64) else {
        return Ok(false);
    };
    if tx.prepare("SELECT 1 FROM preview_team")?.exists([])? {
        return Ok(false);
    }
    let mut statement = tx.prepare(
        "SELECT p.attempt FROM native_provider_attempts p
         JOIN preview_sessions s ON s.id=p.session AND s.actor=p.actor
         JOIN preview_accounts a ON a.id=p.actor AND a.credential=s.credential
         WHERE s.digest=?1 AND a.role='owner' AND p.task=?2 AND p.status=?3
         AND EXISTS(SELECT 1 FROM json_each(a.prefs,'$.chats') c
                    WHERE c.value->>'id'=p.thread AND c.value->>'task'=p.task
                    AND c.value->>'project'=?4 AND coalesce(c.value->>'archived',0)=0)",
    )?;
    let mut rows = statement.query(params![
        hash,
        task["id"].as_i64(),
        status,
        task["p"].as_i64()
    ])?;
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        if format!("{:x}", Sha256::digest(id.as_bytes())) == reference {
            return Ok(true);
        }
    }
    Ok(false)
}

fn tasks(data: &Value) -> HashMap<i64, &Value> {
    data["tasks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| Some((v["id"].as_i64()?, v)))
        .collect()
}

fn notices(task: &Value) -> Result<&[Value], TaskError> {
    match task.get("agentNotices") {
        None => Ok(&[]),
        Some(Value::Array(items)) => Ok(items),
        _ => Err(conflict(NOTICE)),
    }
}

pub(in crate::task) fn protect(
    tx: &Transaction<'_>,
    old: Option<&Value>,
    next: &Value,
    local: Option<&str>,
    now: i64,
) -> Result<(), TaskError> {
    let old = old.unwrap_or(&Value::Null);
    let prior = tasks(old);
    let current = tasks(next);
    let mut active = tx.prepare(
        "SELECT DISTINCT p.task FROM native_provider_attempts p
         JOIN preview_sessions s ON s.id=p.session AND s.actor=p.actor
         JOIN preview_accounts a ON a.id=p.actor AND a.credential=s.credential
         WHERE p.status IN ('queued','running') AND p.task IS NOT NULL AND p.deadline>?1
         AND s.expires>?1 AND s.idle>?1 AND a.role IN ('owner','admin','member')",
    )?;
    let ids = active.query_map([now], |r| r.get::<_, i64>(0))?;
    for id in ids {
        let id = id?;
        let valid = current.get(&id).is_some_and(|task| {
            board::visible_task(next, task)
                && task["bin"].as_str().is_none_or(str::is_empty)
                && prior
                    .get(&id)
                    .is_some_and(|before| before["p"] == task["p"])
        });
        if !valid {
            return Err(conflict(RESERVED));
        }
    }
    for (id, task) in &current {
        let previous = prior.get(id).copied().unwrap_or(&Value::Null);
        let before = notices(previous)?;
        let after = notices(task)?;
        if before == after {
            continue;
        }
        let notice = after.last().ok_or_else(|| conflict(NOTICE))?;
        let status = notice["status"].as_str().unwrap_or_default();
        if !board::visible_task(old, previous)
            || !board::visible_task(next, task)
            || task["bin"].as_str().is_some_and(|b| !b.is_empty())
            || task["p"] != previous["p"]
            || notice["project"] != task["p"]
            || after.len() != before.len() + 1
            || !after.starts_with(before)
            || !notice.as_object().is_some_and(|o| o.len() == 3)
            || !matches!(status, "completed" | "failed")
            || before.iter().any(|n| n["ref"] == notice["ref"])
            || !verifies(tx, local, task, &notice["ref"], status)?
        {
            return Err(conflict(NOTICE));
        }
    }
    let previous = old["goalEvents"].as_array().map_or(0, Vec::len);
    for event in next["goalEvents"]
        .as_array()
        .into_iter()
        .flatten()
        .skip(previous)
    {
        if event["run"].is_null() {
            continue;
        }
        let unavailable = TaskError::Denied("Agent attempt unavailable.");
        let task = event["task"]
            .as_i64()
            .and_then(|id| current.get(&id))
            .ok_or(unavailable.clone())?;
        if !board::visible_task(next, task)
            || !verifies(tx, local, task, &event["run"], "completed")?
        {
            return Err(unavailable);
        }
    }
    Ok(())
}
