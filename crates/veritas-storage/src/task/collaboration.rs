//! Workspace-scoped Board Chat and inbox state.
mod inbox;
#[cfg(test)]
mod tests;

pub use inbox::InboxSave;
pub(super) use inbox::{notify_board, prune_member_inbox, save_preferences};

use rusqlite::{Connection, OpenFlags, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use uuid::Uuid;

use super::{MAX_NUMBER, TaskError, identity, records, session};
use crate::Store;

const INVALID: TaskError = TaskError::InvalidInput("Invalid request.");
const WORKSPACE: TaskError = TaskError::Missing("Unknown workspace.");
const UNAVAILABLE: TaskError = TaskError::Missing("Conversation unavailable.");
const TASK: TaskError = TaskError::Missing("Linked task unavailable.");
const MESSAGE: TaskError = TaskError::Missing("Message unavailable.");
const MAX_MESSAGE_UNITS: usize = 10_000;

pub(super) fn initialize(db: &Connection) -> Result<(), TaskError> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS preview_room_messages(
            seq INTEGER PRIMARY KEY,
            actor TEXT NOT NULL REFERENCES preview_accounts(id),
            request TEXT NOT NULL,
            project INTEGER NOT NULL CHECK(project >= -1),
            task INTEGER CHECK(task >= 0),
            body TEXT NOT NULL,
            at INTEGER NOT NULL,
            UNIQUE(actor,request)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS preview_room_project_order ON preview_room_messages(project,seq);
        CREATE INDEX IF NOT EXISTS preview_room_thread_order ON preview_room_messages(project,task,seq);
        CREATE TABLE IF NOT EXISTS preview_room_reads(
            actor TEXT NOT NULL REFERENCES preview_accounts(id),
            project INTEGER NOT NULL CHECK(project >= -1),
            task INTEGER NOT NULL CHECK(task >= -1),
            seq INTEGER NOT NULL REFERENCES preview_room_messages(seq),
            PRIMARY KEY(actor,project,task)
        ) STRICT;",
    )?;
    Ok(())
}

pub(super) fn revision(db: &Connection) -> Result<i64, TaskError> {
    Ok(db.query_row(
        "SELECT coalesce(max(seq),0) FROM preview_room_messages",
        [],
        |row| row.get(0),
    )?)
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub enum RoomRequest {
    Summary {
        workspace: Uuid,
    },
    List {
        workspace: Uuid,
        project: i64,
        task: Option<i64>,
        before: Option<i64>,
    },
    Read {
        workspace: Uuid,
        project: i64,
        task: Option<i64>,
        seq: i64,
    },
    Send {
        workspace: Uuid,
        project: i64,
        // The browser sends either a task ID or an explicit null.
        #[serde(deserialize_with = "nullable_task")]
        task: Option<i64>,
        request: Uuid,
        #[serde(deserialize_with = "message_body")]
        body: String,
    },
}

fn nullable_task<'de, D>(input: D) -> Result<Option<i64>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Option::deserialize(input)
}

fn message_body<'de, D>(input: D) -> Result<String, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let raw = String::deserialize(input)?;
    let body = raw.trim();
    // Keep queued messages small. Treat overlong text as an empty body so
    // the transaction still checks access and room scope before rejecting it.
    Ok(if valid_body(body) {
        body.to_owned()
    } else {
        String::new()
    })
}

fn valid_body(body: &str) -> bool {
    !body.is_empty() && body.encode_utf16().take(MAX_MESSAGE_UNITS + 1).count() <= MAX_MESSAGE_UNITS
}

impl RoomRequest {
    fn workspace(&self) -> Uuid {
        match self {
            Self::Summary { workspace }
            | Self::List { workspace, .. }
            | Self::Read { workspace, .. }
            | Self::Send { workspace, .. } => *workspace,
        }
    }
}

#[derive(Serialize)]
pub struct RoomSummary {
    pub unread: Value,
    pub threads: Value,
}

#[derive(Serialize)]
pub struct RoomResult {
    pub payload: Value,
    pub posted: bool,
}

fn workspace_matches(db: &Connection, workspace: Uuid) -> Result<(), TaskError> {
    let current: String = db.query_row("SELECT id FROM preview_workspace", [], |row| row.get(0))?;
    if current != workspace.to_string() {
        return Err(WORKSPACE);
    }
    Ok(())
}

fn active_project(board: Option<&Value>, project: i64) -> bool {
    project == -1
        || board.is_some_and(|board| {
            usize::try_from(project)
                .ok()
                .and_then(|index| board["projects"].get(index))
                .and_then(Value::as_str)
                .is_some_and(|name| !name.is_empty())
                && !board["archived"]
                    .as_array()
                    .is_some_and(|rows| rows.iter().any(|id| id.as_i64() == Some(project)))
        })
}

fn all_tasks(board: Option<&Value>) -> impl Iterator<Item = &Value> {
    board
        .and_then(|board| board["tasks"].as_array())
        .into_iter()
        .flatten()
}

fn visible_tasks(board: Option<&Value>) -> impl Iterator<Item = &Value> {
    all_tasks(board).filter(move |task| {
        task["bin"].as_str() != Some("archive")
            && task["p"]
                .as_i64()
                .is_some_and(|project| active_project(board, project))
    })
}

pub(super) fn summary(
    db: &Connection,
    actor: Uuid,
    board: Option<&Value>,
) -> Result<RoomSummary, TaskError> {
    let visible: BTreeMap<_, _> = visible_tasks(board)
        .filter_map(|task| Some((task["id"].as_i64()?, task["p"].as_i64()?)))
        .collect();
    let room = actor.to_string();
    let mut statement = db.prepare(
        "SELECT m.project,m.task,count(*) FROM preview_room_messages m
         LEFT JOIN preview_room_reads r ON m.project=r.project AND r.actor=?1 AND r.task=-1
         LEFT JOIN preview_room_reads t ON m.project=t.project AND t.actor=?1 AND t.task=m.task
         WHERE m.actor<>?1 AND m.seq>max(coalesce(r.seq,0),coalesce(t.seq,0)) GROUP BY m.project,m.task",
    )?;
    let mut rows = statement.query([room])?;
    let mut unread = BTreeMap::<i64, i64>::new();
    let mut threads = BTreeMap::<i64, i64>::new();
    while let Some(row) = rows.next()? {
        let project = row.get(0)?;
        if !active_project(board, project) {
            continue;
        }
        let count = row.get(2)?;
        *unread.entry(project).or_default() += count;
        if let Some(task) = row.get::<_, Option<i64>>(1)?
            && visible.get(&task) == Some(&project)
        {
            threads.insert(task, count);
        }
    }
    Ok(RoomSummary {
        unread: json!(unread),
        threads: json!(threads),
    })
}

fn list(
    db: &Connection,
    actor: Uuid,
    project: i64,
    task: Option<i64>,
    before: Option<i64>,
    visible: &BTreeMap<i64, &Value>,
) -> Result<Value, TaskError> {
    let id = actor.to_string();
    let mut statement = db.prepare(
        "SELECT m.seq,m.actor,u.name,m.task,m.body,m.at,m.request
         FROM preview_room_messages m JOIN preview_accounts u ON u.id=m.actor
         WHERE m.project=?1 AND m.seq<?2 AND (?3 IS NULL OR m.task=?3)
         ORDER BY m.seq DESC LIMIT 51",
    )?;
    let mut rows = statement.query(params![project, before.unwrap_or(MAX_NUMBER), task])?;
    let mut messages = Vec::new();
    let mut more = false;
    while let Some(row) = rows.next()? {
        if messages.len() == 50 {
            more = true;
            break;
        }
        let author = row.get::<_, String>(1)?;
        let linked = row
            .get::<_, Option<i64>>(3)?
            .and_then(|id| visible.get(&id))
            .map(|task| json!({"id":task["id"],"title":task["title"]}));
        let mut message = json!({
            "seq": row.get::<_, i64>(0)?, "actor":author, "name":row.get::<_, String>(2)?,
            "task": linked, "body":row.get::<_,String>(4)?, "at":row.get::<_,i64>(5)?
        });
        if author == id {
            message["request"] = json!(row.get::<_, String>(6)?);
        }
        messages.push(message);
    }
    messages.reverse();

    let mut result = json!({"more":more,"messages":messages});
    if let Some(task) = task.filter(|_| before.is_none()) {
        let first = db.query_row(
            "SELECT min(m.seq) FROM preview_room_messages m
             LEFT JOIN preview_room_reads r ON m.project=r.project AND r.actor=?1 AND r.task=-1
             LEFT JOIN preview_room_reads t ON m.project=t.project AND t.actor=?1 AND t.task=m.task
             WHERE m.project=?2 AND m.task=?3 AND m.actor<>?1
             AND m.seq>max(coalesce(r.seq,0),coalesce(t.seq,0))",
            params![id, project, task],
            |row| row.get::<_, Option<i64>>(0),
        )?;
        result["firstUnread"] = json!(first);
    }
    Ok(result)
}

impl Store {
    pub fn preview_room(
        &self,
        actor: Uuid,
        hash: &str,
        now: i64,
        command: RoomRequest,
    ) -> Result<RoomResult, TaskError> {
        let writable = matches!(command, RoomRequest::Read { .. } | RoomRequest::Send { .. });
        let flags = if writable {
            OpenFlags::SQLITE_OPEN_READ_WRITE
        } else {
            OpenFlags::SQLITE_OPEN_READ_ONLY
        };
        let mut db = self.preview_connection(flags)?;
        let tx = db.transaction_with_behavior(if writable {
            TransactionBehavior::Immediate
        } else {
            TransactionBehavior::Deferred
        })?;
        let user = session(&tx, hash, now)?
            .filter(|user| user.id == actor)
            .ok_or(TaskError::Unauthenticated)?;
        workspace_matches(&tx, command.workspace())?;
        let board = records::read(&tx)?;
        let (project, task) = match &command {
            RoomRequest::Summary { .. } => {
                return Ok(RoomResult {
                    payload: json!(summary(&tx, actor, board.as_ref())?),
                    posted: false,
                });
            }
            RoomRequest::List { project, task, .. }
            | RoomRequest::Read { project, task, .. }
            | RoomRequest::Send { project, task, .. } => (*project, *task),
        };
        if !(-1..=MAX_NUMBER).contains(&project)
            || task.is_some_and(|id| !(0..=MAX_NUMBER).contains(&id))
        {
            return Err(INVALID);
        }
        if !active_project(board.as_ref(), project) {
            return Err(UNAVAILABLE);
        }
        let visible: BTreeMap<_, _> = visible_tasks(board.as_ref())
            .filter(|task| task["p"].as_i64() == Some(project))
            .filter_map(|task| Some((task["id"].as_i64()?, task)))
            .collect();
        let linked = task
            .map(|id| visible.get(&id).copied().ok_or(TASK))
            .transpose()?;
        let actor_id = actor.to_string();
        let (payload, posted) = match command {
            RoomRequest::List { before, .. } => {
                if before.is_some_and(|cursor| !(1..=MAX_NUMBER).contains(&cursor)) {
                    return Err(INVALID);
                }
                (list(&tx, actor, project, task, before, &visible)?, false)
            }
            RoomRequest::Read { seq, .. } => {
                if !(1..=MAX_NUMBER).contains(&seq) {
                    return Err(INVALID);
                }
                let exists = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM preview_room_messages WHERE seq=?1 AND project=?2
                     AND (?3 IS NULL OR task=?3))",
                    params![seq, project, task],
                    |row| row.get::<_, bool>(0),
                )?;
                if !exists {
                    return Err(MESSAGE);
                }
                tx.execute(
                    "INSERT INTO preview_room_reads(actor,project,task,seq) VALUES(?1,?2,?3,?4)
                     ON CONFLICT(actor,project,task) DO UPDATE SET seq=max(seq,excluded.seq)",
                    params![actor_id, project, task.unwrap_or(-1), seq],
                )?;
                (json!(summary(&tx, actor, board.as_ref())?), false)
            }
            RoomRequest::Send { request, body, .. } => {
                if user.role == "viewer" {
                    return Err(TaskError::Denied("Viewer access is read-only."));
                }
                let body = body.trim();
                if !valid_body(body) {
                    return Err(INVALID);
                }
                let request = request.to_string();
                let prior = tx.query_row(
                    "SELECT seq,body,task,project FROM preview_room_messages WHERE actor=?1 AND request=?2",
                    params![actor_id, request],
                    |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?,
                        row.get::<_, Option<i64>>(2)?, row.get::<_, i64>(3)?)),
                ).optional()?;
                identity::touch(&tx, hash, now)?;
                match prior {
                    Some((seq, original, source_task, source_project)) => {
                        if original != body || source_task != task || source_project != project {
                            return Err(TaskError::AccountChanged("Request ID already used."));
                        }
                        (json!({"seq":seq}), false)
                    }
                    None => {
                        tx.execute(
                            "INSERT INTO preview_room_messages(actor,request,project,task,body,at)
                             VALUES(?1,?2,?3,?4,?5,?6)",
                            params![actor_id, request, project, task, body, now],
                        )?;
                        let seq = tx.last_insert_rowid();
                        if let Some(linked) = linked {
                            inbox::notify_chat(&tx, &user, linked, body)?;
                        }
                        (json!({"seq":seq}), true)
                    }
                }
            }
            RoomRequest::Summary { .. } => unreachable!("summary returned before resolving a room"),
        };
        tx.commit()?;
        Ok(RoomResult { payload, posted })
    }
}
