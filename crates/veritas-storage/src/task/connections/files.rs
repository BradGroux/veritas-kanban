//! Recompute eligible file editions under the issuing browser's authority.

use base64::{Engine as _, engine::general_purpose::STANDARD};

use super::*;

pub struct ConnectionFiles {
    pub listing: Value,
    pub attachment: Option<Value>,
}

struct File {
    name: String,
    fingerprint: String,
    size: usize,
    slot: Option<usize>,
}

pub(super) fn inspect(
    tx: &Transaction<'_>,
    identity: &Caller,
    job_id: Uuid,
    selected: Option<&str>,
    now: i64,
) -> Result<ConnectionFiles, TaskError> {
    hosted::issuer(tx, identity, now).map_err(|error| match error {
        TaskError::Denied(_) | TaskError::Unauthenticated => reconnect(),
        other => other,
    })?;
    let grant = grant(tx, identity.grant)?;
    if grant.state != "active"
        || paused(tx)?
        || grant.generation != identity.generation
        || grant.policy.expires <= now
    {
        return Err(conflict("Resume the current connection first."));
    }
    if grant.policy.action == "project.summary" {
        return Err(TaskError::Denied(
            "This connection can only read project counts.",
        ));
    }
    if grant.policy.action == "brief.review" {
        return Err(TaskError::Denied("Brief checks share field names only."));
    }
    if grant.policy.action == "demo.record" {
        return Err(TaskError::Denied("Recording stays in VERITAS."));
    }
    let missing = || conflict("Open an active task from this connection.");
    let receipt = runs::job(tx, grant.id, job_id).map_err(|error| {
        if error == UNAVAILABLE {
            missing()
        } else {
            error
        }
    })?;
    let task_id = runs::receipt_task(&receipt.receipt["result"]).ok_or_else(missing)?;
    if receipt.status() != "succeeded" {
        return Err(missing());
    }
    let p = safe_number(&grant.policy.project)?;
    let board = records::read(tx)?.unwrap_or(Value::Null);
    let task = board["tasks"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|task| {
            task["id"] == task_id
                && task["p"] == p
                && task["bin"].as_str().unwrap_or_default().is_empty()
        })
        .filter(|_| project(&board, p).is_some())
        .ok_or_else(missing)?;
    let mut files = Vec::new();
    if task["s"] == 3
        && task["decision"] == "Approved"
        && let Some(output) = task["output"]
            .as_str()
            .filter(|value| !value.trim().is_empty())
        && let Some(events) = task["events"].as_array()
        && let Some(index) = events.iter().rposition(|event| event[3] == "decision")
    {
        let event = &events[index];
        let approved = event[1]
            .as_str()
            .is_some_and(|label| label == "Approved" || label.starts_with("Approved ·"));
        if approved && event[4] == veritas_core::planning::review_evidence(task) {
            files.push(File {
                name: format!("VK-{task_id}-approved.txt"),
                fingerprint: local_worker::hash(&json!(["approved", task_id, index, event])),
                size: output.len(),
                slot: None,
            });
        }
    }
    for (slot, source) in task["sources"].as_array().into_iter().flatten().enumerate() {
        if let (Some(name), Some(bytes)) = (source["name"].as_str(), source["bytes"].as_str())
            && let Ok(decoded) = STANDARD.decode(bytes)
        {
            files.push(File {
                name: name.into(),
                fingerprint: local_worker::hash(&json!([task_id, slot, name, bytes])),
                size: decoded.len(),
                slot: Some(slot),
            });
        }
    }
    let listing = files
        .iter()
        .map(|file| {
            let mut public =
                json!({"name":file.name,"size":file.size,"fingerprint":file.fingerprint});
            if let Some(slot) = file.slot {
                public["index"] = json!(slot);
            } else {
                public["output"] = json!(true);
            }
            public
        })
        .collect::<Vec<_>>();
    let attachment = selected
        .and_then(|selected| files.iter().find(|file| file.fingerprint == selected))
        .map(|file| {
            let bytes = file.slot.map_or_else(
                || STANDARD.encode(task["output"].as_str().unwrap_or_default()),
                |slot| {
                    task["sources"][slot]["bytes"]
                        .as_str()
                        .unwrap_or_default()
                        .to_owned()
                },
            );
            json!({"name":file.name,"bytes":bytes})
        });
    Ok(ConnectionFiles {
        listing: json!({"caller":grant.policy.caller,"task":task_id,"files":listing,"shared":selected}),
        attachment,
    })
}

impl Store {
    pub fn preview_connection_files(
        &self,
        identity: &Caller,
        job: Uuid,
        selected: Option<&str>,
        now: i64,
    ) -> Result<ConnectionFiles, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        inspect(&tx, identity, job, selected, now)
    }
}
