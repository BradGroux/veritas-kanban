//! Keep the database from growing without limit.
//!
//! Edit receipts and finished jobs expire on their own. Task and access history
//! stays until the owner chooses a limit. Each call removes one small batch in
//! its own transaction, so edits never wait for a long cleanup.
use super::*;
use rusqlite::{Transaction, TransactionBehavior};

pub const RECEIPT_DAYS: i64 = 90;
pub const JOB_DAYS: i64 = 365;
const DAY: i64 = 86_400_000;
const BATCH: i64 = 100;
const PAGE: i64 = 500;
const YEARS: [i64; 5] = [1, 2, 3, 5, 7];
const OWNER: TaskError = TaskError::Denied("Owner access required.");
const INVALID: TaskError = TaskError::InvalidInput("Could not process this request.");

/// A repeated request must not start work again after its job was removed.
pub(super) fn reject_used(
    db: &rusqlite::Connection,
    scope: &str,
    request: &str,
) -> Result<(), TaskError> {
    if db.query_row(
        "SELECT EXISTS(SELECT 1 FROM used_requests WHERE scope=?1 AND request=?2)",
        [scope, request],
        |row| row.get(0),
    )? {
        return Err(TaskError::MutationUsed);
    }
    Ok(())
}

/// Receipts older than the oldest useful mark. The newest row always stays,
/// because SQLite would otherwise give its number to a later record.
fn receipts(tx: &Transaction<'_>, now: i64) -> Result<usize, TaskError> {
    tx.execute(
        "INSERT OR IGNORE INTO receipt_marks(at,through)
         SELECT ?1,coalesce(max(rowid),0) FROM mutations
         HAVING NOT EXISTS(SELECT 1 FROM receipt_marks WHERE at>?1-?2)",
        params![now, DAY],
    )?;
    let Some((at, through)) = tx
        .query_row(
            "SELECT at,through FROM receipt_marks WHERE at<=?1 ORDER BY at DESC LIMIT 1",
            [now - RECEIPT_DAYS * DAY],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
        )
        .optional()?
    else {
        return Ok(0);
    };
    tx.execute("DELETE FROM receipt_marks WHERE at<?1", [at])?;
    // An edit that compares against an old revision or version is refused, so a
    // request without its receipt gets a conflict instead of a second change.
    Ok(tx.execute(
        "DELETE FROM mutations WHERE rowid IN (
            SELECT rowid FROM mutations m WHERE rowid<=?1
              AND rowid<(SELECT max(rowid) FROM mutations)
              AND NOT EXISTS(SELECT 1 FROM pending_mutations p WHERE p.actor=m.actor AND p.request=m.request)
            ORDER BY rowid LIMIT ?2)",
        params![through, BATCH],
    )?)
}

/// Finished jobs only. A job with an uncertain outcome waits for a person.
fn jobs(tx: &Transaction<'_>, now: i64) -> Result<usize, TaskError> {
    let before = now - JOB_DAYS * DAY;
    let connections = tx.execute(
        "DELETE FROM connection_jobs WHERE seq IN (
            SELECT seq FROM connection_jobs WHERE created<?1
              AND status IN ('succeeded','failed','cancelled')
              AND seq<(SELECT max(seq) FROM connection_jobs)
            ORDER BY seq LIMIT ?2)",
        params![before, BATCH],
    )?;
    let done = tx
        .prepare(
            "SELECT id FROM worker_jobs WHERE expires<?1
               AND status NOT IN ('queued','leased','running','uncertain')
               AND seq<(SELECT max(seq) FROM worker_jobs)
             ORDER BY seq LIMIT ?2",
        )?
        .query_map(params![before, BATCH / 4], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    for id in &done {
        for table in ["worker_job_events", "worker_job_attempts"] {
            tx.execute(&format!("DELETE FROM {table} WHERE job=?1"), [id])?;
        }
        tx.execute("DELETE FROM worker_job_handoffs WHERE run=?1", [id])?;
        tx.execute("DELETE FROM worker_jobs WHERE id=?1", [id])?;
    }
    Ok(connections + done.len())
}

/// The oldest task and access history, once an owner has chosen a limit.
fn history(tx: &Transaction<'_>, now: i64) -> Result<usize, TaskError> {
    let Some(years) = tx
        .query_row("SELECT years FROM retention", [], |row| {
            row.get::<_, Option<i64>>(0)
        })
        .optional()?
        .flatten()
    else {
        return Ok(0);
    };
    let before = now - years * 365 * DAY;
    let mut removed = 0;
    for (table, floor, kept) in [
        ("journal", "journal", ""),
        (
            "identity_audit",
            "audit",
            "AND action NOT IN ('setup','restore','retention')",
        ),
    ] {
        let rows = tx
            .prepare(&format!(
                "SELECT seq,at FROM {table} WHERE seq<(SELECT max(seq) FROM {table}) {kept}
                 ORDER BY seq LIMIT ?1"
            ))?
            .query_map([BATCH], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let old = rows.iter().take_while(|(_, at)| *at < before).count();
        let Some((through, _)) = old.checked_sub(1).map(|last| rows[last]) else {
            continue;
        };
        tx.execute(
            &format!("UPDATE retention SET {floor}=max({floor},?1)"),
            [through],
        )?;
        if table == "identity_audit" {
            tx.execute(
                "DELETE FROM import_audit WHERE seq IN
                 (SELECT seq FROM identity_audit WHERE seq<=?1 AND action NOT IN ('setup','restore','retention'))",
                [through],
            )?;
        }
        removed += tx.execute(
            &format!("DELETE FROM {table} WHERE seq<=?1 {kept}"),
            [through],
        )?;
    }
    Ok(removed)
}

fn owner(db: &rusqlite::Connection, actor: Uuid, hash: &str, now: i64) -> Result<(), TaskError> {
    session(db, hash, now)?
        .filter(|current| current.id == actor)
        .ok_or(TaskError::Unauthenticated)
        .and_then(|current| {
            if current.role == "owner" {
                Ok(())
            } else {
                Err(OWNER)
            }
        })
}

fn status(db: &rusqlite::Connection) -> Result<Value, TaskError> {
    let pragma = |name| db.pragma_query_value(None, name, |row| row.get::<_, i64>(0));
    let size = pragma("page_size")?;
    let count = |table: &str| {
        db.query_row(&format!("SELECT count(*) FROM {table}"), [], |row| {
            row.get::<_, i64>(0)
        })
    };
    let oldest = |sql| db.query_row(sql, [], |row| row.get::<_, Option<i64>>(0));
    let (years, cleaned) = db
        .query_row("SELECT years,cleaned FROM retention", [], |row| {
            Ok((row.get::<_, Option<i64>>(0)?, row.get::<_, Option<i64>>(1)?))
        })
        .optional()?
        .unwrap_or_default();
    Ok(json!({
        "bytes":pragma("page_count")? * size, "reusable":pragma("freelist_count")? * size,
        "years":years, "cleaned":cleaned, "receiptDays":RECEIPT_DAYS, "jobDays":JOB_DAYS,
        "counts":{"tasks":count("journal")?,"access":count("identity_audit")?,
            "jobs":count("connection_jobs")? + count("worker_jobs")?,"receipts":count("mutations")?},
        "oldest":{"tasks":oldest("SELECT at FROM journal ORDER BY seq LIMIT 1").optional()?.flatten(),
            "access":oldest("SELECT at FROM identity_audit ORDER BY seq LIMIT 1").optional()?.flatten()},
    }))
}

fn export(db: &rusqlite::Connection, kind: &str, after: i64) -> Result<Value, TaskError> {
    let sql = match kind {
        "tasks" => {
            "SELECT seq,json_object('seq',seq,'task',task,'revision',revision,'actor',actor,'at',at,
                'created',created,'origin',origin,
                'agent',(SELECT g.name FROM agent_entries e JOIN agents g ON g.id=e.agent WHERE e.kind='task' AND e.entry=journal.seq),'changes',json(delta))
             FROM journal WHERE seq>?1 ORDER BY seq LIMIT ?2"
        }
        "access" => {
            "SELECT seq,json_object('seq',seq,'actor',actor,'action',action,'target',target,'at',at)
             FROM identity_audit WHERE seq>?1 ORDER BY seq LIMIT ?2"
        }
        "connections" => {
            "SELECT seq,json_object('seq',seq,'id',id,'connection',grant_id,'status',status,'at',created,
                'cents',cents,'result',result,'decision',json(decision))
             FROM connection_jobs WHERE seq>?1 ORDER BY seq LIMIT ?2"
        }
        "workers" => {
            "SELECT seq,json_object('seq',seq,'id',id,'worker',worker,'actor',actor,'task',task,
                'destination',destination,'status',status,'result',result)
             FROM worker_jobs WHERE seq>?1 ORDER BY seq LIMIT ?2"
        }
        _ => return Err(INVALID),
    };
    // Results can be large. A page also ends once it reaches four megabytes.
    let mut query = db.prepare(sql)?;
    let mut found = query.query(params![after, PAGE])?;
    let (mut rows, mut last, mut bytes) = (Vec::new(), None, 0);
    while let Some(row) = found.next()? {
        let text: String = row.get(1)?;
        bytes += text.len();
        last = Some(row.get::<_, i64>(0)?);
        rows.push(decode_json(&text)?);
        if bytes > 4 * 1024 * 1024 {
            break;
        }
    }
    Ok(json!({"rows":rows,"after":last}))
}

impl Store {
    /// Remove one batch. Returns false once nothing is left to remove.
    pub fn clean_history(&self, now: i64) -> Result<bool, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        // One kind of record at a time keeps each transaction short.
        let more = receipts(&tx, now)? > 0 || jobs(&tx, now)? > 0 || history(&tx, now)? > 0;
        if !more {
            tx.execute(
                "INSERT INTO retention(singleton,cleaned) VALUES(1,?1)
                 ON CONFLICT(singleton) DO UPDATE SET cleaned=excluded.cleaned",
                [now],
            )?;
        }
        tx.commit()?;
        Ok(more)
    }

    /// Show sizes, export a page or change how long history stays.
    pub fn history_settings(
        &self,
        actor: Uuid,
        hash: &str,
        now: i64,
        input: &Value,
    ) -> Result<Value, TaskError> {
        if let Some(kind) = input.get("export") {
            let after = input["after"].as_i64().unwrap_or(0);
            let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            let tx = db.transaction()?;
            owner(&tx, actor, hash, now)?;
            return export(&tx, kind.as_str().ok_or(INVALID)?, after);
        }
        let Some(years) = input.get("years") else {
            let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            let tx = db.transaction()?;
            owner(&tx, actor, hash, now)?;
            return status(&tx);
        };
        let years = match years {
            Value::Null => None,
            value => Some(
                value
                    .as_i64()
                    .filter(|years| YEARS.contains(years))
                    .ok_or(INVALID)?,
            ),
        };
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        owner(&tx, actor, hash, now)?;
        tx.execute(
            "INSERT INTO retention(singleton,years) VALUES(1,?1)
             ON CONFLICT(singleton) DO UPDATE SET years=excluded.years",
            [years],
        )?;
        let choice = years.map_or("forever".to_owned(), |years| years.to_string());
        identity::audit(&tx, &actor.to_string(), "retention", Some(&choice), now)?;
        let saved = status(&tx)?;
        tx.commit()?;
        Ok(saved)
    }
}

#[cfg(test)]
mod tests;
