//! A Caller proposes a question; only the owner who can review selects seats.

use super::*;
use veritas_core::review::{self, Context};

pub(super) const FIELDS: &[&str] = &["revision", "task", "question"];

struct ReviewScope<'a> {
    workspace: String,
    accounts: Vec<Value>,
    board: &'a Value,
    actor: String,
    revision: i64,
    now: i64,
}

impl<'a> ReviewScope<'a> {
    fn new(tx: &Connection, board: &'a Value, actor: Uuid, now: i64) -> Result<Self, TaskError> {
        Ok(Self {
            workspace: workspace(tx)?,
            accounts: super::super::identity::accounts(tx)?
                .into_iter()
                .map(|a| json!(a))
                .collect(),
            actor: actor.to_string(),
            board,
            revision: revision(tx)?,
            now,
        })
    }

    fn context(&self) -> Context<'_> {
        Context {
            workspace: &self.workspace,
            board: self.board,
            accounts: &self.accounts,
            profiles: &[],
            actor: &self.actor,
            revision: self.revision,
            now: self.now,
        }
    }

    fn round(
        &self,
        tx: &Connection,
        task: i64,
        id: Option<Uuid>,
    ) -> Result<Option<Value>, TaskError> {
        let encoded=tx.query_row("SELECT data FROM preview_rounds WHERE workspace=?1 AND task=?2 AND (?3 IS NULL OR id=?3) ORDER BY seq DESC LIMIT 1",
            params![self.workspace,task,id.map(|id|id.to_string())],|row|row.get::<_,String>(0)).optional()?;
        encoded
            .map(|value| {
                serde_json::from_str(&value).map_err(|_| crate::Error::InvalidIdentity.into())
            })
            .transpose()
    }
}

pub(super) fn normalize(
    fields: &mut std::collections::BTreeMap<String, String>,
) -> Result<(), TaskError> {
    if fields.len() != FIELDS.len() {
        return Err(INVALID);
    }
    for key in FIELDS {
        let value = fields.get_mut(*key).ok_or(INVALID)?;
        if *key == "question" {
            let trimmed = value.trim();
            if trimmed.is_empty() || trimmed.encode_utf16().count() > 2000 {
                return Err(INVALID);
            }
            *value = trimmed.to_owned();
        } else if safe_number(value).is_err() || (*key == "task" && value == "0") {
            return Err(INVALID);
        }
    }
    Ok(())
}

pub(super) fn preview(
    tx: &Connection,
    board: &Value,
    task: &Value,
    actor: Uuid,
    question: &Value,
    now: i64,
) -> Result<Value, TaskError> {
    let id = task["id"].as_i64().ok_or(INVALID)?;
    let scope = ReviewScope::new(tx, board, actor, now)?;
    let latest = scope.round(tx, id, None)?;
    let input = json!({"workspace":scope.workspace,"apiVersion":1,"command":"read","task":id});
    let read = review::command(&scope.context(), &input, latest.as_ref(), None, &mut || {
        Uuid::new_v4().to_string()
    })?
    .reply;
    let draft = task["briefs"]
        .as_array()
        .into_iter()
        .flatten()
        .rfind(|row| row["kind"] == "draft");
    let choices=scope.accounts.iter().enumerate()
        .filter(|(slot,account)|task["owner"]!=*slot && draft.is_none_or(|row|row["actor"]!=*slot)
            && matches!(account["role"].as_str(),Some("owner"|"admin"|"member"|"reviewer")))
        .map(|(_,account)|json!({"id":account["id"],"name":account["name"],"username":account["username"]}))
        .collect::<Vec<_>>();
    let blocked = if read["canOwn"] != true {
        "Only the assigned reviewer can open a round. Check the task assignment."
    } else if !read["current"].is_null() {
        "This task already has a review. Open Results to continue it."
    } else if read["resultReady"] != true {
        "Add a result and 1 to 200 checks before requesting a review."
    } else if choices.len() < 2 {
        "Two eligible reviewers are required."
    } else {
        ""
    };
    if !blocked.is_empty() {
        return Ok(json!({"question":question,"blocked":blocked,"choices":[]}));
    }
    let material = review::material(board, task)?;
    let checks = material["checks"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|check| check["title"].clone())
        .collect::<Vec<_>>();
    Ok(
        json!({"question":question,"blocked":"","choices":choices,"output":task["output"],"checks":checks}),
    )
}

pub(super) fn open(
    tx: &Connection,
    board: &Value,
    actor: Uuid,
    job: Uuid,
    item: &Value,
    choice: &Value,
    now: i64,
) -> Result<String, TaskError> {
    if let Some(blocked) = item["quorum"]["blocked"]
        .as_str()
        .filter(|value| !value.is_empty())
    {
        return Err(TaskError::Board(409, blocked.into()));
    }
    if choice.as_object().is_none_or(|obj| obj.len() != 2) {
        return Err(INVALID);
    }
    let task = item["task"].as_i64().ok_or(INVALID)?;
    let scope = ReviewScope::new(tx, board, actor, now)?;
    if scope.round(tx, task, None)?.is_some() {
        return Err(conflict(
            "This task already has a review. Open Results to continue it.",
        ));
    }
    let input = json!({"workspace":scope.workspace,"apiVersion":1,"command":"open","task":task,"mode":"result",
        "previous":null,"revision":item["revision"],"question":item["quorum"]["question"],
        "seats":choice["seats"],"deadline":choice["deadline"]});
    let update = review::command(&scope.context(), &input, None, None, &mut || {
        job.to_string()
    })?;
    let [round] = update.rounds.as_slice() else {
        return Err(crate::Error::InvalidIdentity.into());
    };
    if round["id"] != job.to_string() {
        return Err(crate::Error::InvalidIdentity.into());
    }
    tx.execute(
        "INSERT INTO preview_rounds(workspace,task,id,data) VALUES(?1,?2,?3,?4)",
        params![scope.workspace, task, job.to_string(), round.to_string()],
    )?;
    Ok(format!("Review opened for VK-{task}"))
}

pub(super) fn reconcile(
    tx: &Connection,
    board: &Value,
    actor: Uuid,
    job: Uuid,
    request: &Value,
    now: i64,
) -> Result<String, TaskError> {
    let task = request["fields"]["task"]
        .as_str()
        .and_then(|v| safe_number(v).ok())
        .ok_or(INVALID)?;
    let scope = ReviewScope::new(tx, board, actor, now)?;
    let round = scope
        .round(tx, task, Some(job))?
        .ok_or_else(|| conflict("Check the original review before continuing."))?;
    if request["approver"] != actor.to_string()
        || round["owner"] != actor.to_string()
        || round["mode"] != "result"
        || round["question"] != request["fields"]["question"]
    {
        return Err(conflict("Check the original review before continuing."));
    }
    Ok(format!("Review opened for VK-{task}"))
}
