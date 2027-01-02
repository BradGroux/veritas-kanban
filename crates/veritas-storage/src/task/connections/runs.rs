use super::*;
use crate::task::read_uuid;
use model::Proposal;

#[derive(Debug)]
pub(super) struct Job {
    pub(super) receipt: Value,
    pub(super) request: Value,
    decision: Option<Value>,
    pub(super) worker_attempt: Option<String>,
}

impl Job {
    pub(super) fn status(&self) -> &str {
        self.receipt["status"].as_str().unwrap_or_default()
    }
}

const RECEIPT: &str = "seq,id,request_key,edition,status,created,deadline,cents,result";

fn read_receipt(row: &rusqlite::Row<'_>) -> Result<Value, rusqlite::Error> {
    Ok(json!({
        "seq": row.get::<_, i64>(0)?,
        "id": row.get::<_, String>(1)?,
        "requestKey": row.get::<_, String>(2)?,
        "edition": row.get::<_, String>(3)?,
        "status": row.get::<_, String>(4)?,
        "created": row.get::<_, i64>(5)?,
        "deadline": row.get::<_, Option<i64>>(6)?,
        "cents": row.get::<_, i64>(7)?,
        "result": row.get::<_, Option<String>>(8)?,
    }))
}

pub(super) fn job(tx: &Connection, grant: Uuid, id: Uuid) -> Result<Job, TaskError> {
    let sql = format!(
        "SELECT {RECEIPT},request,decision,worker_attempt FROM connection_jobs WHERE grant_id=?1 AND id=?2"
    );
    let row = tx
        .query_row(&sql, [grant.to_string(), id.to_string()], |row| {
            Ok((
                read_receipt(row)?,
                row.get::<_, String>(9)?,
                row.get::<_, Option<String>>(10)?,
                row.get(11)?,
            ))
        })
        .optional()?
        .ok_or(UNAVAILABLE)?;
    Ok(Job {
        receipt: row.0,
        request: serde_json::from_str(&row.1).map_err(|_| crate::Error::InvalidIdentity)?,
        decision: row
            .2
            .map(|value| serde_json::from_str(&value))
            .transpose()
            .map_err(|_| crate::Error::InvalidIdentity)?,
        worker_attempt: row.3,
    })
}

pub(super) fn history(
    tx: &Connection,
    grant: &Grant,
    before: i64,
    limit: i64,
) -> Result<Vec<Value>, TaskError> {
    // Read-only review reconciliation references belong to the individual receipt.
    let projection = if grant.policy.action == super::reservation::READ_ONLY_ACTION {
        "seq,id,request_key,edition,status,created,deadline,cents,NULL AS result"
    } else {
        RECEIPT
    };
    let sql = format!(
        "SELECT {projection} FROM connection_jobs WHERE grant_id=?1 AND seq<?2 ORDER BY seq DESC LIMIT ?3"
    );
    let mut stmt = tx.prepare(&sql)?;
    Ok(stmt
        .query_map(params![grant.id.to_string(), before, limit], read_receipt)?
        .collect::<Result<_, _>>()?)
}

pub(super) fn requests(tx: &Connection, grant_id: Uuid, before: i64) -> Result<Value, TaskError> {
    let grant = public_grant(tx, grant_id)?;
    let mut entries = history(tx, &grant, before, 26)?;
    let next = (entries.len() > 25).then(|| entries[24]["seq"].clone());
    entries.truncate(25);
    if grant.policy.action == "brief.review" {
        for entry in &mut entries {
            let details = job(tx, grant.id, id(entry, "id")?)?;
            entry["task"] = json!(safe_number(
                details.request["fields"]["task"].as_str().ok_or(INVALID)?
            )?);
            entry["briefEdition"] = json!(safe_number(
                details.request["fields"]["edition"]
                    .as_str()
                    .ok_or(INVALID)?
            )?);
        }
    }
    Ok(json!({"entries":entries,"next":next}))
}

pub(super) fn approvals(
    tx: &Connection,
    input: &Value,
    actor: Uuid,
    now: i64,
) -> Result<Value, TaskError> {
    let before = page_before(input)?;
    let project = input
        .get("project")
        .map(|v| v.as_str().ok_or(INVALID))
        .transpose()?;
    let time = if input["urgent"] == true {
        now + 300_000
    } else {
        MAX_NUMBER
    };
    let mut statement = tx.prepare(
        "SELECT j.seq,j.id,j.grant_id,j.cents,j.created,
                json_extract(g.policy,'$.caller'),json_extract(g.policy,'$.expires'),
                json_extract(g.policy,'$.project'),json_extract(g.policy,'$.action'),
                json_extract(j.request,'$.fields.revision')
         FROM connection_jobs j JOIN connection_grants g ON g.id=j.grant_id
         WHERE j.status='pending approval' AND j.seq<?1 AND g.state='active'
           AND json_extract(g.policy,'$.trustedReviewV1') IS NOT 1
           AND json_extract(j.request,'$.approver')=?2
           AND json_extract(g.policy,'$.expires')>?3 AND json_extract(g.policy,'$.expires')<=?4
           AND (?5 IS NULL OR json_extract(g.policy,'$.project')=?5)
         ORDER BY j.seq DESC LIMIT 26",
    )?;
    let mut entries = statement
        .query_map(
            params![before, actor.to_string(), now, time, project],
            |row| {
                Ok(json!({
                    "seq":row.get::<_, i64>(0)?, "id":row.get::<_, String>(1)?,
                    "grantId":row.get::<_, String>(2)?, "cents":row.get::<_, i64>(3)?,
                    "created":row.get::<_, i64>(4)?, "caller":row.get::<_, String>(5)?,
                    "expires":row.get::<_, i64>(6)?, "project":row.get::<_, String>(7)?,
                    "action":row.get::<_, String>(8)?, "revision":row.get::<_, String>(9)?,
                }))
            },
        )?
        .collect::<Result<Vec<_>, _>>()?;
    let next = (entries.len() > 25).then(|| entries[24]["seq"].clone());
    entries.truncate(25);
    Ok(json!({"paused":paused(tx)?,"entries":entries,"next":next}))
}

pub(super) fn reservation_receipt(
    tx: &Connection,
    grant: Uuid,
    key: &str,
    fingerprint: &[u8; 32],
) -> Result<Option<Value>, TaskError> {
    let existing = tx
        .query_row(
            "SELECT id,fingerprint FROM connection_jobs WHERE grant_id=?1 AND request_key=?2",
            params![grant.to_string(), key],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?)),
        )
        .optional()?;
    let Some((id, old)) = existing else {
        crate::task::retention::reject_used(tx, &grant.to_string(), key)?;
        return Ok(None);
    };
    if old != fingerprint.as_slice() {
        return Err(conflict("Use a new request key for changed input."));
    }
    Ok(Some(job(tx, grant, read_uuid(id)?)?.receipt))
}

pub(super) fn check_budget(grant: &Grant, cents: i64) -> Result<(), TaskError> {
    if !(0..=MAX_NUMBER).contains(&cents) {
        return Err(INVALID);
    }
    if grant.used >= grant.policy.max_requests {
        return Err(conflict("Request limit reached."));
    }
    if grant
        .cents
        .checked_add(cents)
        .is_none_or(|total| total > grant.policy.max_cents)
    {
        return Err(conflict("Spending limit reached."));
    }
    Ok(())
}

pub(super) struct Reservation<'a> {
    pub key: &'a str,
    pub fingerprint: &'a [u8; 32],
    pub status: &'a str,
    pub now: i64,
    pub deadline: Option<i64>,
    pub result: Option<String>,
    pub cents: i64,
}

pub(super) fn record_reservation(
    tx: &Connection,
    grant: &Grant,
    request: &Value,
    row: Reservation<'_>,
) -> Result<Value, TaskError> {
    let id = Uuid::new_v4();
    tx.execute(
        "INSERT INTO connection_jobs(id,grant_id,request_key,fingerprint,edition,status,created,deadline,result,request,cents) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)",
        params![id.to_string(), grant.id.to_string(),row.key,row.fingerprint.as_slice(),grant.policy.edition,row.status,row.now,row.deadline,row.result,request.to_string(),row.cents],
    )?;
    tx.execute(
        "UPDATE connection_grants SET used=used+1,cents=cents+?2 WHERE id=?1",
        params![grant.id.to_string(), row.cents],
    )?;
    Ok(job(tx, grant.id, id)?.receipt)
}

fn submit(
    tx: &Connection,
    grant: &Grant,
    input: &Value,
    board: &Value,
    actor: Uuid,
    now: i64,
    lookup: bool,
) -> Result<Value, TaskError> {
    let mut proposal: Proposal = parse(input["request"].clone())?;
    proposal.validate(&grant.policy)?;
    let fingerprint = model::fingerprint(
        &proposal.project,
        &proposal.action,
        &proposal.edition,
        &proposal.fields,
    );
    if let Some(receipt) = reservation_receipt(tx, grant.id, &proposal.key, &fingerprint)? {
        return Ok(if lookup {
            json!({"receipt":receipt})
        } else {
            receipt
        });
    }
    if lookup {
        return Ok(json!({"receipt":null}));
    }
    if inbound::reflected(tx, &proposal.key)? {
        return Err(conflict(
            "This notification came from this workspace. Acknowledge it instead.",
        ));
    }
    if proposal.fields["revision"] != revision(tx)?.to_string() {
        return Err(conflict(
            "Check the new revision before sending this request.",
        ));
    }
    workflow::check(board, grant)?;
    check_budget(grant, 0)?;
    let project_id = safe_number(&proposal.project)?;
    let mut request = json!(proposal);
    if grant.policy.approval {
        request["approver"] = json!(actor);
    }
    let mut result = None;
    let mut deadline = None;
    let status = match proposal.action.as_str() {
        #[cfg(test)]
        super::tests::capacity::ACTION => "queued",
        "project.summary" => {
            let (mut open, mut done) = (0, 0);
            for task in tasks(board).filter(|task| {
                task["p"] == project_id && task["bin"].as_str().unwrap_or_default().is_empty()
            }) {
                if task["s"] == 3 {
                    done += 1;
                } else {
                    open += 1;
                }
            }
            result = Some(format!("Open {open} · Done {done}"));
            deadline = Some((now + grant.policy.max_millis).min(grant.policy.expires));
            "succeeded"
        }
        "demo.record" => {
            demo::task(board, &request)?;
            "pending approval"
        }
        "quorum.request" => {
            selected_task(board, &request)
                .ok_or_else(|| conflict("Task unavailable in this project."))?;
            "pending approval"
        }
        "task.update" => {
            let prior = selected_task(board, &request)
                .ok_or_else(|| conflict("Task unavailable in this project."))?;
            let mut baseline = json!({});
            for key in ["title", "desc"] {
                if proposal.fields.contains_key(key) {
                    baseline[key] = json!(prior[key].as_str().unwrap_or_default());
                }
            }
            request["baseline"] = baseline;
            "pending approval"
        }
        "brief.review" => {
            if brief(board, &request).is_none() {
                return Err(conflict("Choose the latest saved brief in this project."));
            }
            "pending approval"
        }
        _ => "pending approval",
    };
    record_reservation(
        tx,
        grant,
        &request,
        Reservation {
            key: &proposal.key,
            fingerprint: &fingerprint,
            status,
            now,
            deadline,
            result,
            cents: 0,
        },
    )
}

pub(super) fn caller_action(
    tx: &Connection,
    grant: &Grant,
    command: &str,
    input: &Value,
    board: &Value,
    actor: Uuid,
    now: i64,
) -> Result<Value, TaskError> {
    let permitted = match grant.policy.action.as_str() {
        "project.summary" if !matches!(command, "submit" | "status" | "lookup" | "history") => {
            Some("This connection can only read project counts.")
        }
        "brief.review"
            if !matches!(
                command,
                "submit" | "status" | "lookup" | "history" | "cancel"
            ) =>
        {
            Some("Brief checks return only a receipt and missing fields.")
        }
        _ => None,
    };
    if let Some(message) = permitted {
        return Err(TaskError::Denied(message));
    }
    match command {
        "submit" | "lookup" => {
            if grant.policy.extra.contains_key("source") {
                return Err(TaskError::Denied(
                    "Send a registered event with its original ID.",
                ));
            }
            submit(tx, grant, input, board, actor, now, command == "lookup")
        }
        "event" => {
            let event = inbound::proposal(tx, grant, input, now)?;
            submit(tx, grant, &event, board, actor, now, false)
        }
        "status" if !input["job"].is_string() => Err(TaskError::InvalidInput("Invalid request.")),
        "status" => Ok(job(tx, grant.id, id(input, "job")?)?.receipt),
        "decision" => {
            let current = job(tx, grant.id, id(input, "job")?)?;
            let mut decision = current.decision.unwrap_or(Value::Null);
            if let Some(fields) = decision.as_object_mut() {
                fields.remove("actor");
            }
            Ok(json!({"decision":decision}))
        }
        "history" => {
            let limit = input.get("limit").map_or(Ok(50), |value| {
                value
                    .as_i64()
                    .filter(|v| (1..=200).contains(v))
                    .ok_or(INVALID)
            })?;
            Ok(json!({"receipts":history(tx,grant,page_before(input)?,limit)?}))
        }
        "cancel" => cancel(tx, grant.id, id(input, "job")?, true),
        "attachment" | "attachment.link" | "attachment.download" | "next" | "ack" => Err(
            TaskError::Board(503, "This connection action is unavailable.".into()),
        ),
        _ => Err(INVALID),
    }
}

pub(super) fn stop_workers(tx: &Connection, grant: Option<Uuid>) -> Result<(), TaskError> {
    tx.execute(
        "UPDATE connection_jobs SET status='failed',result='Worker access ended'
        WHERE (?1 IS NULL OR grant_id=?1) AND status='running'
          AND grant_id IN(SELECT id FROM connection_grants WHERE json_extract(policy,'$.action') IN ('brief.review','demo.record'))",
        [grant.map(|id| id.to_string())],
    )?;
    // Pausing must end a running checklist's authority even if the owner
    // resumes the grant before the adapter notices the pause.
    tx.execute(
        "UPDATE connection_jobs SET status='uncertain',result=NULL
         WHERE (?1 IS NULL OR grant_id=?1) AND status='running'
           AND grant_id IN(SELECT id FROM connection_grants WHERE json_extract(policy,'$.action')='work.run')",
        [grant.map(|id| id.to_string())],
    )?;
    Ok(())
}

fn cancel(tx: &Connection, grant: Uuid, id: Uuid, allow_retry: bool) -> Result<Value, TaskError> {
    let current = job(tx, grant, id)?;
    if allow_retry && current.status() == "cancelled" {
        return Ok(current.receipt);
    }
    if !matches!(current.status(), "pending approval" | "queued") {
        return Err(conflict("Only waiting work can be cancelled."));
    }
    tx.execute(
        "UPDATE connection_jobs SET status='cancelled' WHERE id=?1",
        [id.to_string()],
    )?;
    Ok(job(tx, grant, id)?.receipt)
}

fn tasks(board: &Value) -> impl Iterator<Item = &Value> {
    board["tasks"].as_array().into_iter().flatten()
}

fn field_number(request: &Value, name: &str) -> Option<i64> {
    safe_number(request["fields"][name].as_str()?).ok()
}

pub(super) fn selected_task<'a>(board: &'a Value, request: &Value) -> Option<&'a Value> {
    let task_id = field_number(request, "task")?;
    let project_id = safe_number(request["project"].as_str()?).ok()?;
    tasks(board).find(|task| {
        task["id"] == task_id
            && task["p"] == project_id
            && matches!(task["bin"].as_str().unwrap_or_default(), "" | "backlog")
    })
}

fn brief(board: &Value, request: &Value) -> Option<Value> {
    let task = selected_task(board, request)?;
    if !task["bin"].as_str().unwrap_or_default().is_empty() {
        return None;
    }
    let draft = task["briefs"]
        .as_array()?
        .iter()
        .rfind(|item| item["kind"] == "draft")?;
    if draft["edition"].as_i64() != field_number(request, "edition") {
        return None;
    }
    let values = &draft["values"];
    let outcomes = draft["outcomes"]
        .as_array()?
        .iter()
        .map(|row| {
            json!({
                "label":row["label"],"proof":row["proof"],"verifier":row["verifier"]
            })
        })
        .collect::<Vec<_>>();
    Some(json!({
        "edition":draft["edition"],"audience":values["audience"],"problem":values["problem"],
        "promise":values["promise"],"exclusions":values["exclusions"],"outcomes":outcomes
    }))
}

fn preview(
    tx: &Connection,
    grant: &Grant,
    current: &Job,
    board: &Value,
    actor: Uuid,
    now: i64,
) -> Result<Value, TaskError> {
    let id = actor.to_string();
    if current.request["approver"] != id {
        return Err(TaskError::Denied(
            "Only the assigned owner can review this request. For an older request, cancel and resubmit.",
        ));
    }
    let fields = &current.request["fields"];
    let expected = field_number(&current.request, "revision").ok_or(INVALID)?;
    let project_id = safe_number(&grant.policy.project)?;
    let destination =
        project(board, project_id).ok_or_else(|| conflict("Choose an active project."))?;
    let stale = revision(tx)? != expected;
    let common = json!({"receipt":current.receipt,"caller":grant.policy.caller,"expires":grant.policy.expires,
        "destination":destination,"revision":expected,"stale":stale});
    let mut item = common;
    if grant.policy.action == "demo.record" {
        let task = demo::task(board, &current.request)?;
        item["task"] = task["id"].clone();
        item["title"] = task["title"].clone();
        item["demo"] = demo::description(fields)?;
        return Ok(item);
    }
    if grant.policy.action == "brief.review" {
        let brief = brief(board, &current.request);
        item["stale"] = json!(stale || brief.is_none());
        item["task"] = json!(field_number(&current.request, "task"));
        item["title"] = json!(
            selected_task(board, &current.request)
                .and_then(|task| task["title"].as_str())
                .unwrap_or("Brief unavailable")
        );
        item["brief"] = json!(brief);
        item["worker"] = json!("Brief checker");
    } else if matches!(
        grant.policy.action.as_str(),
        "task.create"
            | "task.update"
            | "workflow.start"
            | "guide.generate"
            | "prd.generate"
            | "quorum.request"
    ) {
        item["project"] = json!(project_id);
        item["version"] = json!(tx.query_row(
            "SELECT version FROM accounts WHERE id=?1",
            [id],
            |row| row.get::<_, i64>(0)
        )?);
        let prior = selected_task(board, &current.request);
        if grant.policy.action == "quorum.request" {
            let prior = prior.ok_or_else(|| conflict("Task unavailable in this project."))?;
            item["task"] = prior["id"].clone();
            item["quorum"] = quorum::preview(tx, board, prior, actor, &fields["question"], now)?;
        }
        if grant.policy.action == "task.update" {
            let prior = prior.ok_or_else(|| conflict("Task unavailable in this project."))?;
            item["task"] = prior["id"].clone();
            item["previous"] =
                json!({"title":prior["title"],"desc":prior["desc"].as_str().unwrap_or_default()});
            item["baseline"] = current.request["baseline"].clone();
            let mut patch = json!({});
            for key in ["title", "desc"] {
                if let Some(value) = fields.get(key) {
                    patch[key] = value.clone();
                }
            }
            item["patch"] = patch;
        }
        if grant.policy.action == "workflow.start" {
            let snapshot = workflow::current(board, grant);
            let mut pin = grant.policy.extra.get("workflow").cloned().ok_or(INVALID)?;
            pin["steps"] = snapshot
                .as_ref()
                .map_or_else(|| json!([]), |snapshot| snapshot["steps"].clone());
            item["workflow"] = pin;
            if snapshot.is_none() {
                item["workflowBlocked"] = json!(true);
                item["stale"] = json!(true);
            }
        }
        if let Some(value) = fields.get("executor") {
            item["executor"] = value.clone();
        }
        if grant.policy.action == "prd.generate" {
            item["prd"] = prd::preview(fields);
        }
        if grant.policy.action == "guide.generate" {
            item["guide"] = guide::preview(fields);
        }
        item["title"] = fields
            .get("title")
            .cloned()
            .or_else(|| prior.map(|task| task["title"].clone()))
            .unwrap_or(Value::Null);
        item["desc"] = fields
            .get("desc")
            .cloned()
            .or_else(|| prior.and_then(|task| task.get("desc").cloned()))
            .unwrap_or_else(|| json!(""));
    } else {
        return Err(TaskError::InvalidInput("Choose a task request."));
    }
    Ok(item)
}

pub(super) fn owner_action(
    tx: &Transaction<'_>,
    actor: Uuid,
    command: &str,
    input: &Value,
    now: i64,
    routes: &[String],
) -> Result<Value, TaskError> {
    let grant_id = id(input, "grantId")?;
    let job_id = id(input, "job")?;
    let grant = public_grant(tx, grant_id)?;
    let current = job(tx, grant_id, job_id)?;
    if command == "cancel" {
        return cancel(tx, grant_id, job_id, false);
    }
    if command == "reconcile" && grant.policy.action == "demo.record" {
        return demo::reconcile(tx, actor, grant_id, job_id, &current);
    }
    if command == "reconcile" {
        if grant.policy.action == "brief.review" {
            if current.status() != "uncertain" {
                return Err(conflict("Wait for the deadline."));
            }
            tx.execute("UPDATE connection_jobs SET status='failed',result='No verified worker reply' WHERE id=?1",[job_id.to_string()])?;
            return Ok(job(tx, grant_id, job_id)?.receipt);
        }
        if !matches!(current.status(), "running" | "uncertain") {
            return Err(conflict("Choose a run that needs reconciliation."));
        }
        if grant.policy.action == "quorum.request" {
            let board = records::read(tx)?.unwrap_or(Value::Null);
            let result = quorum::reconcile(tx, &board, actor, job_id, &current.request, now)?;
            tx.execute(
                "UPDATE connection_jobs SET status='succeeded',result=?2 WHERE id=?1",
                params![job_id.to_string(), result],
            )?;
            return Ok(job(tx, grant_id, job_id)?.receipt);
        }
        return settle_task(tx, grant_id, job_id, actor);
    }
    let board = records::read(tx)?.unwrap_or(Value::Null);
    let item = preview(tx, &grant, &current, &board, actor, now)?;
    if command == "preview" {
        return Ok(item);
    }
    if command == "accept"
        && (current.status() == "succeeded"
            || (matches!(grant.policy.action.as_str(), "brief.review" | "demo.record")
                && current.status() != "pending approval"))
    {
        return Ok(current.receipt);
    }
    if current.status() != "pending approval"
        || grant.state != "active"
        || paused(tx)?
        || grant.policy.expires <= now
    {
        return Err(conflict("Review a current, unanswered request."));
    }
    if command == "accept" && item["workflowBlocked"] == true {
        return Err(conflict(
            "The procedure changed. Return or reject this request.",
        ));
    }
    if item["revision"] != input["revision"] || (command == "accept" && item["stale"] == true) {
        return Err(conflict(
            if grant.policy.action == "brief.review" && command == "accept" {
                "Review the current brief first."
            } else {
                "Open this proposal again."
            },
        ));
    }
    let reason = input["reason"]
        .as_str()
        .map(str::trim)
        .filter(|v| !v.is_empty() && v.encode_utf16().count() <= 500)
        .ok_or(INVALID)?;
    if !matches!(command, "accept" | "reject" | "return") {
        return Err(conflict("Reconcile the effect with evidence."));
    }
    let approved_executor = item["executor"].as_str().filter(|_| command == "accept");
    if let Some(engine) = approved_executor {
        if !routes.iter().any(|route| route == engine) {
            return Err(conflict(
                "Agent unavailable. Check its workload and project settings.",
            ));
        }
        executor::available(tx, &board, safe_number(&grant.policy.project)?, engine, now)?;
    }
    let choice = if command == "accept" {
        "approve"
    } else {
        command
    };
    if command == "accept" && grant.policy.action == "demo.record" {
        if !routes.iter().any(|r| r == "demo.record") {
            return Err(conflict("The local demo runner is unavailable."));
        }
        if tx.query_row("SELECT EXISTS(SELECT 1 FROM connection_jobs WHERE status='running' AND json_extract(request,'$.action')='demo.record')",[],|row|row.get::<_,bool>(0))?{
            return Err(conflict("Wait for the current recording to finish."));
        }
    }
    let decision = json!({"actor":actor,"at":now,"reason":reason,"choice":choice});
    if command == "accept" {
        if active(tx, Some(grant.id))? >= grant.policy.max_concurrent {
            return Err(conflict("Concurrent run limit reached."));
        }
        let deadline = (now + grant.policy.max_millis).min(grant.policy.expires);
        tx.execute(
            "UPDATE connection_jobs SET status='running',deadline=?2,decision=?3 WHERE id=?1",
            params![job_id.to_string(), deadline, decision.to_string()],
        )?;
    } else {
        tx.execute(
            "UPDATE connection_jobs SET status='cancelled',decision=?2 WHERE id=?1",
            params![job_id.to_string(), decision.to_string()],
        )?;
    }
    if command == "accept" && grant.policy.action == "quorum.request" {
        let receipt = quorum::open(tx, &board, actor, job_id, &item, &input["quorum"], now)?;
        tx.execute(
            "UPDATE connection_jobs SET status='succeeded',result=?2 WHERE id=?1",
            params![job_id.to_string(), receipt],
        )?;
    }
    let mut result = job(tx, grant_id, job_id)?.receipt;
    if command == "accept" && grant.policy.action == "demo.record" {
        result["_capture"] = json!({"scene":item["demo"]["scene"],"theme":item["demo"]["theme"],"generation":grant.generation});
    }
    if command == "accept" && grant.policy.action == "brief.review" {
        result["_workerStarted"] = json!(true);
    }
    if command == "accept" && grant.policy.action == "prd.generate" {
        let briefs = prd::initial(tx, actor, &item["prd"])?;
        let save = workflow::new_task_save(
            tx,
            actor,
            job_id,
            &item,
            board.clone(),
            &json!({"briefs":briefs}),
        )?;
        result["_executorScope"] = json!({"grant":grant.id,"generation":grant.generation,"project":item["project"],
            "task":save["data"]["tasks"][0]["id"],"change":"initialBrief"});
        result["_workspaceSave"] = save;
    }
    if command == "accept" && grant.policy.action == "guide.generate" {
        result["_workspaceSave"] = workflow::new_task_save(
            tx,
            actor,
            job_id,
            &item,
            board.clone(),
            &json!({"output":item["guide"]["text"]}),
        )?;
    }
    if command == "accept" && grant.policy.action == "workflow.start" {
        result["_workspaceSave"] = workflow::save(tx, &grant, actor, job_id, &item, board.clone())?;
    }
    if let Some(engine) = approved_executor {
        let save =
            workflow::new_task_save(tx, actor, job_id, &item, board, &json!({"executor":engine}))?;
        result["_executorScope"] = json!({"grant":grant.id,"generation":grant.generation,"project":item["project"],
            "task":save["data"]["tasks"][0]["id"],"change":{"executor":engine}});
        result["_workspaceSave"] = save;
    }
    if command == "accept"
        && approved_executor.is_none()
        && matches!(grant.policy.action.as_str(), "task.create" | "task.update")
    {
        let mut edit = json!({"workspace":workspace(tx)?,"mutation":job_id,
            "revision":item["revision"],"version":item["version"]});
        if grant.policy.action == "task.update" {
            edit["action"] = json!("edit");
            edit["task"] = item["task"].clone();
            edit["patch"] = item["patch"].clone();
        } else {
            edit["action"] = json!("create");
            edit["project"] = item["project"].clone();
            edit["title"] = item["title"].clone();
            edit["desc"] = item["desc"].clone();
        }
        result["_workspaceCommand"] = edit;
    }
    Ok(result)
}

pub(super) fn finish_task(
    tx: &Connection,
    grant: Uuid,
    id: Uuid,
    actor: Uuid,
    result: Result<Value, TaskError>,
) -> Result<Value, TaskError> {
    if let Err(error) = result {
        tx.execute(
            "UPDATE connection_jobs SET status='uncertain' WHERE id=?1 AND status='running'",
            [id.to_string()],
        )?;
        return Err(error);
    }
    settle_task(tx, grant, id, actor)
}

fn settle_task(tx: &Connection, grant: Uuid, id: Uuid, actor: Uuid) -> Result<Value, TaskError> {
    let current = job(tx, grant, id)?;
    if current.request["approver"] != actor.to_string() {
        return Err(OWNER);
    }
    let reference =
        workspace_task_evidence(tx, id, actor, field_number(&current.request, "task"), None)?;
    tx.execute("UPDATE connection_jobs SET status='succeeded',result=?2 WHERE id=?1 AND status IN('running','uncertain')",
        params![id.to_string(),reference])?;
    Ok(job(tx, grant, id)?.receipt)
}

pub(super) fn workspace_task_evidence(
    tx: &Connection,
    id: Uuid,
    actor: Uuid,
    task: Option<i64>,
    expected_project: Option<i64>,
) -> Result<String, TaskError> {
    let revision = tx
        .query_row(
            "SELECT revision FROM mutations WHERE actor=?1 AND request=?2",
            [actor.to_string(), id.to_string()],
            |row| row.get::<_, i64>(0),
        )
        .optional()?
        .ok_or_else(|| conflict("No matching workspace receipt. Check the original account."))?;
    let task = if let Some(task) = task {
        task
    } else {
        // Prove the scope at creation, even if the task moved afterward.
        let mut rows = tx.prepare(
            "SELECT task, CASE WHEN json_type(delta,'$.p[1]')='integer'
                THEN json_extract(delta,'$.p[1]') END
             FROM journal WHERE actor=?1 AND revision=?2 AND created=1 LIMIT 2",
        )?;
        let created = rows
            .query_map(params![actor.to_string(), revision], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, Option<i64>>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let [(task, project)] = created.as_slice() else {
            return Err(conflict("Check the original task receipt."));
        };
        if expected_project.is_some_and(|expected| *project != Some(expected)) {
            return Err(conflict("Check the original task project."));
        }
        *task
    };
    Ok(format!("VK-{task}@{revision}"))
}

const MISSING_NAMES: &[&str] = &[
    "audience",
    "problem",
    "promise",
    "exclusions",
    "outcomes",
    "label",
    "proof",
    "verifier",
];

pub(super) fn worker_exchange(
    tx: &Transaction<'_>,
    caller: &Caller,
    job_id: Uuid,
    input: &Value,
    now: i64,
) -> Result<(Value, Option<TaskError>), TaskError> {
    let gone = TaskError::Denied("Worker access ended.");
    owner(tx, &caller.owner, now).map_err(|e| match e {
        TaskError::Denied(_) | TaskError::Unauthenticated => gone.clone(),
        other => other,
    })?;
    let grant = grant(tx, caller.grant)?;
    if grant.generation != caller.generation
        || grant.state != "active"
        || paused(tx)?
        || grant.policy.action != "brief.review"
    {
        return Err(gone);
    }
    expire(tx, now)?;
    let current = job(tx, grant.id, job_id)?;
    let deadline = current.receipt["deadline"].as_i64().unwrap_or_default();
    if deadline <= now {
        return Ok((Value::Null, Some(gone)));
    }
    let board = records::read(tx)?.unwrap_or(Value::Null);
    let selected = brief(&board, &current.request)
        .filter(|_| field_number(&current.request, "revision") == revision(tx).ok());
    match input["command"].as_str() {
        Some("pull") if input.as_object().is_some_and(|input| input.len() == 3) => {
            if current.worker_attempt.is_some() {
                return Err(conflict("This review was already claimed."));
            }
            if current.status() != "running" {
                return Err(conflict("This review ended."));
            }
            let Some(brief) = selected else {
                tx.execute(
                    "UPDATE connection_jobs SET status='failed',result='Brief changed' WHERE id=?1",
                    [job_id.to_string()],
                )?;
                return Ok((
                    Value::Null,
                    Some(conflict("The brief changed. Request a new review.")),
                ));
            };
            let attempt = Uuid::new_v4().to_string();
            tx.execute(
                "UPDATE connection_jobs SET worker_attempt=?2 WHERE id=?1",
                params![job_id.to_string(), attempt],
            )?;
            Ok((
                json!({"version":1,"job":job_id,"attempt":attempt,"deadline":deadline,"worker":"Brief checker","brief":brief}),
                None,
            ))
        }
        Some("complete") if input.as_object().is_some_and(|input| input.len() == 6) => {
            if input["job"] != job_id.to_string()
                || current.worker_attempt.as_deref() != input["attempt"].as_str()
                || current.worker_attempt.is_none()
            {
                return Err(conflict("Use the assigned attempt."));
            }
            let fields = input["missing"]
                .as_array()
                .filter(|v| v.len() <= MISSING_NAMES.len())
                .ok_or(INVALID)?;
            let mut names = Vec::with_capacity(fields.len());
            for field in fields {
                let key = field
                    .as_str()
                    .filter(|key| MISSING_NAMES.contains(key))
                    .ok_or(INVALID)?;
                if names.contains(&key) {
                    return Err(TaskError::InvalidInput("Report each field once."));
                }
                names.push(key);
            }
            let result = if names.is_empty() {
                "No missing fields".to_owned()
            } else {
                format!("Missing: {}", names.join(", "))
            };
            if current.status() == "succeeded" {
                if current.receipt["result"] != result {
                    return Err(conflict("This attempt already finished."));
                }
            } else if current.status() != "running" {
                return Err(conflict("This review ended."));
            } else if selected.is_none() {
                tx.execute(
                    "UPDATE connection_jobs SET status='failed',result='Brief changed' WHERE id=?1",
                    [job_id.to_string()],
                )?;
                return Ok((
                    Value::Null,
                    Some(conflict("The brief changed or the review expired.")),
                ));
            } else {
                tx.execute(
                    "UPDATE connection_jobs SET status='succeeded',result=?2 WHERE id=?1",
                    params![job_id.to_string(), result],
                )?;
            }
            Ok((json!({"version":1,"job":job_id,"status":"succeeded"}), None))
        }
        _ => Err(INVALID),
    }
}

pub(super) fn receipt_task(result: &Value) -> Option<i64> {
    let (task, revision) = result.as_str()?.strip_prefix("VK-")?.split_once('@')?;
    safe_number(revision).ok()?;
    safe_number(task).ok()
}

fn workflow_fields(board: &Value, task_id: i64, project_id: i64) -> Option<Value> {
    project(board, project_id)?;
    let target = tasks(board).find(|task| {
        task["id"] == task_id
            && task["p"] == project_id
            && task["bin"].as_str().unwrap_or_default().is_empty()
    })?;
    let units = target["checks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|check| check[1] != true)
        .count();
    Some(json!({"title":target["title"],"units":units,"ready":target["s"]==2}))
}

pub(crate) fn workflow_input(
    tx: &Transaction<'_>,
    grant_id: Uuid,
    job_id: Uuid,
    actor: Uuid,
    now: i64,
) -> Result<Value, TaskError> {
    let grant = grant(tx, grant_id)?;
    let current = job(tx, grant.id, job_id)?;
    let denied = TaskError::Denied("Choose a completed webhook from an active connection.");
    if !grant.policy.extra.contains_key("source")
        || grant.state != "active"
        || paused(tx)?
        || grant.policy.expires <= now
        || current.request["approver"] != actor.to_string()
        || current.status() != "succeeded"
    {
        return Err(denied);
    }
    let task_id = receipt_task(&current.receipt["result"]).ok_or(denied)?;
    let project_id = safe_number(&grant.policy.project)?;
    let board = records::read(tx)?.unwrap_or(Value::Null);
    let fields = workflow_fields(&board, task_id, project_id)
        .ok_or_else(|| conflict("The task is no longer available in this project."))?;
    Ok(json!({"fields":fields,"task":task_id,"project":project_id}))
}

pub(crate) fn workflow_watch(
    tx: &Transaction<'_>,
    watch: &super::WebhookWatch,
    now: i64,
    mut used: impl FnMut(Uuid) -> Result<bool, TaskError>,
) -> Result<Value, TaskError> {
    let actor = watch.actor.to_string();
    let owner = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM accounts WHERE id=?1 AND role='owner')",
        [&actor],
        |row| row.get::<_, bool>(0),
    )?;
    let unavailable = || json!({"unavailable":true});
    if !owner {
        return Ok(unavailable());
    }
    let grant = match grant(tx, watch.grant) {
        Ok(grant) => grant,
        Err(TaskError::AccountChanged("Connection unavailable.")) => return Ok(unavailable()),
        Err(error) => return Err(error),
    };
    if !grant.policy.extra.contains_key("source")
        || !grant.policy.approval
        || grant.policy.project != watch.project.to_string()
        || grant.state == "revoked"
        || grant.policy.expires <= now
        || watch
            .generation
            .is_some_and(|generation| generation != grant.generation)
    {
        return Ok(unavailable());
    }
    let active = grant.state == "active" && !paused(tx)?;
    let Some(due) = watch.due else {
        return Ok(if active {
            json!({"generation":grant.generation})
        } else {
            unavailable()
        });
    };
    if !active {
        return Ok(json!({}));
    }
    let board = records::read(tx)?.unwrap_or(Value::Null);
    let mut query = tx.prepare(
        "SELECT id,result FROM connection_jobs
         WHERE grant_id=?1 AND status='succeeded'
           AND json_extract(request,'$.approver')=?2
           AND json_extract(decision,'$.actor')=?2 AND json_extract(decision,'$.choice')='approve'
           AND json_extract(decision,'$.at')>?3
         ORDER BY json_extract(decision,'$.at'),seq",
    )?;
    let mut rows = query.query(params![grant.id.to_string(), actor, due])?;
    while let Some(row) = rows.next()? {
        let id = Uuid::parse_str(&row.get::<_, String>(0)?)
            .map_err(|_| crate::Error::InvalidIdentity)?;
        let Some(task) = receipt_task(&json!(row.get::<_, Option<String>>(1)?)) else {
            continue;
        };
        if used(id)? {
            continue;
        }
        if let Some(event) = workflow_fields(&board, task, watch.project) {
            return Ok(json!({"event":event,"task":task,"job":id}));
        }
    }
    Ok(json!({}))
}
