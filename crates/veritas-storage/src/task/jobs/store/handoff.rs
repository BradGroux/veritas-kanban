use super::*;

const HANDOFF: TaskError = TaskError::Denied("Worker handoff is no longer available.");
const MAX_PENDING_HANDOFFS: i64 = 3;
pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS native_job_handoffs(
    id TEXT PRIMARY KEY, run TEXT NOT NULL REFERENCES native_jobs(id),
    from_worker TEXT NOT NULL REFERENCES native_workers(id),
    to_worker TEXT NOT NULL REFERENCES native_workers(id),
    attempt TEXT, generation INTEGER NOT NULL, expires INTEGER NOT NULL,
    state TEXT NOT NULL, created INTEGER NOT NULL, decided INTEGER,
    CHECK(from_worker<>to_worker)
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS native_job_handoff_unique
    ON native_job_handoffs(run,to_worker) WHERE state='pending';
CREATE INDEX IF NOT EXISTS native_job_handoff_due ON native_job_handoffs(state,expires);
";

fn row(row: &rusqlite::Row<'_>) -> Result<Handoff, rusqlite::Error> {
    let uuid = |index| {
        Uuid::parse_str(&row.get::<_, String>(index)?).map_err(|_| rusqlite::Error::InvalidQuery)
    };
    let attempt = row
        .get::<_, Option<String>>(4)?
        .map(|value| Uuid::parse_str(&value))
        .transpose()
        .map_err(|_| rusqlite::Error::InvalidQuery)?;
    let state =
        HandoffState::parse(&row.get::<_, String>(6)?).ok_or(rusqlite::Error::InvalidQuery)?;
    Ok(Handoff {
        id: uuid(0)?,
        run: uuid(1)?,
        from_worker: uuid(2)?,
        to_worker: uuid(3)?,
        requested_by: uuid(7)?,
        attempt,
        expires: row.get(5)?,
        state,
    })
}

fn find(tx: &Transaction<'_>, id: Uuid) -> Result<Handoff, TaskError> {
    tx.query_row("SELECT id,run,from_worker,to_worker,attempt,expires,state,
         (SELECT actor FROM native_jobs j WHERE j.id=native_job_handoffs.run) FROM native_job_handoffs WHERE id=?1",
        [id.to_string()], row).optional()?.ok_or(HANDOFF)
}

pub(super) fn expire(tx: &Transaction<'_>, now: i64) -> Result<(), TaskError> {
    tx.execute(
        "UPDATE native_job_handoffs SET state='expired',decided=?1 WHERE state='pending' AND expires<=?1",
        [now],
    )?;
    tx.execute(
        "UPDATE native_job_handoffs AS h SET state='superseded',decided=?1 WHERE h.state='pending' AND (
            NOT EXISTS(SELECT 1 FROM native_jobs j WHERE j.id=h.run AND j.worker=h.from_worker
                AND j.generation=h.generation AND j.status IN ('queued','leased'))
            OR NOT EXISTS(SELECT 1 FROM native_workers w WHERE w.id=h.to_worker AND w.enabled=1))",
        [now],
    )?;
    Ok(())
}

fn decide(
    tx: &Transaction<'_>,
    proposal: &Handoff,
    state: &str,
    now: i64,
) -> Result<Handoff, TaskError> {
    if tx.execute(
        "UPDATE native_job_handoffs SET state=?1,decided=?2 WHERE id=?3 AND state='pending'",
        params![state, now, proposal.id.to_string()],
    )? != 1
    {
        return Err(HANDOFF);
    }
    find(tx, proposal.id)
}

impl Store {
    pub fn job_request_handoff(
        &self,
        owner: Owner<'_>,
        now: i64,
        run: Uuid,
        to: Uuid,
    ) -> Result<Handoff, TaskError> {
        self.jobs_transaction(|tx| {
            authorize_owner(tx, owner, now)?;
            refresh(tx, now)?;
            expire(tx, now)?;
            let job = fetch(tx, run)?;
            if paused(tx)?
                || job.worker == to
                || !worker_exists(tx, to, job.workspace)?
                || !matches!(job.receipt.status, Status::Queued | Status::Leased)
            {
                return Err(HANDOFF);
            }
            let count: i64 = tx.query_row(
                "SELECT count(*) FROM native_job_handoffs WHERE run=?1 AND state='pending'",
                [run.to_string()],
                |row| row.get(0),
            )?;
            if count >= MAX_PENDING_HANDOFFS {
                return Err(HANDOFF);
            }

            let attempt = job
                .receipt
                .attempt
                .filter(|_| job.receipt.status == Status::Leased);
            let mut expires = job.expires.min(now.saturating_add(CONSENT_EXPIRED));
            if let Some(attempt) = attempt {
                let deadline: i64 = tx.query_row(
                    "SELECT deadline FROM native_job_attempts WHERE id=?1",
                    [attempt.to_string()],
                    |row| row.get(0),
                )?;
                expires = expires.min(deadline);
            }
            let id = Uuid::new_v4();
            if tx.execute(
                "INSERT OR IGNORE INTO native_job_handoffs
                VALUES(?1,?2,?3,?4,?5,?6,?7,'pending',?8,NULL)",
                params![
                    id.to_string(),
                    run.to_string(),
                    job.worker.to_string(),
                    to.to_string(),
                    attempt.map(|value| value.to_string()),
                    job.generation,
                    expires,
                    now
                ],
            )? != 1
            {
                return Err(HANDOFF);
            }
            record(tx, &job, "handoff requested", now, None)?;
            find(tx, id)
        })
    }

    pub fn job_answer_handoff(
        &self,
        auth: WorkerAuth<'_>,
        now: i64,
        id: Uuid,
        accept: bool,
    ) -> Result<Handoff, TaskError> {
        self.answer_handoff(None, auth, now, id, accept)
    }

    /// The local owner operates built-in and Python workers. A remote worker
    /// must always answer through its own enrollment key.
    pub fn job_answer_local_handoff(
        &self,
        owner: Owner<'_>,
        auth: WorkerAuth<'_>,
        now: i64,
        id: Uuid,
        accept: bool,
    ) -> Result<Handoff, TaskError> {
        if !matches!(auth, WorkerAuth::Local { .. }) {
            return Err(INVALID_WORKER);
        }
        self.answer_handoff(Some(owner), auth, now, id, accept)
    }

    fn answer_handoff(
        &self,
        owner: Option<Owner<'_>>,
        auth: WorkerAuth<'_>,
        now: i64,
        id: Uuid,
        accept: bool,
    ) -> Result<Handoff, TaskError> {
        self.jobs_transaction(|tx| {
            if let Some(owner) = owner {
                authorize_owner(tx, owner, now)?;
            }
            let (workspace, worker) = verify_worker(tx, auth)?;
            refresh(tx, now)?;
            expire(tx, now)?;
            let proposal = find(tx, id)?;
            let mut job = fetch(tx, proposal.run)?;
            if job.workspace != workspace || proposal.to_worker != worker {
                return Err(HANDOFF);
            }
            if !accept && proposal.state == HandoffState::Denied {
                return Ok(proposal);
            }
            if accept && proposal.state == HandoffState::Accepted {
                return Ok(proposal);
            }
            if proposal.state != HandoffState::Pending
                || paused(tx)?
                || !principal_active(tx, &job, now)?
            {
                return Err(HANDOFF);
            }
            if !accept {
                record(tx, &job, "handoff denied", now, None)?;
                return decide(tx, &proposal, "denied", now);
            }
            if job.generation >= MAX_ATTEMPTS {
                return Err(HANDOFF);
            }
            let accepted = decide(tx, &proposal, "accepted", now)?;
            if job.receipt.status == Status::Leased {
                stop_attempt(tx, &job, "released", now)?;
            }
            job.work.worker = worker;
            tx.execute(
                "UPDATE native_jobs SET worker=?1,work=?2,status='queued',available=?3 WHERE id=?4",
                params![
                    worker.to_string(),
                    serde_json::to_string(&job.work).map_err(|_| INVALID)?,
                    now,
                    job.receipt.id.to_string()
                ],
            )?;
            record(tx, &job, "handoff accepted", now, None)?;
            expire(tx, now)?;
            Ok(accepted)
        })
    }

    pub fn job_cancel_handoff(
        &self,
        owner: Owner<'_>,
        now: i64,
        id: Uuid,
    ) -> Result<Handoff, TaskError> {
        self.jobs_transaction(|tx| {
            authorize_owner(tx, owner, now)?;
            refresh(tx, now)?;
            expire(tx, now)?;
            let proposal = find(tx, id)?;
            if proposal.state == HandoffState::Cancelled {
                return Ok(proposal);
            }
            let job = fetch(tx, proposal.run)?;
            record(tx, &job, "handoff cancelled", now, None)?;
            decide(tx, &proposal, "cancelled", now)
        })
    }

    pub fn job_pending_handoffs(
        &self,
        auth: WorkerAuth<'_>,
        now: i64,
    ) -> Result<Vec<Handoff>, TaskError> {
        self.jobs_transaction(|tx| {
            let (_,worker) = verify_worker(tx,auth)?;
            refresh(tx,now)?;
            expire(tx,now)?;
            Ok(tx.prepare("SELECT id,run,from_worker,to_worker,attempt,expires,state,
                (SELECT actor FROM native_jobs j WHERE j.id=native_job_handoffs.run)
                FROM native_job_handoffs WHERE to_worker=?1 AND state='pending' ORDER BY created,id LIMIT 100")?
                .query_map([worker.to_string()],row)?.collect::<Result<Vec<_>,_>>()?)
        })
    }

    pub fn job_handoffs(
        &self,
        owner: Owner<'_>,
        now: i64,
        run: Uuid,
    ) -> Result<Vec<Handoff>, TaskError> {
        self.jobs_transaction(|tx| {
            authorize_owner(tx, owner, now)?;
            refresh(tx, now)?;
            expire(tx, now)?;
            fetch(tx, run)?;
            Ok(tx
                .prepare(
                    "SELECT id,run,from_worker,to_worker,attempt,expires,state,
                (SELECT actor FROM native_jobs j WHERE j.id=native_job_handoffs.run) FROM native_job_handoffs WHERE run=?1 ORDER BY created DESC,id LIMIT 100",
                )?
                .query_map([run.to_string()], row)?
                .collect::<Result<Vec<_>, _>>()?)
        })
    }
}
