//! Isolated local Git assignments. A candidate is patch data, never a command.
mod git;
mod mac;
mod scratch;

pub use mac::{MAC_REPLY_LIMIT_BYTES, MacAction, MacActionReply, MacCheck};
pub use scratch::{Recovery, Scratch};

use std::{
    path::{Component, Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use git::{Checkout, Deadline};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

pub const PATCH_LIMIT_BYTES: usize = 200_000;
const MAX_PATCH: usize = PATCH_LIMIT_BYTES;
const MAX_LOG: usize = 6000;
const MAX_CHECKOUT: u64 = 128 * 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(12);
#[cfg(feature = "fixtures")]
const FIXTURE_FILE: &str = "price.cjs";
#[cfg(feature = "fixtures")]
const EXPECTED_FIXTURE: &[u8] = b"module.exports = (p,q) => p*q;\n";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Error {
    Invalid,
    MissingGit,
    Repository,
    InvalidCommitId,
    NoRepositoryConfigured,
    CommitRepositoryUnavailable,
    CommitRepositoryError,
    NoMatchingObject,
    AmbiguousObject,
    NotCommit,
    CommitTimeUnavailable,
    Uncommitted,
    Changed,
    OutsideScope,
    Patch,
    Cancelled,
    TimedOut,
    Scratch,
    Busy,
    Evidence,
    MacAction,
    NoChanges,
    Approval,
    Uncertain,
}

impl std::fmt::Display for Error {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::Invalid => "Check the assignment, reviewed files and verification command.",
            Self::MissingGit => "The fixed local Git tool is unavailable.",
            Self::Repository => "Choose an accessible Git repository root or registered worktree.",
            Self::InvalidCommitId => "Enter at least four hexadecimal characters.",
            Self::NoRepositoryConfigured => "No repository configured for this project.",
            Self::CommitRepositoryUnavailable => "Repository unavailable.",
            Self::CommitRepositoryError => {
                "Repository unavailable. Check its location on the host."
            }
            Self::NoMatchingObject => "No matching object.",
            Self::AmbiguousObject => "Ambiguous ID. Enter more characters.",
            Self::NotCommit => "Choose a commit object.",
            Self::CommitTimeUnavailable => "Commit time unavailable.",
            Self::Uncommitted => "The checkout has unsaved changes. Choose a clean revision.",
            Self::Changed => {
                "The selected checkout or revision changed. Review the destination again."
            }
            Self::OutsideScope => "The patch changes an unapproved or unsupported file.",
            Self::Patch => "The patch failed validation or exceeds the output limit.",
            Self::Cancelled => "The assignment was cancelled.",
            Self::TimedOut => "The assignment reached its time limit.",
            Self::Scratch => "The private assignment directory is unavailable.",
            Self::Busy => "This assignment is already in use.",
            Self::Evidence => "The verified result is missing or changed.",
            Self::MacAction => "The reviewed local Mac action is unavailable or failed.",
            Self::NoChanges => "The agent made no changes.",
            Self::Approval => "Approve the exact verified result before applying changes.",
            Self::Uncertain => {
                "Check the selected checkout before retrying this interrupted apply."
            }
        })
    }
}
impl std::error::Error for Error {}

#[derive(Clone, Copy, Debug, Default)]
pub struct Tooling {
    disabled: bool,
}
impl Tooling {
    pub fn system() -> Self {
        Self::default()
    }
    pub fn unavailable() -> Self {
        Self { disabled: true }
    }
}

#[derive(Clone, Default)]
pub struct Cancellation(Arc<AtomicBool>);
impl Cancellation {
    pub fn cancel(&self) {
        self.0.store(true, Ordering::Release);
    }
    fn check(&self) -> Result<(), Error> {
        if self.0.load(Ordering::Acquire) {
            Err(Error::Cancelled)
        } else {
            Ok(())
        }
    }
    async fn wait(&self) {
        while self.check().is_ok() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Profile {
    #[cfg(feature = "fixtures")]
    Fixture,
    CodexSdk,
}

impl Profile {
    fn action_command(self) -> Option<&'static str> {
        match self {
            #[cfg(feature = "fixtures")]
            Self::Fixture => None,
            Self::CodexSdk => Some("node --test"),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Verification {
    DiffCheck,
    #[cfg(feature = "fixtures")]
    FixtureV1,
}

impl Verification {
    fn label(self) -> &'static str {
        match self {
            Self::DiffCheck => "git diff --check",
            #[cfg(feature = "fixtures")]
            Self::FixtureV1 => "git diff --check + native fixture-v1",
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Assignment {
    pub repository: PathBuf,
    pub workspace: Uuid,
    pub actor: Uuid,
    pub task: u64,
    pub attempt: Uuid,
    pub expected_revision: Option<String>,
    pub profile: Profile,
    pub verification: Verification,
    pub title: String,
    pub description: String,
    pub allowed_paths: Vec<PathBuf>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    pub max_patch_bytes: usize,
    pub max_log_bytes: usize,
    pub max_checkout_bytes: u64,
    pub max_millis: u64,
}

const LIMITS: Limits = Limits {
    max_patch_bytes: MAX_PATCH,
    max_log_bytes: MAX_LOG,
    max_checkout_bytes: MAX_CHECKOUT,
    max_millis: 12_000,
};

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preflight {
    pub workspace: Uuid,
    pub actor: Uuid,
    pub task: u64,
    pub attempt: Uuid,
    pub profile: Profile,
    pub verification: Verification,
    pub command: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action_command: Option<String>,
    pub revision: String,
    pub linked: bool,
    pub detached: bool,
    pub allowed_paths: Vec<PathBuf>,
    pub instruction_digest: String,
    pub destination: String,
    pub limits: Limits,
}

#[derive(Clone)]
pub struct Authorization {
    checkout: Checkout,
    review: Preflight,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Outcome {
    Verified,
    Failed,
    Cancelled,
    TimedOut,
    Uncertain,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Evidence {
    pub workspace: Uuid,
    pub actor: Uuid,
    pub task: u64,
    pub attempt: Uuid,
    pub profile: Profile,
    pub verification: Verification,
    pub revision: String,
    pub destination: String,
    pub instruction_digest: String,
    pub outcome: Outcome,
    pub command: String,
    pub diff: String,
    pub index_digest: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mac_check: Option<MacCheck>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action_digest: Option<String>,
    pub log: String,
    pub exit: Option<i32>,
    pub limits: Limits,
    pub digest: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Approval {
    pub attempt: Uuid,
    pub reviewer: Uuid,
    pub destination: String,
    pub evidence_digest: String,
    pub revision: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ApplyState {
    Applied,
    Unapplied,
    Uncertain,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommit {
    pub revision: String,
    pub committed: String,
}

fn validate_request(request: &Assignment) -> Result<(), Error> {
    if !request.repository.is_absolute()
        || request.workspace.is_nil()
        || request.actor.is_nil()
        || request.attempt.is_nil()
        || request.task > 9_007_199_254_740_991
        || request.title.trim().is_empty()
        || request.title.encode_utf16().count() + request.description.encode_utf16().count()
            > 16_000
        || (request.profile == Profile::CodexSdk && request.verification != Verification::DiffCheck)
        || request.allowed_paths.is_empty()
        || request.allowed_paths.len() > 32
        || request
            .expected_revision
            .as_ref()
            .is_some_and(|revision| !git::full_revision(revision))
    {
        return Err(Error::Invalid);
    }
    let mut seen = std::collections::HashSet::new();
    if request
        .allowed_paths
        .iter()
        .any(|path| !valid_relative(path) || !seen.insert(path))
    {
        return Err(Error::OutsideScope);
    }
    Ok(())
}

fn valid_relative(path: &Path) -> bool {
    path.to_str().is_some_and(|path| {
        !path.is_empty()
            && path.len() <= 1024
            && !path.bytes().any(|b| b.is_ascii_control() || b == b'\\')
    }) && path.components().all(|piece| match piece {
        Component::Normal(name) => name.to_str().is_some_and(|name| {
            ![".git", ".gitmodules", ".gitattributes"]
                .iter()
                .any(|key| name.eq_ignore_ascii_case(key))
        }),
        _ => false,
    })
}

pub async fn preflight(request: &Assignment, tooling: &Tooling) -> Result<Preflight, Error> {
    validate_request(request)?;
    let cancel = Cancellation::default();
    let deadline = Deadline::new(&cancel);
    let checkout = git::inspect(tooling, &request.repository, true, &deadline).await?;
    if request
        .expected_revision
        .as_ref()
        .is_some_and(|revision| *revision != checkout.revision)
    {
        return Err(Error::Changed);
    }
    git::check_size(tooling, &checkout.root, &deadline).await?;
    let destination = checkout.digest()?;
    let instructions =
        serde_json::to_vec(&(&request.title, &request.description)).map_err(|_| Error::Invalid)?;
    let instruction_digest = format!("{:x}", Sha256::digest(instructions));
    Ok(Preflight {
        workspace: request.workspace,
        actor: request.actor,
        task: request.task,
        attempt: request.attempt,
        profile: request.profile,
        verification: request.verification,
        command: request.verification.label().into(),
        action_command: request.profile.action_command().map(str::to_owned),
        revision: checkout.revision,
        linked: checkout.linked,
        detached: checkout.branch.is_none(),
        allowed_paths: request.allowed_paths.clone(),
        instruction_digest,
        destination,
        limits: LIMITS,
    })
}

pub async fn authorize(
    request: &Assignment,
    review: &Preflight,
    tooling: &Tooling,
) -> Result<Authorization, Error> {
    if &preflight(request, tooling).await? != review {
        return Err(Error::Changed);
    }
    let cancel = Cancellation::default();
    let checkout =
        git::inspect(tooling, &request.repository, true, &Deadline::new(&cancel)).await?;
    if checkout.digest()? != review.destination {
        return Err(Error::Changed);
    }
    Ok(Authorization {
        checkout,
        review: review.clone(),
    })
}

impl Authorization {
    pub fn review(&self) -> &Preflight {
        &self.review
    }
}

async fn recheck(
    authorization: &Authorization,
    tooling: &Tooling,
    clean: bool,
    deadline: &Deadline<'_>,
) -> Result<(), Error> {
    let actual = git::inspect(tooling, &authorization.checkout.root, clean, deadline).await?;
    if actual != authorization.checkout {
        return Err(Error::Changed);
    }
    Ok(())
}

pub async fn resolve_commit(
    repository: &Path,
    tooling: &Tooling,
    id: &str,
) -> Result<GitCommit, Error> {
    if !(4..=64).contains(&id.len()) || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(Error::InvalidCommitId);
    }
    if !repository.is_absolute() {
        return Err(Error::NoRepositoryConfigured);
    }
    let marker = repository.join(".git");
    if std::fs::symlink_metadata(&marker).is_ok_and(|info| !info.is_file() && !info.is_dir()) {
        return Err(Error::CommitRepositoryUnavailable);
    }
    let cancel = Cancellation::default();
    let deadline = Deadline::new(&cancel);
    let checkout = git::inspect(tooling, repository, false, &deadline)
        .await
        .map_err(|_| Error::CommitRepositoryError)?;
    git::resolve_commit(tooling, &checkout.root, id, &deadline).await
}

/// Only test builds accept a patch that did not come from the reviewed Mac action.
pub const MANUAL_PATCHES: bool = cfg!(feature = "fixtures");

pub async fn run(
    scratch: &Scratch,
    authorization: &Authorization,
    tooling: &Tooling,
    candidate_patch: &[u8],
    cancel: &Cancellation,
) -> Result<Evidence, Error> {
    if !MANUAL_PATCHES || authorization.review.profile == Profile::CodexSdk {
        return Err(Error::Invalid);
    }
    run_candidate(
        scratch,
        authorization,
        tooling,
        candidate_patch,
        None,
        cancel,
    )
    .await
}

pub async fn run_mac(
    scratch: &Scratch,
    authorization: &Authorization,
    tooling: &Tooling,
    reply: MacActionReply,
    cancel: &Cancellation,
) -> Result<Evidence, Error> {
    let (candidate, check) = reply.validate(authorization.review())?;
    run_candidate(
        scratch,
        authorization,
        tooling,
        candidate.as_bytes(),
        Some(check),
        cancel,
    )
    .await
}

pub async fn launch_mac(
    scratch: &Scratch,
    authorization: &Authorization,
    tooling: &Tooling,
    assignment: &Assignment,
    action: MacAction,
    cancel: &Cancellation,
) -> Result<Evidence, Error> {
    let review = authorization.review();
    if review.profile != Profile::CodexSdk {
        return Err(Error::Invalid);
    }
    let claim = scratch.claim(review.attempt)?;
    if scratch.touched(review.attempt)? || claim.path().exists() {
        return Err(Error::Busy);
    }
    if &preflight(assignment, tooling).await? != review {
        return Err(Error::Changed);
    }
    recheck(authorization, tooling, true, &Deadline::new(cancel)).await?;
    let action_digest = action.digest().to_owned();
    scratch.start_mac(review, &action_digest)?;
    let work = claim.create_checkout()?;
    let result = async {
        let action_source = work.path().join("action-source");
        std::fs::create_dir(&action_source).map_err(|_| Error::Scratch)?;
        let deadline = Deadline::new(cancel);
        git::check_size(tooling, &authorization.checkout.root, &deadline).await?;
        git::clone_checkout(tooling, &authorization.checkout, &action_source, &deadline).await?;
        action
            .run(
                work.path(),
                assignment,
                review,
                &action_source.join("checkout"),
                scratch,
                cancel,
            )
            .await?
            .validate(review)
    }
    .await;
    let (result, mac_check) = match result {
        Ok((patch, check)) => (
            verify_patch(
                tooling,
                authorization,
                work.path(),
                patch.as_bytes(),
                &Deadline::new(cancel),
            )
            .await,
            Some(check),
        ),
        Err(error) => (Err(error), None),
    };
    let cleanup = if matches!(scratch.mac_child_present(review.attempt), Ok(false)) {
        Some(work)
    } else {
        work.keep();
        None
    };
    let evidence = build_evidence(review, result, mac_check, Some(action_digest))?;
    scratch.publish_evidence(&evidence)?;
    // Preserve a verified outcome even if removal of its private workspace
    // fails or the worker is interrupted during cleanup.
    if let Some(work) = cleanup {
        let _ = work.remove();
    }
    Ok(evidence)
}

async fn run_candidate(
    scratch: &Scratch,
    authorization: &Authorization,
    tooling: &Tooling,
    candidate_patch: &[u8],
    mac_check: Option<MacCheck>,
    cancel: &Cancellation,
) -> Result<Evidence, Error> {
    let claim = scratch.claim(authorization.review.attempt)?;
    if scratch.touched(authorization.review.attempt)? || claim.path().exists() {
        return Err(Error::Busy);
    }
    let deadline = Deadline::new(cancel);
    recheck(authorization, tooling, true, &deadline).await?;
    scratch.start(&authorization.review)?;
    let clone = claim.create_checkout()?;
    let diff_and_test = verify_patch(
        tooling,
        authorization,
        clone.path(),
        candidate_patch,
        &deadline,
    )
    .await;
    let evidence = build_evidence(authorization.review(), diff_and_test, mac_check, None)?;
    clone.remove()?;
    scratch.publish_evidence(&evidence)?;
    Ok(evidence)
}

type VerificationResult = Result<(String, Option<String>, String, Outcome, Option<i32>), Error>;

fn interrupted_mac_evidence(review: &Preflight, action_digest: String) -> Result<Evidence, Error> {
    build_evidence(
        review,
        Ok((
            String::new(),
            None,
            "The worker stopped before a verified Mac action result was recorded.".into(),
            Outcome::Uncertain,
            None,
        )),
        None,
        Some(action_digest),
    )
}

fn build_evidence(
    review: &Preflight,
    verified: VerificationResult,
    mac_check: Option<MacCheck>,
    action_digest: Option<String>,
) -> Result<Evidence, Error> {
    let (diff, index_digest, log, outcome, exit) = match verified {
        Ok(result) => result,
        Err(Error::Cancelled) => (
            String::new(),
            None,
            "Assignment cancelled before verification.".to_owned(),
            Outcome::Cancelled,
            None,
        ),
        Err(Error::TimedOut) => (
            String::new(),
            None,
            "Assignment reached the time limit.".to_owned(),
            Outcome::TimedOut,
            None,
        ),
        Err(error) if action_digest.is_some() => (
            String::new(),
            None,
            error.to_string(),
            Outcome::Failed,
            None,
        ),
        Err(error) => return Err(error),
    };
    let (outcome, index_digest) = if outcome == Outcome::Verified
        && mac_check.as_ref().is_some_and(|check| check.exit != 0)
    {
        (Outcome::Failed, None)
    } else {
        (outcome, index_digest)
    };
    let mut evidence = Evidence {
        workspace: review.workspace,
        actor: review.actor,
        task: review.task,
        attempt: review.attempt,
        profile: review.profile,
        verification: review.verification,
        revision: review.revision.clone(),
        destination: review.destination.clone(),
        instruction_digest: review.instruction_digest.clone(),
        outcome,
        command: review.command.clone(),
        diff,
        index_digest,
        mac_check,
        action_digest,
        log,
        exit,
        limits: review.limits,
        digest: String::new(),
    };
    evidence.digest = evidence_digest(&evidence)?;
    Ok(evidence)
}

async fn verify_patch(
    tooling: &Tooling,
    authorization: &Authorization,
    root: &Path,
    candidate: &[u8],
    deadline: &Deadline<'_>,
) -> VerificationResult {
    if candidate.is_empty() || candidate.len() > MAX_PATCH {
        return Err(Error::Patch);
    }
    git::check_size(tooling, &authorization.checkout.root, deadline).await?;
    git::clone_checkout(tooling, &authorization.checkout, root, deadline).await?;
    let attempt = root.join("checkout");
    let input = root.join("candidate.patch");
    scratch::write_private(&input, candidate)?;
    git::validate_patch(
        tooling,
        &attempt,
        &input,
        &authorization.review.allowed_paths,
        deadline,
    )
    .await?;
    git::apply(tooling, &attempt, &input, deadline).await?;
    let diff = git::diff(tooling, &attempt, deadline).await?;
    let clean = git::diff_check(tooling, &attempt, deadline).await?;
    let (passed, log) = match authorization.review.verification {
        _ if !clean => (false, "git diff --check failed."),
        Verification::DiffCheck => (
            true,
            "git diff --check passed. It looks for whitespace errors and conflict markers. It ran no tests.",
        ),
        #[cfg(feature = "fixtures")]
        Verification::FixtureV1 => {
            let target = attempt.join(FIXTURE_FILE);
            if authorization.review.allowed_paths.as_slice() == [Path::new(FIXTURE_FILE)]
                && scratch::bounded_read(&target, MAX_PATCH)
                    .is_ok_and(|bytes| bytes == EXPECTED_FIXTURE)
            {
                (true, "git diff --check passed. Native fixture passed.")
            } else {
                (false, "The native fixture did not match expected content.")
            }
        }
    };
    recheck(authorization, tooling, true, deadline).await?;
    if passed {
        let tested = git::index_digest(tooling, &attempt, deadline).await?;
        Ok((
            diff,
            Some(tested),
            log.to_owned(),
            Outcome::Verified,
            Some(0),
        ))
    } else {
        Ok((diff, None, log.to_owned(), Outcome::Failed, Some(1)))
    }
}

fn evidence_digest(evidence: &Evidence) -> Result<String, Error> {
    let mut record = evidence.clone();
    record.digest.clear();
    let bytes = serde_json::to_vec(&record).map_err(|_| Error::Evidence)?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

fn verified_evidence(
    scratch: &Scratch,
    authorization: &Authorization,
    attempt: Uuid,
    digest: &str,
) -> Result<Evidence, Error> {
    let evidence = scratch.read_evidence(attempt)?;
    if evidence.digest != digest
        || evidence.outcome != Outcome::Verified
        || evidence.exit != Some(0)
        || evidence.index_digest.is_none()
        || match &evidence.mac_check {
            Some(check) => {
                check.exit != 0
                    || authorization.review.action_command.as_deref()
                        != Some(check.command.as_str())
            }
            None => authorization.review.action_command.is_some(),
        }
        || evidence.attempt != authorization.review.attempt
        || evidence.workspace != authorization.review.workspace
        || evidence.actor != authorization.review.actor
        || evidence.task != authorization.review.task
        || evidence.profile != authorization.review.profile
        || evidence.verification != authorization.review.verification
        || evidence.revision != authorization.review.revision
        || evidence.destination != authorization.review.destination
        || evidence.instruction_digest != authorization.review.instruction_digest
    {
        return Err(Error::Evidence);
    }
    Ok(evidence)
}

pub async fn approve(
    scratch: &Scratch,
    authorization: &Authorization,
    tooling: &Tooling,
    attempt: Uuid,
    digest: &str,
    reviewer: Uuid,
) -> Result<Approval, Error> {
    if reviewer.is_nil() {
        return Err(Error::Approval);
    }
    let _claim = scratch.claim(attempt)?;
    let evidence = verified_evidence(scratch, authorization, attempt, digest)?;
    let cancel = Cancellation::default();
    recheck(authorization, tooling, true, &Deadline::new(&cancel)).await?;
    let approval = Approval {
        attempt,
        reviewer,
        destination: evidence.destination,
        evidence_digest: evidence.digest,
        revision: evidence.revision,
    };
    scratch.publish_approval(&approval)?;
    Ok(approval)
}

pub async fn apply_approved(
    scratch: &Scratch,
    authorization: &Authorization,
    tooling: &Tooling,
    approval: &Approval,
    cancel: &Cancellation,
) -> Result<ApplyState, Error> {
    let claim = scratch.claim(approval.attempt)?;
    verify_approval(scratch, approval)?;
    let evidence = verified_evidence(
        scratch,
        authorization,
        approval.attempt,
        &approval.evidence_digest,
    )?;
    let deadline = Deadline::new(cancel);
    let started = scratch.apply_started(approval.attempt)?;
    let _repository = authorization
        .checkout
        .lock_repository(tooling, !started, &deadline)
        .await
        .map_err(|error| {
            if started && error != Error::Busy {
                Error::Uncertain
            } else {
                error
            }
        })?;
    if started {
        if observed_apply(authorization, tooling, &evidence, &deadline).await?
            == ApplyState::Applied
        {
            scratch.publish_applied(approval)?;
            return Ok(ApplyState::Applied);
        }
        return Err(Error::Uncertain);
    }
    recheck(authorization, tooling, true, &deadline).await?;
    let staging = claim.create_checkout()?;
    let file = staging.path().join("reviewed.patch");
    scratch::write_private(&file, evidence.diff.as_bytes())?;
    git::validate_patch(
        tooling,
        &authorization.checkout.root,
        &file,
        &authorization.review.allowed_paths,
        &deadline,
    )
    .await?;
    recheck(authorization, tooling, true, &deadline).await?;
    scratch.publish_intent(approval)?;
    // Publishing and syncing the intent can take time. Recheck under the
    // repository lock before any destination write, leaving the intent for
    // reconciliation if the approved checkout has changed in the meantime.
    recheck(authorization, tooling, true, &deadline)
        .await
        .map_err(|_| Error::Uncertain)?;
    if git::apply(tooling, &authorization.checkout.root, &file, &deadline)
        .await
        .is_err()
    {
        return Err(Error::Uncertain);
    }
    if observed_apply(authorization, tooling, &evidence, &deadline).await? != ApplyState::Applied {
        return Err(Error::Uncertain);
    }
    staging.remove()?;
    scratch.publish_applied(approval)?;
    Ok(ApplyState::Applied)
}

fn verify_approval(scratch: &Scratch, approval: &Approval) -> Result<(), Error> {
    if &scratch.read_approval(approval.attempt)? != approval {
        return Err(Error::Approval);
    }
    Ok(())
}

async fn observed_apply(
    authorization: &Authorization,
    tooling: &Tooling,
    evidence: &Evidence,
    deadline: &Deadline<'_>,
) -> Result<ApplyState, Error> {
    if recheck(authorization, tooling, false, deadline)
        .await
        .is_err()
    {
        return Ok(ApplyState::Uncertain);
    }
    let root = &authorization.checkout.root;
    if git::index_digest(tooling, root, deadline)
        .await
        .is_ok_and(|digest| evidence.index_digest.as_ref() == Some(&digest))
        && git::only_staged(tooling, root, deadline)
            .await
            .unwrap_or(false)
    {
        return Ok(ApplyState::Applied);
    }
    if recheck(authorization, tooling, true, deadline)
        .await
        .is_ok()
    {
        return Ok(ApplyState::Unapplied);
    }
    Ok(ApplyState::Uncertain)
}

pub async fn reconcile_apply(
    scratch: &Scratch,
    authorization: &Authorization,
    tooling: &Tooling,
    approval: &Approval,
) -> Result<ApplyState, Error> {
    let _claim = scratch.claim(approval.attempt)?;
    verify_approval(scratch, approval)?;
    let evidence = verified_evidence(
        scratch,
        authorization,
        approval.attempt,
        &approval.evidence_digest,
    )?;
    let cancel = Cancellation::default();
    let deadline = Deadline::new(&cancel);
    let _repository = match authorization
        .checkout
        .lock_repository(tooling, false, &deadline)
        .await
    {
        Ok(repository) => repository,
        Err(Error::Busy) => return Err(Error::Busy),
        Err(_) => return Ok(ApplyState::Uncertain),
    };
    let state = observed_apply(authorization, tooling, &evidence, &deadline).await?;
    if state == ApplyState::Applied {
        scratch.publish_applied(approval)?;
    }
    Ok(state)
}
