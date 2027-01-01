//! The owner-approved connection path may route one new task, without launching it.

use super::*;
use crate::task::edits::{ConnectionChange, ConnectionScope};

const UNAVAILABLE: &str = "Agent unavailable. Check its workload and project settings.";

pub(super) fn available(
    tx: &Connection,
    board: &Value,
    project: i64,
    engine: &str,
    now: i64,
) -> Result<(), TaskError> {
    let profile = board["helperProfiles"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|profile| profile["project"] == project && profile["key"] == engine);
    if let Some(profile) = profile {
        let open = board["tasks"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|task| {
                task["p"] == project
                    && task["s"] != 3
                    && task["bin"].as_str().unwrap_or_default().is_empty()
                    && (task["executor"] == engine
                        || task["checks"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .any(|check| check[2] == engine && check[1] != true))
            })
            .count();
        if profile["suspended"] == true
            || profile["budgetHold"] == true
            || profile["maxOpen"]
                .as_u64()
                .is_some_and(|limit| limit > 0 && open as u64 >= limit)
        {
            return Err(conflict(UNAVAILABLE));
        }
    }
    let busy=tx.query_row("SELECT EXISTS(SELECT 1 FROM native_provider_attempts p
        WHERE p.engine=?1 AND p.deadline>?2 AND (
            p.status='running' OR (p.status='queued' AND EXISTS(
                SELECT 1 FROM preview_sessions s JOIN preview_accounts a ON a.id=s.actor AND a.credential=s.credential
                WHERE s.id=p.session AND s.actor=p.actor AND s.expires>?2 AND s.idle>?2
                  AND a.role IN ('owner','admin','member')
            ))
        ))",
        params![engine,now],|row|row.get::<_,bool>(0))?;
    if busy {
        return Err(conflict(UNAVAILABLE));
    }
    Ok(())
}

pub(in crate::task) fn ensure_approved(
    tx: &Transaction<'_>,
    actor: &Actor,
    scope: &ConnectionScope,
    job_id: Uuid,
    board: &Value,
    now: i64,
) -> Result<(), TaskError> {
    let grant = grant(tx, scope.grant)?;
    let job = runs::job(tx, scope.grant, job_id)?;
    if actor.role != "owner"
        || job.status() != "running"
        || job.request["approver"] != actor.id.to_string()
        || grant.state != "active"
        || paused(tx)?
        || grant.generation != scope.generation
        || grant.policy.project != scope.project.to_string()
        || grant.policy.expires <= now
    {
        return Err(TaskError::Denied("Access changed."));
    }
    match &scope.change {
        ConnectionChange::Executor(engine)
            if job.request["fields"]["executor"] == *engine
                && grant.policy.action == "task.create"
                && grant.policy.extra.get("executor").and_then(Value::as_str) == Some(engine) =>
        {
            available(tx, board, scope.project, engine, now)
        }
        ConnectionChange::InitialBrief if grant.policy.action == "prd.generate" => Ok(()),
        _ => Err(TaskError::Denied("Access changed.")),
    }
}
