use super::*;

fn request(input: &Value) -> Result<Value> {
    let mut raw = json!({});
    for key in [
        "id",
        "workflow",
        "edition",
        "due",
        "task",
        "project",
        "approver",
        "liveAgent",
        "webhook",
        "watchGrant",
        "event",
    ] {
        if let Some(v) = input.get(key) {
            raw[key] = v.clone();
        }
    }
    for key in ["id", "workflow", "approver", "watchGrant"] {
        if key == "id" || key == "workflow" || raw.get(key).is_some() {
            uuid(&raw[key])?;
        }
    }
    for key in ["due", "task", "project", "edition"] {
        if key == "due" || key == "edition" || raw.get(key).is_some() {
            number(&raw[key])?;
        }
    }
    if raw.get("liveAgent").is_some_and(|v| v != true)
        || raw["event"].as_object().is_none_or(|m| m.len() != 3)
        || !raw["event"]["title"].is_string()
        || !raw["event"]["units"].is_number()
        || !raw["event"]["ready"].is_boolean()
    {
        return Err(INVALID);
    }
    Ok(raw)
}

fn list(tx: &Transaction<'_>, who: &Actor, workflow: Uuid) -> Result<Value> {
    let mut stmt=tx.prepare("SELECT record,held FROM preview_workflow_runs WHERE json_extract(record,'$.workflow')=?1 AND (?2 OR json_extract(record,'$.actor')=?3) ORDER BY rowid DESC LIMIT 100")?;
    let mut records = Vec::new();
    let mut rows = stmt.query(params![
        workflow.to_string(),
        manage(&who.role),
        who.id.to_string()
    ])?;
    while let Some(row) = rows.next()? {
        let mut record = decode_json(&row.get::<_, String>(0)?)?;
        if row.get::<_, bool>(1)? {
            record["held"] = json!(true);
        }
        records.push(record);
    }
    Ok(Value::Array(records))
}

pub(super) fn schedule(
    tx: &Transaction<'_>,
    who: &Actor,
    board: &Value,
    doc: &Value,
    now: i64,
    provider: Option<(&str, &str)>,
) -> Result<Value> {
    let action = text(&doc["action"])?;
    let req = request(doc)?;
    let key = text(&req["id"])?;
    if let Some((mut prior, held)) = load(tx, key)? {
        if prior["actor"] != who.id.to_string()
            || prior["initiation"].as_str().unwrap_or("schedule") != action
            || prior["request"] != req
        {
            return Err(conflict("This request ID is already in use."));
        }
        if held {
            prior["held"] = json!(true);
        }
        return Ok(prior);
    }
    let definition = definition(board, &req)
        .filter(|d| d["edition"] == req["edition"])
        .ok_or(conflict("The saved edition changed. Reopen the workflow."))?;
    let trigger = &definition["trigger"];
    let mut record = req.clone();
    let mut event = req["event"].clone();
    let mut message = "Scheduled";
    if req.get("watchGrant").is_some() {
        if action != "arm"
            || who.role != "owner"
            || trigger != "webhook"
            || req.get("task").is_some()
            || req.get("webhook").is_some()
        {
            return Err(DENIED);
        }
        let watch = watch(tx, &req, who.id, now)?;
        record["watchGeneration"] = json!(
            watch["generation"]
                .as_i64()
                .ok_or(conflict("Resume the webhook connection first."))?
        );
        record["due"] = json!(now);
        message = "Watching for an approved webhook";
    } else if action == "webhook" {
        if who.role != "owner"
            || trigger != "webhook"
            || req["webhook"].as_object().is_none_or(|m| m.len() != 2)
        {
            return Err(DENIED);
        }
        let grant = uuid(&req["webhook"]["grantId"])?;
        let job = uuid(&req["webhook"]["job"])?;
        let source = connections::workflow_input(tx, grant, job, who.id, now)?;
        if req["task"] != source["task"] || req["project"] != source["project"] {
            return Err(DENIED);
        }
        if used(tx, &req, grant, job)? {
            return Err(conflict("This workflow already used that webhook receipt."));
        }
        event = source["fields"].clone();
        message = "Approved webhook receipt used";
    } else {
        if req.get("webhook").is_some() {
            return Err(INVALID);
        }
        if action == "arm" {
            if !matches!(trigger.as_str(), Some("task" | "agent"))
                || req.get("task").is_none()
                || req.get("project").is_none()
            {
                return Err(INVALID);
            }
            message = "Watching task";
        } else if trigger != "manual" {
            return Err(INVALID);
        }
    }
    let steps = definition["steps"].as_array().ok_or(INVALID)?;
    if req["liveAgent"] == true {
        if !manage(&who.role) || !steps.iter().any(|s| s["kind"] == "agent") {
            return Err(DENIED);
        }
        let (id, model) = provider.ok_or(DENIED)?;
        let policy = providers::approved_snapshot(tx, read_uuid(workspace(tx)?)?)?;
        if policy
            .approved
            .is_some_and(|list| !list.iter().any(|s| s == model))
        {
            return Err(DENIED);
        }
        record["providerId"] = json!(id);
        record["providerRevision"] = json!(policy.revision);
    }
    if steps.iter().any(|s| s["kind"] == "approval") {
        if !manage(&role(tx, &req["approver"])?) {
            return Err(conflict(
                "Choose an eligible owner or admin to decide on this run.",
            ));
        }
    } else if req.get("approver").is_some() {
        return Err(conflict(
            "Choose an eligible owner or admin to decide on this run.",
        ));
    }
    let due = number(&req["due"])?;
    if !(now - 60000
        ..=now
            + if action == "schedule" {
                30 * DAY
            } else {
                60000
            })
        .contains(&due)
    {
        return Err(TaskError::InvalidInput(
            "Choose a current event or a time in the next 30 days.",
        ));
    }
    if !has_source(board, &req) {
        return Err(conflict("The task or project is unavailable."));
    }
    if tx.query_row("SELECT count(*) FROM preview_workflow_runs WHERE held=0 AND json_extract(record,'$.status') IN ('scheduled','armed','wait','approval','agent','dispatching')",[],|r|r.get::<_,i64>(0))?>=200{return Err(TaskError::Board(429,"The workspace has too many active runs.".into()))}
    if action != "webhook"
        && let Some(task) = task(board, &req)
    {
        event = workflow::workflow_input(board, "task", task, number(&req["project"])?)
            .ok_or(INVALID)?;
    }
    workflow::simulate(&definition, &event, &json!([]), &[]).map_err(domain)?;
    record["actor"] = json!(who.id);
    record["request"] = req;
    record["definition"] = definition;
    record["event"] = event;
    record["initiation"] = json!(action);
    record["status"] = json!(if action == "arm" {
        "armed"
    } else {
        "scheduled"
    });
    record["revision"] = json!(1);
    record["events"] = json!([{"at":now,"actor":who.id,"action":message}]);
    if action == "arm" {
        if record["watchGrant"].is_null() {
            record["baseline"] = observe(board, &record)?.1;
        }
        record["checkAfter"] = json!(now);
    }
    tx.execute(
        "INSERT INTO preview_workflow_runs(id,record,due,held) VALUES(?,?,?,0)",
        params![
            text(&record["id"])?,
            record.to_string(),
            if action == "arm" { now } else { due }
        ],
    )?;
    Ok(record)
}
fn decide(
    tx: &Transaction<'_>,
    who: &Actor,
    board: &Value,
    doc: &Value,
    now: i64,
) -> Result<Value> {
    let action = text(&doc["action"])?;
    let (mut r, held) = load(tx, &uuid(&doc["id"])?.to_string())?.ok_or(MISSING)?;
    if r["actor"] != who.id.to_string() && !manage(&who.role) {
        return Err(MISSING);
    }
    if held {
        return Err(conflict("Restored workflow history is on hold."));
    }
    if action == "reconcile" {
        // An operator can attest to an external receipt, never supply a model
        // reply, restart the workflow or release its reserved request budget.
        if !manage(&who.role) {
            return Err(DENIED);
        }
        if r["status"] != "uncertain" || r["liveAgent"] != true {
            return Err(conflict(
                "Only an uncertain model request can be reconciled.",
            ));
        }
        let label = match text(&doc["outcome"])? {
            "processed" => "Operator confirmed the provider processed the request",
            "notProcessed" => "Operator confirmed the provider did not process the request",
            _ => return Err(INVALID),
        };
        let digest = text(&doc["evidenceSha256"])?;
        if digest.len() != 64
            || !digest
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        {
            return Err(INVALID);
        }
        let decision = json!({"actor":who.id,"revision":doc["revision"],"outcome":doc["outcome"],"evidenceSha256":digest});
        if r["reconciliation"] == decision {
            return Ok(r);
        }
        if r.get("reconciliation").is_some() || r["revision"] != doc["revision"] {
            return Err(conflict(
                "The run changed. Reload before recording the outcome.",
            ));
        }
        r["reconciliation"] = decision;
        r["events"]
            .as_array_mut()
            .ok_or(INVALID)?
            .push(json!({"at":now,"action":label,"actor":who.id}));
        save(tx, &mut r, true)?;
        return Ok(r);
    }
    if r["revision"] != doc["revision"] {
        return Err(conflict("The run changed. Reload before deciding."));
    }
    if action == "cancel" {
        if !matches!(
            r["status"].as_str(),
            Some("scheduled" | "armed" | "wait" | "approval" | "agent" | "dispatching")
        ) {
            return Err(conflict("This run has ended."));
        }
        if r["status"] == "dispatching" {
            // The provider may have received the request. Keep the slot until
            // the dispatcher drops its connection or the recovery deadline passes.
            if r["cancelRequested"] == true {
                return Ok(r);
            }
            r["cancelRequested"] = json!(true);
        } else {
            r["status"] = json!("cancelled");
        }
    } else {
        if !manage(&who.role) || r["approver"] != who.id.to_string() {
            return Err(TaskError::Denied(
                "Only the assigned owner or admin can record this decision.",
            ));
        }
        if r["status"] != "approval" || now >= number(&r["run"]["started"])? + HOUR {
            return Err(conflict("The approval is unavailable."));
        }
        if !can_run(&role(tx, &r["actor"])?) || !has_source(board, &r) {
            return Err(conflict("Source or access unavailable."));
        }
        advance(&mut r, action, now, None)?;
    }
    r["events"]
        .as_array_mut()
        .ok_or(INVALID)?
        .push(json!({"at":now,"action":action,"actor":who.id}));
    save(tx, &mut r, true)?;
    Ok(r)
}

impl Store {
    pub fn workflow_command(
        &self,
        actor: Uuid,
        hash: &str,
        now: i64,
        doc: &Value,
        provider: Option<(&str, &str)>,
    ) -> Result<Value> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let who = session(&tx, hash, now)?
            .filter(|u| u.id == actor)
            .ok_or(TaskError::Unauthenticated)?;
        if !can_run(&who.role) {
            return Err(DENIED);
        }
        if doc["workspace"] != workspace(&tx)? {
            return Err(TaskError::Missing("Unknown workspace."));
        }
        let result = match text(&doc["action"])? {
            "list" => list(&tx, &who, uuid(&doc["workflow"])?)?,
            action => {
                let board = records::read(&tx)?.ok_or(INVALID)?;
                match action {
                    "schedule" | "arm" | "webhook" => {
                        schedule(&tx, &who, &board, doc, now, provider)?
                    }
                    "approve" | "reject" | "cancel" | "reconcile" => {
                        decide(&tx, &who, &board, doc, now)?
                    }
                    _ => return Err(INVALID),
                }
            }
        };
        tx.commit()?;
        Ok(result)
    }
}
