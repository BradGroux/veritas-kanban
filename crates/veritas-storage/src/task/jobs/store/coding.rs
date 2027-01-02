//! Coding work approved in Chat and run by the approver's own computer.
//!
//! These jobs share the worker queue. They differ in three ways: a member can
//! approve them, only for a worker that member connected; the result is saved
//! to the task for ordinary review; and an interrupted run has a known outcome,
//! because work happens in a copy and original files are never changed here.
use super::*;
use crate::task::{Actor, Edit, board, identity};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::collections::HashSet;

const EDITOR: TaskError = TaskError::Denied("Editing access required.");
const NO_WORKER: TaskError = TaskError::Denied("Connect your own coding worker first.");
const OFFLINE: TaskError =
    TaskError::Denied("Your coding worker isn't ready. Check it on that computer.");
const REVIEW_AGAIN: TaskError =
    TaskError::AccountChanged("The task or repository changed. Review the work again.");
const ACTIVE: TaskError = TaskError::AccountChanged("This task already has work in progress.");
const BAD_RESULT: TaskError = TaskError::InvalidInput("Check the coding result.");
const NO_ROOM: TaskError =
    TaskError::InvalidInput("Make room for the patch and test output before retrying.");

/// A worker checks in every few seconds while it waits and while it works.
const SILENT: i64 = 60_000;
/// Avoid a write for every check-in.
const SEEN_EVERY: i64 = 10_000;
const MAX_FILE: usize = 256 * 1024;
/// The browser applies the same limit to encoded files across a board.
const MAX_FILES: usize = 2_796_204;
const MAX_HISTORY: i64 = 5;

const LOST_ACCESS: &str = "The approver signed out, lost access or disconnected the worker.";
const MOVED: &str = "The task was moved or removed.";
const NOT_STARTED: &str = "The worker didn't start in time.";
const TASK_CHANGED: &str = "The task changed after approval. Review and approve it again.";
const SILENT_WORKER: &str = "The worker stopped responding.";
const TIMED_OUT: &str = "The work reached its time limit.";
const PAUSED_RUN: &str = "The workspace owner paused workers.";
const FAILED_TESTS: &str = "Tests failed. The patch is in Results.";
const CANCELLED: &str = "Cancelled. Nothing was saved.";

impl Job {
    pub(super) fn plan(&self) -> Option<&CodingPlan> {
        self.work.coding.as_ref()
    }
}

pub(super) fn valid_plan(plan: &CodingPlan) -> bool {
    let mut seen = HashSet::new();
    valid_offer(&plan.offer)
        && !plan.title.trim().is_empty()
        && plan.title.encode_utf16().count() + plan.description.encode_utf16().count()
            <= MAX_CODING_UNITS
        && (1..=32).contains(&plan.files.len())
        && plan
            .files
            .iter()
            .all(|path| valid_file(path) && seen.insert(path))
}

/// The worker repeats this check against its own copy of the repository.
fn valid_file(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 1024
        && !path.bytes().any(|b| b.is_ascii_control() || b == b'\\')
        && path.split('/').all(|part| {
            !part.is_empty()
                && part != "."
                && part != ".."
                && ![".git", ".gitmodules", ".gitattributes"]
                    .iter()
                    .any(|name| part.eq_ignore_ascii_case(name))
        })
}

fn label(text: &str, limit: usize) -> bool {
    !text.trim().is_empty() && text.chars().count() <= limit && !text.chars().any(char::is_control)
}

fn valid_offer(offer: &CodingOffer) -> bool {
    // A name only. The worker never sends where the repository is stored.
    label(&offer.repository, 120)
        && !offer.repository.contains(['/', '\\'])
        && matches!(offer.revision.len(), 40 | 64)
        && offer.revision.bytes().all(|b| b.is_ascii_hexdigit())
        && label(&offer.agent, 60)
        && label(&offer.command, 120)
        && (1..=MAX_CODING_MILLIS).contains(&offer.max_millis)
        && (1..=MAX_FILE as u32).contains(&offer.max_patch_bytes)
        && offer.action.len() == 64
        && offer.action.bytes().all(|b| b.is_ascii_hexdigit())
}

fn editor(tx: &Transaction<'_>, who: Owner<'_>, now: i64) -> Result<Actor, TaskError> {
    let current = session(tx, who.session, now)?
        .filter(|current| current.id == who.actor)
        .ok_or(TaskError::Unauthenticated)?;
    if veritas_core::access::allowed(&current.role, "edit") {
        Ok(current)
    } else {
        Err(EDITOR)
    }
}

/// The member who connected a coding worker, or none for any other worker.
fn holder(tx: &Transaction<'_>, worker: Uuid) -> Result<Option<Uuid>, TaskError> {
    let actor: Option<String> = tx
        .query_row(
            "SELECT actor FROM worker_coding WHERE worker=?1",
            [worker.to_string()],
            |row| row.get(0),
        )
        .optional()?;
    actor.map(crate::task::read_uuid).transpose()
}

pub(super) fn is_coding_worker(tx: &Transaction<'_>, worker: Uuid) -> Result<bool, TaskError> {
    Ok(holder(tx, worker)?.is_some())
}

pub(super) fn seen(tx: &Transaction<'_>, worker: Uuid, now: i64) -> Result<(), TaskError> {
    tx.execute(
        "UPDATE worker_coding SET seen=?1 WHERE worker=?2 AND seen<=?1-?3",
        params![now, worker.to_string(), SEEN_EVERY],
    )?;
    Ok(())
}

struct Mine {
    worker: Uuid,
    name: String,
    seen: i64,
    offer: Option<CodingOffer>,
}

fn mine(tx: &Transaction<'_>, actor: Uuid) -> Result<Option<Mine>, TaskError> {
    let row = tx
        .query_row(
            "SELECT c.worker,c.name,c.seen,c.offer FROM worker_coding c
             JOIN workers w ON w.id=c.worker AND w.enabled=1 WHERE c.actor=?1",
            [actor.to_string()],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get::<_, Option<String>>(3)?,
                ))
            },
        )
        .optional()?;
    row.map(|(worker, name, seen, offer)| {
        Ok(Mine {
            worker: crate::task::read_uuid(worker)?,
            name,
            seen,
            offer: offer.and_then(|offer| serde_json::from_str(&offer).ok()),
        })
    })
    .transpose()
}

fn find(board: &Value, id: i64) -> Option<&Value> {
    board["tasks"]
        .as_array()?
        .iter()
        .find(|task| task["id"].as_i64() == Some(id) && board::visible_task(board, task))
}

pub(super) fn may_run(job: &Job, role: &str) -> bool {
    role == "owner" || (job.plan().is_some() && veritas_core::access::allowed(role, "edit"))
}

pub(super) fn holds_worker(tx: &Transaction<'_>, job: &Job) -> Result<bool, TaskError> {
    Ok(job.plan().is_none() || holder(tx, job.worker)? == Some(job.actor))
}

/// Why a task can't take coding work now, in the order a person would fix it.
fn obstacle(board: &Value, task: &Value) -> Option<&'static str> {
    let filled = |value: &Value| value.as_str().is_some_and(|text| !text.trim().is_empty());
    if filled(&task["bin"])
        || task["s"] == 3
        || board["archived"]
            .as_array()
            .is_some_and(|archived| archived.contains(&task["p"]))
    {
        Some("Reopen the task before starting work.")
    } else if filled(&task["block"]) {
        Some("Resolve the blocker before starting work.")
    } else if task["procedure"]["allowed"]
        .as_array()
        .is_some_and(|allowed| !allowed.is_empty())
    {
        Some("This task's procedure limits which actions can run.")
    } else {
        None
    }
}

fn words(task: &Value) -> (&str, &str) {
    (
        task["title"].as_str().unwrap_or_default(),
        task["desc"].as_str().unwrap_or_default(),
    )
}

fn unchanged(job: &Job, board: Option<&Value>) -> bool {
    let (Some(plan), Some(board), Some(id)) = (job.plan(), board, job.work.task) else {
        return false;
    };
    find(board, id).is_some_and(|task| {
        obstacle(board, task).is_none()
            && words(task) == (plan.title.as_str(), plan.description.as_str())
    })
}

/// End a run once, with a reason anyone who can see the task may read.
pub(super) fn close(
    tx: &Transaction<'_>,
    job: &Job,
    status: &str,
    now: i64,
    reason: &str,
) -> Result<Receipt, TaskError> {
    stop_attempt(tx, job, status, now)?;
    transition(tx, job, status, now, Some(reason))
}

pub(super) fn cancel(tx: &Transaction<'_>, job: &Job, now: i64) -> Result<Receipt, TaskError> {
    close(tx, job, "cancelled", now, CANCELLED)
}

pub(super) fn pause(tx: &Transaction<'_>, job: &Job, now: i64) -> Result<Receipt, TaskError> {
    close(tx, job, "cancelled", now, PAUSED_RUN)
}

/// Close a run that can no longer finish. Called before each queue operation,
/// so permission and the approved work are checked when work starts.
pub(super) fn refresh(
    tx: &Transaction<'_>,
    job: &Job,
    board: Option<&Value>,
    now: i64,
) -> Result<(), TaskError> {
    let started = job.receipt.status != Status::Queued;
    let ended = if !principal_active(tx, job, now)? {
        Some(("cancelled", LOST_ACCESS))
    } else if !destination_is_current(job, board) {
        Some(("cancelled", MOVED))
    } else if job.receipt.status != Status::Running && !unchanged(job, board) {
        Some(("cancelled", TASK_CHANGED))
    } else if now >= job.expires {
        Some(("failed", if started { TIMED_OUT } else { NOT_STARTED }))
    } else if started && last_seen(tx, job.worker)? < now.saturating_sub(SILENT) {
        Some(("failed", SILENT_WORKER))
    } else {
        None
    };
    if let Some((status, reason)) = ended {
        close(tx, job, status, now, reason)?;
    }
    Ok(())
}

fn last_seen(tx: &Transaction<'_>, worker: Uuid) -> Result<i64, TaskError> {
    Ok(tx
        .query_row(
            "SELECT seen FROM worker_coding WHERE worker=?1",
            [worker.to_string()],
            |row| row.get(0),
        )
        .optional()?
        .unwrap_or_default())
}

fn active(tx: &Transaction<'_>, task: i64) -> Result<bool, TaskError> {
    Ok(tx
        .prepare(
            "SELECT 1 FROM worker_jobs WHERE task=?1
             AND status IN ('queued','leased','running','uncertain')",
        )?
        .exists([task])?)
}

fn runs(
    tx: &Transaction<'_>,
    who: &Actor,
    task: i64,
    accounts: &[Actor],
) -> Result<Vec<Value>, TaskError> {
    let jobs = tx
        .prepare(&format!(
            "SELECT {JOB_FIELDS} FROM worker_jobs WHERE task=?1
             AND json_extract(work,'$.input.action')='code.change' ORDER BY seq DESC LIMIT ?2"
        ))?
        .query_map(params![task, MAX_HISTORY], job_row)?
        .collect::<Result<Vec<_>, _>>()?;
    jobs.iter()
        .filter_map(|job| job.plan().map(|plan| (job, plan)))
        .map(|(job, plan)| {
            let (at, started): (i64, Option<i64>) = tx.query_row(
                "SELECT max(at),(SELECT started FROM worker_job_attempts WHERE id=?2)
                 FROM worker_job_events WHERE job=?1",
                params![
                    job.receipt.id.to_string(),
                    job.receipt.attempt.map(|id| id.to_string())
                ],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
            let live = matches!(
                job.receipt.status,
                Status::Queued | Status::Leased | Status::Running
            );
            Ok(json!({
                "id": job.receipt.id,
                "by": accounts.iter().find(|a| a.id == job.actor).map(|a| a.name.as_str()),
                "repository": plan.offer.repository,
                "revision": plan.offer.revision,
                "agent": plan.offer.agent,
                "command": plan.offer.command,
                "files": plan.files,
                "status": job.receipt.status,
                "message": job.receipt.result,
                "at": at,
                "started": started,
                "live": live,
                "saved": matches!(job.receipt.status, Status::Succeeded)
                    || job.receipt.result.as_deref() == Some(FAILED_TESTS),
                "cancel": live && (job.actor == who.id || who.role == "owner"),
            }))
        })
        .collect()
}

pub(in crate::task) struct Finished {
    lease: Lease,
    digest: String,
    base: (i64, i64),
    report: CodingReport,
}

impl Finished {
    pub(in crate::task) fn base(&self) -> (i64, i64, Uuid) {
        (self.base.0, self.base.1, self.lease.attempt)
    }
    pub(in crate::task) fn fingerprint(&self) -> Result<Vec<u8>, serde_json::Error> {
        serde_json::to_vec(&("coding", self.lease.attempt, &self.report))
    }

    /// Add the patch and test output to the task in the same commit that
    /// closes the run.
    pub(in crate::task) fn apply(
        self,
        tx: &Transaction<'_>,
        current: &Actor,
        old: Option<&Value>,
        now: i64,
    ) -> Result<Value, TaskError> {
        let auth = WorkerAuth::Remote {
            workspace: self.lease.workspace,
            worker: self.lease.worker,
            digest: &self.digest,
        };
        let job = checked_lease(tx, auth, &self.lease)?;
        if job.receipt.status != Status::Running
            || job.actor != current.id
            || !principal_active(tx, &job, now)?
            || !unchanged(&job, old)
        {
            return Err(STALE_LEASE);
        }
        let plan = job.plan().ok_or(BAD_RESULT)?;
        let mut board = old.cloned().ok_or(STALE_LEASE)?;
        let CodingReport {
            diff, log, exit, ..
        } = &self.report;
        let exit = exit.ok_or(BAD_RESULT)?;
        let summary = format!(
            "{} · {} · exit {exit}\nBase {}",
            plan.offer.agent, plan.offer.command, plan.offer.revision
        );
        let short = &self.lease.attempt.to_string()[..8];
        let names = [
            format!("coding-{short}.patch"),
            format!("coding-{short}.txt"),
        ];
        let bodies = [diff.clone(), format!("{summary}\n{log}")];
        if bodies.iter().any(|body| body.len() > MAX_FILE) {
            return Err(NO_ROOM);
        }
        let files: Vec<Value> = names
            .iter()
            .zip(&bodies)
            .map(|(name, body)| json!({"name":name,"bytes":STANDARD.encode(body)}))
            .collect();
        let size: usize = board["tasks"]
            .as_array()
            .into_iter()
            .flatten()
            .flat_map(|task| task["sources"].as_array().into_iter().flatten())
            .chain(&files)
            .filter_map(|file| file["bytes"].as_str())
            .map(str::len)
            .sum();
        if size > MAX_FILES {
            return Err(NO_ROOM);
        }
        let task = board["tasks"]
            .as_array_mut()
            .and_then(|tasks| {
                tasks
                    .iter_mut()
                    .find(|task| task["id"].as_i64() == job.work.task)
            })
            .and_then(Value::as_object_mut)
            .ok_or(STALE_LEASE)?;
        fn rows<'a>(
            task: &'a mut serde_json::Map<String, Value>,
            key: &str,
        ) -> Result<&'a mut Vec<Value>, TaskError> {
            task.entry(key)
                .or_insert_with(|| json!([]))
                .as_array_mut()
                .ok_or(TaskError::Conflict)
        }
        rows(task, "sources")?.extend(files);
        let previous = task.get("output").cloned().unwrap_or_default();
        if previous.as_str().is_some_and(|text| !text.is_empty()) {
            rows(task, "versions")?.push(previous);
        }
        if task
            .get("decision")
            .and_then(Value::as_str)
            .is_some_and(|text| !text.is_empty())
        {
            task.insert(
                "decision".into(),
                json!("Earlier decision · review updated work"),
            );
        }
        let skip = log.chars().count().saturating_sub(2400);
        let tail: String = log.chars().skip(skip).collect();
        task.insert(
            "output".into(),
            json!(format!("{summary}\n{}\n{tail}", names.join("\n"))),
        );
        rows(task, "events")?.push(json!([
            current.slot,
            format!(
                "Ran approved coding work with {} · {} exited {exit}",
                plan.offer.agent, plan.offer.command
            ),
            crate::task::git::timestamp(now)?,
            "activity"
        ]));
        let (status, message) = if exit == 0 {
            ("succeeded", "The patch and test output are in Results.")
        } else {
            ("failed", FAILED_TESTS)
        };
        close(tx, &job, status, now, message)?;
        Ok(board)
    }
}

impl Store {
    /// Connect one computer for this member, replacing any earlier one.
    pub fn coding_connect(
        &self,
        who: Owner<'_>,
        now: i64,
        name: &str,
        digest: &str,
    ) -> Result<Uuid, TaskError> {
        if !label(name, 60) || !valid_digest(digest) {
            return Err(TaskError::InvalidInput("Name this computer."));
        }
        self.jobs_transaction(|tx| {
            let current = editor(tx, who, now)?;
            remove(tx, current.id, now)?;
            let count: i64 =
                tx.query_row("SELECT count(*) FROM workers WHERE enabled=1", [], |row| {
                    row.get(0)
                })?;
            if count >= MAX_PENDING {
                return Err(CAPACITY);
            }
            let worker = Uuid::new_v4();
            tx.execute(
                "INSERT INTO workers VALUES(?1,?2,'remote',?3,1)",
                params![worker.to_string(), workspace_id(tx)?.to_string(), digest],
            )?;
            tx.execute(
                "INSERT INTO worker_coding(worker,actor,name) VALUES(?1,?2,?3)",
                params![worker.to_string(), current.id.to_string(), name.trim()],
            )?;
            Ok(worker)
        })
    }

    pub fn coding_disconnect(&self, who: Owner<'_>, now: i64) -> Result<(), TaskError> {
        self.jobs_transaction(|tx| {
            let current = editor(tx, who, now)?;
            remove(tx, current.id, now)
        })
    }

    /// The worker reports what it can run now. The reply says whether the
    /// owner allows work.
    pub fn coding_offer(
        &self,
        auth: WorkerAuth<'_>,
        now: i64,
        offer: Option<CodingOffer>,
    ) -> Result<bool, TaskError> {
        if offer.as_ref().is_some_and(|offer| !valid_offer(offer)) {
            return Err(TaskError::InvalidInput(
                "Check the repository and its settings.",
            ));
        }
        self.jobs_transaction(|tx| {
            let (_, worker) = verify_worker(tx, auth)?;
            let actor = holder(tx, worker)?.ok_or(INVALID_WORKER)?;
            let allowed = identity::account_by_id(tx, actor)?
                .is_some_and(|account| veritas_core::access::allowed(&account.role, "edit"));
            if !allowed {
                return Err(INVALID_WORKER);
            }
            let offer = offer
                .map(|offer| serde_json::to_string(&offer))
                .transpose()
                .map_err(|_| INVALID)?;
            tx.execute(
                "UPDATE worker_coding SET seen=?1,offer=?2 WHERE worker=?3",
                params![now, offer, worker.to_string()],
            )?;
            Ok(!paused(tx)?)
        })
    }

    /// What shared Chat shows for one task. A member sees only their own
    /// worker, and the outcome of everyone's runs on a task they can open.
    pub fn coding_view(&self, who: Owner<'_>, now: i64, id: i64) -> Result<Value, TaskError> {
        self.jobs_transaction(|tx| {
            let current = session(tx, who.session, now)?
                .filter(|current| current.id == who.actor)
                .ok_or(TaskError::Unauthenticated)?;
            super::refresh(tx, now)?;
            let board = records::read(tx)?;
            let board = board
                .as_ref()
                .ok_or(TaskError::Missing("Task unavailable."))?;
            let task = find(board, id).ok_or(TaskError::Missing("Task unavailable."))?;
            let edits = veritas_core::access::allowed(&current.role, "edit");
            let own = if edits { mine(tx, current.id)? } else { None };
            let (title, description) = words(task);
            Ok(json!({
                "edit": edits,
                "paused": paused(tx)?,
                "owner": current.role == "owner",
                "blocked": obstacle(board, task),
                "title": title,
                "description": description,
                "worker": own.map(|own| json!({
                    "name": own.name,
                    "online": own.seen >= now.saturating_sub(SILENT),
                    "connected": own.seen > 0,
                    "offer": own.offer,
                })),
                "runs": runs(tx, &current, id, &identity::accounts(tx)?)?,
            }))
        })
    }

    /// Queue exactly what the member reviewed, for their own worker.
    pub fn coding_approve(
        &self,
        who: Owner<'_>,
        now: i64,
        key: Uuid,
        id: i64,
        plan: CodingPlan,
    ) -> Result<Receipt, TaskError> {
        if !valid_plan(&plan) || key.is_nil() {
            return Err(TaskError::InvalidInput(
                "List each file the work may change, one path per line.",
            ));
        }
        self.jobs_transaction(|tx| {
            let current = editor(tx, who, now)?;
            super::refresh(tx, now)?;
            let workspace = workspace_id(tx)?;
            let expected = fingerprint(&(id, &plan))?;
            let prior = tx
                .query_row(
                    "SELECT id,fingerprint FROM worker_jobs
                     WHERE workspace=?1 AND actor=?2 AND request=?3",
                    params![workspace.to_string(), current.id.to_string(), key.to_string()],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?)),
                )
                .optional()?;
            if let Some((run, previous)) = prior {
                if previous != expected {
                    return Err(TaskError::MutationUsed);
                }
                return Ok(fetch(tx, crate::task::read_uuid(run)?)?.receipt);
            }
            crate::task::retention::reject_used(tx, &current.id.to_string(), &key.to_string())?;
            if paused(tx)? {
                return Err(PAUSED);
            }
            let own = mine(tx, current.id)?.ok_or(NO_WORKER)?;
            let offer = own
                .offer
                .filter(|_| own.seen >= now.saturating_sub(SILENT))
                .ok_or(OFFLINE)?;
            let board = records::read(tx)?;
            let board = board.as_ref().ok_or(REVIEW_AGAIN)?;
            let task = find(board, id).ok_or(REVIEW_AGAIN)?;
            if let Some(reason) = obstacle(board, task) {
                return Err(TaskError::AccountChanged(reason));
            }
            if offer != plan.offer
                || words(task) != (plan.title.as_str(), plan.description.as_str())
            {
                return Err(REVIEW_AGAIN);
            }
            if active(tx, id)? {
                return Err(ACTIVE);
            }
            let pending: i64 = tx.query_row(
                "SELECT count(*) FROM worker_jobs WHERE status IN ('queued','leased','running','uncertain')",
                [],
                |row| row.get(0),
            )?;
            if pending >= MAX_PENDING {
                return Err(CAPACITY);
            }
            let work = Work {
                project: task["p"].as_i64().ok_or(REVIEW_AGAIN)?,
                task: Some(id),
                edition: 1,
                worker: own.worker,
                input: Input {
                    action: Action::CodeChange,
                    text: String::new(),
                },
                limits: Limits {
                    max_millis: plan.offer.max_millis,
                    max_bytes: plan.offer.max_patch_bytes,
                    max_cents: 0,
                },
                coding: Some(plan),
            };
            let name = destination(Some(board), &work).ok_or(REVIEW_AGAIN)?;
            let run = Uuid::new_v4();
            tx.execute(
                "INSERT INTO worker_jobs(id,workspace,worker,actor,session,request,fingerprint,consent,work,
                    destination,task,expires,available,status)
                 VALUES(?1,?2,?3,?4,?5,?6,?7,?6,?8,?9,?10,?11,?12,'queued')",
                params![
                    run.to_string(),
                    workspace.to_string(),
                    own.worker.to_string(),
                    current.id.to_string(),
                    who.session,
                    key.to_string(),
                    expected,
                    serde_json::to_string(&work).map_err(|_| INVALID)?,
                    name,
                    id,
                    now.saturating_add(JOB_MAX_AGE),
                    now
                ],
            )?;
            let saved = fetch(tx, run)?;
            record(tx, &saved, "queued", now, None)?;
            Ok(saved.receipt)
        })
    }

    pub fn coding_cancel(&self, who: Owner<'_>, now: i64, run: Uuid) -> Result<Receipt, TaskError> {
        self.jobs_transaction(|tx| {
            let current = editor(tx, who, now)?;
            super::refresh(tx, now)?;
            let job = fetch(tx, run)?;
            if job.plan().is_none() || (job.actor != current.id && current.role != "owner") {
                return Err(UNAVAILABLE);
            }
            match job.receipt.status {
                Status::Queued | Status::Leased | Status::Running => cancel(tx, &job, now),
                _ => Ok(job.receipt),
            }
        })
    }

    /// Record one outcome. A late or repeated report returns the outcome that
    /// was already saved.
    pub fn coding_finish(
        &self,
        auth: WorkerAuth<'_>,
        now: i64,
        lease: &Lease,
        report: CodingReport,
    ) -> Result<Receipt, TaskError> {
        let WorkerAuth::Remote { digest, .. } = auth else {
            return Err(INVALID_WORKER);
        };
        let saves = matches!(report.outcome, CodingOutcome::Patch);
        if report.log.len() > MAX_FILE
            || saves
                != (report.diff.starts_with("diff --git ")
                    && report.exit.is_some_and(|exit| (-1..=255).contains(&exit)))
            || (!saves && !report.diff.is_empty())
        {
            return Err(BAD_RESULT);
        }
        let mut reason = match report.outcome {
            CodingOutcome::Patch => None,
            CodingOutcome::NoChanges => Some("The agent made no changes."),
            CodingOutcome::OutsideFiles => {
                Some("The agent changed a file you didn't approve. Nothing was saved.")
            }
            CodingOutcome::RepositoryChanged => {
                Some("The repository or Mac action changed after approval. Review the work again.")
            }
            CodingOutcome::TimedOut => Some(TIMED_OUT),
            CodingOutcome::AgentFailed => {
                Some("The coding agent failed. Check its sign-in and limits on that computer.")
            }
            CodingOutcome::Stopped => Some("The worker was stopped on that computer."),
        };
        for _ in 0..5 {
            let (job, base) = self.jobs_transaction(|tx| {
                seen(tx, lease.worker, now)?;
                super::refresh(tx, now)?;
                let job = checked_lease(tx, auth, lease)?;
                let plan = job.plan().ok_or(BAD_RESULT)?;
                if report.diff.len() > plan.offer.max_patch_bytes as usize {
                    return Err(BAD_RESULT);
                }
                if job.receipt.status == Status::Running
                    && !unchanged(&job, records::read(tx)?.as_ref())
                {
                    reason = Some(
                        "The task changed while the work ran. The patch is still on the worker.",
                    );
                }
                if matches!(job.receipt.status, Status::Leased | Status::Running)
                    && let Some(reason) = reason
                {
                    close(tx, &job, "failed", now, reason)?;
                }
                let base = tx.query_row(
                    "SELECT w.revision,u.version FROM workspace w CROSS JOIN accounts u WHERE u.id=?1",
                    [job.actor.to_string()],
                    |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
                )?;
                Ok((fetch(tx, lease.run)?, base))
            })?;
            if job.receipt.status != Status::Running {
                return Ok(job.receipt);
            }
            let edit = Edit::Coding(Box::new(Finished {
                lease: lease.clone(),
                digest: digest.to_owned(),
                base,
                report: report.clone(),
            }));
            match self.apply_edit(job.actor, &job.session, now, edit, |_| Ok(())) {
                // Another save won the race. Read the board again.
                Ok(_) | Err(TaskError::Conflict) => {}
                Err(TaskError::Storage(error)) => return Err(error.into()),
                Err(_) => {
                    reason = Some(
                        "Results couldn't be saved. Check task storage and any review in progress. The patch is still on the worker.",
                    );
                }
            }
        }
        Err(TaskError::Conflict)
    }
}

fn remove(tx: &Transaction<'_>, actor: Uuid, now: i64) -> Result<(), TaskError> {
    tx.execute(
        "UPDATE workers SET enabled=0 WHERE id IN (SELECT worker FROM worker_coding WHERE actor=?1)",
        [actor.to_string()],
    )?;
    // End its work before forgetting which worker it was.
    super::refresh(tx, now)?;
    tx.execute(
        "DELETE FROM worker_coding WHERE actor=?1",
        [actor.to_string()],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests;
