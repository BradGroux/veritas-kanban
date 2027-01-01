//! Durable pull, acknowledgement and retry for project-scoped journal events.

use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;

use super::*;

pub(super) const KINDS: &[&str] = &[
    "agent.completed",
    "agent.failed",
    "approval.requested",
    "project.blocked",
    "document.ready",
    "demo.ready",
    "task.created",
    "task.completed",
    "review.requested",
    "review.changed",
];

#[derive(Deserialize, Serialize)]
struct Stream {
    epoch: String,
    cursor: i64,
    events: Vec<String>,
    history: Vec<Delivery>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Delivery {
    seq: i64,
    types: Vec<String>,
    task: i64,
    revision: i64,
    at: i64,
    origin: String,
    attempts: i64,
    #[serde(default, skip_serializing_if = "zero")]
    manual: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    deferred: Option<bool>,
    next: i64,
    first_failure: Option<i64>,
    status: String,
}

fn zero(value: &i64) -> bool {
    *value == 0
}

fn epoch(tx: &Connection) -> Result<String, TaskError> {
    Ok(tx.query_row("SELECT epoch FROM preview_stream", [], |row| row.get(0))?)
}

pub(super) fn start(tx: &Connection, input: &Value) -> Result<Value, TaskError> {
    let events: Vec<String> = parse(input["events"].clone())?;
    if events.is_empty()
        || events.len() > KINDS.len()
        || events.iter().any(|event| !KINDS.contains(&event.as_str()))
    {
        return Err(INVALID);
    }
    let stream = Stream {
        epoch: epoch(tx)?,
        cursor: tx.query_row(
            "SELECT coalesce(max(seq),0) FROM preview_journal",
            [],
            |row| row.get(0),
        )?,
        events,
        history: Vec::new(),
    };
    Ok(json!(stream))
}

fn load(tx: &Connection, grant: &Grant) -> Result<Stream, TaskError> {
    let stream: Stream = parse(
        grant
            .policy
            .extra
            .get("subscription")
            .cloned()
            .unwrap_or_default(),
    )?;
    if stream.epoch != epoch(tx)? {
        return Err(TaskError::Board(
            410,
            "The workspace was restored. Create a new subscription.".into(),
        ));
    }
    Ok(stream)
}

fn persist(tx: &Connection, grant: &Grant, stream: &Stream) -> Result<(), TaskError> {
    let mut policy = json!(grant.policy);
    policy["subscription"] = json!(stream);
    tx.execute(
        "UPDATE preview_connection_grants SET policy=?2,used=?3 WHERE id=?1",
        params![
            grant.id.to_string(),
            policy.to_string(),
            stream.history.len() as i64
        ],
    )?;
    Ok(())
}

fn cursor(stream: &Stream) -> String {
    format!("{}.{}", stream.epoch, stream.cursor)
}

fn current(
    tx: &Connection,
    board: &Value,
    grant: &Grant,
    task_id: i64,
    seq: i64,
) -> Result<bool, TaskError> {
    let project_id = safe_number(&grant.policy.project)?;
    let current = board["tasks"].as_array().into_iter().flatten().any(|task| {
        task["id"] == task_id
            && task["p"] == project_id
            && task["bin"] != "archive"
            && project(board, project_id).is_some()
    });
    if !current {
        return Ok(false);
    }
    Ok(!tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM preview_journal WHERE task=?1 AND seq>?2 AND json_type(delta,'$.p') IS NOT NULL)",
        params![task_id,seq],|row| row.get::<_,bool>(0),
    )?)
}

fn ready_kind(
    board: &Value,
    task: i64,
    delta: &Value,
    accounts: &[Value],
    now: i64,
) -> Option<&'static str> {
    let index = usize::try_from(delta["galleryEntry"][1].as_i64()?)
        .ok()?
        .checked_sub(1)?;
    let entry = veritas_core::delivery::active_gallery_entry(board, index)?;
    if entry["task"] != task {
        return None;
    }
    let task = veritas_core::delivery::current_task(board, entry, accounts, now)?;
    let recording = task["output"]
        .as_str()
        .and_then(|value| value.rsplit_once("\n\nRecording · "))
        .is_some_and(|(_, hash)| {
            hash.len() == 64
                && hash
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        });
    Some(if recording {
        "demo.ready"
    } else {
        "document.ready"
    })
}

fn awaiting(board: &Value, task: i64, delta: &Value) -> bool {
    let current = board["tasks"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|row| row["id"] == task)
        .and_then(|row| row["briefs"].as_array()?.last());
    let (new, old) = (&delta["briefs"][1], &delta["briefs"][0]);
    let latest = new.as_array().and_then(|rows| rows.last());
    let earlier = old.as_array().and_then(|rows| rows.last());
    let submission = delta["briefSubmission"][1].as_i64().or_else(|| {
        latest.filter(|entry| entry["kind"] == "submit" && Some(*entry) != earlier)?["edition"]
            .as_i64()
    });
    current.is_some_and(|brief| {
        brief["kind"] == "submit" && submission.is_some() && brief["edition"].as_i64() == submission
    })
}

fn kinds(
    board: &Value,
    task: i64,
    created: bool,
    delta: &Value,
    accounts: &[Value],
    now: i64,
) -> Vec<&'static str> {
    let mut types = Vec::new();
    if delta["newlyBlocked"][1] == 1 {
        types.push("project.blocked");
    }
    if let Some(kind) = ready_kind(board, task, delta, accounts, now) {
        types.push(kind);
    }
    match delta["agentStatus"][1].as_str() {
        Some("completed") => types.push("agent.completed"),
        Some("failed") => types.push("agent.failed"),
        _ => {}
    }
    if awaiting(board, task, delta) {
        types.push("approval.requested");
    }
    if created {
        types.push("task.created");
    }
    if delta["s"][1] == 3 {
        types.push("task.completed");
    }
    if delta["s"][1] == 2 {
        types.push("review.requested");
    }
    if !created && (delta.get("decision").is_some() || delta["s"][0] == 2) {
        types.push("review.changed");
    }
    types
}

fn accounts(tx: &Connection) -> Result<Vec<Value>, TaskError> {
    Ok(super::super::identity::accounts(tx)?
        .into_iter()
        .map(|actor| {
            json!({
                "id":actor.id,"username":actor.username,"role":actor.role
            })
        })
        .collect())
}

fn next(
    tx: &Connection,
    board: &Value,
    grant: &Grant,
    stream: &mut Stream,
    now: i64,
) -> Result<(Option<Delivery>, bool), TaskError> {
    let accounts = accounts(tx)?;
    let mut query=tx.prepare("SELECT seq,revision,task,at,origin,created,delta FROM preview_journal WHERE seq>?1 ORDER BY seq LIMIT 101")?;
    let mut rows = query.query([stream.cursor])?;
    for _ in 0..100 {
        let Some(row) = rows.next()? else {
            return Ok((None, false));
        };
        let seq = row.get(0)?;
        let revision = row.get(1)?;
        let task = row.get(2)?;
        let at = row.get(3)?;
        let origin = row.get(4)?;
        let created = row.get(5)?;
        let delta: Value = serde_json::from_str(&row.get::<_, String>(6)?)
            .map_err(|_| crate::Error::InvalidIdentity)?;
        let types = kinds(board, task, created, &delta, &accounts, now)
            .into_iter()
            .filter(|kind| stream.events.iter().any(|event| event == kind))
            .map(str::to_owned)
            .collect::<Vec<_>>();
        if !types.is_empty() && current(tx, board, grant, task, seq)? {
            return Ok((
                Some(Delivery {
                    seq,
                    types,
                    task,
                    revision,
                    at,
                    origin,
                    attempts: 0,
                    manual: 0,
                    deferred: None,
                    next: 0,
                    first_failure: None,
                    status: "pending".into(),
                }),
                false,
            ));
        }
        stream.cursor = seq;
    }
    Ok((None, rows.next()?.is_some()))
}

fn still_valid(
    tx: &Connection,
    board: &Value,
    grant: &Grant,
    row: &Delivery,
    now: i64,
) -> Result<bool, TaskError> {
    if !current(tx, board, grant, row.task, row.seq)? {
        return Ok(false);
    }
    let constrained = row
        .types
        .iter()
        .filter(|kind| kind.ends_with(".ready") || *kind == "approval.requested")
        .collect::<Vec<_>>();
    if constrained.is_empty() {
        return Ok(true);
    }
    let raw: String = tx.query_row(
        "SELECT delta FROM preview_journal WHERE seq=?1 AND task=?2",
        params![row.seq, row.task],
        |row| row.get(0),
    )?;
    let delta = serde_json::from_str(&raw).map_err(|_| crate::Error::InvalidIdentity)?;
    let kinds = kinds(board, row.task, false, &delta, &accounts(tx)?, now);
    Ok(constrained
        .into_iter()
        .all(|kind| kinds.contains(&kind.as_str())))
}

fn fail(row: &mut Delivery, now: i64) {
    row.first_failure.get_or_insert(now);
    if row.attempts >= 4 + row.manual {
        row.status = "quarantined".into();
    }
}

fn ack(stream: &mut Stream, input: &Value, now: i64) -> Result<Value, TaskError> {
    let Some(row) = stream
        .history
        .iter_mut()
        .find(|row| input["event"] == format!("{}.{}", stream.epoch, row.seq))
    else {
        return Err(conflict("Unknown event."));
    };
    if row.status != "delivered" {
        if row.status != "pending" || input["attempt"] != row.attempts {
            return Err(conflict("Check the current delivery attempt."));
        }
        if row.deferred == Some(true) {
            if input.get("retryAfterMs").is_none() {
                return Err(conflict("This attempt was already deferred."));
            }
        } else if let Some(delay) = input.get("retryAfterMs") {
            let delay = delay
                .as_i64()
                .filter(|v| (0..=900_000).contains(v))
                .ok_or(INVALID)?;
            row.deferred = Some(true);
            fail(row, now);
            row.next = now + delay.max(1000 * (1_i64 << (row.attempts - 1).clamp(0, 3)));
        } else {
            row.status = "delivered".into();
        }
        if row.status != "pending" {
            stream.cursor = stream.cursor.max(row.seq);
        }
    }
    let status = row.status.clone();
    Ok(json!({"cursor":cursor(stream),"status":status}))
}

fn poll(
    tx: &Connection,
    board: &Value,
    grant: &Grant,
    stream: &mut Stream,
    input: &Value,
    now: i64,
    key: &str,
) -> Result<Value, TaskError> {
    if input
        .get("cursor")
        .is_some_and(|value| value != &cursor(stream))
    {
        return Err(conflict("Read the current cursor before resuming."));
    }
    let index = if let Some(index) = stream
        .history
        .iter()
        .position(|row| row.status == "pending")
    {
        let pending = &mut stream.history[index];
        if pending.next > now {
            let retry = pending.next - now;
            return Ok(json!({"cursor":cursor(stream),"retryAfterMs":retry}));
        }
        if !still_valid(tx, board, grant, pending, now)? {
            pending.status = "unavailable".into();
        } else if pending.attempts > 0 && pending.deferred != Some(true) {
            fail(pending, now);
        }
        if pending.status != "pending" {
            stream.cursor = stream.cursor.max(pending.seq);
            let status = pending.status.clone();
            return Ok(json!({"cursor":cursor(stream),"status":status}));
        }
        index
    } else {
        let (delivery, more) = next(tx, board, grant, stream, now)?;
        let Some(row) = delivery else {
            return Ok(json!({"cursor":cursor(stream),"more":more}));
        };
        if stream.history.len() as i64 >= grant.policy.max_requests {
            return Err(TaskError::Board(429, "Notification limit reached.".into()));
        }
        stream.history.push(row);
        stream.history.len() - 1
    };
    let row = &mut stream.history[index];
    row.deferred = Some(false);
    row.attempts += 1;
    row.next = now + 15000 * (1_i64 << (row.attempts - 1).clamp(0, 3));
    let mut fields = json!({});
    for field in &grant.policy.fields {
        fields[field] = json!(if field == "task" {
            row.task
        } else {
            row.revision
        });
    }
    let body=json!({
        "version":1,"id":format!("{}.{}",stream.epoch,row.seq),"receipt":format!("{}.{}",grant.id,row.seq),
        "at":row.at,"origin":row.origin,"types":row.types,"attempt":row.attempts,"fields":fields
    }).to_string();
    let mut mac = Hmac::<Sha256>::new_from_slice(key.as_bytes()).map_err(|_| INVALID)?;
    mac.update(body.as_bytes());
    let signature = mac
        .finalize()
        .into_bytes()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    Ok(json!({"cursor":cursor(stream),"body":body,"signature":signature}))
}

pub(super) fn deliver(
    tx: &Connection,
    board: &Value,
    grant: &Grant,
    input: &Value,
    code: &Caller,
    key: &str,
    now: i64,
) -> Result<Value, TaskError> {
    let mut stream = load(tx, grant)?;
    let command = input["command"].as_str().unwrap_or_default();
    let fields: &[&str] = match command {
        "discover" => &[],
        "next" => &["cursor"],
        "ack" => &["event", "attempt", "retryAfterMs"],
        _ => {
            return Err(TaskError::Denied(
                "Use the saved subscription. Ask the owner for a new one to change access.",
            ));
        }
    };
    if input.as_object().is_none_or(|body| {
        body.keys().any(|key| {
            !matches!(key.as_str(), "workspace" | "version" | "command")
                && !fields.contains(&key.as_str())
        })
    }) {
        return Err(TaskError::Denied(
            "Use the saved subscription. Ask the owner for a new one to change access.",
        ));
    }
    if command == "discover" {
        let mut output = json!({"version":1,"grantId":grant.id,"expires":grant.policy.expires,
            "project":grant.policy.project,"caller":[],"worker":[],"reviewer":[],"subscriber":stream.events,
            "fields":grant.policy.fields,"cursor":cursor(&stream)});
        if !code.confirmed {
            output["pairing"] = json!(code.pairing);
        }
        return Ok(output);
    }
    if !code.confirmed {
        return Err(TaskError::Denied(
            "Ask the owner to verify the receiving app first.",
        ));
    }
    let result = if command == "ack" {
        ack(&mut stream, input, now)?
    } else {
        poll(tx, board, grant, &mut stream, input, now, key)?
    };
    persist(tx, grant, &stream)?;
    Ok(result)
}

pub(super) fn resend(
    tx: &Connection,
    grant: &Grant,
    input: &Value,
    now: i64,
) -> Result<Value, TaskError> {
    if grant.state != "active" || paused(tx)? || grant.policy.expires <= now {
        return Err(conflict("Reconnect this subscriber."));
    }
    let mut stream = load(tx, grant)?;
    if stream.history.iter().any(|row| row.status == "pending") {
        return Err(conflict("Refresh delivery history before retrying."));
    }
    let row = stream
        .history
        .iter_mut()
        .find(|row| {
            input["seq"] == row.seq
                && input["attempt"] == row.attempts
                && row.status == "quarantined"
        })
        .ok_or_else(|| conflict("Refresh delivery history before retrying."))?;
    if row.manual >= 3 {
        return Err(conflict("Manual retry limit reached."));
    }
    row.manual += 1;
    row.status = "pending".into();
    row.deferred = Some(true);
    persist(tx, grant, &stream)?;
    Ok(json!({"status":"pending"}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn approved_task(id: i64, output: &str) -> Value {
        let mut task = json!({
            "id":id,"title":"Review artifact","desc":"","output":output,
            "owner":-1,"reviewer":0,"p":0,"type":0,"s":3,"bin":"","checks":[],
            "decision":"Approved"
        });
        let review = veritas_core::planning::review_evidence(&task);
        task["events"] =
            json!([[0,"Approved · checked","fixture time","decision",review,{"product":1}]]);
        task
    }

    #[test]
    fn replaced_gallery_delivery_is_retired_before_retry_and_replacement_is_announced_once() {
        let scratch = tempfile::tempdir().unwrap();
        let store = Store::open(scratch.path()).unwrap();
        store.preview_workspace().unwrap();
        let actor = store
            .preview_setup(
                "owner",
                "Owner",
                "fixture-password",
                "fixture-session",
                90_000,
            )
            .unwrap();
        let mut connection = store
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
            .unwrap();
        let tx = connection.transaction().unwrap();
        let append = |task, slot, now| {
            tx.execute(
                "INSERT INTO preview_journal(task,revision,actor,at,created,delta,origin) VALUES(?1,?2,?3,?2,0,?4,'human')",
                params![task, now, actor.id.to_string(), json!({"galleryEntry":[null,slot]}).to_string()],
            ).unwrap();
        };
        let grant = create_grant(
            &tx,
            &Policy {
                caller: "Fixture".into(),
                project: "0".into(),
                action: "events.read".into(),
                edition: "1".into(),
                fields: vec!["task".into()],
                expires: 90000,
                max_requests: 2,
                max_concurrent: 1,
                max_millis: 100,
                max_cents: 0,
                approval: true,
                extra: Default::default(),
            },
        )
        .unwrap();
        let mut stream = parse(start(&tx, &json!({"events":["demo.ready"]})).unwrap()).unwrap();
        let entry = |task| {
            json!({
                "actor":actor.id,"at":100,"audience":"Private fixture audience","edition":0,
                "collection":"Release","project":0,"task":task,"withdraw":false
            })
        };
        let output = format!("Private fixture content\n\nRecording · {}", "f".repeat(64));
        let mut board = json!({
            "projects":["Release"],"tasks":[approved_task(1,&output),approved_task(2,&output)],
            "gallery":[entry(1)]
        });
        let mut pull = |board: &Value, cmd: &Value, now| {
            poll(
                &tx,
                board,
                &grant,
                &mut stream,
                cmd,
                now,
                "synthetic fixture",
            )
            .unwrap()
        };
        append(1, 1, 100);
        let first = pull(&board, &json!({}), 100);
        let first: Value = serde_json::from_str(first["body"].as_str().unwrap()).unwrap();
        assert_eq!(first["fields"], json!({"task":1}));
        assert_eq!(first["types"], json!(["demo.ready"]));

        let mut replacement = entry(2);
        replacement["replaces"] = json!(0);
        board["gallery"].as_array_mut().unwrap().push(replacement);
        append(2, 2, 101);
        // Both tasks still have their approved work and are in the project.
        // Only replacement of the gallery slot should retire the old reply.
        let retired = pull(&board, &json!({}), 15100);
        assert_eq!(retired["status"], "unavailable");
        assert!(retired.get("body").is_none());
        let replacement = pull(&board, &json!({"cursor":retired["cursor"]}), 15101);
        let body = replacement["body"].as_str().unwrap();
        let event: Value = serde_json::from_str(body).unwrap();
        assert_eq!(event["fields"], json!({"task":2}));
        assert_eq!(event["types"], json!(["demo.ready"]));
        assert_eq!(event["attempt"], 1);
        assert_ne!(event["id"], first["id"]);
        assert!(!body.contains("Private fixture"));
        let delivered = ack(
            &mut stream,
            &json!({"event":event["id"],"attempt":1}),
            15102,
        )
        .unwrap();
        assert_eq!(delivered["status"], "delivered");
        let final_page = poll(
            &tx,
            &board,
            &grant,
            &mut stream,
            &json!({"cursor":delivered["cursor"]}),
            15103,
            "synthetic fixture",
        )
        .unwrap();
        assert_eq!(final_page["more"], false);
        assert_eq!(stream.history.len(), 2);
        assert_eq!(stream.history[0].attempts, 1);
    }
}
