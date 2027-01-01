//! The private pending table is bounded to 20 waiting loopback turns.
//! Terminal receipts retain no input. A promotion and its charge commit
//! together before any network work. Running turns are never replayed.
use super::*;

pub struct Pending {
    pub endpoint: String,
    pub payload: String,
    pub legacy: bool,
}

pub struct Dispatch {
    pub workspace: Uuid,
    pub actor: Uuid,
    pub session: Uuid,
    pub hash: String,
    pub key: Lookup,
    pub task: Option<i64>,
    pub engine: String,
    pub payload: String,
}

pub(super) fn initialize(tx: &rusqlite::Transaction<'_>) -> Result<(), TaskError> {
    // SQLite cannot alter a CHECK constraint in place. Preserve row order,
    // explicit executor bindings and the child viewer records in this transaction.
    if !tx.prepare("SELECT 1 FROM sqlite_schema WHERE name='native_provider_attempts' AND instr(sql,'''queued''')>0")?.exists([])? {
        tx.execute_batch("ALTER TABLE native_rex_views RENAME TO previous_rex_views;
            ALTER TABLE native_provider_attempts RENAME TO previous_provider_attempts;
            DROP INDEX native_provider_active_thread;
            DROP INDEX native_provider_active_task;")?;
        tx.execute_batch(SCHEMA)?;
        tx.execute_batch(rex::SCHEMA)?;
        tx.execute_batch("INSERT INTO native_provider_attempts
            SELECT request,queue,attempt,workspace,actor,session,signature,thread,task,engine,mode,
                   created,deadline,revision,status,reply,synthetic,notice,executor_attempt,executor_session
            FROM previous_provider_attempts ORDER BY rowid;
            INSERT INTO native_rex_views SELECT * FROM previous_rex_views;
            DROP TABLE previous_rex_views;
            DROP TABLE previous_provider_attempts;")?;
    }
    tx.execute_batch("CREATE TABLE IF NOT EXISTS native_provider_pending(
        request TEXT PRIMARY KEY REFERENCES native_provider_attempts(request) ON DELETE CASCADE,
        payload TEXT NOT NULL CHECK(length(CAST(payload AS BLOB))<=196608 AND json_valid(payload) AND json_type(payload)='array' AND json_array_length(payload)>0),
        approved INTEGER NOT NULL DEFAULT 0 CHECK(approved IN (0,1)),
        endpoint TEXT NOT NULL CHECK(length(endpoint)=64)
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS native_provider_release_payload AFTER UPDATE OF status ON native_provider_attempts
    WHEN OLD.status='queued' AND NEW.status!='queued'
    BEGIN DELETE FROM native_provider_pending WHERE request=OLD.request; END;
    CREATE TRIGGER IF NOT EXISTS native_provider_end_session AFTER DELETE ON preview_sessions
    BEGIN UPDATE native_provider_attempts SET status='cancelled',revision=revision+1
    WHERE session=OLD.id AND status='queued'; END;")?;
    Ok(())
}

impl Store {
    /// Pick only a still-authorized local owner request. This also runs at
    /// startup when a removed harness must invalidate any previously held turns.
    pub fn provider_next(
        &self,
        now: i64,
        targets: &[(String, String)],
        limit: u32,
    ) -> Result<Option<Dispatch>> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        if !db
            .prepare("SELECT 1 FROM native_provider_pending")?
            .exists([])?
        {
            return Ok(None);
        }
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        refresh(&tx, now)?;
        let workspace =
            read_uuid(tx.query_row("SELECT id FROM preview_workspace", [], |r| r.get(0))?)?;
        let config = controls::settings(&tx, workspace)?;
        let team = tx.prepare("SELECT 1 FROM preview_team")?.exists([])?;
        let mut invalid = Vec::new();
        {
            let mut query=tx.prepare("SELECT p.request,p.engine,q.endpoint FROM native_provider_attempts p JOIN native_provider_pending q USING(request)")?;
            let mut rows = query.query([])?;
            while let Some(row) = rows.next()? {
                let target = (row.get::<_, String>(1)?, row.get::<_, String>(2)?);
                if team || !targets.contains(&target) {
                    invalid.push(row.get::<_, String>(0)?);
                }
            }
        }
        for id in invalid {
            cancel(&tx, &id)?;
        }
        if config["paused"] == true
            || tx
                .prepare("SELECT 1 FROM native_provider_attempts WHERE status='running'")?
                .exists([])?
        {
            tx.commit()?;
            return Ok(None);
        }
        while let Some((id, hash, payload)) = next_ready(&tx, config["approve"] == true)? {
            let request = read_uuid(id.clone())?;
            let row = lookup(&tx, workspace, request)?.ok_or(crate::Error::InvalidIdentity)?;
            let actor = read_uuid(row.actor)?;
            let claim = Access {
                workspace,
                actor,
                hash: &hash,
                now,
            };
            let user = access(&tx, &claim)?;
            let thread = read_uuid(row.thread)?;
            let attempt = read_uuid(row.attempt)?;
            if !controls::still_attached(&tx, actor, thread, row.task)? {
                cancel(&tx, &id)?;
                continue;
            }
            let used = controls::used(&tx, &claim)?;
            if used >= u64::from(limit)
                || config["hard"] == true
                    && config["limit"].as_u64().is_some_and(|n| n > 0 && used >= n)
            {
                break;
            }
            spend(&tx, &claim, Billing::Actor, limit)?;
            if tx.execute("UPDATE native_provider_attempts SET status='running',revision=revision+1,deadline=?1 WHERE request=?2 AND session=?3 AND status='queued'",
                params![now.saturating_add(31_000),id,user.session])?!=1 {return Err(Error::Conflict(REQUEST_UNAVAILABLE))}
            let key = Lookup {
                request_id: request,
                thread_id: thread,
                queue_id: Some(read_uuid(row.queue)?),
                attempt_id: Some(attempt),
            };
            let dispatch = Dispatch {
                workspace,
                actor,
                session: read_uuid(user.session)?,
                hash,
                key,
                task: row.task,
                engine: row.engine,
                payload,
            };
            tx.commit()?;
            return Ok(Some(dispatch));
        }
        tx.commit()?;
        Ok(None)
    }
}

fn next_ready(db: &Connection, approval: bool) -> Result<Option<(String, String, String)>> {
    Ok(db
        .query_row(
            "SELECT p.request,s.digest,q.payload FROM native_provider_pending q
         JOIN native_provider_attempts p USING(request) JOIN preview_sessions s ON s.id=p.session
         WHERE p.status='queued' AND (?1=0 OR q.approved=1) ORDER BY p.rowid LIMIT 1",
            [approval],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?)
}

fn cancel(db: &Connection, id: &str) -> Result<()> {
    db.execute("UPDATE native_provider_attempts SET status='cancelled',revision=revision+1 WHERE request=?1 AND status='queued'",[id])?;
    Ok(())
}
