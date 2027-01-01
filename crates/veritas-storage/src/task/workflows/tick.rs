use super::*;

fn begin(tx: &Transaction<'_>, record: &mut Value, now: i64) -> Result<()> {
    let access = json!([workspace(tx)?, record["actor"]]);
    let run = workflow::start_workflow_run(
        &record["definition"],
        &record["event"],
        &access,
        now,
        text(&record["id"])?,
        None,
    );
    if let Ok(run) = run {
        record["run"] = run;
        log(record, now, "Started")?;
        advance(record, "start", now, None)
    } else {
        stop(
            record,
            now,
            "failed",
            "Workflow inputs are unavailable or invalid",
        )
    }
}

fn tick(tx: &Transaction<'_>, board: &Value, r: &mut Value, now: i64) -> Result<bool> {
    let status = text(&r["status"])?;
    if status == "dispatching" {
        stop(
            r,
            now,
            "uncertain",
            "Provider outcome unknown. No automatic retry.",
        )?;
    } else if !can_run(&role(tx, &r["actor"])?) || !has_source(board, r) {
        stop(r, now, "cancelled", "Source or access unavailable")?;
    } else if matches!(status, "armed" | "scheduled") && definition(board, r).is_none() {
        stop(r, now, "cancelled", "Workflow archived or unavailable")?;
    } else if status == "armed" {
        if now >= number(&r["due"])? + 30 * DAY {
            stop(r, now, "expired", "Event watch expired")?;
            return Ok(true);
        }
        let (event, action) = if r.get("watchGrant").is_some() {
            let watched = watch(tx, r, uuid(&r["actor"])?, now)?;
            if watched["unavailable"] == true {
                stop(
                    r,
                    now,
                    "cancelled",
                    "Webhook connection no longer available",
                )?;
                return Ok(true);
            }
            if watched.get("event").is_some() {
                r["task"] = watched["task"].clone();
                r["webhook"] = json!({"grantId":r["watchGrant"],"job":watched["job"]});
            }
            (
                watched.get("event").cloned(),
                "Approved webhook receipt used",
            )
        } else {
            let (event, key) = observe(board, r)?;
            let action = if r["definition"]["trigger"] == "agent" {
                "Agent result observed"
            } else {
                "Task change observed"
            };
            (event.filter(|_| r["baseline"] != key), action)
        };
        let Some(event) = event else {
            r["checkAfter"] = json!(now + 15000);
            return Ok(false);
        };
        log(r, now, action)?;
        r["event"] = event;
        begin(tx, r, now)?;
    } else if status == "scheduled" {
        begin(tx, r, now)?;
    } else if now >= number(&r["run"]["started"])? + HOUR {
        stop(r, now, "expired", "Expired")?;
    } else if status == "wait" {
        advance(r, "continue", now, None)?;
    }
    Ok(true)
}

impl Store {
    pub fn workflow_tick(&self, now: i64) -> Result<usize> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let jobs=tx.prepare("SELECT record FROM preview_workflow_runs WHERE held=0 AND json_extract(record,'$.status') IN ('scheduled','armed','wait','approval','dispatching') AND due<=? ORDER BY due,rowid LIMIT 50")?.query_map([now],|row|row.get::<_,String>(0))?.collect::<std::result::Result<Vec<_>,_>>()?;
        if jobs.is_empty() {
            return Ok(0);
        }
        let board = records::read(&tx)?.unwrap_or(Value::Null);
        let mut count = 0;
        for raw in jobs {
            let mut r = decode_json(&raw)?;
            let changed = tick(&tx, &board, &mut r, now)?;
            save(&tx, &mut r, changed)?;
            count += usize::from(changed);
        }
        tx.commit()?;
        Ok(count)
    }
}

/// A dispatch is consumed exactly once, even when its result never arrives.
pub struct Dispatch {
    pub id: String,
    pub revision: i64,
    pub deadline_ms: i64,
    pub instructions: String,
    pub input: String,
}
fn permitted(tx: &Transaction<'_>, r: &Value) -> Result<bool> {
    Ok(r["providerRevision"]
        == providers::approved_snapshot(tx, read_uuid(workspace(tx)?)?)?.revision
        && manage(&role(tx, &r["actor"])?))
}

impl Store {
    pub fn workflow_claim(
        &self,
        now: i64,
        provider: Option<&str>,
        limit: u32,
    ) -> Result<Option<Dispatch>> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let Some(raw)=tx.query_row("SELECT record FROM preview_workflow_runs WHERE held=0 AND json_extract(record,'$.status')='agent' AND NOT EXISTS(SELECT 1 FROM preview_workflow_runs WHERE held=0 AND json_extract(record,'$.status')='dispatching') ORDER BY rowid LIMIT 1",[],|row|row.get::<_,String>(0)).optional()? else{return Ok(None)};
        let mut r = decode_json(&raw)?;
        let board = records::read(&tx)?.unwrap_or(Value::Null);
        let calls:i64=tx.query_row("SELECT count(*) FROM preview_workflow_runs r,json_each(r.record,'$.events') e WHERE json_extract(e.value,'$.action')='Workspace model request started' AND json_extract(e.value,'$.at')>=?",[now-now.rem_euclid(DAY)],|row|row.get(0))?;
        if provider.is_none()
            || provider != r["providerId"].as_str()
            || !permitted(&tx, &r)?
            || r["liveAgent"] != true
            || !has_source(&board, &r)
            || now >= number(&r["run"]["started"])? + HOUR
            || calls >= i64::from(limit)
        {
            stop(
                &mut r,
                now,
                "failed",
                "Workspace model, permission or run budget unavailable",
            )?;
            save(&tx, &mut r, true)?;
            tx.commit()?;
            return Ok(None);
        }
        let step = &r["definition"]["steps"][number(&r["run"]["step"])? as usize];
        let instructions = text(&step["label"])?.to_owned();
        let source = &r["run"]["values"][text(&step["field"])?];
        let input = source
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| source.to_string());
        r["status"] = json!("dispatching");
        let deadline_ms = (now + 120_000).min(number(&r["run"]["started"])? + HOUR);
        r["checkAfter"] = json!(deadline_ms);
        log(&mut r, now, "Workspace model request started")?;
        save(&tx, &mut r, true)?;
        tx.commit()?;
        Ok(Some(Dispatch {
            id: text(&r["id"])?.to_owned(),
            revision: number(&r["revision"])?,
            deadline_ms,
            instructions,
            input,
        }))
    }
    /// Recheck the durable claim before sending and while awaiting the model.
    /// An unchanged board revision avoids rebuilding the whole board on each poll.
    pub fn workflow_dispatch_active(
        &self,
        job: &Dispatch,
        checked_board: Option<i64>,
    ) -> Result<Option<i64>> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        let Some((r, false)) = load(&tx, &job.id)? else {
            return Ok(None);
        };
        if r["status"] != "dispatching"
            || r["revision"] != job.revision
            || r["cancelRequested"] == true
            || !permitted(&tx, &r)?
        {
            return Ok(None);
        }
        let revision = tx.query_row("SELECT revision FROM preview_workspace", [], |row| {
            row.get(0)
        })?;
        if checked_board != Some(revision)
            && !has_source(&records::read(&tx)?.unwrap_or(Value::Null), &r)
        {
            return Ok(None);
        }
        Ok(Some(revision))
    }
    pub fn workflow_reply(&self, now: i64, job: &Dispatch, reply: Option<&str>) -> Result<bool> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let Some((mut r, false)) = load(&tx, &job.id)? else {
            return Ok(false);
        };
        let cancelled = r["cancelRequested"] == true;
        let expected = if cancelled {
            increment(job.revision)?
        } else {
            job.revision
        };
        if r["status"] != "dispatching" || r["revision"] != expected {
            return Ok(false);
        }
        if cancelled {
            stop(
                &mut r,
                now,
                "uncertain",
                "Cancelled after dispatch. Verify the provider outcome.",
            )?;
        } else if !permitted(&tx, &r)?
            || !has_source(&records::read(&tx)?.unwrap_or(Value::Null), &r)
        {
            stop(
                &mut r,
                now,
                "uncertain",
                "Access changed after dispatch. Verify the provider outcome.",
            )?;
        } else if now >= number(&r["checkAfter"])?
            || now >= number(&r["run"]["started"])? + HOUR
            || now < number(&r["run"]["updated"])?
        {
            stop(
                &mut r,
                now,
                "uncertain",
                "Outside the workflow reply window. No automatic retry.",
            )?;
        } else if let Some(reply) = reply.map(str::trim).filter(|v| !v.is_empty()) {
            let reply: String = reply.chars().take(12000).collect();
            advance(&mut r, "run", now, Some(&reply))?;
            log(&mut r, now, "Workspace model reply saved")?;
        } else {
            stop(
                &mut r,
                now,
                "uncertain",
                "Workspace model did not return a reply. No automatic retry.",
            )?;
        }
        save(&tx, &mut r, true)?;
        tx.commit()?;
        Ok(true)
    }
}
