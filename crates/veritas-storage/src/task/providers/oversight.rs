//! Owner-only attempt views. A handoff moves the right to inspect and stop
//! an existing operation. It never resubmits private messages or charges twice.
use super::*;
use rusqlite::Transaction;
const CHANGED: Error = Error::Conflict("Session changed. Review the current holder.");
const EXPIRED: Error = Error::Conflict("Request expired or resolved.");
const BAD: TaskError = TaskError::InvalidInput("Check the transfer request.");
pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS native_provider_transfers(
 id TEXT PRIMARY KEY,actor TEXT NOT NULL REFERENCES preview_accounts(id),task INTEGER NOT NULL,
 attempt TEXT NOT NULL,holder TEXT NOT NULL,requester TEXT NOT NULL,binding TEXT,
 created INTEGER NOT NULL,status TEXT NOT NULL,resolved INTEGER,successor TEXT,
 UNIQUE(attempt,binding)) STRICT;
CREATE INDEX IF NOT EXISTS native_transfer_task ON native_provider_transfers(actor,task);
CREATE INDEX IF NOT EXISTS native_attempt_task ON native_provider_attempts(actor,task);";

fn digest(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}
fn short(value: &str) -> String {
    digest(value)[..10].to_owned()
}
fn label(session: &str) -> String {
    short(&format!("handoff/{session}"))
}

fn sweep(tx: &Transaction<'_>, now: i64) -> Result<()> {
    refresh(tx, now)?;
    tx.execute("UPDATE native_provider_transfers SET binding=NULL,status='Ended',resolved=?1 WHERE binding IS NOT NULL AND NOT EXISTS(SELECT 1 FROM native_provider_attempts p WHERE p.attempt=native_provider_transfers.attempt AND p.status IN ('queued','running'))",[now])?;
    tx.execute("UPDATE native_provider_transfers SET binding=NULL,status='Expired',resolved=?1 WHERE binding IS NOT NULL AND (created+60000<=?1 OR NOT EXISTS(SELECT 1 FROM preview_sessions s JOIN preview_accounts a ON a.id=s.actor AND s.credential=a.credential WHERE s.id=native_provider_transfers.binding AND s.actor=native_provider_transfers.actor AND a.role='owner' AND s.expires>?1 AND s.idle>?1))",[now])?;
    Ok(())
}
fn holders(tx: &Transaction<'_>, user: &Bound) -> Result<Value> {
    let mut result = json!({});
    let mut stmt=tx.prepare("SELECT task,attempt,engine,status,session,notice FROM native_provider_attempts WHERE actor=?1 AND task IS NOT NULL AND rowid IN(SELECT max(rowid) FROM native_provider_attempts WHERE actor=?1 GROUP BY task)")?;
    let actor = user.actor.id.to_string();
    let mut rows = stmt.query([&actor])?;
    while let Some(row) = rows.next()? {
        let task: i64 = row.get(0)?;
        let attempt: String = row.get(1)?;
        let engine: String = row.get(2)?;
        let status: String = row.get(3)?;
        let session: String = row.get(4)?;
        let state = match status.as_str() {
            "queued" => "Queued",
            "running" if row.get::<_, Option<String>>(5)?.as_deref() == Some("waiting") => {
                "Waiting"
            }
            "running" => "Working",
            "timeout" => "Expired",
            "interrupted" => "Interrupted",
            _ => "Released",
        };
        result[task.to_string()] = json!({"agent":engine,"session":short(&attempt),"state":state,"browser":label(&session),"mine":session==user.session,"transfers":[]});
    }
    let mut stmt=tx.prepare("SELECT task,id,holder,requester,binding,status,created,resolved,successor,attempt FROM (SELECT *,row_number() OVER (PARTITION BY task ORDER BY binding IS NOT NULL DESC,rowid DESC) AS n FROM native_provider_transfers WHERE actor=?1) WHERE n<=12 ORDER BY task,n")?;
    let mut rows = stmt.query([actor])?;
    while let Some(row) = rows.next()? {
        let key = row.get::<_, i64>(0)?.to_string();
        if result[&key].is_null() {
            result[&key] = json!({"transfers":[]});
        }
        let mine = row.get::<_, Option<String>>(4)?.as_deref() == Some(&user.session);
        result[&key]["transfers"].as_array_mut().ok_or(BAD)?.push(json!({
         "id":row.get::<_,String>(1)?,"holder":row.get::<_,String>(2)?,"requester":row.get::<_,String>(3)?,
         "mine":mine,"status":row.get::<_,String>(5)?,"created":row.get::<_,i64>(6)?,
         "resolved":row.get::<_,Option<i64>>(7)?,"successor":row.get::<_,Option<String>>(8)?,
         "session":short(&row.get::<_,String>(9)?)
        }));
    }
    Ok(result)
}
fn transfer(tx: &Transaction<'_>, user: &Bound, doc: &Value, claim: &Access<'_>) -> Result<()> {
    let now = claim.now;
    let action = doc["action"].as_str().ok_or(BAD)?;
    let task = doc["task"]
        .as_i64()
        .filter(|t| (0..=MAX_NUMBER).contains(t))
        .ok_or(BAD)?;
    if doc
        .as_object()
        .ok_or(BAD)?
        .keys()
        .any(|k| !matches!(k.as_str(), "action" | "task" | "session" | "id"))
    {
        return Err(BAD.into());
    }
    let actor = user.actor.id.to_string();
    let (attempt, holder, thread, queued): (String, String, String, bool) = tx
        .query_row(
            "SELECT attempt,session,thread,status='queued' FROM native_provider_attempts
             WHERE actor=?1 AND task=?2 AND status IN ('queued','running') AND deadline>?3",
            params![actor, task, now],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()?
        .ok_or(CHANGED)?;
    if doc["session"] != short(&attempt) {
        return Err(CHANGED);
    }
    check_task(tx, user.actor.id, read_uuid(thread)?, task)?;
    let mine = holder == user.session;
    if action == "request" {
        if mine || doc.get("id").is_some() {
            return Err(
                TaskError::Denied("Use a different signed-in browser to request control.").into(),
            );
        }
        let (count,exists):(i64,bool)=tx.query_row("SELECT count(*),coalesce(max(binding=?),0) FROM native_provider_transfers WHERE attempt=? AND binding IS NOT NULL",params![user.session,attempt],|r|Ok((r.get(0)?,r.get(1)?)))?;
        if exists {
            return Err(Error::Conflict("Request already pending."));
        }
        if count >= 10 {
            return Err(Error::Quota("Too many pending requests."));
        }
        tx.execute(
            "INSERT INTO native_provider_transfers VALUES(?,?,?,?,?,?,?,?,'Pending',NULL,NULL)",
            params![
                Uuid::new_v4().to_string(),
                actor,
                task,
                attempt,
                label(&holder),
                label(&user.session),
                user.session,
                now
            ],
        )?;
        return Ok(());
    }
    let id = doc["id"].as_str().ok_or(EXPIRED)?;
    let (binding, created): (String, i64) = tx
        .query_row(
            "SELECT t.binding,t.created FROM native_provider_transfers t
             JOIN preview_sessions s ON s.id=t.binding AND s.actor=t.actor
             JOIN preview_accounts a ON a.id=s.actor AND a.credential=s.credential
             WHERE t.id=?1 AND t.attempt=?2 AND t.created+60000>?3
               AND s.expires>?3 AND s.idle>?3 AND a.role='owner'",
            params![id, attempt, now],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
        .ok_or(EXPIRED)?;
    if !(if matches!(action, "cancel" | "recover") {
        binding == user.session
    } else {
        mine
    }) {
        return Err(TaskError::Denied("This browser cannot decide that request.").into());
    }
    let mut successor = None;
    let status = match action {
        "cancel" => "Cancelled",
        "deny" => "Denied",
        "recover" => {
            if now < created + 30000 {
                return Err(Error::Conflict(
                    "Wait 30 seconds before releasing a disconnected session.",
                ));
            }
            tx.execute("UPDATE native_provider_attempts SET status='cancelled',reply=NULL,revision=revision+1 WHERE attempt=?",[&attempt])?;
            "Recovered"
        }
        "accept" => {
            let next = Uuid::new_v4().to_string();
            successor = Some(short(&next));
            if queued {
                if tx.execute(
                    "UPDATE native_provider_pending SET approved=0
                     WHERE request=(SELECT request FROM native_provider_attempts
                                    WHERE attempt=?1 AND status='queued')",
                    [&attempt],
                )? != 1
                {
                    return Err(CHANGED);
                }
                if tx.execute(
                    "UPDATE native_provider_attempts SET attempt=?1,session=?2,revision=revision+1
                     WHERE attempt=?3 AND status='queued' AND executor_attempt IS NULL
                       AND executor_session IS NULL",
                    params![next, binding, attempt],
                )? != 1
                {
                    return Err(CHANGED);
                }
            } else {
                tx.execute("UPDATE native_provider_attempts SET executor_attempt=coalesce(executor_attempt,attempt),executor_session=coalesce(executor_session,?), attempt=?,session=?,revision=revision+1 WHERE attempt=? AND status='running'",params![digest(claim.hash),next,binding,attempt])?;
            }
            "Accepted"
        }
        _ => return Err(BAD.into()),
    };
    tx.execute("UPDATE native_provider_transfers SET status=?,binding=NULL,resolved=?,successor=? WHERE id=?",params![status,now,successor,id])?;
    if matches!(action, "recover" | "accept") {
        tx.execute("UPDATE native_provider_transfers SET status='Superseded',binding=NULL,resolved=? WHERE attempt=? AND binding IS NOT NULL",params![now,attempt])?;
    }
    Ok(())
}

fn history(
    tx: &Transaction<'_>,
    user: &Bound,
    doc: &Value,
    recent: bool,
    models: &[(String, String, String)],
) -> Result<Value> {
    let prefs: String = tx.query_row(
        "SELECT prefs FROM preview_accounts WHERE id=?",
        [user.actor.id.to_string()],
        |r| r.get(0),
    )?;
    let prefs = decode_json(&prefs)?;
    let mut threads = Vec::new();
    let board = records::read(tx)?.unwrap_or(Value::Null);
    let task = if recent {
        None
    } else {
        let task = doc["task"]
            .as_i64()
            .ok_or(TaskError::InvalidInput("Choose a task."))?;
        board["tasks"].as_array().and_then(|all| {
            all.iter().find(|t| {
                t["id"] == task
                    && board::visible_task(&board, t)
                    && t["bin"].as_str().is_none_or(str::is_empty)
            })
        })
    };
    for chat in prefs["chats"].as_array().into_iter().flatten() {
        if chat["archived"] == true {
            continue;
        }
        if if recent {
            doc["project"] == -1 || chat["project"] == doc["project"]
        } else {
            task.is_some_and(|t| t["id"] == chat["task"] && t["p"] == chat["project"])
        } {
            threads.push(&chat["id"]);
        }
    }
    let mut stmt=tx.prepare("SELECT thread,attempt,engine,mode,created,status,reply,endpoint_id FROM native_provider_attempts WHERE actor=?1 AND session=?2 AND thread IN(SELECT value FROM json_each(?3)) AND (?4 OR task=?5) ORDER BY created DESC,rowid DESC LIMIT ?6")?;
    let mut rows = stmt.query(params![
        user.actor.id.to_string(),
        user.session,
        json!(threads).to_string(),
        recent,
        doc["task"].as_i64(),
        if recent { 25 } else { -1 }
    ])?;
    let mut list = Vec::new();
    let mut response = json!({});
    while let Some(row) = rows.next()? {
        let attempt: String = row.get(1)?;
        let status: String = row.get(5)?;
        let mut item =
            json!({"agent":row.get::<_,String>(2)?,"at":row.get::<_,i64>(4)?,"status":status});
        if let Some(binding) = row.get::<_, Option<String>>(7)?
            && let Some((_, _, name)) = models
                .iter()
                .find(|(engine, id, _)| item["agent"] == *engine && binding == *id)
        {
            item["model"] = json!(name);
        }
        if recent {
            item["threadId"] = json!(row.get::<_, String>(0)?);
            item["attemptId"] = json!(attempt);
            if status == "completed" {
                item["reply"] = json!(row.get::<_, String>(6)?);
            }
        } else {
            item["ref"] = json!(digest(&attempt));
            item["mode"] = json!(row.get::<_, String>(3)?);
            if (doc["ref"].is_null() && list.is_empty()) || doc["ref"] == item["ref"] {
                response["current"] = item.clone();
                if status == "completed" {
                    response["reply"] = json!(row.get::<_, String>(6)?);
                }
            }
        }
        list.push(item);
    }
    if recent {
        return Ok(Value::Array(list));
    }
    response["items"] = Value::Array(list);
    Ok(response)
}
impl Store {
    pub fn provider_view(
        &self,
        claim: &Access<'_>,
        action: &str,
        doc: &Value,
        engines: &[String],
    ) -> Result<Value> {
        self.provider_view_with_models(claim, action, doc, engines, &[])
    }
    /// Show the model only when its current endpoint matches the original
    /// reviewed binding. Never return the host's endpoint ID to a browser.
    pub fn provider_view_with_models(
        &self,
        claim: &Access<'_>,
        action: &str,
        doc: &Value,
        engines: &[String],
        models: &[(String, String, String)],
    ) -> Result<Value> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let user = access(&tx, claim)?;
        if user.actor.role != "owner"
            || tx.prepare("SELECT 1 FROM preview_team")?.exists([])?
            || engines.is_empty()
        {
            return Err(TaskError::Denied("Local agent access required.").into());
        }
        sweep(&tx, claim.now)?;
        let result = match action {
            "defaultAgent" => {
                let engine = doc["engine"].as_str().ok_or(BAD)?;
                if !engine.is_empty() && !engines.iter().any(|name| name == engine && name != "Pi")
                {
                    return Err(TaskError::InvalidInput("Agent unavailable.").into());
                }
                let version = doc["version"].as_i64().ok_or(BAD)?;
                let revision = doc["revision"].as_i64().ok_or(BAD)?;
                let next = increment(version)?;
                if tx.execute("UPDATE preview_accounts SET prefs=CASE WHEN ?1='' THEN json_remove(prefs,'$.defaultAgent') ELSE json_set(prefs,'$.defaultAgent',?1) END,version=?2 WHERE id=?3 AND version=?4 AND (SELECT revision FROM preview_workspace)=?5",params![engine,next,claim.actor.to_string(),version,revision])?!=1{return Err(Error::Conflict("Preferences changed. Refresh Settings."))}
                json!({"version":next})
            }
            "holders" => holders(&tx, &user)?,
            "handoff" => {
                transfer(&tx, &user, doc, claim)?;
                holders(&tx, &user)?
            }
            "capacity" => {
                let busy = tx
                    .prepare("SELECT engine,status='queued' FROM native_provider_attempts WHERE status IN ('queued','running')")?
                    .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)))?
                    .collect::<Result<Vec<_>, _>>()?;
                let pending = busy.iter().filter(|(_, queued)| *queued).count() as u32;
                json!({"full":pending>=MAX_PENDING,"busy":engines.iter().filter(|name|busy.iter().any(|(engine, _)|engine==*name)).collect::<Vec<_>>()})
            }
            "squad" | "attempts" => history(&tx, &user, doc, action == "squad", models)?,
            _ => return Err(BAD.into()),
        };
        tx.commit()?;
        Ok(result)
    }

    /// Poll and finish are private executor operations. Browser requests always
    /// use the current controller's session and new attempt ID instead.
    pub fn provider_executing(&self, claim: &Access<'_>, key: Lookup) -> Result<bool> {
        self.executor_change(claim, key, None, false, || Some(()))
    }
    pub fn provider_waiting(&self, claim: &Access<'_>, key: Lookup) -> Result<bool> {
        self.executor_change(claim, key, None, true, || Some(()))
    }
    pub fn provider_complete<G>(
        &self,
        claim: &Access<'_>,
        key: Lookup,
        outcome: Outcome,
        reply: Option<&str>,
        connection: impl FnOnce() -> Option<G>,
    ) -> Result<()> {
        self.executor_change(claim, key, Some((outcome, reply)), false, connection)
            .map(|_| ())
    }
    fn executor_change<G>(
        &self,
        claim: &Access<'_>,
        key: Lookup,
        completion: Option<(Outcome, Option<&str>)>,
        waiting: bool,
        connection: impl FnOnce() -> Option<G>,
    ) -> Result<bool> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        refresh(&tx, claim.now)?;
        let live=tx.query_row("SELECT attempt,task FROM native_provider_attempts WHERE request=?1 AND workspace=?2 AND actor=?3 AND thread=?4 AND queue=?5 AND coalesce(executor_attempt,attempt)=?6 AND status='running' AND (
                 (executor_session IS NULL AND session=(SELECT id FROM preview_sessions WHERE digest=?7 AND actor=?3))
                 OR executor_session=?8)",
            params![key.request_id.to_string(),claim.workspace.to_string(),claim.actor.to_string(),key.thread_id.to_string(),key.queue_id.ok_or(BAD)?.to_string(),key.attempt_id.ok_or(BAD)?.to_string(),claim.hash,digest(claim.hash)],|r|Ok((r.get::<_,String>(0)?,r.get::<_,Option<i64>>(1)?))).optional()?;
        let Some((attempt, task)) = live else {
            tx.commit()?;
            return Ok(false);
        };
        let allowed = if let Some(task) = task {
            match check_task(&tx, claim.actor, key.thread_id, task) {
                Ok(()) => true,
                Err(Error::Conflict(_)) => false,
                Err(e) => return Err(e),
            }
        } else {
            true
        };
        let connection = completion.and_then(|_| connection());
        if !allowed || (completion.is_some() && connection.is_none()) {
            finish(
                &tx,
                claim.workspace,
                key.request_id,
                &attempt,
                Outcome::Cancelled,
                None,
            )?;
        } else if waiting && task.is_some() {
            tx.execute("UPDATE native_provider_attempts SET notice='waiting' WHERE attempt=?1 AND status='running'",[&attempt])?;
        } else if let Some((outcome, reply)) = completion {
            finish(
                &tx,
                claim.workspace,
                key.request_id,
                &attempt,
                outcome,
                reply,
            )?;
        }
        tx.commit()?;
        Ok(allowed)
    }
}
