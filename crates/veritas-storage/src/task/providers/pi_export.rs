//! Private reply lookup for the local operator's approved Pi file export.
use super::*;
use rusqlite::Transaction;

fn reply(
    tx: &Transaction<'_>,
    claim: &Access<'_>,
    attempt: Uuid,
    thread: Uuid,
    task: i64,
) -> Result<String> {
    let user = access(tx, claim)?;
    if user.actor.role != "owner" || tx.prepare("SELECT 1 FROM preview_team")?.exists([])? {
        return Err(TaskError::Denied(AGENT_ACCESS).into());
    }
    let reply: String = tx
        .query_row(
            "SELECT reply FROM native_provider_attempts
         WHERE attempt=?1 AND workspace=?2 AND actor=?3 AND session=?4
           AND thread=?5 AND task=?6 AND engine='Pi' AND synthetic=0
           AND status='completed' AND reply IS NOT NULL
           AND executor_attempt IS NULL AND executor_session IS NULL",
            params![
                attempt.to_string(),
                claim.workspace.to_string(),
                claim.actor.to_string(),
                user.session,
                thread.to_string(),
                task
            ],
            |row| row.get(0),
        )
        .optional()?
        .filter(|reply: &String| usable_reply(reply))
        .ok_or(TaskError::Missing("Completed Pi reply unavailable."))?;
    check_task(tx, claim.actor, thread, task)?;
    Ok(reply)
}

impl Store {
    /// Read exactly the stored reply. Reviewing a reply does not renew a session.
    pub fn provider_pi_review(
        &self,
        claim: &Access<'_>,
        attempt: Uuid,
        thread: Uuid,
        task: i64,
    ) -> Result<String> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        reply(&tx, claim, attempt, thread, task)
    }

    /// Keep task and session authority stable until the staged local file is
    /// published. The callback publishes only the supplied reply, with no
    /// provider or network calls. The host owns separate one-use consent.
    pub fn provider_pi_export<T>(
        &self,
        claim: &Access<'_>,
        attempt: Uuid,
        thread: Uuid,
        task: i64,
        publish: impl FnOnce(&str) -> Result<T>,
    ) -> Result<T> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let reply = reply(&tx, claim, attempt, thread, task)?;
        // Nothing is written to SQLite. Release the reservation by dropping
        // the transaction after the callback, leaving no commit after publication.
        publish(&reply)
    }
}
