//! Durable reservations for an installed review adapter. This storage API
//! does not issue public connection credentials, run an adapter or bill anyone.
use super::*;
use std::collections::{BTreeMap, HashSet};

pub mod read_only;

const ACTION: &str = "review";
pub(super) const READ_ONLY_ACTION: &str = "review.read";
const MARKER: &str = "trustedReviewV1";
const OWNER_REQUIRED: TaskError =
    TaskError::AccountChanged("Only an owner can manage connections.");
const RECONCILE: TaskError = TaskError::AccountChanged("Reconcile the effect with evidence.");

pub struct Policy {
    pub caller: String,
    pub project: i64,
    pub fields: Vec<String>,
    pub expires: i64,
    pub max_requests: i64,
    pub max_concurrent: i64,
    pub max_millis: i64,
    pub max_cents: i64,
    pub approval: bool,
}

/// Scope supplied by the trusted adapter host after authenticating its caller.
pub struct Scope<'a> {
    pub workspace: Uuid,
    pub grant: Uuid,
    pub generation: i64,
    pub caller: &'a str,
    pub owner: &'a Owner,
}

pub struct Request {
    pub key: String,
    pub project: i64,
    pub edition: String,
    pub fields: BTreeMap<String, String>,
}

pub enum Control {
    Inspect,
    Resume,
    Pause,
    Revoke,
    Rotate,
}

pub enum Transition<'a> {
    Approve {
        reason: &'a str,
    },
    /// If no slot is available, leave the proposal unapproved.
    ApproveAndStart {
        reason: &'a str,
    },
    Start,
    Cancel,
    Finish {
        attempt: Uuid,
        outcome: Outcome<'a>,
    },
    /// Reconcile an effect for which the trusted operator verified an external reference.
    Reconcile(Outcome<'a>),
    /// Resolve a creation only if the original receipt ID committed a task in its approved project.
    ReconcileWorkspaceTask,
}

pub enum Outcome<'a> {
    Succeeded(&'a str),
    /// The current worker can report an ordinary failure without a result
    /// reference. Reconciling uncertain work still requires evidence.
    Failed(&'a str),
    Uncertain,
}

pub(super) fn internal(policy: &model::Policy) -> bool {
    policy.extra.get(MARKER) == Some(&Value::Bool(true))
}

pub(super) fn interrupt(tx: &Connection, grant: Option<Uuid>) -> Result<(), TaskError> {
    tx.execute(
        "UPDATE preview_connection_jobs SET status='uncertain'
         WHERE status='running' AND (?1 IS NULL OR grant_id=?1)
           AND grant_id IN(SELECT id FROM preview_connection_grants
             WHERE json_extract(policy,'$.trustedReviewV1')=1)",
        [grant.map(|id| id.to_string())],
    )?;
    Ok(())
}

fn owner_for_workspace(
    tx: &Connection,
    workspace_id: Uuid,
    who: &Owner,
    now: i64,
) -> Result<(), TaskError> {
    if !(0..=MAX_NUMBER).contains(&now) || workspace(tx)? != workspace_id.to_string() {
        return Err(conflict("Connection unavailable."));
    }
    owner(tx, who, now).map_err(|error| match error {
        TaskError::Denied(_) => OWNER_REQUIRED,
        other => other,
    })?;
    Ok(())
}

fn selected(tx: &Connection, scope: &Scope<'_>, now: i64) -> Result<Grant, TaskError> {
    owner_for_workspace(tx, scope.workspace, scope.owner, now)?;
    let grant = grant(tx, scope.grant)?;
    if !internal(&grant.policy)
        || !matches!(grant.policy.action.as_str(), ACTION | READ_ONLY_ACTION)
        || grant.generation != scope.generation
        || grant.policy.caller != scope.caller
    {
        return Err(conflict("Connection unavailable."));
    }
    Ok(grant)
}

fn ready(tx: &Transaction<'_>, grant: &Grant, now: i64) -> Result<(), TaskError> {
    if grant.state == "revoked" {
        return Err(conflict("Connection unavailable."));
    }
    if grant.policy.expires <= now {
        return Err(conflict("Connection expired."));
    }
    if paused(tx)? || grant.state != "active" {
        return Err(conflict("Automation is paused."));
    }
    check_project(tx, safe_number(&grant.policy.project)?)
}

fn check_project(tx: &Transaction<'_>, index: i64) -> Result<(), TaskError> {
    if records::read(tx)?
        .as_ref()
        .and_then(|board| project(board, index))
        .is_none()
    {
        return Err(TaskError::Denied("Project unavailable."));
    }
    Ok(())
}

fn safe_reference(value: &str) -> Option<&str> {
    let value = value.trim();
    (!value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'.' | b'_' | b':' | b'@')))
    .then_some(value)
}

fn effect(outcome: Outcome<'_>) -> Result<(&'static str, Option<&str>), TaskError> {
    match outcome {
        Outcome::Succeeded(reference) => Ok((
            "succeeded",
            Some(safe_reference(reference).ok_or(RECONCILE)?),
        )),
        Outcome::Failed("") => Ok(("failed", None)),
        Outcome::Failed(reference) => {
            Ok(("failed", Some(safe_reference(reference).ok_or(RECONCILE)?)))
        }
        Outcome::Uncertain => Ok(("uncertain", None)),
    }
}

fn browser(tx: &Connection, identity: &Owner) -> Result<String, TaskError> {
    Ok(tx.query_row(
        "SELECT id FROM preview_sessions WHERE digest=?1 AND actor=?2",
        params![identity.session, identity.id.to_string()],
        |row| row.get(0),
    )?)
}

fn start(
    tx: &Transaction<'_>,
    grant: &Grant,
    job: Uuid,
    identity: &Owner,
    now: i64,
    deadline: i64,
    decision: Option<Value>,
) -> Result<Uuid, TaskError> {
    if active(tx, Some(grant.id))? >= grant.policy.max_concurrent {
        return Err(conflict("Concurrent run limit reached."));
    }
    let attempt = Uuid::new_v4();
    let deadline = (now + grant.policy.max_millis)
        .min(grant.policy.expires)
        .min(deadline);
    tx.execute(
        "UPDATE preview_connection_jobs
         SET status='running',deadline=?2,worker_attempt=?3,decision=coalesce(?4,decision),
             request=json_set(request,'$.leaseBrowser',?5)
         WHERE id=?1",
        params![
            job.to_string(),
            deadline,
            attempt.to_string(),
            decision.map(|row| row.to_string()),
            browser(tx, identity)?
        ],
    )?;
    Ok(attempt)
}

fn finish(
    tx: &Transaction<'_>,
    grant: &Grant,
    identity: &Owner,
    before_expiry: &runs::Job,
    now: i64,
    completion: (Uuid, Outcome<'_>),
) -> Result<(), TaskError> {
    let (attempt, outcome) = completion;
    let job = id(&before_expiry.receipt, "id")?;
    let browser = browser(tx, identity)?;
    if before_expiry.status() != "running"
        || before_expiry.worker_attempt.as_deref() != Some(&attempt.to_string())
        || before_expiry.request["leaseBrowser"] != browser
    {
        return Err(conflict("Use the assigned attempt."));
    }
    // A result arriving after deadline or access loss never resolves an effect.
    let (status, result) = if runs::job(tx, grant.id, job)?.status() == "running" {
        match ready(tx, grant, now) {
            Ok(()) => effect(outcome)?,
            Err(TaskError::Denied(_) | TaskError::AccountChanged(_)) => ("uncertain", None),
            Err(error) => return Err(error),
        }
    } else {
        ("uncertain", None)
    };
    tx.execute(
        "UPDATE preview_connection_jobs SET status=?2,result=?3 WHERE id=?1",
        params![job.to_string(), status, result],
    )?;
    Ok(())
}

impl Store {
    pub fn create_review_reservation(
        &self,
        workspace_id: Uuid,
        who: &Owner,
        policy: Policy,
        now: i64,
    ) -> Result<Value, TaskError> {
        self.create_trusted_review(workspace_id, who, policy, ACTION, now)
    }

    fn create_trusted_review(
        &self,
        workspace_id: Uuid,
        who: &Owner,
        policy: Policy,
        action: &'static str,
        now: i64,
    ) -> Result<Value, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        owner_for_workspace(&tx, workspace_id, who, now)?;
        if policy.expires <= now {
            return Err(conflict("Set a future expiry."));
        }
        let caller = policy.caller.trim();
        let fields: HashSet<_> = policy.fields.iter().collect();
        if caller.is_empty()
            || caller.encode_utf16().count() > 128
            || caller.chars().any(char::is_control)
            || !(1..=100).contains(&policy.max_requests)
            || !(1..=policy.max_requests).contains(&policy.max_concurrent)
            || !(1..=300_000).contains(&policy.max_millis)
            || !(0..=MAX_NUMBER).contains(&policy.max_cents)
            || policy.expires > MAX_NUMBER
            || policy.expires > now + 900_000
            || fields.is_empty()
            || fields.len() > 100
            || fields.len() != policy.fields.len()
            || fields.iter().any(|field| {
                safe_reference(field).is_none_or(|value| value != *field)
                    || field.as_str() == "executor"
            })
        {
            return Err(INVALID);
        }
        check_project(&tx, policy.project)?;
        let grant = create_grant(
            &tx,
            &model::Policy {
                caller: caller.to_owned(),
                project: policy.project.to_string(),
                action: action.to_owned(),
                edition: "1".to_owned(),
                fields: policy.fields,
                expires: policy.expires,
                max_requests: policy.max_requests,
                max_concurrent: policy.max_concurrent,
                max_millis: policy.max_millis,
                max_cents: policy.max_cents,
                approval: policy.approval,
                extra: BTreeMap::from([(MARKER.to_owned(), Value::Bool(true))]),
            },
        )?;
        let result = grant_status(&tx, &grant)?;
        tx.commit()?;
        Ok(result)
    }

    pub fn control_review_reservation(
        &self,
        scope: &Scope<'_>,
        command: Control,
        now: i64,
    ) -> Result<Value, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let grant = selected(&tx, scope, now)?;
        expire(&tx, now)?;
        if !matches!(command, Control::Inspect) {
            if grant.state == "revoked" {
                return Err(conflict("Access was revoked."));
            }
            let state = match command {
                Control::Resume => {
                    check_project(&tx, safe_number(&grant.policy.project)?)?;
                    if grant.policy.expires <= now {
                        return Err(conflict("Connection expired."));
                    }
                    "active"
                }
                Control::Revoke => "revoked",
                _ => "paused",
            };
            tx.execute(
                "UPDATE preview_connection_grants SET state=?2,generation=generation+?3 WHERE id=?1",
                params![grant.id.to_string(), state, matches!(command, Control::Rotate)],
            )?;
            if !matches!(command, Control::Resume) {
                interrupt(&tx, Some(grant.id))?;
            }
            if matches!(command, Control::Revoke) {
                tx.execute(
                    "UPDATE preview_connection_jobs SET status='cancelled' WHERE grant_id=?1 AND status IN ('pending approval','queued')",
                    [grant.id.to_string()],
                )?;
            }
        }
        let result = grant_status(&tx, &super::grant(&tx, grant.id)?)?;
        tx.commit()?;
        Ok(result)
    }

    /// The estimate is supplied separately by trusted host code. It is a
    /// reservation ceiling and never authorizes a charge or an external effect.
    pub fn reserve_review(
        &self,
        scope: &Scope<'_>,
        request: Request,
        estimated_cents: i64,
        now: i64,
    ) -> Result<Value, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let grant = selected(&tx, scope, now)?;
        if grant.policy.action != ACTION {
            return Err(conflict(
                "Review the current destination, evidence and deadline.",
            ));
        }
        ready(&tx, &grant, now)?;
        expire(&tx, now)?;
        let key = request.key.trim();
        if key.is_empty()
            || key.encode_utf16().count() > 128
            || key.chars().any(char::is_control)
            || request
                .fields
                .values()
                .any(|value| value.encode_utf16().count() > 12_000)
        {
            return Err(INVALID);
        }
        let project = request.project.to_string();
        if grant.policy.project != project
            || grant.policy.edition != request.edition
            || request
                .fields
                .keys()
                .any(|key| !grant.policy.fields.contains(key))
        {
            return Err(conflict("Review the project, edition, action and fields."));
        }
        let fingerprint = model::fingerprint(&project, ACTION, &request.edition, &request.fields);
        if let Some(prior) = runs::reservation_receipt(&tx, grant.id, key, &fingerprint)? {
            tx.commit()?;
            return Ok(prior);
        }
        runs::check_budget(&grant, estimated_cents)?;
        let mut data = json!({"key": key, "project": project, "edition":request.edition,
            "action":ACTION, "fields":request.fields});
        let status = if grant.policy.approval {
            data["approver"] = json!(scope.owner.id);
            "pending approval"
        } else {
            "queued"
        };
        let result = runs::record_reservation(
            &tx,
            &grant,
            &data,
            runs::Reservation {
                key,
                fingerprint: &fingerprint,
                status,
                now,
                deadline: None,
                result: None,
                cents: estimated_cents,
            },
        )?;
        tx.commit()?;
        Ok(result)
    }

    pub fn advance_review_reservation(
        &self,
        scope: &Scope<'_>,
        job_id: Uuid,
        command: Transition<'_>,
        now: i64,
    ) -> Result<Value, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let grant = selected(&tx, scope, now)?;
        if grant.policy.action == READ_ONLY_ACTION && !matches!(command, Transition::Reconcile(_)) {
            return Err(conflict("Use the read-only review consent and attempt."));
        }
        let before_expiry = if matches!(command, Transition::Finish { .. }) {
            Some(runs::job(&tx, grant.id, job_id)?)
        } else {
            None
        };
        expire(&tx, now)?;
        let current = runs::job(&tx, grant.id, job_id)?;
        let job = job_id.to_string();
        let mut lease = None;
        let approve_and_start = matches!(command, Transition::ApproveAndStart { .. });
        match command {
            Transition::Start => {
                ready(&tx, &grant, now)?;
                if current.status() != "queued" {
                    return Err(conflict("Work is not queued."));
                }
                lease = Some(start(
                    &tx,
                    &grant,
                    job_id,
                    scope.owner,
                    now,
                    grant.policy.expires,
                    None,
                )?);
            }
            Transition::Approve { reason } | Transition::ApproveAndStart { reason } => {
                ready(&tx, &grant, now)?;
                if current.status() != "pending approval"
                    || current.request["approver"] != scope.owner.id.to_string()
                {
                    return Err(conflict("Owner decision required."));
                }
                let reason = reason.trim();
                if reason.is_empty() || reason.encode_utf16().count() > 500 {
                    return Err(INVALID);
                }
                let decision =
                    json!({"actor":scope.owner.id,"choice":"approve","reason":reason,"at":now});
                if approve_and_start {
                    lease = Some(start(
                        &tx,
                        &grant,
                        job_id,
                        scope.owner,
                        now,
                        grant.policy.expires,
                        Some(decision),
                    )?);
                } else {
                    tx.execute(
                        "UPDATE preview_connection_jobs SET status='queued',decision=?2 WHERE id=?1",
                        params![job, decision.to_string()],
                    )?;
                }
            }
            Transition::Cancel => {
                if !matches!(current.status(), "pending approval" | "queued") {
                    return Err(conflict("Only waiting work can be cancelled."));
                }
                tx.execute(
                    "UPDATE preview_connection_jobs SET status='cancelled' WHERE id=?1",
                    [&job],
                )?;
            }
            Transition::Finish { attempt, outcome } => {
                finish(
                    &tx,
                    &grant,
                    scope.owner,
                    &before_expiry.ok_or(INVALID)?,
                    now,
                    (attempt, outcome),
                )?;
            }
            Transition::Reconcile(outcome) => {
                if current.status() != "uncertain" {
                    return Err(RECONCILE);
                }
                let (status, result) = effect(outcome)?;
                if result.is_none() {
                    return Err(RECONCILE);
                }
                tx.execute(
                    "UPDATE preview_connection_jobs SET status=?2,result=?3 WHERE id=?1",
                    params![job, status, result],
                )?;
            }
            Transition::ReconcileWorkspaceTask => {
                if current.status() != "uncertain" {
                    return Err(RECONCILE);
                }
                let project = safe_number(current.request["project"].as_str().ok_or(INVALID)?)?;
                let reference = runs::workspace_task_evidence(
                    &tx,
                    job_id,
                    scope.owner.id,
                    None,
                    Some(project),
                )?;
                tx.execute(
                    "UPDATE preview_connection_jobs SET status='succeeded',result=?2 WHERE id=?1",
                    params![job, reference],
                )?;
            }
        }
        let mut receipt = runs::job(&tx, grant.id, job_id)?.receipt;
        if let Some(lease) = lease {
            receipt["attempt"] = json!(lease);
            receipt["fields"] = current.request["fields"].clone();
        }
        tx.commit()?;
        Ok(receipt)
    }

    /// Read a scoped receipt even when new work is no longer authorized.
    pub fn review_reservation_status(
        &self,
        scope: &Scope<'_>,
        job: Uuid,
        now: i64,
    ) -> Result<Value, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let grant = selected(&tx, scope, now)?;
        expire(&tx, now)?;
        let receipt = runs::job(&tx, grant.id, job)?.receipt;
        tx.commit()?;
        Ok(receipt)
    }

    /// Read the newest receipts first. Pass the returned `next` as `before`.
    pub fn review_reservation_history(
        &self,
        scope: &Scope<'_>,
        before: Option<i64>,
        limit: u32,
        now: i64,
    ) -> Result<Value, TaskError> {
        const MAX_PAGE: u32 = 100;
        if !(1..=MAX_PAGE).contains(&limit) || before.is_some_and(|number| number < 1) {
            return Err(INVALID);
        }
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let grant = selected(&tx, scope, now)?;
        expire(&tx, now)?;
        let mut entries = runs::history(
            &tx,
            &grant,
            before.unwrap_or(i64::MAX),
            i64::from(limit) + 1,
        )?;
        let len = usize::try_from(limit).expect("bounded review history limit");
        let next = (entries.len() > len).then(|| entries[len - 1]["seq"].clone());
        entries.truncate(len);
        tx.commit()?;
        Ok(json!({"entries":entries,"next":next}))
    }
}

#[cfg(test)]
#[path = "reservation_test.rs"]
mod tests;
