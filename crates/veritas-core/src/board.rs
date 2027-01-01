//! Shared board commands. The caller owns transactions, authorization against
//! the current session, revision checks, receipts and effect delivery.

mod archive;
mod assignments;
mod commands;
mod decisions;
mod imports;
mod merge;
mod preferences;
mod project;
mod relationships;

use serde_json::{Map, Value, json};
use std::fmt;

pub(crate) use assignments::helper_limit;
pub use merge::{ConflictChoice, ReconcilePlan, merge_selected, reconcile};
pub use preferences::{preferences, valid_avatar};
pub use relationships::{connections, graph as validate_graph, prune_pins, visible_task};

const MAX_SAFE: i64 = 9_007_199_254_740_991;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Person {
    pub id: String,
    pub role: String,
    pub username: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BoardError {
    pub status: u16,
    pub message: String,
}

impl fmt::Display for BoardError {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        out.write_str(&self.message)
    }
}

impl std::error::Error for BoardError {}

fn invalid(message: &str) -> BoardError {
    BoardError {
        status: 400,
        message: message.into(),
    }
}

fn conflict(message: impl Into<String>) -> BoardError {
    BoardError {
        status: 409,
        message: message.into(),
    }
}

fn denied(message: &str) -> BoardError {
    BoardError {
        status: 403,
        message: message.into(),
    }
}

fn missing(message: &str) -> BoardError {
    BoardError {
        status: 404,
        message: message.into(),
    }
}

pub(super) fn rows(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or(&[])
}

fn number(value: &Value, min: i64, max: i64) -> Option<i64> {
    value.as_i64().filter(|n| (min..=max).contains(n))
}

fn index(value: &Value) -> Option<usize> {
    number(value, 0, MAX_SAFE).and_then(|id| usize::try_from(id).ok())
}

fn required_index(value: &Value, message: &'static str) -> Result<usize, BoardError> {
    index(value).ok_or_else(|| invalid(message))
}

fn id(value: &Value) -> Option<i64> {
    number(value, 0, MAX_SAFE)
}

fn tasks(board: &Value) -> Result<&[Value], BoardError> {
    board["tasks"]
        .as_array()
        .map(Vec::as_slice)
        .ok_or_else(|| invalid("Check the task and board fields."))
}

fn tasks_mut(board: &mut Value) -> Result<&mut Vec<Value>, BoardError> {
    board
        .get_mut("tasks")
        .and_then(Value::as_array_mut)
        .ok_or_else(|| invalid("Check the task and board fields."))
}

fn object(value: &Value) -> Result<&Map<String, Value>, BoardError> {
    value.as_object().ok_or_else(|| invalid("Invalid request."))
}

fn optional_text(value: &Value, limit: usize) -> bool {
    value
        .as_str()
        .is_some_and(|text| text.encode_utf16().count() <= limit)
}

fn archived(board: &Value, project: &Value) -> bool {
    rows(&board["archived"]).contains(project)
}

fn active_project(board: &Value, project: usize) -> bool {
    rows(&board["projects"])
        .get(project)
        .and_then(Value::as_str)
        .is_some_and(|name| !name.is_empty())
        && !archived(board, &json!(project))
}

fn visible_index(board: &Value, task_id: i64) -> Result<usize, BoardError> {
    tasks(board)?
        .iter()
        .position(|task| task["id"] == task_id && visible_task(board, task))
        .ok_or_else(|| missing("Task unavailable."))
}

fn fields(name: &str) -> Option<&'static [&'static str]> {
    Some(match name {
        "projects" => &["projects", "projectInfo", "archived", "demoIds"],
        "types" => &["types", "order", "swatches"],
        "tasks" => &["tasks"],
        "goals" => &["goalEvents"],
        "notes" => &["workNotes"],
        "gallery" => &["gallery"],
        "deliveries" => &["deliveries"],
        "templates" => &["templates", "templateArchive"],
        "procedures" => &["sops"],
        "actions" => &["actions", "removedActions"],
        "references" => &["resources", "resourceArchive"],
        "automation" => &["helperProfiles"],
        "messages" => &["messages"],
        _ => return None,
    })
}

pub fn resource(name: &str, board: Option<&Value>) -> Result<Value, BoardError> {
    let keys = fields(name).ok_or_else(|| invalid("Choose a workspace resource."))?;
    Ok(Value::Object(
        keys.iter()
            .filter_map(|key| board?.get(*key).map(|value| ((*key).into(), value.clone())))
            .collect(),
    ))
}

pub fn task_fields(board: &Value, task: i64) -> Result<Value, BoardError> {
    let row = &tasks(board)?[visible_index(board, task)?];
    Ok(
        json!({"title":row["title"],"desc":row["desc"].as_str().unwrap_or_default(),"date":row["date"]}),
    )
}

pub fn assignments(board: &Value, task: i64, people: &[Person]) -> Result<Value, BoardError> {
    assignments::read(&tasks(board)?[visible_index(board, task)?], people)
}

/// Apply a command to an isolated value. Discard this value on error. The
/// storage caller verifies session and both revisions before persisting it.
pub fn apply(
    board: Option<&Value>,
    change: &Value,
    people: &[Person],
    actor_slot: i64,
    now: i64,
) -> Result<Value, BoardError> {
    let actor = usize::try_from(actor_slot)
        .ok()
        .and_then(|slot| people.get(slot));
    let role = actor.map_or("", |person| person.role.as_str());
    if !crate::access::allowed(role, "edit") {
        return Err(denied("Editing access required."));
    }
    let action = change["action"]
        .as_str()
        .ok_or_else(|| invalid("Choose a workspace action."))?;
    let mut next = if action == "initialize" {
        if board.is_some() || role != "owner" {
            return Err(denied("Owner and empty workspace required."));
        }
        commands::initialize(change)?
    } else {
        let mut next = board
            .cloned()
            .ok_or_else(|| conflict("Initialize the workspace before editing."))?;
        commands::apply(&mut next, change, action, people, now)?;
        next
    };
    validate(board, &mut next, people, actor_slot, now)?;
    Ok(next)
}

/// Preserve fields omitted by old clients, while keeping explicit clears.
/// Full browser saves may supply optional fields absent from older snapshots.
pub fn preserve_omitted(
    old: Option<&Value>,
    next: &mut Value,
    actor_role: &str,
) -> Result<(), BoardError> {
    let Some(old) = old else { return Ok(()) };
    let previous: std::collections::HashMap<_, _> = tasks(old)?
        .iter()
        .filter_map(|task| Some((id(&task["id"])?, task)))
        .collect();
    for task in tasks_mut(next)? {
        let Some(prior) = id(&task["id"]).and_then(|id| previous.get(&id)) else {
            continue;
        };
        if prior["executor"]
            .as_str()
            .is_some_and(|key| !key.is_empty())
            && task.get("executor") == Some(&Value::Null)
            && actor_role != "owner"
        {
            return Err(denied("Only the owner can clear the task agent."));
        }
        for key in [
            "briefs",
            "planReceipts",
            "planUndos",
            "gate",
            "parent",
            "priority",
            "costCents",
            "links",
            "watchers",
            "executor",
            "importRef",
            "commits",
        ] {
            if let Some(value) = prior.get(key).filter(|_| task.get(key).is_none()) {
                task[key] = value.clone();
            }
        }
    }
    let data = next
        .as_object_mut()
        .ok_or_else(|| invalid("Check the task and board fields."))?;
    for key in [
        "resourceArchive",
        "templateArchive",
        "resources",
        "workflows",
        "removedActions",
        "workNotes",
        "gallery",
        "deliveries",
        "goalEvents",
        "helperProfiles",
    ] {
        if let Some(value) = old.get(key).filter(|_| !data.contains_key(key)) {
            data.insert(key.into(), value.clone());
        }
    }
    Ok(())
}

/// Normalize server-owned archive clocks before history is calculated.
/// Earlier activity and the other caller-owned data remain untouched.
pub fn validate(
    old: Option<&Value>,
    next: &mut Value,
    people: &[Person],
    actor_slot: i64,
    now: i64,
) -> Result<(), BoardError> {
    validate_with_agents(old, next, people, actor_slot, now, TaskAgentAuthority::None)
}

/// Scope of one trusted Caller approval. This is never deserialized from a
/// browser save or from a Caller request.
#[derive(Clone, Copy)]
pub struct ConnectionExecutor<'a> {
    pub task: i64,
    pub project: i64,
    pub name: &'a str,
}

/// Authority for routing work. Host configuration is supplied only for a
/// local owner save. A Caller approval matches one specific new task instead.
#[derive(Clone, Copy)]
pub enum TaskAgentAuthority<'a> {
    None,
    Local(&'a [String]),
    Connection(ConnectionExecutor<'a>),
}

pub fn validate_with_agents(
    old: Option<&Value>,
    next: &mut Value,
    people: &[Person],
    actor_slot: i64,
    now: i64,
    agents: TaskAgentAuthority<'_>,
) -> Result<(), BoardError> {
    let members =
        i64::try_from(people.len()).map_err(|_| invalid("Check the workspace members."))?;
    crate::task::validate_workspace_change(old, next, members).map_err(|error| match error {
        crate::task::TaskError::Deleted => invalid("Archive tasks to preserve their history."),
        crate::task::TaskError::Invalid => invalid("Check the task and board fields."),
    })?;
    project::validate(old, next)?;
    imports::validate(old, next)?;
    crate::migration::validate_provenance(old, next)?;
    relationships::validate(old, next)?;
    let role = usize::try_from(actor_slot)
        .ok()
        .and_then(|slot| people.get(slot))
        .map_or("", |person| person.role.as_str());
    assignments::validate(old, next, people, role, agents)?;
    commands::validate_completion(old, next, people, actor_slot)?;
    archive::validate(old, next, now)?;
    Ok(())
}

#[cfg(test)]
mod tests;
