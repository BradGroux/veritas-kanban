//! What needs an agent's attention. People create entries by asking an agent
//! to help, mentioning it or moving work along. Another agent never does, so
//! agents can't keep each other busy.
use super::*;
use crate::task::collaboration;
use std::collections::BTreeSet;

const MAX_REQUESTS: i64 = 200;

/// One saved change on a task, as the people's inbox sees it.
pub(in crate::task) struct Event<'a> {
    pub task: &'a Value,
    pub unblocked: bool,
    pub review: bool,
    pub text: String,
    pub comment: Option<i64>,
}

fn note(
    db: &Connection,
    agent: &str,
    reason: &str,
    actor: &str,
    event: (&Value, Option<i64>),
    now: i64,
) -> Result<(), TaskError> {
    // A new number, so clearing an older entry never clears this one.
    db.execute(
        "INSERT OR REPLACE INTO agent_inbox(agent,task,reason,actor,comment,at)
         VALUES(?1,?2,?3,?4,?5,?6)",
        params![agent, event.0["id"].as_i64(), reason, actor, event.1, now],
    )?;
    Ok(())
}

/// Agents that can read tasks in this project now, with their handles.
fn readers(
    db: &Connection,
    project: &Value,
    now: i64,
) -> Result<Vec<(String, Option<String>)>, TaskError> {
    let mut statement = db.prepare(
        "SELECT DISTINCT g.id,g.name FROM agents g JOIN agent_tokens t ON t.agent=g.id
         JOIN accounts a ON a.id=g.owner AND a.id=t.issuer AND a.credential=t.credential
         WHERE g.removed IS NULL AND t.project=?1 AND t.reads=1 AND t.expires>?2
           AND a.role IN ('admin','owner')",
    )?;
    let rows = statement.query_map(params![project.as_i64(), now], |r| {
        Ok((r.get(0)?, r.get::<_, String>(1)?))
    })?;
    rows.map(|row| {
        let (id, name) = row?;
        Ok((id, roster::handle(&name)))
    })
    .collect()
}

/// Add entries for what a person just saved.
pub(in crate::task) fn notify(
    db: &Connection,
    actor: Uuid,
    events: &[Event<'_>],
    now: i64,
) -> Result<(), TaskError> {
    if !db.query_row(
        "SELECT EXISTS(SELECT 1 FROM agents WHERE removed IS NULL)",
        [],
        |r| r.get::<_, bool>(0),
    )? {
        return Ok(());
    }
    let actor = actor.to_string();
    let mut asked = db.prepare("SELECT agent,kind FROM agent_requests WHERE task=?1")?;
    for event in events {
        let readers = readers(db, &event.task["p"], now)?;
        if readers.is_empty() {
            continue;
        }
        let names: BTreeSet<_> = readers.iter().filter_map(|(_, h)| h.clone()).collect();
        let mentioned = collaboration::mention_handles(&event.text, &names);
        for (agent, handle) in &readers {
            if handle.as_ref().is_some_and(|h| mentioned.contains(h)) {
                note(
                    db,
                    agent,
                    "mentioned",
                    &actor,
                    (event.task, event.comment),
                    now,
                )?;
            }
        }
        if !event.unblocked && !event.review {
            continue;
        }
        let requests = asked
            .query_map([event.task["id"].as_i64()], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })?
            .collect::<Result<BTreeSet<_>, _>>()?;
        for (agent, _) in &readers {
            let has = |kind: &str| requests.contains(&(agent.clone(), kind.to_owned()));
            if event.unblocked && (has("work") || has("review")) {
                note(db, agent, "unblocked", &actor, (event.task, None), now)?;
            }
            if event.review && has("review") {
                note(
                    db,
                    agent,
                    "review_requested",
                    &actor,
                    (event.task, None),
                    now,
                )?;
            }
        }
    }
    Ok(())
}

/// A person asks an agent for help with one task, or takes the request back.
pub(super) fn ask(
    db: &Connection,
    actor: Uuid,
    board: Option<&Value>,
    input: &Value,
    now: i64,
) -> Result<(), TaskError> {
    const INVALID: TaskError =
        TaskError::InvalidInput("Choose an agent, a task and work or review.");
    let agent = input["agent"].as_str().ok_or(INVALID)?;
    let id = input["task"].as_i64().ok_or(INVALID)?;
    let (kind, reason) = match input["kind"].as_str() {
        Some("work") => ("work", "assigned"),
        Some("review") => ("review", "review_requested"),
        _ => return Err(INVALID),
    };
    if input["action"] == "release" {
        db.execute(
            "DELETE FROM agent_requests WHERE agent=?1 AND task=?2 AND kind=?3",
            params![agent, id, kind],
        )?;
        db.execute(
            "DELETE FROM agent_inbox WHERE agent=?1 AND task=?2 AND reason=?3",
            params![agent, id, reason],
        )?;
        return Ok(());
    }
    let task = collaboration::visible_tasks(board)
        .find(|task| task["id"] == id)
        .ok_or(TaskError::Missing("Task unavailable."))?;
    if task["s"] == 3 {
        return Err(TaskError::InvalidInput("Reopen this task first."));
    }
    if !readers(db, &task["p"], now)?
        .iter()
        .any(|(id, _)| id == agent)
    {
        return Err(TaskError::InvalidInput(
            "This agent can't read tasks in this project. Give it a token for the project first.",
        ));
    }
    if db.query_row(
        "SELECT count(*) FROM agent_requests WHERE agent=?1",
        [agent],
        |r| r.get::<_, i64>(0),
    )? >= MAX_REQUESTS
    {
        return Err(TaskError::InvalidInput(
            "This agent already has 200 tasks. Take it off one first.",
        ));
    }
    // Asking twice changes nothing, so a retry can't notify the agent again.
    if db.execute(
        "INSERT OR IGNORE INTO agent_requests(agent,task,kind,actor,at) VALUES(?1,?2,?3,?4,?5)",
        params![agent, id, kind, actor.to_string(), now],
    )? == 1
    {
        note(db, agent, reason, &actor.to_string(), (task, None), now)?;
    }
    Ok(())
}

pub(super) fn requests(db: &Connection, agent: &str, task: i64) -> Result<Vec<String>, TaskError> {
    Ok(db
        .prepare("SELECT kind FROM agent_requests WHERE agent=?1 AND task=?2 ORDER BY kind DESC")?
        .query_map(params![agent, task], |r| r.get(0))?
        .collect::<Result<_, _>>()?)
}

/// Everything asked of agents, for the board. Finished tasks are left out.
pub(super) fn assigned(
    db: &Connection,
    board: Option<&Value>,
) -> Result<Vec<(String, Value)>, TaskError> {
    let open: BTreeSet<_> = collaboration::visible_tasks(board)
        .filter_map(|task| task["id"].as_i64())
        .collect();
    let mut statement =
        db.prepare("SELECT agent,task,kind FROM agent_requests ORDER BY task,kind DESC")?;
    let rows = statement.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, i64>(1)?,
            r.get::<_, String>(2)?,
        ))
    })?;
    let mut found = Vec::new();
    for row in rows {
        let (agent, task, kind) = row?;
        if open.contains(&task) {
            found.push((agent, json!({"task":task,"kind":kind})));
        }
    }
    Ok(found)
}

/// Waiting entries on tasks this token can open, oldest first.
pub(super) fn waiting(
    db: &Connection,
    agent: &str,
    project: i64,
    board: Option<&Value>,
) -> Result<Vec<Value>, TaskError> {
    let tasks: std::collections::BTreeMap<_, _> = collaboration::visible_tasks(board)
        .filter(|task| task["p"] == project)
        .filter_map(|task| Some((task["id"].as_i64()?, task)))
        .collect();
    let mut statement = db.prepare(
        "SELECT i.seq,i.task,i.reason,a.name,i.comment,i.at FROM agent_inbox i
         JOIN accounts a ON a.id=i.actor WHERE i.agent=?1 ORDER BY i.seq",
    )?;
    let rows = statement.query_map([agent], |r| {
        Ok((
            r.get::<_, i64>(1)?,
            json!({"id":r.get::<_,i64>(0)?,"reason":r.get::<_,String>(2)?,"from":r.get::<_,String>(3)?,
                "comment":r.get::<_,Option<i64>>(4)?,"at":r.get::<_,i64>(5)?}),
        ))
    })?;
    let mut items = Vec::new();
    for row in rows {
        let (id, mut item) = row?;
        if let Some(task) = tasks.get(&id) {
            item["task"] = json!({"id":id,"title":task["title"]});
            items.push(item);
        }
    }
    Ok(items)
}

/// Clear entries the agent has dealt with. Repeating this is harmless.
pub(super) fn acknowledge(db: &Connection, agent: &str, input: &Value) -> Result<usize, TaskError> {
    let ids = input["items"]
        .as_array()
        .filter(|ids| (1..=50).contains(&ids.len()) && ids.iter().all(Value::is_i64))
        .ok_or(TaskError::InvalidInput(
            "Send 1 to 50 item IDs from the inbox.",
        ))?;
    let mut done = 0;
    for id in ids {
        done += db.execute(
            "DELETE FROM agent_inbox WHERE agent=?1 AND seq=?2",
            params![agent, id.as_i64()],
        )?;
    }
    Ok(done)
}
