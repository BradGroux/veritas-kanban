//! Work an agent does with its own token. The token names one project and
//! lists what the agent may do there. The person who issued it stays
//! responsible, and every entry records both of them.
use super::*;
use crate::task::{Edit, collaboration, records};
use identity::Actor;
use std::collections::BTreeMap;

const INVALID: TaskError = TaskError::InvalidInput("Invalid request.");
const TASK: TaskError = TaskError::Missing("Task unavailable.");
const PAGE: usize = 20;
const MAX_PAGE: i64 = 50;
/// A page of comments also stops here, so one reply stays readable.
const PAGE_UNITS: usize = 40_000;
const LONG_TEXT: usize = 16_000;
const MAX_CHECKS: usize = 50;
pub const TOKEN_DAYS: [i64; 3] = [7, 30, 90];
const STATUS: [&str; 4] = ["to_do", "in_progress", "in_review", "done"];
const PRIORITY: [&str; 4] = ["urgent", "high", "normal", "low"];

/// What a new token allows. Without this a token reads board totals only.
#[derive(Clone, Copy, Debug)]
pub struct Scope {
    pub project: i64,
    pub read: bool,
    pub create: bool,
    pub comment: bool,
    pub days: i64,
}

pub(in crate::task) struct Agent {
    pub id: String,
    pub name: String,
    pub owner: Actor,
    project: i64,
    read: bool,
    create: bool,
    comment: bool,
    expires: i64,
}

/// One new task. The storage layer checks the token again as it saves.
#[derive(Clone)]
pub(in crate::task) struct Create {
    pub mutation: Uuid,
    pub request: Uuid,
    pub body: Value,
}

impl Create {
    pub fn fingerprint(&self) -> Result<Vec<u8>, serde_json::Error> {
        let mut normalized = self.body.clone();
        normalized.sort_all_objects();
        serde_json::to_vec(&("agent-create", normalized))
    }
}

/// The agent behind a token, while its owner still has the access that issued it.
pub(in crate::task) fn principal(
    db: &Connection,
    digest: &str,
    now: i64,
) -> Result<Agent, TaskError> {
    db.query_row(
        "SELECT g.id,g.name,t.project,t.reads,t.creates,t.comments,t.expires,
                a.id,a.slot,a.username,a.name,a.role
         FROM agent_tokens t JOIN agents g ON g.id=t.agent AND g.removed IS NULL
         JOIN accounts a ON a.id=g.owner AND a.id=t.issuer AND a.credential=t.credential
         WHERE t.digest=?1 AND t.expires>?2 AND t.project IS NOT NULL
           AND a.role IN ('admin','owner')",
        params![digest, now],
        |r| {
            Ok((
                Agent {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    project: r.get(2)?,
                    read: r.get(3)?,
                    create: r.get(4)?,
                    comment: r.get(5)?,
                    expires: r.get(6)?,
                    owner: Actor {
                        id: Uuid::nil(),
                        slot: r.get(8)?,
                        username: r.get(9)?,
                        name: r.get(10)?,
                        role: r.get(11)?,
                    },
                },
                r.get::<_, String>(7)?,
            ))
        },
    )
    .optional()?
    .ok_or(TaskError::Unauthenticated)
    .and_then(|(mut agent, owner)| {
        agent.owner.id = read_uuid(owner)?;
        Ok(agent)
    })
}

fn check_people(db: &Connection, name: &str) -> Result<(), TaskError> {
    let handle = roster::handle(name);
    if identity::accounts(db)?.iter().any(|person| {
        person.name.to_lowercase() == name.to_lowercase()
            || person.username.to_lowercase() == name.to_lowercase()
            || handle.as_ref() == Some(&person.username)
    }) {
        return Err(TaskError::InvalidInput(
            "A person uses this name. Choose a different one for the agent.",
        ));
    }
    Ok(())
}

/// Keep one agent per name. A renewed token continues the same agent.
pub(super) fn register(
    tx: &rusqlite::Transaction<'_>,
    owner: &Actor,
    name: &str,
    scope: &Scope,
    now: i64,
) -> Result<String, TaskError> {
    if !(scope.read || scope.create || scope.comment) || !TOKEN_DAYS.contains(&scope.days) {
        return Err(TaskError::InvalidInput(
            "Choose what the agent can do and how long its token lasts.",
        ));
    }
    if !collaboration::active_project(records::read(tx)?.as_ref(), scope.project)
        || scope.project < 0
    {
        return Err(TaskError::InvalidInput("Choose an active project."));
    }
    // Names stay with their history, so nobody else can take a removed one.
    let existing = tx
        .query_row(
            "SELECT id,owner FROM agents WHERE name=?1 COLLATE NOCASE ORDER BY removed IS NOT NULL",
            [name],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?;
    if let Some((id, holder)) = existing {
        if holder != owner.id.to_string() {
            return Err(TaskError::InvalidInput(
                "Another person's agent uses this name. Choose a different one.",
            ));
        }
        check_people(tx, name)?;
        tx.execute("UPDATE agents SET removed=NULL WHERE id=?1", [&id])?;
        return Ok(id);
    }
    check_people(tx, name)?;
    let handle = roster::handle(name);
    let mut names = tx.prepare("SELECT name FROM agents")?;
    for other in names.query_map([], |r| r.get::<_, String>(0))? {
        if handle.is_some() && roster::handle(&other?) == handle {
            return Err(TaskError::InvalidInput(
                "Another agent's name is too similar. Choose a different one.",
            ));
        }
    }
    let id = Uuid::new_v4().to_string();
    tx.execute(
        "INSERT INTO agents(id,name,owner,created) VALUES(?1,?2,?3,?4)",
        params![id, name, owner.id.to_string(), now],
    )?;
    Ok(id)
}

/// An earlier result for this request, or an error if it asked for something else.
fn replay(
    db: &Connection,
    agent: &Agent,
    request: Uuid,
    fingerprint: &[u8],
) -> Result<Option<(i64, i64)>, TaskError> {
    let prior = db
        .query_row(
            "SELECT entry,task,fingerprint FROM agent_entries WHERE agent=?1 AND request=?2",
            params![agent.id, request.to_string()],
            |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, Vec<u8>>(2)?)),
        )
        .optional()?;
    match prior {
        Some((_, _, saved)) if saved != fingerprint => Err(TaskError::MutationUsed),
        Some((entry, task, _)) => Ok(Some((entry, task))),
        None => Ok(None),
    }
}

pub(in crate::task) fn replayed(
    db: &Connection,
    agent: &Agent,
    create: &Create,
    fingerprint: &[u8],
) -> Result<bool, TaskError> {
    if !agent.create {
        return Err(TaskError::Denied("This token can't create tasks."));
    }
    Ok(replay(db, agent, create.request, fingerprint)?.is_some())
}

pub(in crate::task) fn record(
    db: &Connection,
    agent: &str,
    kind: &str,
    entry: i64,
    task: i64,
    request: Uuid,
    fingerprint: &[u8],
) -> Result<(), TaskError> {
    db.execute(
        "INSERT INTO agent_entries(agent,kind,entry,task,request,fingerprint)
         VALUES(?1,?2,?3,?4,?5,?6)",
        params![agent, kind, entry, task, request.to_string(), fingerprint],
    )?;
    Ok(())
}

fn label(names: &[&'static str], value: &Value) -> Value {
    json!(
        value
            .as_u64()
            .and_then(|n| names.get(usize::try_from(n).ok()?))
    )
}

fn limited(text: &Value) -> (String, bool) {
    let text = text.as_str().unwrap_or_default();
    let short: String = text.chars().take(LONG_TEXT).collect();
    let cut = short.len() < text.len();
    (short, cut)
}

fn row(task: &Value, people: &BTreeMap<i64, String>) -> Value {
    let person = |key: &str| json!(task[key].as_i64().and_then(|slot| people.get(&slot)));
    json!({
        "id":task["id"],"title":task["title"],"status":label(&STATUS,&task["s"]),
        "backlog":task["bin"]=="backlog","priority":label(&PRIORITY,task.get("priority").unwrap_or(&json!(2))),
        "due":task["date"],"owner":person("owner"),"reviewer":person("reviewer"),
    })
}

fn only(input: &Value, keys: &[&str]) -> Result<(), TaskError> {
    let known =
        input.as_object().ok_or(INVALID)?.keys().all(|key| {
            matches!(key.as_str(), "action" | "workspace") || keys.contains(&key.as_str())
        });
    if known { Ok(()) } else { Err(INVALID) }
}

fn position(input: &Value, key: &str) -> Result<Option<i64>, TaskError> {
    match input.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => value
            .as_i64()
            .filter(|n| (0..=MAX_NUMBER).contains(n))
            .map(Some)
            .ok_or(INVALID),
    }
}

fn page(input: &Value) -> Result<usize, TaskError> {
    match position(input, "limit")? {
        None => Ok(PAGE),
        Some(n) if (1..=MAX_PAGE).contains(&n) => Ok(n as usize),
        Some(_) => Err(TaskError::InvalidInput("Use a limit from 1 to 50.")),
    }
}

fn tasks(
    board: Option<&Value>,
    input: &Value,
    agent: &Agent,
    people: &BTreeMap<i64, String>,
    query: Option<&str>,
) -> Result<Value, TaskError> {
    let status = match input.get("status") {
        None | Some(Value::Null) => None,
        Some(value) => Some(STATUS.iter().position(|name| value == name).ok_or(
            TaskError::InvalidInput("Use to_do, in_progress, in_review or done as the status."),
        )?),
    };
    let limit = page(input)?;
    let before = position(input, "before")?.unwrap_or(MAX_NUMBER);
    let needle = query.map(|text| text.trim().to_lowercase());
    let mut found: Vec<_> = collaboration::visible_tasks(board)
        .filter(|task| task["p"] == agent.project)
        .filter(|task| status.is_none_or(|status| task["s"] == status))
        .filter(|task| {
            needle.as_ref().is_none_or(|text| {
                task["id"].as_i64() == text.strip_prefix("vk-").unwrap_or(text).parse().ok()
                    || ["title", "desc"].iter().any(|key| {
                        task[*key]
                            .as_str()
                            .is_some_and(|value| value.to_lowercase().contains(text))
                    })
            })
        })
        .filter_map(|task| Some((task["id"].as_i64()?, task)))
        .collect();
    let total = found.len();
    found.retain(|(id, _)| *id < before);
    found.sort_by_key(|(id, _)| std::cmp::Reverse(*id));
    let next = (found.len() > limit).then(|| found[limit - 1].0);
    Ok(json!({
        "tasks":found.iter().take(limit).map(|(_,task)|row(task,people)).collect::<Vec<_>>(),
        "total":total,"before":next
    }))
}

/// The newest comment this agent has been shown on a task.
fn seen(db: &Connection, agent: &str, task: i64) -> Result<i64, TaskError> {
    Ok(db
        .query_row(
            "SELECT seq FROM agent_reads WHERE agent=?1 AND task=?2",
            params![agent, task],
            |r| r.get(0),
        )
        .optional()?
        .unwrap_or(0))
}

fn mark_seen(db: &Connection, agent: &str, task: i64, seq: i64) -> Result<(), TaskError> {
    db.execute(
        "INSERT INTO agent_reads(agent,task,seq) VALUES(?1,?2,?3)
         ON CONFLICT(agent,task) DO UPDATE SET seq=max(seq,excluded.seq)",
        params![agent, task, seq],
    )?;
    Ok(())
}

fn newest(page: &Value) -> Option<i64> {
    page["comments"].as_array()?.last()?["id"].as_i64()
}

fn comments(
    db: &Connection,
    project: i64,
    task: i64,
    after: i64,
    before: i64,
) -> Result<Value, TaskError> {
    let mut statement = db.prepare(
        "SELECT m.seq,a.name,g.name,m.body,m.at FROM room_messages m JOIN accounts a ON a.id=m.actor
         LEFT JOIN agent_entries e ON e.kind='comment' AND e.entry=m.seq
         LEFT JOIN agents g ON g.id=e.agent
         WHERE m.project=?1 AND m.task=?2 AND m.seq<?3 AND m.seq>?5 ORDER BY m.seq DESC LIMIT ?4",
    )?;
    let mut rows = statement.query(params![project, task, before, PAGE as i64 + 1, after])?;
    let (mut items, mut units, mut next) = (Vec::new(), 0, None);
    while let Some(row) = rows.next()? {
        let body: String = row.get(3)?;
        units += body.encode_utf16().count();
        if items.len() == PAGE || (!items.is_empty() && units > PAGE_UNITS) {
            next = items.last().map(|item: &Value| item["id"].clone());
            break;
        }
        let person: String = row.get(1)?;
        let agent: Option<String> = row.get(2)?;
        let mut item = json!({"id":row.get::<_,i64>(0)?,"author":agent.as_ref().unwrap_or(&person),
            "body":body,"at":row.get::<_,i64>(4)?});
        if agent.is_some() {
            item["authorizedBy"] = json!(person);
        }
        items.push(item);
    }
    items.reverse();
    Ok(json!({"comments":items,"commentsBefore":next}))
}

/// The same limits as a task a person creates, plus a cap on the checklist.
fn creation(input: &Value, agent: &Agent, board: Option<&Value>) -> Result<Value, TaskError> {
    only(
        input,
        &[
            "request",
            "title",
            "description",
            "priority",
            "due",
            "checks",
            "backlog",
        ],
    )?;
    let board = board.ok_or(TaskError::Missing("Set up the board first."))?;
    let kind = board["types"]
        .as_array()
        .and_then(|types| {
            types
                .iter()
                .position(|name| name.as_str().is_some_and(|name| !name.is_empty()))
        })
        .ok_or(TaskError::Missing("Set up the board first."))?;
    let mut body =
        json!({"action":"create","project":agent.project,"type":kind,"title":input["title"]});
    for (from, to) in [
        ("description", "desc"),
        ("due", "date"),
        ("checks", "checks"),
        ("backlog", "backlog"),
    ] {
        if let Some(value) = input.get(from) {
            body[to] = value.clone();
        }
    }
    if let Some(value) = input.get("priority") {
        body["priority"] = json!(PRIORITY.iter().position(|name| value == name).ok_or(
            TaskError::InvalidInput("Use urgent, high, normal or low as the priority.")
        )?);
    }
    if input["checks"].as_array().is_some_and(|checks| {
        checks.len() > MAX_CHECKS
            || checks.iter().any(|check| {
                check
                    .as_str()
                    .is_none_or(|text| text.encode_utf16().count() > 500)
            })
    }) {
        return Err(TaskError::InvalidInput(
            "Use at most 50 checks of 500 characters each.",
        ));
    }
    Ok(body)
}

fn request(input: &Value) -> Result<Uuid, TaskError> {
    input["request"]
        .as_str()
        .filter(|text| text.len() == 36)
        .and_then(|text| Uuid::parse_str(text).ok())
        .ok_or(TaskError::InvalidInput(
            "Send a new UUID as the request ID. Reuse it only to retry.",
        ))
}

impl Store {
    /// Answer one agent request. The flag reports whether anything was saved.
    pub fn agent_request(
        &self,
        digest: &str,
        now: i64,
        input: &Value,
    ) -> Result<(Value, bool), TaskError> {
        let action = input["action"].as_str().ok_or(INVALID)?;
        if action == "comment" {
            return self.agent_comment(digest, now, input);
        }
        if action == "acknowledge" {
            return self.agent_acknowledge(digest, now, input);
        }
        if matches!(action, "wake" | "wake-check" | "wake-finish") {
            return self.agent_wake(digest, now, input);
        }
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        let agent = principal(&tx, digest, now)?;
        let board = records::read(&tx)?;
        let active = collaboration::active_project(board.as_ref(), agent.project);
        if action == "access" {
            only(input, &[])?;
            let permissions = [
                ("read", agent.read),
                ("create", agent.create),
                ("comment", agent.comment),
            ];
            return Ok((
                json!({
                    "agent":{"id":agent.id,"name":agent.name},"authorizedBy":agent.owner.name,
                    "project":{"id":agent.project,"active":active,
                        "name":board.as_ref().map(|board|board["projects"][agent.project as usize].clone())},
                    "permissions":permissions.iter().filter(|(_,allowed)|*allowed).map(|(name,_)|name).collect::<Vec<_>>(),
                    "expires":agent.expires,
                    "waiting":if agent.read && active {
                        attention::waiting(&tx,&agent.id,agent.project,board.as_ref())?.len()
                    } else { 0 }
                }),
                false,
            ));
        }
        if !active {
            return Err(TaskError::Missing("This agent's project is unavailable."));
        }
        if action == "create" {
            if !agent.create {
                return Err(TaskError::Denied("This token can't create tasks."));
            }
            let create = Create {
                mutation: Uuid::new_v4(),
                request: request(input)?,
                body: creation(input, &agent, board.as_ref())?,
            };
            let (id, owner, request) = (agent.id, agent.owner.id, create.request);
            drop(tx);
            drop(db);
            self.apply_edit(owner, digest, now, Edit::Agent(create), |_| Ok(()))?;
            let db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            let task: i64 = db.query_row(
                "SELECT task FROM agent_entries WHERE agent=?1 AND request=?2",
                params![id, request.to_string()],
                |r| r.get(0),
            )?;
            return Ok((json!({"task":task}), true));
        }
        if !agent.read {
            return Err(TaskError::Denied("This token can't read tasks."));
        }
        let people = identity::accounts(&tx)?
            .into_iter()
            .map(|person| (person.slot, person.name))
            .collect();
        let reply = match action {
            "list" => {
                only(input, &["status", "limit", "before"])?;
                tasks(board.as_ref(), input, &agent, &people, None)?
            }
            "search" => {
                only(input, &["query", "status", "limit", "before"])?;
                let query = input["query"]
                    .as_str()
                    .filter(|text| !text.trim().is_empty() && text.encode_utf16().count() <= 200)
                    .ok_or(TaskError::InvalidInput("Search for 1 to 200 characters."))?;
                tasks(board.as_ref(), input, &agent, &people, Some(query))?
            }
            "inbox" => {
                only(input, &["limit", "after"])?;
                let after = position(input, "after")?.unwrap_or(-1);
                let limit = page(input)?;
                let mut items = attention::waiting(&tx, &agent.id, agent.project, board.as_ref())?;
                let total = items.len();
                items.retain(|item| item["id"].as_i64() > Some(after));
                let more = items.len() > limit;
                items.truncate(limit);
                let next = items.last().filter(|_| more).map(|item| item["id"].clone());
                json!({"items":items,"total":total,"after":next})
            }
            "get" => {
                only(input, &["task", "before"])?;
                let id = position(input, "task")?.ok_or(INVALID)?;
                let before = position(input, "before")?.unwrap_or(MAX_NUMBER);
                let task = collaboration::visible_tasks(board.as_ref())
                    .find(|task| task["id"] == id && task["p"] == agent.project)
                    .ok_or(TASK)?;
                let mut reply = row(task, &people);
                let (description, _) = limited(&task["desc"]);
                let (output, cut) = limited(&task["output"]);
                reply["description"] = json!(description);
                reply["output"] = json!(output);
                reply["outputShortened"] = json!(cut);
                reply["checks"] = json!(
                    task["checks"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .map(|check| json!({"title":check[0],"done":check[1]}))
                        .collect::<Vec<_>>()
                );
                reply["requested"] = json!(attention::requests(&tx, &agent.id, id)?);
                let page = comments(&tx, agent.project, id, 0, before)?;
                reply["comments"] = page["comments"].clone();
                reply["commentsBefore"] = page["commentsBefore"].clone();
                let newest = newest(&page).filter(|_| agent.comment && before == MAX_NUMBER);
                if let Some(seq) = newest
                    && seq > seen(&tx, &agent.id, id)?
                {
                    drop(tx);
                    let db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
                    mark_seen(&db, &agent.id, id, seq)?;
                }
                reply
            }
            _ => return Err(INVALID),
        };
        Ok((reply, false))
    }

    fn agent_wake(
        &self,
        digest: &str,
        now: i64,
        input: &Value,
    ) -> Result<(Value, bool), TaskError> {
        only(input, &["run", "outcome"])?;
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let agent = principal(&tx, digest, now)?;
        if !agent.read {
            return Err(TaskError::Denied("This token can't read tasks."));
        }
        let reply = match input["action"].as_str() {
            Some("wake") => wake::claim(&tx, &agent.id, agent.project, now)?,
            Some("wake-check") => wake::check(&tx, &agent.id, input, now)?,
            _ => wake::finish(&tx, &agent.id, input, now)?,
        };
        tx.commit()?;
        Ok((reply, false))
    }

    fn agent_acknowledge(
        &self,
        digest: &str,
        now: i64,
        input: &Value,
    ) -> Result<(Value, bool), TaskError> {
        only(input, &["items"])?;
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let agent = principal(&tx, digest, now)?;
        if !agent.read {
            return Err(TaskError::Denied("This token can't read tasks."));
        }
        let done = attention::acknowledge(&tx, &agent.id, input)?;
        tx.commit()?;
        Ok((json!({"acknowledged":done}), false))
    }

    fn agent_comment(
        &self,
        digest: &str,
        now: i64,
        input: &Value,
    ) -> Result<(Value, bool), TaskError> {
        only(input, &["request", "task", "body"])?;
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let agent = principal(&tx, digest, now)?;
        if !agent.comment {
            return Err(TaskError::Denied("This token can't comment."));
        }
        let request = request(input)?;
        let id = position(input, "task")?.ok_or(INVALID)?;
        let body = input["body"]
            .as_str()
            .map(str::trim)
            .filter(|text| collaboration::valid_body(text))
            .ok_or(TaskError::InvalidInput(
                "Write a comment of 1 to 10000 characters.",
            ))?;
        let fingerprint: [u8; 32] =
            Sha256::digest(json!(["agent-comment", id, body]).to_string()).into();
        if let Some((entry, _)) = replay(&tx, &agent, request, &fingerprint)? {
            return Ok((json!({"comment":entry}), false));
        }
        let board = records::read(&tx)?;
        let task = collaboration::visible_tasks(board.as_ref())
            .find(|task| task["id"] == id && task["p"] == agent.project)
            .ok_or(TASK)?;
        // An agent that can read sees what it missed before it replies. It gets
        // this once, so a busy task can't keep it from answering.
        if agent.read {
            let seen = seen(&tx, &agent.id, id)?;
            let missed: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM room_messages m WHERE m.project=?1 AND m.task=?2 AND m.seq>?3
                 AND NOT EXISTS(SELECT 1 FROM agent_entries e WHERE e.kind='comment' AND e.entry=m.seq AND e.agent=?4))",
                params![agent.project, id, seen, agent.id],
                |r| r.get(0),
            )?;
            if missed {
                let mut page = comments(&tx, agent.project, id, seen, MAX_NUMBER)?;
                mark_seen(&tx, &agent.id, id, newest(&page).unwrap_or(seen))?;
                tx.commit()?;
                page["moved"] = json!(true);
                return Ok((page, false));
            }
        }
        // The person's own request IDs share one list, so use a fresh one there.
        tx.execute(
            "INSERT INTO room_messages(actor,request,project,task,body,at) VALUES(?1,?2,?3,?4,?5,?6)",
            params![
                agent.owner.id.to_string(),
                Uuid::new_v4().to_string(),
                agent.project,
                id,
                body,
                now
            ],
        )?;
        let entry = tx.last_insert_rowid();
        record(&tx, &agent.id, "comment", entry, id, request, &fingerprint)?;
        mark_seen(&tx, &agent.id, id, entry)?;
        collaboration::notify_chat(
            &tx,
            &agent.owner,
            Some(&agent.name),
            task,
            (body, entry),
            now,
        )?;
        tx.commit()?;
        Ok((json!({"comment":entry}), true))
    }
}

#[cfg(test)]
mod tests;
