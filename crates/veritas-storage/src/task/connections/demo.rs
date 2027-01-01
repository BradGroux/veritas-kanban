//! Only the two bundled scenes can run. The clip, task link, job proof and
//! success receipt commit together, including after a lost HTTP response.
use super::*;

pub(super) fn task<'a>(board: &'a Value, request: &Value) -> Result<&'a Value, TaskError> {
    runs::selected_task(board, request)
        .filter(|t| t["bin"].as_str().unwrap_or_default().is_empty())
        .ok_or_else(|| conflict("Choose an active task on a recording host."))
}

pub(super) fn description(fields: &Value) -> Result<Value, TaskError> {
    let (caption, expected) = match fields["scene"].as_str() {
        Some("review") => ("Send the example task to review.", "In review"),
        Some("skills") => ("Open Skills in the Library.", "New skill"),
        _ => return Err(INVALID),
    };
    if !matches!(fields["theme"].as_str(), Some("light" | "dark")) {
        return Err(INVALID);
    }
    Ok(
        json!({"scene":fields["scene"],"theme":fields["theme"],"caption":caption,"expected":expected}),
    )
}

fn settle(
    tx: &Connection,
    grant: Uuid,
    job: Uuid,
    current: &runs::Job,
    saved: bool,
) -> Result<Value, TaskError> {
    let fields = &current.request["fields"];
    let (status, result) = if saved {
        (
            "succeeded",
            format!(
                "VK-{}@{}",
                fields["task"].as_str().ok_or(INVALID)?,
                fields["revision"].as_str().ok_or(INVALID)?
            ),
        )
    } else {
        (
            "failed",
            "Recording stopped. Check the task and local runner.".to_owned(),
        )
    };
    tx.execute("UPDATE preview_connection_jobs SET status=?2,result=?3 WHERE id=?1 AND status IN ('running','uncertain')",params![job.to_string(),status,result])?;
    Ok(runs::job(tx, grant, job)?.receipt)
}

pub(super) fn reconcile(
    tx: &Connection,
    actor: Uuid,
    grant: Uuid,
    job: Uuid,
    current: &runs::Job,
) -> Result<Value, TaskError> {
    if current.request["approver"] != actor.to_string() {
        return Err(OWNER);
    }
    if current.status() != "uncertain" {
        return Err(conflict(
            "Wait for the recording to finish before checking its receipt.",
        ));
    }
    let saved = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM preview_clip_jobs WHERE job=?1 AND task=?2)",
        params![
            job.to_string(),
            current.request["fields"]["task"].as_str().ok_or(INVALID)?
        ],
        |r| r.get(0),
    )?;
    settle(tx, grant, job, current, saved)
}

fn allowed(
    tx: &Connection,
    identity: &Owner,
    grant_id: Uuid,
    current: &runs::Job,
    generation: i64,
    now: i64,
) -> Result<bool, TaskError> {
    let grant = grant(tx, grant_id)?;
    Ok(current.status() == "running"
        && current.request["action"] == "demo.record"
        && current.request["approver"] == identity.id.to_string()
        && grant.policy.action == "demo.record"
        && grant.generation == generation
        && grant.state == "active"
        && grant.policy.expires > now
        && current.receipt["deadline"]
            .as_i64()
            .is_some_and(|d| d > now)
        && !paused(tx)?
        && current.request["fields"]["revision"].as_str()
            == Some(revision(tx)?.to_string().as_str())
        && owner(tx, identity, now).is_ok())
}

impl Store {
    pub fn demo_active(
        &self,
        identity: &Owner,
        grant: Uuid,
        job: Uuid,
        generation: i64,
        now: i64,
    ) -> Result<bool, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        allowed(
            &tx,
            identity,
            grant,
            &runs::job(&tx, grant, job)?,
            generation,
            now,
        )
    }

    pub fn finish_demo(
        &self,
        identity: &Owner,
        grant: Uuid,
        job: Uuid,
        generation: i64,
        clip: Option<&Value>,
        now: i64,
    ) -> Result<(), TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let mut tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let current = runs::job(&tx, grant, job)?;
        if current.request["action"] != "demo.record"
            || current.request["approver"] != identity.id.to_string()
        {
            return Err(OWNER);
        }
        if current.status() != "running" {
            return Ok(());
        }
        let mut saved = false;
        if let Some(clip) = clip
            && allowed(&tx, identity, grant, &current, generation, now)?
        {
            let board = records::read(&tx)?.ok_or(INVALID)?;
            let task = task(&board, &current.request)?["id"]
                .as_i64()
                .ok_or(INVALID)?;
            let expected = description(&current.request["fields"])?;
            if clip["type"] == "video/mp4"
                && clip["guide"]["title"] == expected["caption"]
                && clip["guide"]["steps"][0]["outcome"] == expected["expected"]
            {
                // Even a failed link must leave no orphan video behind.
                let write = tx.savepoint()?;
                if let Ok((id, changed)) =
                    super::super::media::save_clip(&write, &self.directory, task, clip)
                {
                    if changed {
                        write.execute(
                            "INSERT INTO preview_clip_history VALUES(?1,'save',?2,?3,?4)",
                            params![identity.id.to_string(), task, id, now],
                        )?;
                    }
                    write.execute(
                        "INSERT INTO preview_clip_jobs VALUES(?1,?2,?3)",
                        params![job.to_string(), task, id],
                    )?;
                    write.commit()?;
                    saved = true;
                }
            }
        }
        settle(&tx, grant, job, &current, saved)?;
        tx.commit()?;
        Ok(())
    }
}
