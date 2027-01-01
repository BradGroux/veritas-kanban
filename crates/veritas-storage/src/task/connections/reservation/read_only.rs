//! Consent and one durable receipt for trusted read-only reviewer calls.
//! The caller supplies the current qualified profile from its installed host.
//! The storage layer does not resolve destinations or make model calls.

use super::*;
use crate::task::reviews;

const LIMIT: usize = 12_000;
const MANUAL: &str =
    "Continue with a manual review. This connection cannot provide read-only advice.";
const TOO_LARGE: &str = "The evidence exceeds the request limit. Continue with a manual review.";
const CHANGED: &str = "Review the current destination, evidence and deadline.";
const UNKNOWN_COST: &str = "Cost unknown. Continue with a manual review.";

pub struct Reviewer<'a> {
    pub identity: &'a str,
    pub role: &'a str,
    pub model: &'a str,
    /// Changes whenever the trusted host replaces the selected destination.
    pub generation: Uuid,
    pub qualified: bool,
    pub estimate_cents: Option<i64>,
}

pub struct Material<'a> {
    pub round: Uuid,
    pub revision: &'a str,
    pub question: &'a str,
    /// Only key and title are allowed to leave the workspace.
    pub checks: &'a [Value],
    pub output: &'a str,
    pub context: Option<&'a str>,
    pub deadline: i64,
}

pub enum Preview {
    Manual(&'static str),
    Ready(Review),
}

pub struct Review {
    pub model: String,
    pub packet: Value,
    pub consent: String,
    pub deadline: i64,
    pub max_millis: i64,
    pub estimate_cents: Option<i64>,
    pub limit_cents: i64,
}

pub struct Started {
    pub receipt: Value,
    pub dispatch: Option<Dispatch>,
}

pub struct Dispatch {
    pub attempt: Uuid,
    pub packet: Value,
}

fn bounded_text(input: &str, max_units: usize) -> Result<&str, TaskError> {
    let value = input.trim();
    if value.is_empty() || value.encode_utf16().count() > max_units {
        return Err(INVALID);
    }
    Ok(value)
}

fn reviewer_fingerprint(profile: &Reviewer<'_>) -> String {
    local_worker::hash(&json!([
        profile.identity,
        profile.role,
        profile.model,
        profile.generation,
        profile.qualified,
        profile.estimate_cents,
    ]))
}

fn check_profile(profile: &Reviewer<'_>, grant: &Grant) -> bool {
    profile.qualified
        && profile.role == "reviewer"
        && profile.identity == grant.policy.caller
        && !profile.generation.is_nil()
        && bounded_text(profile.model, 160)
            .is_ok_and(|model| model == profile.model && !model.chars().any(char::is_control))
        && profile
            .estimate_cents
            .is_none_or(|cents| (0..=MAX_NUMBER).contains(&cents))
}

fn packet(
    material: &Material<'_>,
    text: impl Fn(&str) -> Result<&str, TaskError>,
    omit_output: bool,
) -> Result<Value, TaskError> {
    if material.round.is_nil()
        || !(1..=200).contains(&material.checks.len())
        || !(1..=MAX_NUMBER).contains(&material.deadline)
    {
        return Err(INVALID);
    }
    let checks: Vec<Value> = material
        .checks
        .iter()
        .map(|check| {
            Ok(json!({
                "key":text(check["key"].as_str().ok_or(INVALID)?)?,
                "title":text(check["title"].as_str().ok_or(INVALID)?)?,
            }))
        })
        .collect::<Result<_, TaskError>>()?;
    Ok(json!({
        "round":material.round,
        "revision":text(material.revision)?,
        "question":text(material.question)?,
        "checks":checks,
        "output":if omit_output && material.output.is_empty() { "" } else { text(material.output)? },
        "deadline":material.deadline,
    }))
}

struct Incoming {
    grant: Grant,
    preview: Preview,
    native: Value,
}

fn native_binding(
    tx: &Transaction<'_>,
    scope: &Scope<'_>,
    grant: &Grant,
    profile: &Reviewer<'_>,
    round: Uuid,
    now: i64,
) -> Result<Option<reviews::ReadBinding>, TaskError> {
    reviews::read_binding(
        tx,
        scope.workspace,
        safe_number(&grant.policy.project)?,
        round,
        (profile.identity, profile.model, profile.estimate_cents),
        now,
    )
}

fn incoming(
    tx: &Transaction<'_>,
    scope: &Scope<'_>,
    profile: &Reviewer<'_>,
    material: &Material<'_>,
    include_context: bool,
    now: i64,
) -> Result<Incoming, TaskError> {
    let grant = selected(tx, scope, now)?;
    if grant.policy.action != READ_ONLY_ACTION
        || grant.policy.approval
        || grant.policy.max_concurrent != 1
        || !check_profile(profile, &grant)
        || grant.state != "active"
        || paused(tx)?
        || grant.policy.expires <= now
    {
        return Ok(Incoming {
            grant,
            preview: Preview::Manual(MANUAL),
            native: Value::Null,
        });
    }
    check_project(tx, safe_number(&grant.policy.project)?)?;
    let bound = native_binding(tx, scope, &grant, profile, material.round, now)?;
    let omit_output = bound
        .as_ref()
        .is_some_and(|bound| bound.packet["output"] == "");
    let mut packet = packet(
        material,
        |input| {
            let trimmed = bounded_text(input, LIMIT)?;
            Ok(if bound.is_some() { input } else { trimmed })
        },
        omit_output,
    )?;
    let native = if let Some(bound) = bound {
        if bound.packet != packet {
            return Err(conflict(CHANGED));
        }
        json!({"round":material.round,"proof":bound.proof})
    } else {
        Value::Null
    };
    if include_context && let Some(context) = material.context {
        if omit_output {
            return Err(conflict(CHANGED));
        }
        packet["context"] = json!(bounded_text(context, LIMIT)?);
    }
    if packet.to_string().encode_utf16().count() > LIMIT {
        return Ok(Incoming {
            grant,
            preview: Preview::Manual(TOO_LARGE),
            native,
        });
    }
    let deadline = material.deadline.min(grant.policy.expires);
    let mut binding = vec![
        json!(scope.workspace),
        json!(grant.id),
        json!(grant.generation),
        json!(grant.policy.project),
        json!(grant.policy.edition),
        json!(browser(tx, scope.owner)?),
        json!(reviewer_fingerprint(profile)),
        packet.clone(),
        json!(include_context),
        json!(deadline),
        json!(grant.policy.max_millis),
        json!(grant.policy.max_cents),
    ];
    if !native.is_null() {
        binding.push(native.clone());
    }
    let consent = local_worker::hash(&json!(binding));
    let review = Review {
        model: profile.model.to_owned(),
        packet,
        consent,
        deadline,
        max_millis: grant.policy.max_millis,
        estimate_cents: profile.estimate_cents,
        limit_cents: grant.policy.max_cents,
    };
    Ok(Incoming {
        grant,
        preview: Preview::Ready(review),
        native,
    })
}

impl Store {
    /// Register a disabled read-only route. The ledger supports one active
    /// attempt and accepts work only via a confirmed read-only preview.
    pub fn create_read_only_review(
        &self,
        workspace: Uuid,
        owner: &Owner,
        policy: Policy,
        now: i64,
    ) -> Result<Value, TaskError> {
        if policy.approval
            || policy.max_concurrent != 1
            || policy.fields.len() != 2
            || !["payload", "binding"]
                .iter()
                .all(|field| policy.fields.iter().any(|value| value == *field))
        {
            return Err(INVALID);
        }
        self.create_trusted_review(workspace, owner, policy, READ_ONLY_ACTION, now)
    }

    pub fn preview_read_only_review(
        &self,
        scope: &Scope<'_>,
        profile: &Reviewer<'_>,
        material: &Material<'_>,
        include_context: bool,
        now: i64,
    ) -> Result<Preview, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        Ok(incoming(&tx, scope, profile, material, include_context, now)?.preview)
    }

    /// Re-read the exact current destination and material, then reserve the
    /// ceiling and issue the lease in one transaction.
    pub fn start_read_only_review(
        &self,
        scope: &Scope<'_>,
        profile: &Reviewer<'_>,
        material: &Material<'_>,
        include_context: bool,
        consent: &str,
        now: i64,
    ) -> Result<Started, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let Incoming {
            grant,
            preview,
            native,
        } = incoming(&tx, scope, profile, material, include_context, now)?;
        let Preview::Ready(review) = preview else {
            return Err(conflict(CHANGED));
        };
        if review.consent != consent || review.deadline <= now {
            return Err(conflict(CHANGED));
        }
        let cents = review
            .estimate_cents
            .ok_or_else(|| conflict(UNKNOWN_COST))?;
        let key = local_worker::hash(&json!([material.round, profile.identity]));
        // Persist the proof and ordinary receipt only. Context, work product,
        // and reviewer instructions do not enter the ledger or an archive.
        let fields = BTreeMap::from([
            ("payload".to_owned(), local_worker::hash(&review.packet)),
            ("binding".to_owned(), review.consent),
        ]);
        let fingerprint = model::fingerprint(
            &grant.policy.project,
            READ_ONLY_ACTION,
            &grant.policy.edition,
            &fields,
        );
        expire(&tx, now)?;
        if let Some(receipt) = runs::reservation_receipt(&tx, grant.id, &key, &fingerprint)? {
            tx.commit()?;
            return Ok(Started {
                receipt,
                dispatch: None,
            });
        }
        runs::check_budget(&grant, cents)?;
        let request = json!({
            "key":key,"project":grant.policy.project,"action":READ_ONLY_ACTION,
            "edition":grant.policy.edition,"fields":fields,"reviewer":reviewer_fingerprint(profile),
            "nativeRound":native,
        });
        let receipt = runs::record_reservation(
            &tx,
            &grant,
            &request,
            runs::Reservation {
                key: &key,
                fingerprint: &fingerprint,
                status: "queued",
                now,
                deadline: None,
                result: None,
                cents,
            },
        )?;
        let job = id(&receipt, "id")?;
        let attempt = start(&tx, &grant, job, scope.owner, now, review.deadline, None)?;
        let receipt = runs::job(&tx, grant.id, job)?.receipt;
        tx.commit()?;
        Ok(Started {
            receipt,
            dispatch: Some(Dispatch {
                attempt,
                packet: review.packet,
            }),
        })
    }

    /// Publish an outcome only for the original browser, attempt and
    /// destination. A replaced or unqualified reviewer leaves uncertainty.
    pub fn finish_read_only_review(
        &self,
        scope: &Scope<'_>,
        job: Uuid,
        profile: &Reviewer<'_>,
        attempt: Uuid,
        outcome: Outcome<'_>,
        now: i64,
    ) -> Result<Value, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let grant = selected(&tx, scope, now)?;
        if grant.policy.action != READ_ONLY_ACTION {
            return Err(conflict("Use the assigned read-only review attempt."));
        }
        let prior = runs::job(&tx, grant.id, job)?;
        expire(&tx, now)?;
        let outcome = if check_profile(profile, &grant)
            && prior.request["reviewer"] == reviewer_fingerprint(profile)
            && current(&tx, scope, &grant, profile, &prior.request, now)?
        {
            outcome
        } else {
            Outcome::Uncertain
        };
        finish(&tx, &grant, scope.owner, &prior, now, (attempt, outcome))?;
        let receipt = runs::job(&tx, grant.id, job)?.receipt;
        tx.commit()?;
        Ok(receipt)
    }
}

fn current(
    tx: &Transaction<'_>,
    scope: &Scope<'_>,
    grant: &Grant,
    profile: &Reviewer<'_>,
    request: &Value,
    now: i64,
) -> Result<bool, TaskError> {
    let Some(native) = request.get("nativeRound") else {
        // Older receipts did not record whether the work used a native round.
        return Ok(false);
    };
    if native.is_null() {
        return Ok(true);
    }
    let round = id(native, "round")?;
    match native_binding(tx, scope, grant, profile, round, now) {
        Ok(Some(bound)) => Ok(native["proof"] == bound.proof),
        Ok(None) | Err(TaskError::Denied(_) | TaskError::Board(403 | 409, _)) => Ok(false),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests;
