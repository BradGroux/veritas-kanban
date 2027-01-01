//! Only a host-resolved proof may edit a task's linked commit history.
use super::*;

#[derive(Serialize)]
pub struct GitEdit {
    pub revision: i64,
    pub version: i64,
    pub task: i64,
    pub project: i64,
    pub hash: String,
    pub link: Option<Commit>,
}
#[derive(Serialize)]
pub struct Commit {
    pub date: String,
    pub repo: Option<String>,
}

pub(super) fn protect(previous: Option<&Value>, next: &Value) -> Result<(), TaskError> {
    let mut prior = std::collections::HashMap::new();
    if let Some(tasks) = previous.and_then(|v| v["tasks"].as_array()) {
        for t in tasks {
            prior.insert(t["id"].as_i64(), t);
        }
    }
    for t in next["tasks"].as_array().ok_or(TaskError::Conflict)? {
        let old = prior
            .get(&t["id"].as_i64())
            .copied()
            .unwrap_or(&Value::Null);
        let start = old["events"].as_array().map_or(0, Vec::len);
        if old.get("commits") != t.get("commits")
            || t["events"]
                .as_array()
                .is_some_and(|events| events.iter().skip(start).any(|event| event[3] == "git"))
        {
            return Err(TaskError::Denied("Use Git to change commit evidence."));
        }
    }
    Ok(())
}

/// The event time format the browser writes.
pub(super) fn timestamp(now: i64) -> Result<String, TaskError> {
    let at = time::OffsetDateTime::from_unix_timestamp_nanos(i128::from(now) * 1_000_000)
        .map_err(|_| TaskError::Conflict)?;
    Ok(format!(
        "{}T{:02}:{:02}:{:02}.{:03}Z",
        at.date(),
        at.hour(),
        at.minute(),
        at.second(),
        at.millisecond()
    ))
}

impl GitEdit {
    pub(super) fn apply(
        self,
        tx: &Connection,
        current: &Actor,
        old: Option<&Value>,
        now: i64,
    ) -> Result<Value, TaskError> {
        if current.slot != 0 || current.role != "owner" || identity::state_team(tx)?.is_some() {
            return Err(TaskError::Denied("Local owner required."));
        }
        let missing = TaskError::Missing("Open an active task.");
        let mut board = old.cloned().ok_or_else(|| missing.clone())?;
        let pos = board["tasks"]
            .as_array()
            .and_then(|tasks| {
                tasks.iter().position(|t| {
                    t["id"] == self.task
                        && t["p"] == self.project
                        && t["bin"] == ""
                        && board::visible_task(&board, t)
                })
            })
            .ok_or(missing)?;
        let task = &mut board["tasks"][pos];
        if task.get("commits").is_none() {
            task["commits"] = json!([])
        }
        let links = task["commits"].as_array_mut().ok_or(TaskError::Conflict)?;
        let found = links.iter().position(|item| item["hash"] == self.hash);
        let action = if let Some(proof) = self.link {
            if found.is_some() {
                return Err(TaskError::InvalidInput("Already linked."));
            }
            if !matches!(self.hash.len(), 40 | 64)
                || !self
                    .hash
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
            {
                return Err(TaskError::InvalidInput("Choose a commit object."));
            }
            let mut item = json!({"hash":self.hash,"date":proof.date,"project":self.project});
            if let Some(repo) = proof.repo {
                item["repo"] = json!(repo)
            }
            links.push(item);
            "Linked"
        } else {
            links.remove(found.ok_or(TaskError::Missing("Commit no longer linked."))?);
            "Unlinked"
        };
        let date = timestamp(now)?;
        task["events"]
            .as_array_mut()
            .ok_or(TaskError::Conflict)?
            .push(json!([
                current.slot,
                format!("{action} commit {}", self.hash),
                date,
                "git"
            ]));
        Ok(board)
    }
}
impl Store {
    pub fn link_evidence(
        &self,
        actor: Uuid,
        hash: &str,
        now: i64,
        edit: GitEdit,
    ) -> Result<Receipt, TaskError> {
        self.apply_edit(
            actor,
            hash,
            now,
            Edit::Git(edit, Uuid::new_v4()),
            |_| Ok(()),
        )
    }
}
