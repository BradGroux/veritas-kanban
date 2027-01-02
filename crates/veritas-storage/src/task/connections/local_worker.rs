//! Connection Settings adapter for the installed read-only checklist runner.

use sha2::{Digest, Sha256};
use std::{io::Read, os::unix::fs::OpenOptionsExt, path::Path};

use super::*;
use crate::task::jobs::{Input, MAX_INPUT_UNITS, MAX_OUTPUT_BYTES, MAX_PARALLEL, MAX_RUN_MILLIS};

const BUILTIN: &str = "Open items";
pub const CHECKLIST_READER: &str = "Checklist reader";
const ACTION: &str = "work.run";
const CHANGED: &str = "Preview the current checklist again.";
const LIMIT: &str = "Check the worker limit and earlier requests.";

pub fn approved_checklist_adapter(path: &Path) -> bool {
    if !path.is_absolute() {
        return false;
    }
    let Ok(file) = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
    else {
        return false;
    };
    if file
        .metadata()
        .ok()
        .is_none_or(|meta| !meta.is_file() || meta.len() > 16_000)
    {
        return false;
    }
    let mut bytes = Vec::new();
    file.take(16_001).read_to_end(&mut bytes).is_ok()
        && bytes == include_bytes!("../../../../../docs/v7/examples/open_items.py").as_slice()
}

fn installed(name: &str, routes: &[String]) -> bool {
    name == BUILTIN || (name == CHECKLIST_READER && routes.iter().any(|route| route == name))
}

pub(super) fn hash(value: &Value) -> String {
    format!("{:x}", Sha256::digest(value.to_string()))
}

fn library_action(board: &Value, slot: i64) -> Option<&str> {
    let index = usize::try_from(slot).ok()?;
    let action = board["actions"].get(index)?;
    if action["runner"] != "checklist.open"
        || action["effect"] != "Read only"
        || board["removedActions"]
            .as_array()
            .is_some_and(|values| values.contains(&json!(slot)))
    {
        return None;
    }
    action["name"].as_str()
}

fn name_for_policy<'a>(board: &'a Value, policy: &Policy) -> Result<Option<&'a str>, TaskError> {
    policy
        .extra
        .get("libraryAction")
        .map(|value| {
            value
                .as_i64()
                .and_then(|slot| library_action(board, slot))
                .ok_or_else(|| {
                    conflict(
                        "This Library action changed or was removed. Connect its current edition.",
                    )
                })
        })
        .transpose()
}

pub(super) fn owner(
    tx: &Transaction<'_>,
    owner: &Owner,
    input: &Value,
    now: i64,
    routes: &[String],
    worker_slot: bool,
) -> Result<Value, TaskError> {
    let board = records::read(tx)?.unwrap_or(Value::Null);
    let command = input["command"].as_str().ok_or(INVALID)?;
    if command == "workers" {
        let actions = board["actions"]
            .as_array()
            .into_iter()
            .flatten()
            .enumerate()
            .filter_map(|(slot, _)| {
                let name = library_action(&board, slot as i64)?;
                Some(json!({"slot":slot,"name":name}))
            })
            .collect::<Vec<_>>();
        let names = [BUILTIN, CHECKLIST_READER]
            .into_iter()
            .filter(|name| installed(name, routes))
            .collect::<Vec<_>>();
        return Ok(json!({"names":names,"actions":actions}));
    }
    if command == "addWorker" {
        let worker = input["worker"]
            .as_str()
            .filter(|name| installed(name, routes))
            .ok_or_else(|| conflict("Choose an installed checklist worker."))?;
        let p = input["project"].as_i64().ok_or(INVALID)?;
        let label = project(&board, p).ok_or_else(|| conflict("Choose an active project."))?;
        if input["label"] != label {
            return Err(conflict("Check the project name again."));
        }
        let mut policy = json!({"caller":worker,"project":p.to_string(),"action":ACTION,"edition":"1",
            "fields":["text","consent"],"expires":now+900_000,"maxRequests":10,"maxConcurrent":1,
            "maxMillis":MAX_RUN_MILLIS,"maxCents":0,"approval":false});
        if let Some(slot) = input.get("libraryAction") {
            policy["libraryAction"] = slot.clone();
        }
        let validated: Policy = parse(policy.clone())?;
        name_for_policy(&board, &validated)?;
        let grant_id = Uuid::new_v4();
        tx.execute("INSERT INTO connection_grants(id,workspace,policy,state,generation) VALUES(?1,?2,?3,'paused',1)",
            params![grant_id.to_string(),workspace(tx)?,policy.to_string()])?;
        return grant_status(tx, &grant(tx, grant_id)?);
    }
    let grant = grant(tx, id(input, "grantId")?)?;
    if grant.policy.action != ACTION || !installed(&grant.policy.caller, routes) {
        return Err(conflict("Choose an installed checklist worker."));
    }
    if grant.state != "active" || paused(tx)? || grant.policy.expires <= now {
        return Err(conflict(LIMIT));
    }
    let label = project(&board, safe_number(&grant.policy.project)?)
        .ok_or_else(|| conflict("Choose an active project."))?;
    let action = name_for_policy(&board, &grant.policy)?;
    let work: Input = parse(input["input"].clone())?;
    if !(1..=MAX_INPUT_UNITS).contains(&work.text.encode_utf16().count()) {
        return Err(conflict(CHANGED));
    }
    let mut preview = json!({"input":work,"identity":{"grantId":grant.id,"caller":grant.policy.caller,"generation":grant.generation,"project":grant.policy.project},
        "profile":{"name":grant.policy.caller,"version":1,"actions":["checklist.open"],"cancel":true,"maxBytes":MAX_OUTPUT_BYTES,"cents":0},
        "edition":"1","expires":grant.policy.expires,"limit":grant.policy.max_millis});
    let library = grant
        .policy
        .extra
        .get("libraryAction")
        .and_then(|slot| board["actions"].get(usize::try_from(slot.as_u64()?).ok()?));
    let consent = hash(&json!([preview, label, library]));
    if command == "previewWorker" {
        check_capacity(tx, &grant, now)?;
        preview["consent"] = json!(consent);
        preview["label"] = json!(label);
        preview["until"] = json!(grant.policy.expires.min(now + 60_000));
        if let Some(name) = action {
            preview["actionName"] = json!(name);
        }
        return Ok(preview);
    }
    let key = id(input, "id")?;
    let grant_id = grant.id.to_string();
    let work_hash = hash(&json!(work.text));
    // Store only a per-receipt digest of the session, along with its expiry.
    // An old receipt without this binding remains available in history only.
    let browser = hash(&json!([owner.session, key]));
    let prior: Option<String> = tx
        .query_row(
            "SELECT id FROM connection_jobs WHERE grant_id=?1 AND request_key=?2",
            params![grant_id, key.to_string()],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(prior) = prior {
        let job_id = Uuid::parse_str(&prior).map_err(|_| crate::Error::InvalidIdentity)?;
        let current = runs::job(tx, grant.id, job_id)?;
        if current.request["owner"] != owner.id.to_string()
            || current.request["browser"] != browser
            || !current.request["until"]
                .as_i64()
                .is_some_and(|until| until > now)
        {
            return Err(conflict(CHANGED));
        }
        if current.request["fields"]["consent"] != consent
            || current.request["fields"]["text"] != work_hash
        {
            return Err(conflict("Confirm the current work and destination."));
        }
        return Ok(json!({"job":current.receipt}));
    }
    crate::task::retention::reject_used(tx, &grant_id, &key.to_string())?;

    let confirmation = &input["_workerConfirmation"];
    let until = confirmation["expires"]
        .as_i64()
        .filter(|until| *until > now && *until <= grant.policy.expires && *until <= now + 60_000)
        .ok_or_else(|| conflict(CHANGED))?;
    if confirmation["fingerprint"] != consent {
        return Err(conflict("Confirm the current work and destination."));
    }
    if !worker_slot {
        return Err(conflict(LIMIT));
    }
    check_capacity(tx, &grant, now)?;
    let fields = std::collections::BTreeMap::from([
        ("text".to_owned(), work_hash),
        ("consent".to_owned(), consent),
    ]);
    let fingerprint = model::fingerprint(
        &grant.policy.project,
        ACTION,
        &grant.policy.edition,
        &fields,
    );
    let request = json!({"key":key,"project":grant.policy.project,"action":ACTION,"edition":grant.policy.edition,
        "fields":fields,"owner":owner.id,"browser":browser,"until":until});
    let job = Uuid::new_v4();
    let deadline = (now + grant.policy.max_millis).min(grant.policy.expires);
    tx.execute("INSERT INTO connection_jobs(id,grant_id,request_key,fingerprint,edition,status,created,deadline,request)
         VALUES(?1,?2,?3,?4,?5,'running',?6,?7,?8)",
        params![job.to_string(),grant_id,key.to_string(),fingerprint.as_slice(),grant.policy.edition,now,deadline,request.to_string()])?;
    tx.execute(
        "UPDATE connection_grants SET used=used+1 WHERE id=?1",
        [grant_id],
    )?;
    Ok(
        json!({"job":runs::job(tx,grant.id,job)?.receipt,"_workerPayload":work,"_generation":grant.generation,"_workerName":grant.policy.caller}),
    )
}

fn check_capacity(tx: &Connection, grant: &Grant, now: i64) -> Result<(), TaskError> {
    if active(tx, Some(grant.id))? > 0
        || grant.used >= grant.policy.max_requests
        || active_worker_slots(tx, &workspace(tx)?, now)? >= MAX_PARALLEL
    {
        return Err(conflict(LIMIT));
    }
    Ok(())
}

pub(in crate::task) fn active_worker_slots(
    db: &Connection,
    workspace: &str,
    now: i64,
) -> Result<i64, TaskError> {
    // Both admission paths call this inside their write transaction. An
    // uncertain result still holds its own grant/task, but needs no executor.
    Ok(db.query_row(
        "SELECT
            (SELECT count(*) FROM worker_jobs j
             JOIN worker_job_attempts a ON a.id=j.attempt AND a.job=j.id
             WHERE j.workspace=?1 AND j.status IN ('leased','running')
               AND a.deadline>?2 AND j.expires>?2)
          + (SELECT count(*) FROM connection_jobs j
             JOIN connection_grants g ON g.id=j.grant_id
             WHERE g.workspace=?1 AND g.state='active' AND json_extract(g.policy,'$.action')='work.run'
               AND j.status='running' AND j.deadline>?2)
          + (SELECT count(*) FROM agent_runs WHERE finished IS NULL AND deadline>?2)",
        params![workspace, now],
        |row| row.get(0),
    )?)
}

pub(super) fn finish(
    tx: &Transaction<'_>,
    identity: &Owner,
    grant_id: Uuid,
    job_id: Uuid,
    generation: i64,
    output: Option<String>,
    now: i64,
) -> Result<Value, TaskError> {
    let grant = grant(tx, grant_id)?;
    let current = runs::job(tx, grant_id, job_id)?;
    if current.request["owner"] != identity.id.to_string() || grant.policy.action != ACTION {
        return Err(OWNER);
    }
    let active = owner_session_valid(tx, identity, now)?
        && grant.state == "active"
        && !paused(tx)?
        && grant.generation == generation
        && grant.policy.expires > now
        && current.receipt["deadline"]
            .as_i64()
            .is_some_and(|deadline| deadline > now)
        && current.status() == "running";
    let output = output.filter(|value| active && value.len() <= MAX_OUTPUT_BYTES as usize);
    let (status, digest) = match &output {
        Some(text) => (
            "succeeded",
            Some(hash(&json!({"attempt":job_id,"output":text}))),
        ),
        None => ("uncertain", None),
    };
    tx.execute(
        "UPDATE connection_jobs SET status=?2,result=?3 WHERE id=?1 AND status='running'",
        params![job_id.to_string(), status, digest],
    )?;
    let mut result = json!({"job":runs::job(tx,grant_id,job_id)?.receipt});
    if let Some(output) = output {
        result["output"] = json!(output);
    }
    Ok(result)
}

fn owner_session_valid(tx: &Connection, identity: &Owner, now: i64) -> Result<bool, TaskError> {
    Ok(session(tx, &identity.session, now)?
        .is_some_and(|actor| actor.id == identity.id && actor.role == "owner"))
}
