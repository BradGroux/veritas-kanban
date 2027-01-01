mod handoff;

use rusqlite::{OpenFlags, OptionalExtension, Transaction, TransactionBehavior, params};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use super::types::*;
use crate::Store;
use crate::task::{TaskError, records, session};

const NO_ACCESS: TaskError = TaskError::Denied("Connect as the current owner.");
const INVALID_WORKER: TaskError = TaskError::Denied("Connect as the enrolled worker.");
const UNAVAILABLE: TaskError = TaskError::Missing("Worker job unavailable.");
const STALE_LEASE: TaskError = TaskError::Denied("Worker lease is no longer current.");
const CONFIRM: TaskError =
    TaskError::Denied("Preview and confirm the current work and destination.");
const PAUSED: TaskError = TaskError::Denied("Worker dispatch is paused.");
const CAPACITY: TaskError = TaskError::Denied("Worker queue limit reached.");
const INVALID: TaskError = TaskError::InvalidInput("Check the worker operation and limits.");
const RECONCILE: TaskError =
    TaskError::InvalidInput("Reconcile the uncertain attempt with evidence.");
const JOB_MAX_AGE: i64 = 900_000;
const CONSENT_EXPIRED: i64 = 60_000;
const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS native_workers (
    id TEXT PRIMARY KEY, workspace TEXT NOT NULL REFERENCES preview_workspace(id),
    kind TEXT NOT NULL CHECK(kind IN ('builtin','python','remote')),
    digest TEXT UNIQUE, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
    CHECK ((kind = 'remote') = (digest IS NOT NULL))
) STRICT;
CREATE TABLE IF NOT EXISTS native_worker_control (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1), paused INTEGER NOT NULL CHECK(paused IN (0,1))
) STRICT;
INSERT OR IGNORE INTO native_worker_control VALUES (1,1);
CREATE TABLE IF NOT EXISTS native_worker_consent (
    id TEXT PRIMARY KEY, worker TEXT NOT NULL REFERENCES native_workers(id),
    actor TEXT NOT NULL, session TEXT NOT NULL, fingerprint BLOB NOT NULL,
    destination TEXT NOT NULL, expires INTEGER NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS native_jobs (
    seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
    workspace TEXT NOT NULL REFERENCES preview_workspace(id),
    worker TEXT NOT NULL REFERENCES native_workers(id),
    actor TEXT NOT NULL, session TEXT NOT NULL, request TEXT NOT NULL,
    fingerprint BLOB NOT NULL, consent TEXT NOT NULL,
    work TEXT NOT NULL, destination TEXT NOT NULL, task INTEGER,
    expires INTEGER NOT NULL, available INTEGER NOT NULL, status TEXT NOT NULL,
    attempt TEXT, generation INTEGER NOT NULL DEFAULT 0,
    result TEXT, cents INTEGER NOT NULL DEFAULT 0,
    UNIQUE(workspace,actor,request)
) STRICT;
CREATE INDEX IF NOT EXISTS native_jobs_dispatch ON native_jobs(worker,status,available,seq);
CREATE INDEX IF NOT EXISTS native_jobs_active ON native_jobs(seq)
    WHERE status IN ('queued','leased','running');
CREATE TABLE IF NOT EXISTS native_job_attempts (
    id TEXT PRIMARY KEY, job TEXT NOT NULL REFERENCES native_jobs(id),
    generation INTEGER NOT NULL, deadline INTEGER NOT NULL,
    started INTEGER, status TEXT NOT NULL, finished INTEGER, fingerprint BLOB,
    UNIQUE(job,generation)
) STRICT;
CREATE TABLE IF NOT EXISTS native_job_events (
    seq INTEGER PRIMARY KEY, job TEXT NOT NULL REFERENCES native_jobs(id),
    attempt TEXT, status TEXT NOT NULL, at INTEGER NOT NULL, evidence TEXT
) STRICT;";

pub(in crate::task) fn initialize(tx: &Transaction<'_>) -> Result<(), TaskError> {
    tx.execute_batch(SCHEMA)?;
    tx.execute_batch(handoff::SCHEMA)?;
    Ok(())
}

#[derive(Debug)]
struct Job {
    receipt: Receipt,
    workspace: Uuid,
    worker: Uuid,
    actor: Uuid,
    session: String,
    work: Work,
    destination: String,
    expires: i64,
    generation: i64,
}

const JOB_FIELDS: &str = "seq,id,status,attempt,result,cents,workspace,worker,actor,session,work,destination,expires,generation";

fn job_row(row: &rusqlite::Row<'_>) -> Result<Job, rusqlite::Error> {
    let invalid = rusqlite::Error::InvalidQuery;
    let uuid = |index| {
        Uuid::parse_str(&row.get::<_, String>(index)?).map_err(|_| rusqlite::Error::InvalidQuery)
    };
    let attempt = row
        .get::<_, Option<String>>(3)?
        .map(|id| Uuid::parse_str(&id))
        .transpose()
        .map_err(|_| rusqlite::Error::InvalidQuery)?;
    Ok(Job {
        receipt: Receipt {
            seq: row.get(0)?,
            id: uuid(1)?,
            status: Status::parse(&row.get::<_, String>(2)?).ok_or(invalid)?,
            attempt,
            result: row.get(4)?,
            cents: row.get(5)?,
        },
        workspace: uuid(6)?,
        worker: uuid(7)?,
        actor: uuid(8)?,
        session: row.get(9)?,
        work: serde_json::from_str(&row.get::<_, String>(10)?)
            .map_err(|_| rusqlite::Error::InvalidQuery)?,
        destination: row.get(11)?,
        expires: row.get(12)?,
        generation: row.get(13)?,
    })
}

fn fingerprint<T: serde::Serialize>(value: &T) -> Result<Vec<u8>, TaskError> {
    let data = serde_json::to_vec(value).map_err(|_| INVALID)?;
    Ok(Sha256::digest(data).to_vec())
}

fn workspace_id(tx: &Transaction<'_>) -> Result<Uuid, TaskError> {
    let id: String = tx.query_row("SELECT id FROM preview_workspace", [], |row| row.get(0))?;
    Uuid::parse_str(&id).map_err(|_| INVALID)
}

fn authorize_owner(tx: &Transaction<'_>, owner: Owner<'_>, now: i64) -> Result<(), TaskError> {
    if session(tx, owner.session, now)?
        .is_some_and(|current| current.id == owner.actor && current.role == "owner")
    {
        Ok(())
    } else {
        Err(NO_ACCESS)
    }
}

fn worker_exists(tx: &Transaction<'_>, id: Uuid, workspace: Uuid) -> Result<bool, TaskError> {
    Ok(tx.query_row(
        "SELECT EXISTS (SELECT 1 FROM native_workers WHERE id=?1 AND workspace=?2 AND enabled=1)",
        params![id.to_string(), workspace.to_string()],
        |row| row.get(0),
    )?)
}

fn verify_worker(tx: &Transaction<'_>, auth: WorkerAuth<'_>) -> Result<(Uuid, Uuid), TaskError> {
    let (workspace, worker, kind, digest) = match auth {
        WorkerAuth::Local {
            workspace,
            worker,
            kind,
        } if kind != WorkerKind::Remote => (workspace, worker, kind, None),
        WorkerAuth::Remote {
            workspace,
            worker,
            digest,
        } if valid_digest(digest) => (workspace, worker, WorkerKind::Remote, Some(digest)),
        _ => return Err(INVALID_WORKER),
    };
    let current: bool = tx.query_row(
        "SELECT EXISTS (SELECT 1 FROM native_workers WHERE workspace=?1 AND id=?2 AND kind=?3 AND digest IS ?4 AND enabled=1)",
        params![workspace.to_string(),worker.to_string(),kind.as_str(),digest], |row| row.get(0),
    )?;
    if current {
        Ok((workspace, worker))
    } else {
        Err(INVALID_WORKER)
    }
}

fn valid_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub fn valid_work(work: &Work) -> bool {
    work.project >= 0
        && work.task.is_none_or(|id| id >= 0)
        && work.edition == 1
        && !work.input.text.is_empty()
        && work.input.text.encode_utf16().count() <= MAX_INPUT_UNITS
        && (1..=MAX_RUN_MILLIS).contains(&work.limits.max_millis)
        && (1..=MAX_OUTPUT_BYTES).contains(&work.limits.max_bytes)
        && work.limits.max_cents == 0
}

fn destination(board: Option<&serde_json::Value>, work: &Work) -> Option<String> {
    let board = board?;
    let project = board["projects"]
        .get(usize::try_from(work.project).ok()?)?
        .as_str()?;
    if board["archived"]
        .as_array()
        .is_some_and(|archived| archived.iter().any(|id| id.as_i64() == Some(work.project)))
    {
        return None;
    }
    if let Some(task) = work.task
        && !board["tasks"].as_array()?.iter().any(|row| {
            row["id"].as_i64() == Some(task)
                && row["p"].as_i64() == Some(work.project)
                && row["bin"] == ""
        })
    {
        return None;
    }
    Some(project.to_owned())
}

fn fetch(tx: &Transaction<'_>, run: Uuid) -> Result<Job, TaskError> {
    tx.query_row(
        &format!("SELECT {JOB_FIELDS} FROM native_jobs WHERE id=?1"),
        [run.to_string()],
        job_row,
    )
    .optional()?
    .ok_or(UNAVAILABLE)
}

fn paused(tx: &Transaction<'_>) -> Result<bool, TaskError> {
    Ok(
        tx.query_row("SELECT paused FROM native_worker_control", [], |row| {
            row.get(0)
        })?,
    )
}

fn record(
    tx: &Transaction<'_>,
    job: &Job,
    status: &str,
    now: i64,
    evidence: Option<&str>,
) -> Result<(), TaskError> {
    tx.execute(
        "INSERT INTO native_job_events(job,attempt,status,at,evidence) VALUES(?1,?2,?3,?4,?5)",
        params![
            job.receipt.id.to_string(),
            job.receipt.attempt.map(|id| id.to_string()),
            status,
            now,
            evidence
        ],
    )?;
    Ok(())
}

fn transition(
    tx: &Transaction<'_>,
    job: &Job,
    status: &str,
    now: i64,
    result: Option<&str>,
) -> Result<Receipt, TaskError> {
    tx.execute(
        "UPDATE native_jobs SET status=?1,result=?2 WHERE id=?3",
        params![status, result, job.receipt.id.to_string()],
    )?;
    record(tx, job, status, now, None)?;
    Ok(fetch(tx, job.receipt.id)?.receipt)
}

fn stop_attempt(tx: &Transaction<'_>, job: &Job, status: &str, now: i64) -> Result<(), TaskError> {
    if let Some(attempt) = job.receipt.attempt {
        tx.execute(
            "UPDATE native_job_attempts SET status=?1,finished=?2 WHERE id=?3",
            params![status, now, attempt.to_string()],
        )?;
    }
    Ok(())
}

fn backoff(tx: &Transaction<'_>, job: &Job, now: i64) -> Result<Receipt, TaskError> {
    stop_attempt(tx, job, "released", now)?;
    if job.generation >= MAX_ATTEMPTS || now >= job.expires {
        return transition(tx, job, "failed", now, None);
    }
    let delay = 100_i64 << (job.generation.max(1) - 1);
    tx.execute(
        "UPDATE native_jobs SET available=?1 WHERE id=?2",
        params![now.saturating_add(delay), job.receipt.id.to_string()],
    )?;
    transition(tx, job, "queued", now, None)
}

fn principal_active(tx: &Transaction<'_>, job: &Job, now: i64) -> Result<bool, TaskError> {
    Ok(session(tx, &job.session, now)?
        .is_some_and(|actor| actor.id == job.actor && actor.role == "owner")
        && worker_exists(tx, job.worker, job.workspace)?)
}

fn active_jobs(tx: &Transaction<'_>) -> Result<Vec<Job>, TaskError> {
    Ok(tx
        .prepare(&format!(
            "SELECT {JOB_FIELDS} FROM native_jobs WHERE status IN ('queued','leased','running') ORDER BY seq",
        ))?
        .query_map([], job_row)?
        .collect::<Result<Vec<_>, _>>()?)
}

fn invalidate(tx: &Transaction<'_>, job: &Job, now: i64) -> Result<(), TaskError> {
    let status = if job.receipt.status == Status::Running {
        "uncertain"
    } else {
        "cancelled"
    };
    if job.receipt.status != Status::Queued {
        stop_attempt(tx, job, status, now)?;
    }
    transition(tx, job, status, now, None)?;
    Ok(())
}

fn destination_is_current(job: &Job, board: Option<&serde_json::Value>) -> bool {
    destination(board, &job.work).as_deref() == Some(&job.destination)
}

/// Retire affected leases before a later save can restore the old destination.
pub(in crate::task) fn board_saved(
    tx: &Transaction<'_>,
    board: &serde_json::Value,
    now: i64,
) -> Result<(), TaskError> {
    let mut changed = false;
    for job in active_jobs(tx)? {
        if !destination_is_current(&job, Some(board)) {
            invalidate(tx, &job, now)?;
            changed = true;
        }
    }
    if changed {
        handoff::expire(tx, now)?;
    }
    Ok(())
}

fn refresh(tx: &Transaction<'_>, now: i64) -> Result<(), TaskError> {
    let jobs = active_jobs(tx)?;
    if jobs.is_empty() {
        return Ok(());
    }
    let board = records::read(tx)?;
    for job in &jobs {
        let valid = principal_active(tx, job, now)?
            && now < job.expires
            && destination_is_current(job, board.as_ref());
        if !valid {
            invalidate(tx, job, now)?;
        } else if let Some(attempt) = job.receipt.attempt
            && matches!(job.receipt.status, Status::Leased | Status::Running)
        {
            let deadline: i64 = tx.query_row(
                "SELECT deadline FROM native_job_attempts WHERE id=?1",
                [attempt.to_string()],
                |row| row.get(0),
            )?;
            if deadline <= now {
                if job.receipt.status == Status::Leased {
                    backoff(tx, job, now)?;
                } else {
                    stop_attempt(tx, job, "uncertain", now)?;
                    transition(tx, job, "uncertain", now, None)?;
                }
            }
        }
    }
    Ok(())
}

fn checked_lease(
    tx: &Transaction<'_>,
    auth: WorkerAuth<'_>,
    lease: &Lease,
) -> Result<Job, TaskError> {
    let (workspace, worker) = verify_worker(tx, auth)?;
    let job = fetch(tx, lease.run)?;
    if lease.version != VERSION
        || lease.workspace != workspace
        || lease.worker != worker
        || job.workspace != workspace
        || job.worker != worker
        || job.receipt.attempt != Some(lease.attempt)
        || job.generation != lease.generation
    {
        return Err(STALE_LEASE);
    }
    let stored_deadline: i64 = tx.query_row(
        "SELECT deadline FROM native_job_attempts WHERE id=?1",
        [lease.attempt.to_string()],
        |row| row.get(0),
    )?;
    if lease.deadline != stored_deadline {
        return Err(STALE_LEASE);
    }
    Ok(job)
}

impl Store {
    fn jobs_transaction<T>(
        &self,
        operation: impl FnOnce(&Transaction<'_>) -> Result<T, TaskError>,
    ) -> Result<T, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let output = operation(&tx)?;
        tx.commit()?;
        Ok(output)
    }

    pub fn job_enroll(
        &self,
        owner: Owner<'_>,
        now: i64,
        kind: WorkerKind,
        digest: Option<&str>,
    ) -> Result<Uuid, TaskError> {
        if (kind == WorkerKind::Remote && !digest.is_some_and(valid_digest))
            || (kind != WorkerKind::Remote && digest.is_some())
        {
            return Err(INVALID_WORKER);
        }
        self.jobs_transaction(|tx| {
            authorize_owner(tx, owner, now)?;
            let workspace = workspace_id(tx)?;
            let existing =
                if kind != WorkerKind::Remote {
                    tx.query_row(
                    "SELECT id FROM native_workers WHERE workspace=?1 AND kind=?2 AND enabled=1",
                    params![workspace.to_string(), kind.as_str()], |row| row.get::<_, String>(0),
                ).optional()?
                } else {
                    None
                };
            if let Some(id) = existing {
                return Uuid::parse_str(&id).map_err(|_| INVALID_WORKER);
            }
            let count: i64 = tx.query_row(
                "SELECT count(*) FROM native_workers WHERE enabled=1",
                [],
                |row| row.get(0),
            )?;
            if count >= MAX_PENDING {
                return Err(CAPACITY);
            }
            let worker = Uuid::new_v4();
            if tx.execute(
                "INSERT OR IGNORE INTO native_workers VALUES(?1,?2,?3,?4,1)",
                params![
                    worker.to_string(),
                    workspace.to_string(),
                    kind.as_str(),
                    digest
                ],
            )? != 1
            {
                return Err(INVALID_WORKER);
            }
            Ok(worker)
        })
    }

    pub fn job_revoke(&self, owner: Owner<'_>, now: i64, worker: Uuid) -> Result<(), TaskError> {
        self.jobs_transaction(|tx| {
            authorize_owner(tx, owner, now)?;
            if tx.execute(
                "UPDATE native_workers SET enabled=0 WHERE id=?1 AND enabled=1",
                [worker.to_string()],
            )? != 1
            {
                return Err(INVALID_WORKER);
            }
            tx.execute(
                "DELETE FROM native_worker_consent WHERE worker=?1",
                [worker.to_string()],
            )?;
            refresh(tx, now)
        })
    }

    pub fn job_set_paused(&self, owner: Owner<'_>, now: i64, pause: bool) -> Result<(), TaskError> {
        self.jobs_transaction(|tx| {
            authorize_owner(tx, owner, now)?;
            if pause {
                pause_all(tx, now, false)
            } else {
                tx.execute("UPDATE native_worker_control SET paused=0", [])?;
                Ok(())
            }
        })
    }

    /// Call before making a restored workspace available to any runner.
    pub fn job_pause_after_restore(&self, now: i64) -> Result<(), TaskError> {
        self.jobs_transaction(|tx| pause_restored(tx, now))
    }

    pub fn job_preview(
        &self,
        owner: Owner<'_>,
        now: i64,
        request: Work,
    ) -> Result<Preview, TaskError> {
        if !valid_work(&request) {
            return Err(INVALID);
        }
        self.jobs_transaction(|tx| {
            authorize_owner(tx, owner, now)?;
            if paused(tx)? {
                return Err(PAUSED);
            }
            let workspace = workspace_id(tx)?;
            if !worker_exists(tx, request.worker, workspace)? {
                return Err(INVALID_WORKER);
            }
            let name = destination(records::read(tx)?.as_ref(), &request).ok_or(CONFIRM)?;
            let expires = now.saturating_add(CONSENT_EXPIRED);
            tx.execute("DELETE FROM native_worker_consent WHERE expires<=?1", [now])?;
            let pending: i64 =
                tx.query_row("SELECT count(*) FROM native_worker_consent", [], |row| {
                    row.get(0)
                })?;
            if pending >= MAX_PENDING {
                return Err(CAPACITY);
            }
            let consent = Uuid::new_v4();
            tx.execute(
                "INSERT INTO native_worker_consent VALUES(?1,?2,?3,?4,?5,?6,?7)",
                params![
                    consent.to_string(),
                    request.worker.to_string(),
                    owner.actor.to_string(),
                    owner.session,
                    fingerprint(&request)?,
                    name,
                    expires
                ],
            )?;
            Ok(Preview {
                consent,
                workspace,
                request,
                destination: name,
                cents: 0,
                expires,
            })
        })
    }

    pub fn job_submit(
        &self,
        owner: Owner<'_>,
        now: i64,
        consent: Uuid,
        key: Uuid,
        request: Work,
    ) -> Result<Receipt, TaskError> {
        if !valid_work(&request) {
            return Err(INVALID);
        }
        self.jobs_transaction(|tx| {
            authorize_owner(tx, owner, now)?;
            refresh(tx, now)?;
            let expected = fingerprint(&(consent, &request))?;
            let workspace = workspace_id(tx)?;
            let prior = tx.query_row(
                "SELECT id,fingerprint FROM native_jobs WHERE workspace=?1 AND actor=?2 AND request=?3",
                params![workspace.to_string(),owner.actor.to_string(),key.to_string()],
                |row| Ok((row.get::<_, String>(0)?,row.get::<_, Vec<u8>>(1)?)),
            ).optional()?;
            if let Some((id, previous)) = prior {
                if previous != expected { return Err(TaskError::MutationUsed); }
                return Ok(fetch(tx, Uuid::parse_str(&id).map_err(|_| UNAVAILABLE)?)?.receipt);
            }
            if paused(tx)? { return Err(PAUSED); }
            if !worker_exists(tx, request.worker, workspace)? { return Err(INVALID_WORKER); }
            let dest = destination(records::read(tx)?.as_ref(), &request).ok_or(CONFIRM)?;
            let removed = tx.execute(
                "DELETE FROM native_worker_consent WHERE id=?1 AND worker=?2 AND actor=?3
                AND session=?4 AND fingerprint=?5 AND destination=?6 AND expires>?7",
                params![consent.to_string(),request.worker.to_string(),owner.actor.to_string(),owner.session,
                    fingerprint(&request)?,dest,now],
            )?;
            if removed != 1 { return Err(CONFIRM); }
            let pending: i64 = tx.query_row(
                "SELECT count(*) FROM native_jobs WHERE status IN ('queued','leased','running','uncertain')",
                [], |row| row.get(0),
            )?;
            if pending >= MAX_PENDING { return Err(CAPACITY); }
            let run = Uuid::new_v4();
            tx.execute(
                "INSERT INTO native_jobs(id,workspace,worker,actor,session,request,fingerprint,consent,work,destination,
                    task,expires,available,status) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,'queued')",
                params![run.to_string(),workspace.to_string(),request.worker.to_string(),owner.actor.to_string(),
                    owner.session,key.to_string(),expected,consent.to_string(),serde_json::to_string(&request).map_err(|_|INVALID)?,
                    dest,request.task,now.saturating_add(JOB_MAX_AGE),now],
            )?;
            let saved = fetch(tx, run)?;
            record(tx, &saved, "queued", now, None)?;
            Ok(saved.receipt)
        })
    }

    pub fn job_status(&self, owner: Owner<'_>, now: i64, run: Uuid) -> Result<Receipt, TaskError> {
        self.jobs_transaction(|tx| {
            authorize_owner(tx, owner, now)?;
            refresh(tx, now)?;
            Ok(fetch(tx, run)?.receipt)
        })
    }

    pub fn job_history(
        &self,
        owner: Owner<'_>,
        now: i64,
        before: Option<i64>,
        limit: u32,
    ) -> Result<Vec<Receipt>, TaskError> {
        if !(1..=100).contains(&limit) || before.is_some_and(|value| value < 1) {
            return Err(INVALID);
        }
        self.jobs_transaction(|tx| {
            authorize_owner(tx, owner, now)?;
            refresh(tx, now)?;
            Ok(tx
                .prepare(&format!(
                    "SELECT {JOB_FIELDS} FROM native_jobs WHERE seq<?1 ORDER BY seq DESC LIMIT ?2"
                ))?
                .query_map(params![before.unwrap_or(i64::MAX), limit], job_row)?
                .map(|row| row.map(|job| job.receipt))
                .collect::<Result<Vec<_>, _>>()?)
        })
    }

    pub fn job_attempts(
        &self,
        owner: Owner<'_>,
        now: i64,
        run: Uuid,
    ) -> Result<Vec<Attempt>, TaskError> {
        self.jobs_transaction(|tx| {
            authorize_owner(tx, owner, now)?;
            refresh(tx, now)?;
            fetch(tx, run)?;
            Ok(tx
                .prepare(
                    "SELECT id,generation,deadline,started,finished,status FROM native_job_attempts
                WHERE job=?1 ORDER BY generation DESC",
                )?
                .query_map([run.to_string()], |row| {
                    Ok(Attempt {
                        id: Uuid::parse_str(&row.get::<_, String>(0)?)
                            .map_err(|_| rusqlite::Error::InvalidQuery)?,
                        generation: row.get(1)?,
                        deadline: row.get(2)?,
                        started: row.get(3)?,
                        finished: row.get(4)?,
                        status: row.get(5)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?)
        })
    }

    pub fn job_claim(&self, auth: WorkerAuth<'_>, now: i64) -> Result<Option<Packet>, TaskError> {
        self.jobs_transaction(|tx| {
            let (workspace, worker) = verify_worker(tx, auth)?;
            refresh(tx, now)?;
            if paused(tx)? { return Ok(None); }
            let active: i64 = tx.query_row(
                "SELECT count(*) FROM native_jobs WHERE status IN ('leased','running')", [], |row| row.get(0),
            )?;
            let occupied: bool = tx.query_row(
                "SELECT EXISTS (SELECT 1 FROM native_jobs WHERE worker=?1 AND status IN ('leased','running'))",
                [worker.to_string()], |row| row.get(0),
            )?;
            if active >= MAX_PARALLEL || occupied { return Ok(None); }
            let next = tx.query_row(
                &format!("SELECT {JOB_FIELDS} FROM native_jobs j WHERE j.worker=?1 AND j.status='queued' AND j.available<=?2
                AND NOT EXISTS(SELECT 1 FROM native_provider_attempts p
                    WHERE p.workspace=j.workspace AND p.task=j.task AND p.deadline>?2 AND (
                        p.status='running' OR (p.status='queued' AND EXISTS(
                            SELECT 1 FROM preview_sessions s JOIN preview_accounts a ON a.id=s.actor AND a.credential=s.credential
                            WHERE s.id=p.session AND s.actor=p.actor AND s.expires>?2 AND s.idle>?2
                              AND a.role IN ('owner','admin','member')
                        ))
                    ))
                AND NOT EXISTS(SELECT 1 FROM native_jobs b WHERE b.id<>j.id AND b.task=j.task
                AND b.status IN ('leased','running','uncertain')) ORDER BY j.seq LIMIT 1"),
                params![worker.to_string(),now], job_row,
            ).optional()?;
            let Some(mut job) = next else { return Ok(None); };
            let attempt = Uuid::new_v4();
            let generation = job.generation+1;
            let deadline = job.expires.min(now.saturating_add(i64::from(job.work.limits.max_millis)));
            tx.execute("INSERT INTO native_job_attempts(id,job,generation,deadline,status) VALUES(?1,?2,?3,?4,'leased')",
                params![attempt.to_string(),job.receipt.id.to_string(),generation,deadline])?;
            tx.execute("UPDATE native_jobs SET attempt=?1,generation=?2,status='leased' WHERE id=?3",
                params![attempt.to_string(),generation,job.receipt.id.to_string()])?;
            job.receipt.attempt = Some(attempt);
            record(tx, &job, "leased", now, None)?;
            Ok(Some(Packet { request: job.work,
                lease: Lease { version:VERSION,workspace,worker,run:job.receipt.id,attempt,generation,deadline }
            }))
        })
    }

    pub fn job_begin(
        &self,
        auth: WorkerAuth<'_>,
        now: i64,
        lease: &Lease,
    ) -> Result<(), TaskError> {
        self.jobs_transaction(|tx| {
            refresh(tx, now)?;
            let job = checked_lease(tx, auth, lease)?;
            if paused(tx)? || now >= lease.deadline || job.receipt.status != Status::Leased {
                return Err(STALE_LEASE);
            }
            tx.execute(
                "UPDATE native_job_attempts SET started=?1,status='running' WHERE id=?2",
                params![now, lease.attempt.to_string()],
            )?;
            transition(tx, &job, "running", now, None)?;
            Ok(())
        })
    }

    /// The worker can safely release a lease only before `job_begin` returns.
    pub fn job_unavailable(
        &self,
        auth: WorkerAuth<'_>,
        now: i64,
        lease: &Lease,
    ) -> Result<Receipt, TaskError> {
        self.jobs_transaction(|tx| {
            refresh(tx, now)?;
            let job = checked_lease(tx, auth, lease)?;
            if job.receipt.status != Status::Leased {
                return Err(STALE_LEASE);
            }
            backoff(tx, &job, now)
        })
    }

    pub fn job_active(
        &self,
        auth: WorkerAuth<'_>,
        now: i64,
        lease: &Lease,
    ) -> Result<bool, TaskError> {
        self.jobs_transaction(|tx| {
            refresh(tx, now)?;
            if verify_worker(tx, auth).is_err() {
                return Ok(false);
            }
            Ok(!paused(tx)?
                && now < lease.deadline
                && checked_lease(tx, auth, lease)
                    .is_ok_and(|job| job.receipt.status == Status::Running))
        })
    }

    pub fn job_finish(
        &self,
        auth: WorkerAuth<'_>,
        now: i64,
        lease: &Lease,
        outcome: Outcome,
    ) -> Result<Receipt, TaskError> {
        self.jobs_transaction(|tx| {
            refresh(tx, now)?;
            let job = checked_lease(tx, auth, lease)?;
            if !principal_active(tx, &job, now)? || paused(tx)? {
                return Err(STALE_LEASE);
            }
            let (status, output) = match &outcome {
                Outcome::Succeeded { output, cents }
                    if *cents == 0 && output.len() <= job.work.limits.max_bytes as usize =>
                {
                    ("succeeded", Some(output.as_str()))
                }
                Outcome::Succeeded { .. } | Outcome::Uncertain => ("uncertain", None),
            };
            let signature = fingerprint(&outcome)?;
            if job.receipt.status == Status::Uncertain && outcome == Outcome::Uncertain {
                return Ok(job.receipt);
            }
            if matches!(job.receipt.status, Status::Succeeded | Status::Uncertain) {
                let prior = tx.query_row(
                    "SELECT fingerprint FROM native_job_attempts WHERE id=?1",
                    [lease.attempt.to_string()],
                    |row| row.get::<_, Option<Vec<u8>>>(0),
                )?;
                return if prior.as_ref() == Some(&signature)
                    && job.receipt.result.as_deref() == output
                {
                    Ok(job.receipt)
                } else {
                    Err(STALE_LEASE)
                };
            }
            if job.receipt.status != Status::Running || now >= lease.deadline {
                return Err(STALE_LEASE);
            }
            tx.execute(
                "UPDATE native_job_attempts SET status=?1,finished=?2,fingerprint=?3 WHERE id=?4",
                params![status, now, signature, lease.attempt.to_string()],
            )?;
            transition(tx, &job, status, now, output)
        })
    }

    pub fn job_cancel(&self, owner: Owner<'_>, now: i64, run: Uuid) -> Result<Receipt, TaskError> {
        self.jobs_transaction(|tx| {
            authorize_owner(tx, owner, now)?;
            refresh(tx, now)?;
            let job = fetch(tx, run)?;
            match job.receipt.status {
                Status::Queued => transition(tx, &job, "cancelled", now, None),
                Status::Leased | Status::Running => {
                    let state = if job.receipt.status == Status::Running {
                        "uncertain"
                    } else {
                        "cancelled"
                    };
                    stop_attempt(tx, &job, state, now)?;
                    transition(tx, &job, state, now, None)
                }
                _ => Ok(job.receipt),
            }
        })
    }

    pub fn job_reconcile(
        &self,
        owner: Owner<'_>,
        now: i64,
        run: Uuid,
        action: Reconcile,
    ) -> Result<Receipt, TaskError> {
        self.jobs_transaction(|tx| {
            authorize_owner(tx, owner, now)?;
            refresh(tx, now)?;
            let job = fetch(tx, run)?;
            if job.receipt.status != Status::Uncertain {
                return Err(RECONCILE);
            }
            let evidence = match &action {
                Reconcile::Confirmed { evidence }
                | Reconcile::NoEffect { evidence }
                | Reconcile::Cancelled { evidence } => evidence,
            };
            if evidence.trim().is_empty() || evidence.encode_utf16().count() > 512 {
                return Err(RECONCILE);
            }
            record(tx, &job, "reconciled", now, Some(evidence))?;
            match action {
                Reconcile::Confirmed { evidence } => {
                    transition(tx, &job, "succeeded", now, Some(&evidence))
                }
                Reconcile::Cancelled { .. } => transition(tx, &job, "cancelled", now, None),
                Reconcile::NoEffect { .. } => {
                    if paused(tx)? {
                        return Err(PAUSED);
                    }
                    if !principal_active(tx, &job, now)?
                        || destination(records::read(tx)?.as_ref(), &job.work).as_deref()
                            != Some(&job.destination)
                    {
                        return Err(CONFIRM);
                    }
                    // Preserve the uncertain attempt and permit only a new generation.
                    if job.generation >= MAX_ATTEMPTS || now >= job.expires {
                        return transition(tx, &job, "failed", now, None);
                    }
                    let delay = 100_i64 << (job.generation.max(1) - 1);
                    tx.execute(
                        "UPDATE native_jobs SET available=?1 WHERE id=?2",
                        params![now.saturating_add(delay), run.to_string()],
                    )?;
                    transition(tx, &job, "queued", now, None)
                }
            }
        })
    }
}

pub(in crate::task) fn pause_restored(tx: &Transaction<'_>, now: i64) -> Result<(), TaskError> {
    initialize(tx)?;
    pause_all(tx, now, true)
}

fn pause_all(tx: &Transaction<'_>, now: i64, restored: bool) -> Result<(), TaskError> {
    tx.execute("UPDATE native_worker_control SET paused=1", [])?;
    tx.execute("DELETE FROM native_worker_consent", [])?;
    tx.execute(
        "UPDATE native_job_handoffs SET state='cancelled',decided=?1 WHERE state='pending'",
        [now],
    )?;
    if restored {
        tx.execute(
            "UPDATE native_workers SET enabled=0 WHERE kind='remote'",
            [],
        )?;
    }
    let jobs = tx
        .prepare(&format!(
            "SELECT {JOB_FIELDS} FROM native_jobs WHERE status IN ('leased','running')"
        ))?
        .query_map([], job_row)?
        .collect::<Result<Vec<_>, _>>()?;
    for job in &jobs {
        if job.receipt.status == Status::Running {
            stop_attempt(tx, job, "uncertain", now)?;
            transition(tx, job, "uncertain", now, None)?;
        } else {
            backoff(tx, job, now)?;
        }
    }
    if restored {
        refresh(tx, now)?;
    }
    Ok(())
}
