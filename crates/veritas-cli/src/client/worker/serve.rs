//! Run approved coding work from Chat on this member's own computer.
//!
//! The server supplies reviewed text, file names and a commit. It never
//! supplies a repository location or a command. Every step uses the same
//! review, private copy and Mac action as `vk worker coding`.
use super::*;
use crate::coding::installed_action;
use std::{
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
use tokio::{
    runtime::{Builder, Runtime},
    signal::unix::{SignalKind, signal},
};
use veritas_storage::task::jobs::{
    CodingOffer, CodingOutcome, CodingPlan, CodingReport, Lease, MAX_CODING_MILLIS,
};
use veritas_worker::coding::{
    self, Assignment, Cancellation, Error, Evidence, PATCH_LIMIT_BYTES, Profile, Scratch, Tooling,
    Verification,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Connection {
    workspace: Uuid,
    worker: Uuid,
    actor: Uuid,
    token: String,
}

const CLAIM_EVERY: Duration = Duration::from_secs(3);
const OFFER_EVERY: Duration = Duration::from_secs(15);
const CHECK_EVERY: Duration = Duration::from_secs(2);
/// Stop work when the server can't confirm that it is still wanted. The server
/// gives up on a silent worker after a minute.
const UNREACHABLE: Duration = Duration::from_secs(45);
const REPORT_TRIES: u32 = 8;
const AGENT: &str = "Codex SDK";

struct Worker<'a> {
    client: &'a Client,
    connection: Connection,
    repository: PathBuf,
    name: String,
    scratch_path: &'a str,
    scratch: Scratch,
    runtime: Runtime,
    stopping: Arc<AtomicBool>,
}

fn call(client: &Client, connection: &Connection, command: Value) -> Result<Value> {
    let body = json!({"workspace":connection.workspace,"version":VERSION,"command":command});
    let mut reply = client
        .request("native/worker", Some(&body), None, Some(&connection.token))?
        .data;
    if reply["version"] != VERSION || reply.get("data").is_none() {
        return Err(UNCONFIRMED.into());
    }
    Ok(reply["data"].take())
}

pub(in crate::client) fn serve(client: &Client, repository: &str, scratch: &str) -> Result<Value> {
    let connection: Connection = serde_json::from_str(&stdin(1024)?).map_err(|_| BAD)?;
    if connection.workspace.is_nil()
        || connection.worker.is_nil()
        || connection.actor.is_nil()
        || !transport::secret(&connection.token)
    {
        return Err(BAD.into());
    }
    let repository = Path::new(repository)
        .canonicalize()
        .map_err(|_| "Choose a Git repository folder.")?;
    let name = repository
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("Choose a Git repository folder.")?
        .to_owned();
    let private = |error: Error| Failure::from(error.to_string().as_str());
    let scratch_path = scratch;
    let scratch = Scratch::open(Path::new(scratch)).map_err(private)?;
    installed_action().map_err(|error| Failure::from(error.as_str()))?;
    let runtime = Builder::new_multi_thread()
        .worker_threads(1)
        .enable_all()
        .build()
        .map_err(|_| "Cannot start the coding worker.")?;
    let stopping = Arc::new(AtomicBool::new(false));
    {
        let _guard = runtime.enter();
        for kind in [SignalKind::interrupt(), SignalKind::terminate()] {
            let mut stop = signal(kind).map_err(|_| "Cannot watch for a stop request.")?;
            let stopping = stopping.clone();
            runtime.spawn(async move {
                stop.recv().await;
                stopping.store(true, Ordering::Release);
            });
        }
    }
    Worker {
        client,
        connection,
        repository,
        name,
        scratch_path,
        scratch,
        runtime,
        stopping,
    }
    .run()
}

impl Worker<'_> {
    fn call(&self, command: Value) -> Result<Value> {
        call(self.client, &self.connection, command)
    }

    fn stopping(&self) -> bool {
        self.stopping.load(Ordering::Acquire)
    }

    fn pause(&self, length: Duration) {
        let until = Instant::now() + length;
        while !self.stopping() && Instant::now() < until {
            thread::sleep(Duration::from_millis(100));
        }
    }

    fn assignment(
        &self,
        attempt: Uuid,
        revision: Option<String>,
        plan: Option<(&CodingPlan, u64)>,
    ) -> Assignment {
        Assignment {
            repository: self.repository.clone(),
            workspace: self.connection.workspace,
            actor: self.connection.actor,
            task: plan.map_or(0, |(_, task)| task),
            attempt,
            expected_revision: revision,
            profile: Profile::CodexSdk,
            verification: Verification::DiffCheck,
            title: plan.map_or("Check setup".into(), |(plan, _)| plan.title.clone()),
            description: plan.map_or(String::new(), |(plan, _)| plan.description.clone()),
            allowed_paths: plan.map_or_else(
                || vec![PathBuf::from("setup-check")],
                |(plan, _)| plan.files.iter().map(PathBuf::from).collect(),
            ),
        }
    }

    fn offer(&self) -> std::result::Result<CodingOffer, String> {
        let action = installed_action()?;
        if !action.is_current() {
            return Err("Install the current VERITAS Mac action on this computer.".into());
        }
        let review = self
            .runtime
            .block_on(coding::preflight(
                &self.assignment(Uuid::new_v4(), None, None),
                &Tooling::system(),
            ))
            .map_err(|error| error.to_string())?;
        Ok(CodingOffer {
            repository: self.name.clone(),
            revision: review.revision,
            agent: AGENT.into(),
            command: review.action_command.unwrap_or(review.command),
            max_millis: MAX_CODING_MILLIS,
            max_patch_bytes: PATCH_LIMIT_BYTES as u32,
            action: action.digest().into(),
        })
    }

    fn run(&self) -> Result<Value> {
        let mut said = String::new();
        let mut say = |text: String| {
            if said != text {
                eprintln!("{text}");
                said = text;
            }
        };
        let mut next_offer = Instant::now();
        while !self.stopping() {
            if Instant::now() >= next_offer {
                let offer = self.offer();
                let text = match &offer {
                    Ok(offer) => format!(
                        "Ready for work in {} at {}.",
                        offer.repository,
                        &offer.revision[..12]
                    ),
                    Err(reason) => format!("Not ready. {reason}"),
                };
                match self.call(
                    json!({"action":"offer-coding","worker":self.connection.worker,
                    "offer":offer.ok()}),
                ) {
                    Ok(allowed) if allowed == true => say(text),
                    Ok(_) => say("Waiting for the workspace owner to allow coding work.".into()),
                    // The member disconnected this computer or lost access.
                    Err(error) if matches!(error.status, 401 | 403) => return Err(error),
                    Err(_) => say("Workspace unavailable. Trying again.".into()),
                }
                next_offer = Instant::now() + OFFER_EVERY;
            }
            match self.call(json!({"action":"claim","worker":self.connection.worker})) {
                Ok(claim) if !claim.is_null() => {
                    let packet = serde_json::from_value(claim).map_err(|_| UNCONFIRMED)?;
                    eprintln!("{}", self.work(packet));
                    next_offer = Instant::now();
                    continue;
                }
                Err(error) if matches!(error.status, 401 | 403) => return Err(error),
                _ => {}
            }
            self.pause(CLAIM_EVERY);
        }
        Ok(json!({"status":"stopped"}))
    }

    fn work(&self, packet: Packet) -> String {
        let Packet { lease, request } = packet;
        let task = request.task.and_then(|task| u64::try_from(task).ok());
        let (Some(plan), Some(task)) = (&request.coding, task) else {
            return UNCONFIRMED.into();
        };
        if lease.version != VERSION
            || lease.workspace != self.connection.workspace
            || lease.worker != self.connection.worker
            || lease.attempt.is_nil()
        {
            return UNCONFIRMED.into();
        }
        eprintln!("VK-{task}: {} started.", lease.attempt);
        let (report, evidence) = match self.attempt(&lease, plan, task) {
            Ok(Some(evidence)) => (self.report(&evidence), Some(evidence)),
            // The server withdrew the work before it started.
            Ok(None) => return format!("VK-{task}: the work is no longer wanted."),
            Err(error) => (stopped(error), None),
        };
        let receipt = match self.finish(&lease, &report) {
            Ok(receipt) => receipt,
            Err(error) => return format!("VK-{task}: result not delivered. {}", error.message),
        };
        let mut text = format!(
            "VK-{task}: {}",
            receipt["result"].as_str().unwrap_or("Finished.")
        );
        if let Some(evidence) = evidence.filter(|e| e.outcome == coding::Outcome::Verified) {
            let (scratch, attempt) = (quoted(self.scratch_path), evidence.attempt);
            text.push_str(&format!(
                "\nAfter review, apply it to the original repository:\n  \
                 vk worker coding approve {scratch} {attempt} {digest} {reviewer}\n  \
                 vk worker coding apply {scratch} {attempt} {digest}",
                digest = evidence.digest,
                reviewer = self.connection.actor,
            ));
        }
        text
    }

    /// Returns nothing when the server refused the start.
    fn attempt(
        &self,
        lease: &Lease,
        plan: &CodingPlan,
        task: u64,
    ) -> std::result::Result<Option<Evidence>, Error> {
        let action = installed_action().map_err(|_| Error::MacAction)?;
        if action.digest() != plan.offer.action || plan.offer.repository != self.name {
            return Err(Error::Changed);
        }
        let tooling = Tooling::system();
        let assignment = self.assignment(
            lease.attempt,
            Some(plan.offer.revision.clone()),
            Some((plan, task)),
        );
        let authorization = self.runtime.block_on(async {
            let review = coding::preflight(&assignment, &tooling).await?;
            if review.action_command.as_deref() != Some(plan.offer.command.as_str()) {
                return Err(Error::Changed);
            }
            coding::authorize(&assignment, &review, &tooling).await
        })?;
        self.scratch.save_authorization(&authorization)?;
        // The server checks the member, worker, owner setting and task again.
        // Nothing has reached the agent yet, so an unclear reply means no start.
        if !self
            .call(json!({"action":"begin","lease":lease}))
            .is_ok_and(|reply| reply.is_null())
        {
            return Ok(None);
        }
        let cancel = Cancellation::default();
        let done = AtomicBool::new(false);
        let evidence = thread::scope(|scope| {
            scope.spawn(|| self.watch(lease, &cancel, &done));
            let evidence = self.runtime.block_on(coding::launch_mac(
                &self.scratch,
                &authorization,
                &tooling,
                &assignment,
                action,
                &cancel,
            ));
            done.store(true, Ordering::Release);
            evidence
        })?;
        Ok(Some(evidence))
    }

    /// Keep the lease alive, and cancel when it is withdrawn.
    fn watch(&self, lease: &Lease, cancel: &Cancellation, done: &AtomicBool) {
        let mut confirmed = Instant::now();
        let mut next = Instant::now();
        while !done.load(Ordering::Acquire) {
            if self.stopping() {
                return cancel.cancel();
            }
            if Instant::now() >= next {
                match self.call(json!({"action":"active","lease":lease})) {
                    Ok(active) if active == true => confirmed = Instant::now(),
                    Ok(_) => return cancel.cancel(),
                    Err(_) if confirmed.elapsed() > UNREACHABLE => return cancel.cancel(),
                    Err(_) => {}
                }
                next = Instant::now() + CHECK_EVERY;
            }
            thread::sleep(Duration::from_millis(100));
        }
    }

    fn report(&self, evidence: &Evidence) -> CodingReport {
        let Some(check) = evidence
            .mac_check
            .as_ref()
            .filter(|_| !evidence.diff.is_empty())
        else {
            return ended(match evidence.outcome {
                coding::Outcome::Cancelled => CodingOutcome::Stopped,
                coding::Outcome::TimedOut => CodingOutcome::TimedOut,
                _ if evidence.log == Error::OutsideScope.to_string() => CodingOutcome::OutsideFiles,
                _ if evidence.log == Error::NoChanges.to_string() => CodingOutcome::NoChanges,
                _ if evidence.log == Error::Changed.to_string() => CodingOutcome::RepositoryChanged,
                _ => CodingOutcome::AgentFailed,
            });
        };
        CodingReport {
            outcome: CodingOutcome::Patch,
            diff: evidence.diff.clone(),
            log: self.shareable(&format!("{}\n{}", check.log, evidence.log)),
            exit: Some(if check.exit == 0 {
                evidence.exit.unwrap_or(1)
            } else {
                check.exit
            }),
        }
    }

    /// Test output can name folders on this computer. Teammates don't need them.
    fn shareable(&self, log: &str) -> String {
        let mut text = log.to_owned();
        let scratch = Path::new(self.scratch_path).canonicalize().ok();
        let home = std::env::var_os("HOME").map(PathBuf::from);
        for (folder, name) in [
            (scratch, "[worker folder]"),
            (Some(self.repository.clone()), "[repository]"),
            (home, "~"),
        ] {
            if let Some(folder) = folder.as_deref().and_then(Path::to_str)
                && folder.len() > 1
            {
                text = text.replace(folder, name);
            }
        }
        text
    }

    /// The server saves a result once, so an unclear reply can be sent again.
    fn finish(&self, lease: &Lease, report: &CodingReport) -> Result<Value> {
        let command = json!({"action":"finish-coding","lease":lease,"report":report});
        let mut tries = 1;
        loop {
            match self.call(command.clone()) {
                Err(error)
                    if tries < REPORT_TRIES && (error.status == 0 || error.status >= 500) =>
                {
                    tries += 1;
                    thread::sleep(CHECK_EVERY);
                }
                outcome => return outcome,
            }
        }
    }
}

fn ended(outcome: CodingOutcome) -> CodingReport {
    CodingReport {
        outcome,
        diff: String::new(),
        log: String::new(),
        exit: None,
    }
}

fn stopped(error: Error) -> CodingReport {
    ended(match error {
        Error::Changed | Error::Uncommitted | Error::Repository => CodingOutcome::RepositoryChanged,
        Error::OutsideScope => CodingOutcome::OutsideFiles,
        Error::Cancelled => CodingOutcome::Stopped,
        Error::TimedOut => CodingOutcome::TimedOut,
        _ => CodingOutcome::AgentFailed,
    })
}

fn quoted(path: &str) -> String {
    format!("'{}'", path.replace('\'', r"'\''"))
}
