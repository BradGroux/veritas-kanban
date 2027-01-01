//! Private, installation-local activity for a Pi attempt. Only fixed metadata
//! can enter the journal. The provider attempt remains the outcome authority.
use super::*;
use rusqlite::Transaction;

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS native_pi_journal (
    request TEXT PRIMARY KEY REFERENCES native_provider_attempts(request) ON DELETE CASCADE,
    events TEXT NOT NULL CHECK(length(events)<=163840),
    terminal TEXT
) STRICT;";

pub const MAX_PI_EVENTS: usize = 1_024;
const RETAINED_ATTEMPTS: i64 = 128;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PiEvent {
    Accepted,
    AgentStart,
    AgentEnd,
    Streaming,
    Assistant,
    Incomplete,
    ProviderError,
    AutoRetryStart,
    AutoRetryEnd,
    CompactionStart,
    CompactionEnd,
    Settled,
    UnexpectedTool,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct PiUsage {
    pub input: u64,
    pub output: u64,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum PiPhase {
    Review,
    Handled,
    Rejected,
    Denied,
    Cancelled,
    Timeout,
    Failed,
    Interrupted,
    Invalid,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct PiStep {
    pub sequence: usize,
    pub event: PiEvent,
    pub usage: PiUsage,
}

#[derive(Clone, Copy)]
pub enum PiUpdate {
    Event(PiStep),
    Terminal(PiPhase),
}

fn scope(tx: &Transaction<'_>, claim: &Access<'_>, key: Lookup) -> Result<Option<Row>> {
    let user = access(tx, claim)?;
    if user.actor.role != "owner"
        || tx.prepare("SELECT 1 FROM preview_team")?.exists([])?
        || key.queue_id.is_none()
        || key.attempt_id.is_none()
    {
        return Ok(None);
    }
    let row = lookup(tx, claim.workspace, key.request_id)?
        .ok_or(TaskError::Missing(REQUEST_UNAVAILABLE))?;
    let row = matching(row, &user, key)?;
    if row.engine != "Pi" {
        return Ok(None);
    }
    let Some(task) = row.task else {
        return Ok(None);
    };
    match check_task(tx, claim.actor, key.thread_id, task) {
        Ok(()) => Ok(Some(row)),
        Err(Error::Conflict(_)) => Ok(None),
        Err(error) => Err(error),
    }
}

fn retain(tx: &Transaction<'_>, request: &str) -> Result<()> {
    if tx.execute(
        "INSERT OR IGNORE INTO native_pi_journal(request,events) VALUES(?1,'[]')",
        [request],
    )? > 0
    {
        tx.execute(
            "DELETE FROM native_pi_journal WHERE request IN(
                SELECT j.request FROM native_pi_journal j JOIN native_provider_attempts a
                ON a.request=j.request WHERE a.status NOT IN ('queued','running')
                ORDER BY a.created DESC,a.rowid DESC LIMIT -1 OFFSET ?1
            )",
            [RETAINED_ATTEMPTS - 1],
        )?;
    }
    Ok(())
}

impl Store {
    pub fn record_pi_activity(
        &self,
        claim: &Access<'_>,
        key: Lookup,
        update: PiUpdate,
    ) -> Result<bool> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        refresh(&tx, claim.now)?;
        if !scope(&tx, claim, key)?.is_some_and(|row| row.status == "running") {
            tx.commit()?;
            return Ok(false);
        }
        let request = key.request_id.to_string();
        let changed = match update {
            PiUpdate::Event(step)
                if (1..=MAX_PI_EVENTS).contains(&step.sequence)
                    && step.usage.input <= MAX_NUMBER as u64
                    && step.usage.output <= MAX_NUMBER as u64 =>
            {
                retain(&tx, &request)?;
                let event = serde_json::to_string(&step)
                    .map_err(|_| TaskError::from(crate::Error::StoreUnavailable))?;
                tx.execute(
                    "UPDATE native_pi_journal SET events=json_insert(events,'$[#]',json(?2))
                     WHERE request=?1 AND terminal IS NULL AND json_array_length(events)=?3",
                    params![request, event, (step.sequence - 1) as i64],
                )?
            }
            PiUpdate::Terminal(phase) => {
                retain(&tx, &request)?;
                let phase = serde_json::to_string(&phase)
                    .map_err(|_| TaskError::from(crate::Error::StoreUnavailable))?;
                tx.execute(
                    "UPDATE native_pi_journal SET terminal=?2 WHERE request=?1 AND terminal IS NULL",
                    params![request, phase],
                )?
            }
            _ => 0,
        };
        tx.commit()?;
        Ok(changed == 1)
    }
}

pub(super) fn read(tx: &Transaction<'_>, claim: &Access<'_>, key: Lookup) -> Result<Option<Value>> {
    let Some(row) = scope(tx, claim, key)? else {
        return Ok(None);
    };
    let data: Option<(String, Option<String>)> = tx
        .query_row(
            "SELECT events,terminal FROM native_pi_journal WHERE request=?1",
            [key.request_id.to_string()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let Some((events, terminal)) = data else {
        return Ok(None);
    };
    let events: Vec<PiStep> = serde_json::from_str(&events)
        .map_err(|_| TaskError::from(crate::Error::StoreUnavailable))?;
    let last = events.last();
    let phase = match row.status.as_str() {
        "running" => last.map(|step| json!(step.event)).unwrap_or(Value::Null),
        status @ ("interrupted" | "cancelled" | "timeout") => json!(status),
        status => match terminal {
            Some(value) => json!(
                serde_json::from_str::<PiPhase>(&value)
                    .map_err(|_| TaskError::from(crate::Error::StoreUnavailable))?
            ),
            None => json!(status),
        },
    };
    Ok(Some(json!({
        "phase":phase,
        "usage":last.map_or(PiUsage::default(), |step| step.usage),
        "events":events,
    })))
}
