//! Start an agent when new work reaches its inbox. This shares the worker
//! pause switch and the limit on jobs running at once.
use super::*;
use crate::task::{connections::active_worker_slots, jobs, records};

/// The same time an agent gets for coding work.
pub const MAX_RUN_MILLIS: i64 = 600_000;
/// Starting and reporting take a little longer than the run itself.
const GRACE: i64 = 30_000;
/// A silent launcher gives its place back after a minute.
const HEARTBEAT: i64 = 60_000;
/// Wait for a burst of events to end, but not forever.
const SETTLE: i64 = 20_000;
const LONGEST_WAIT: i64 = 120_000;
const KEEP_RUNS: i64 = 100;
const OFF: TaskError =
    TaskError::Denied("Ask the agent's owner to let new work start it, in Settings.");

fn allowed(db: &Connection, agent: &str) -> Result<Option<i64>, TaskError> {
    Ok(db
        .query_row(
            "SELECT daily FROM agent_wakes WHERE agent=?1",
            [agent],
            |r| r.get(0),
        )
        .optional()?)
}

fn paused(db: &Connection) -> Result<bool, TaskError> {
    Ok(db.query_row("SELECT paused FROM worker_control", [], |r| r.get(0))?)
}

/// Turn starting on or off. Only the agent's owner can turn it on, because the
/// agent runs on their computer with their accounts.
pub(super) fn approve(
    db: &rusqlite::Transaction<'_>,
    actor: Uuid,
    input: &Value,
    now: i64,
) -> Result<(), TaskError> {
    const CHOOSE: TaskError = TaskError::InvalidInput("Choose an agent and 0 to 24 starts a day.");
    let agent = input["agent"].as_str().ok_or(CHOOSE)?;
    let daily = input["daily"]
        .as_i64()
        .filter(|n| (0..=24).contains(n))
        .ok_or(CHOOSE)?;
    let owner: String = db
        .query_row(
            "SELECT owner FROM agents WHERE id=?1 AND removed IS NULL",
            [agent],
            |r| r.get(0),
        )
        .optional()?
        .ok_or(TaskError::Missing("Agent unavailable."))?;
    if daily == 0 {
        db.execute("DELETE FROM agent_wakes WHERE agent=?1", [agent])?;
    } else if owner == actor.to_string() {
        db.execute(
            "INSERT INTO agent_wakes(agent,daily,approved) VALUES(?1,?2,?3)
             ON CONFLICT(agent) DO UPDATE SET daily=excluded.daily,approved=excluded.approved",
            params![agent, daily, now],
        )?;
    } else {
        return Err(TaskError::Denied(
            "Only the agent's owner can let new work start it.",
        ));
    }
    Ok(())
}

/// What Settings shows: the daily limit and how the last start ended.
pub(super) fn status(db: &Connection, agent: &str, now: i64) -> Result<Value, TaskError> {
    let Some(daily) = allowed(db, agent)? else {
        return Ok(Value::Null);
    };
    let last = db
        .query_row(
            "SELECT started,CASE WHEN finished IS NULL AND deadline>?2 THEN 'running'
                    ELSE coalesce(outcome,'stopped') END
             FROM agent_runs WHERE agent=?1 ORDER BY seq DESC LIMIT 1",
            params![agent, now],
            |r| Ok(json!({"at":r.get::<_,i64>(0)?,"outcome":r.get::<_,String>(1)?})),
        )
        .optional()?;
    Ok(json!({"daily":daily,"last":last}))
}

/// The launcher asks whether to start the agent now.
pub(super) fn claim(
    db: &rusqlite::Transaction<'_>,
    agent: &str,
    project: i64,
    now: i64,
) -> Result<Value, TaskError> {
    let daily = allowed(db, agent)?.ok_or(OFF)?;
    let wait = |status: &str| Ok(json!({"status":status}));
    db.execute(
        "UPDATE agent_runs SET finished=deadline,outcome='stopped' WHERE finished IS NULL AND deadline<=?1",
        [now],
    )?;
    if paused(db)? {
        return wait("paused");
    }
    let workspace: String = db.query_row("SELECT id FROM workspace", [], |r| r.get(0))?;
    let (running, today, through): (bool, i64, i64) = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM agent_runs WHERE agent=?1 AND finished IS NULL),
                (SELECT count(*) FROM agent_runs WHERE agent=?1 AND started>?3),
                (SELECT coalesce(max(through),-1) FROM agent_runs WHERE agent=?1 AND project=?2)",
        params![agent, project, now - identity::DAY],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?;
    let items = attention::waiting(db, agent, project, records::read(db)?.as_ref())?;
    let fresh: Vec<_> = items
        .iter()
        .filter(|item| item["id"].as_i64() > Some(through))
        .collect();
    let (Some(first), Some(last)) = (fresh.first(), fresh.last()) else {
        return wait("idle");
    };
    let age = |item: &Value| now - item["at"].as_i64().unwrap_or(now);
    if age(last) < SETTLE && age(first) < LONGEST_WAIT {
        return wait("idle");
    }
    if today >= daily {
        return wait("daily_limit");
    }
    if running || active_worker_slots(db, &workspace, now)? >= jobs::MAX_PARALLEL {
        return wait("busy");
    }
    let run = Uuid::new_v4().to_string();
    db.execute(
        "INSERT INTO agent_runs(id,agent,project,through,started,deadline) VALUES(?1,?2,?3,?4,?5,?6)",
        params![run, agent, project, last["id"].as_i64(), now, now + HEARTBEAT],
    )?;
    db.execute(
        "DELETE FROM agent_runs WHERE agent=?1 AND seq NOT IN
         (SELECT seq FROM agent_runs WHERE agent=?1 ORDER BY seq DESC LIMIT ?2)",
        params![agent, KEEP_RUNS],
    )?;
    Ok(json!({"status":"start","run":run,"items":items.len(),"millis":MAX_RUN_MILLIS}))
}

/// Keep a run's place while its launcher is alive and it's still allowed.
pub(super) fn check(
    db: &rusqlite::Transaction<'_>,
    agent: &str,
    input: &Value,
    now: i64,
) -> Result<Value, TaskError> {
    let kept = allowed(db, agent)?.is_some()
        && !paused(db)?
        && db.execute(
            "UPDATE agent_runs SET deadline=min(?3,started+?4)
             WHERE agent=?1 AND id=?2 AND finished IS NULL AND deadline>?5 AND started+?4>?5",
            params![
                agent,
                input["run"].as_str(),
                now + HEARTBEAT,
                MAX_RUN_MILLIS + GRACE,
                now
            ],
        )? == 1;
    Ok(json!({"continue":kept}))
}

pub(super) fn finish(
    db: &rusqlite::Transaction<'_>,
    agent: &str,
    input: &Value,
    now: i64,
) -> Result<Value, TaskError> {
    let outcome = input["outcome"]
        .as_str()
        .filter(|name| matches!(*name, "done" | "failed" | "timed_out" | "stopped"))
        .ok_or(TaskError::InvalidInput("Say how the run ended."))?;
    db.execute(
        "UPDATE agent_runs SET finished=?3,outcome=?4 WHERE agent=?1 AND id=?2 AND finished IS NULL",
        params![agent, input["run"].as_str(), now, outcome],
    )?;
    Ok(json!({}))
}
