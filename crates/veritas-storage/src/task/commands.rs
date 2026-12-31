//! Keep reads and commands bound to the authenticated server workspace.
use super::*;
use board::{BoardError, Person};

#[derive(Clone)]
pub struct Command {
    pub(super) mutation: Uuid,
    pub(super) revision: i64,
    pub(super) version: i64,
    pub(super) body: Value,
}

const INVALID: TaskError = TaskError::InvalidInput("Invalid request.");

impl From<BoardError> for TaskError {
    fn from(error: BoardError) -> Self {
        Self::Board(error.status, error.message)
    }
}

pub(super) fn people(users: &[Actor]) -> Vec<Person> {
    users
        .iter()
        .map(|u| Person {
            id: u.id.to_string(),
            role: u.role.clone(),
            username: u.username.clone(),
        })
        .collect()
}

// Keep the strict discriminated shapes accepted by the reference routes.
// In particular, a client cannot add executor or workflow fields to a quick task.
fn check_shape(action: &str, input: &Value) -> Result<(), TaskError> {
    let fields: &[&str] = match action {
        "read" => &["resource"],
        "apply-plan" => &["task", "edition", "selected"],
        "undo-plan" => &["task", "receipt"],
        "preview-plan" | "list" | "archive" | "restore" | "backlog" | "board" => &["task"],
        "edit" | "assign" => &["task", "patch"],
        "add" | "remove" => &["task", "link"],
        "initialize" => &["project", "type"],
        "replace" => &["resource", "patch"],
        "create" => &[
            "title", "project", "type", "backlog", "priority", "desc", "date", "checks",
        ],
        _ => return Err(INVALID),
    };
    let writing = !matches!(action, "read" | "list" | "preview-plan");
    for key in input.as_object().ok_or(INVALID)?.keys().map(String::as_str) {
        if !(matches!(key, "action" | "workspace")
            || fields.contains(&key)
            || writing && matches!(key, "mutation" | "version" | "revision"))
        {
            return Err(INVALID);
        }
    }
    Ok(())
}

impl Store {
    pub fn board_request(
        &self,
        actor: Uuid,
        hash: &str,
        now: i64,
        route: &str,
        input: Value,
    ) -> Result<Value, TaskError> {
        let workspace = self.registered_workspace()?;
        if input["workspace"] != workspace.to_string() {
            return Err(TaskError::Missing("Unknown workspace."));
        }
        let action = input["action"].as_str().ok_or(INVALID)?;
        check_shape(action, &input)?;
        match (route, action) {
            ("workspace", "preview-plan") => self.plan_preview(actor, hash, now, &input),
            ("workspace", "read") | ("tasks" | "assignments" | "links", "list") => {
                let state = self.preview_state_authorized(actor, hash, now)?;
                let mut reply = json!({"revision":state.revision,"version":state.version});
                if route == "workspace" {
                    let resource = input["resource"].as_str().ok_or(INVALID)?;
                    reply["workspace"] = json!(workspace);
                    reply["resource"] = json!(resource);
                    reply["data"] = board::resource(resource, state.shared.as_ref())?;
                } else {
                    let task = input["task"]
                        .as_i64()
                        .filter(|id| (0..=MAX_NUMBER).contains(id))
                        .ok_or(INVALID)?;
                    let board = state
                        .shared
                        .as_ref()
                        .ok_or(TaskError::Missing("Task unavailable."))?;
                    if route == "links" {
                        reply["links"] = json!(board::connections(board, task)?);
                    } else {
                        reply["workspace"] = json!(workspace);
                        reply["task"] = json!(task);
                        let fields = if route == "tasks" {
                            board::task_fields(board, task)?
                        } else {
                            board::assignments(board, task, &people(&state.accounts))?
                        };
                        reply
                            .as_object_mut()
                            .unwrap()
                            .extend(fields.as_object().ok_or(Error::StoreUnavailable)?.clone());
                    }
                }
                Ok(reply)
            }
            ("tasks", "edit")
            | ("assignments", "assign")
            | ("links", "add" | "remove")
            | (
                "workspace",
                "apply-plan" | "undo-plan" | "initialize" | "create" | "replace" | "archive"
                | "restore" | "backlog" | "board",
            ) => {
                let command = Command {
                    mutation: Uuid::parse_str(input["mutation"].as_str().ok_or(INVALID)?)
                        .map_err(|_| INVALID)?,
                    revision: input["revision"]
                        .as_i64()
                        .filter(|v| (0..=MAX_NUMBER).contains(v))
                        .ok_or(INVALID)?,
                    version: input["version"]
                        .as_i64()
                        .filter(|v| (0..=MAX_NUMBER).contains(v))
                        .ok_or(INVALID)?,
                    body: input,
                };
                Ok(json!(self.apply_edit(
                    actor,
                    hash,
                    now,
                    Edit::Command(command),
                    |_| Ok(())
                )?))
            }
            _ => Err(INVALID),
        }
    }

    pub fn registered_workspace(&self) -> Result<Uuid, TaskError> {
        let db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        read_uuid(db.query_row("SELECT id FROM preview_workspace", [], |r| r.get(0))?)
    }
}
