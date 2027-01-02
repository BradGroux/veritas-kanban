//! One reviewed executable per process. The browser supplies task context
//! only. Configuration, executable pin and isolation policy are host-owned.
pub(in crate::task::providers) mod export;
mod worktree;

use super::{native_scratch::Runtime, *};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    os::unix::fs::{OpenOptionsExt, PermissionsExt},
    os::unix::{io::OwnedFd, net::UnixStream},
    path::{Path, PathBuf},
    process::Stdio,
    sync::RwLock,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::Mutex as AsyncMutex,
    time::{Instant, timeout, timeout_at},
};
use worktree::{Binding, Worktree};

const SANDBOX: &str = "/usr/bin/sandbox-exec";
// Pi 1.12.0 for Apple silicon is 104 MB. Leave room for later releases.
const MAX_BINARY: u64 = 256 * 1024 * 1024;
const MANIFEST: &str = "package.json";
const MAX_MANIFEST: u64 = 64 * 1024;
const MAX_LINE: u64 = 131_072;
// The published Pi build can take several seconds to start on a busy Mac.
const SETUP_TIMEOUT: Duration = Duration::from_secs(15);
const TURN_TIMEOUT: Duration = Duration::from_secs(25);
const CLOSE_GRACE: Duration = Duration::from_millis(220);
const ABORT_WRITE: Duration = Duration::from_millis(80);
const FLAGS: &[&str] = &[
    "--mode",
    "rpc",
    "--no-session",
    "--offline",
    "--no-tools",
    "--no-extensions",
    "--no-skills",
    "--no-themes",
    "--no-prompt-templates",
    "--no-context-files",
    "--no-mcp",
];

#[derive(Clone, Debug, Eq, PartialEq)]
pub(in crate::task::providers) struct Qualification {
    pub generation: Uuid,
    version: String,
    pub model: pi::Model,
    worktree: Option<Binding>,
}

impl Qualification {
    pub(in crate::task::providers) fn uses_worktree(&self) -> bool {
        self.worktree.is_some()
    }
}

pub(in crate::task::providers) struct Native {
    executable: PathBuf,
    pin: String,
    model: String,
    loopback_port: Option<u16>,
    worktree: Option<Worktree>,
    runtime: Arc<Runtime>,
    // Keep the current immutable selection while a harmless probe is running.
    // An unsuccessful probe clears it when the attempt ends.
    ready: RwLock<Option<Qualification>>,
    probing: AsyncMutex<Option<watch::Receiver<Option<Value>>>>,
    exports: export::Exports,
}

#[derive(Clone, Copy, Debug)]
enum Failure {
    Missing,
    Invalid,
    Changed,
    Timeout,
    Unavailable,
    Interrupted,
    Protocol,
    Unsupported,
    MissingModel,
}

impl From<pi::CapabilityError> for Failure {
    fn from(error: pi::CapabilityError) -> Self {
        match error {
            pi::CapabilityError::MissingModel => Self::MissingModel,
            pi::CapabilityError::Changed => Self::Changed,
            _ => Self::Protocol,
        }
    }
}

impl Native {
    pub(in crate::task::providers) fn from_environment(data: &Path) -> Option<Arc<Self>> {
        if !cfg!(target_os = "macos") || rustix::process::geteuid().is_root() {
            return None;
        }
        let executable = PathBuf::from(std::env::var_os("VERITAS_NATIVE_PI_EXECUTABLE")?);
        let pin = std::env::var("VERITAS_NATIVE_PI_SHA256").ok()?;
        let model = std::env::var("VERITAS_NATIVE_PI_MODEL").ok()?;
        let loopback_port = match std::env::var("VERITAS_NATIVE_PI_MODEL_PORT") {
            Ok(value) => Some(value.parse::<std::num::NonZeroU16>().ok()?.get()),
            Err(std::env::VarError::NotPresent) => None,
            Err(_) => return None,
        };
        let worktree = match (
            std::env::var_os("VERITAS_NATIVE_PI_WORKTREE"),
            std::env::var("VERITAS_NATIVE_PI_REVISION"),
        ) {
            (None, Err(std::env::VarError::NotPresent)) => None,
            (Some(path), Ok(revision)) => Some(Worktree::new(path.into(), revision, data)?),
            _ => return None,
        };
        if !executable.is_absolute()
            || pin.len() != 64
            || !pin
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
            || !(1..=160).contains(&model.len())
            || !model.as_bytes()[0].is_ascii_alphanumeric()
            || !model
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"._:/-".contains(&byte))
        {
            return None;
        }
        Some(Arc::new(Self {
            executable,
            pin,
            model,
            loopback_port,
            worktree,
            runtime: Arc::new(Runtime::open(data).ok()?),
            ready: RwLock::new(None),
            probing: AsyncMutex::new(None),
            exports: export::Exports::default(),
        }))
    }

    pub(in crate::task::providers) fn current(&self) -> Option<Qualification> {
        self.ready.read().ok()?.clone()
    }

    async fn check_worktree(&self) -> Result<Option<Binding>, Failure> {
        match &self.worktree {
            Some(worktree) => worktree.check().await.map(Some),
            None => Ok(None),
        }
    }

    async fn require_worktree(&self, qualified: &Qualification) -> Result<(), Failure> {
        if self.check_worktree().await? != qualified.worktree {
            return Err(Failure::Changed);
        }
        Ok(())
    }

    fn invalidate(&self, qualified: &Qualification) {
        if let Ok(mut ready) = self.ready.write()
            && ready.as_ref() == Some(qualified)
        {
            *ready = None;
        }
    }

    async fn scratch(&self) -> Result<Scratch, Failure> {
        let executable = self.executable.clone();
        let pin = self.pin.clone();
        let model = self.model.clone();
        let port = self.loopback_port;
        let runtime = self.runtime.clone();
        timeout(
            SETUP_TIMEOUT,
            tokio::task::spawn_blocking(move || {
                Scratch::new(&executable, &pin, &model, port, runtime.path())
            }),
        )
        .await
        .map_err(|_| Failure::Timeout)?
        .map_err(|_| Failure::Unavailable)?
    }

    pub(in crate::task::providers) async fn probe(self: &Arc<Self>) -> Value {
        let mut receiver = {
            let mut active = self.probing.lock().await;
            if let Some(receiver) = active.as_ref().filter(|probe| probe.has_changed().is_ok()) {
                receiver.clone()
            } else {
                let (sender, receiver) = watch::channel(None);
                *active = Some(receiver.clone());
                let adapter = Arc::clone(self);
                tokio::spawn(async move {
                    // The measurement belongs to the installation and outlives a
                    // disconnected browser. Each route caller rechecks its session.
                    let result = adapter.probe_once().await;
                    let mut active = adapter.probing.lock().await;
                    sender.send_replace(Some(result));
                    *active = None;
                });
                receiver
            }
        };
        match receiver.wait_for(Option::is_some).await {
            Ok(result) => result
                .clone()
                .unwrap_or_else(|| failure_report(None, Failure::Unavailable)),
            Err(_) => failure_report(None, Failure::Unavailable),
        }
    }

    async fn probe_once(&self) -> Value {
        let measured = self.measure().await;
        let Ok(mut ready) = self.ready.write() else {
            return failure_report(None, Failure::Unavailable);
        };
        match measured {
            Ok((version, model, worktree)) => {
                if !matches!(version.as_str(), "1.10.0" | "1.12.0") {
                    *ready = None;
                    return report(
                        false,
                        Some(&version),
                        "compatible",
                        "available",
                        "probe-only",
                        Some(&model),
                    );
                }
                let generation = ready
                    .as_ref()
                    .filter(|checked| {
                        checked.version == version
                            && checked.model == model
                            && checked.worktree == worktree
                    })
                    .map_or_else(Uuid::new_v4, |checked| checked.generation);
                *ready = Some(Qualification {
                    generation,
                    version: version.clone(),
                    model: model.clone(),
                    worktree,
                });
                report(
                    true,
                    Some(&version),
                    "compatible",
                    "available",
                    "read-only",
                    Some(&model),
                )
            }
            Err((version, failure)) => {
                *ready = None;
                failure_report(version.as_deref(), failure)
            }
        }
    }

    async fn measure(
        &self,
    ) -> Result<(String, pi::Model, Option<Binding>), (Option<String>, Failure)> {
        let worktree = self
            .check_worktree()
            .await
            .map_err(|failure| (None, failure))?;
        let scratch = self.scratch().await.map_err(|failure| (None, failure))?;
        let version = scratch.version().await.map_err(|failure| (None, failure))?;
        if !matches!(version.as_str(), "1.8.0" | "1.10.0" | "1.12.0") {
            return Err((Some(version), Failure::Unsupported));
        }
        let mut peer = scratch
            .rpc(&self.model, None, None)
            .map_err(|failure| (Some(version.clone()), failure))?;
        let deadline = Instant::now() + SETUP_TIMEOUT;
        let model = match peer.readiness(&version, deadline).await {
            Ok(model) => model,
            Err(failure) => {
                peer.stop(None).await;
                return Err((Some(version), failure));
            }
        };
        if model.id != self.model || model.provider != "local" {
            peer.stop(None).await;
            return Err((Some(version), Failure::Changed));
        }
        if !peer.stop(None).await {
            return Err((Some(version), Failure::Interrupted));
        }
        Ok((version, model, worktree))
    }

    pub(in crate::task::providers) async fn turn(
        &self,
        qualified: Qualification,
        authorized: Authorized,
        mut cancel: watch::Receiver<bool>,
        mut journal: Journal,
    ) -> (storage::Outcome, Option<String>) {
        use storage::Outcome;
        let deadline = Instant::now() + TURN_TIMEOUT;
        let setup = tokio::select! {
            biased;
            _ = cancel.wait_for(|set| *set) => return (Outcome::Cancelled, None),
            result = timeout_at(deadline, self.prepare(&qualified)) => {
                result.unwrap_or(Err(Failure::Timeout))
            },
        };
        let (_scratch, mut peer, selected) = match setup {
            Ok(setup) => setup,
            Err(failure) => {
                if matches!(
                    failure,
                    Failure::Changed
                        | Failure::Missing
                        | Failure::Invalid
                        | Failure::MissingModel
                        | Failure::Unsupported
                ) {
                    self.invalidate(&qualified);
                }
                return (failure.outcome(), None);
            }
        };
        let Ok((mut turn, prompt)) =
            pi::Turn::start(authorized, &qualified.version, &qualified.model, &selected)
        else {
            peer.stop(None).await;
            return (Outcome::Unavailable, None);
        };
        let dispatched = tokio::select! {
            biased;
            _ = cancel.wait_for(|set| *set) => Err(Outcome::Cancelled),
            result = peer.send(prompt, deadline) => result.map_err(Failure::outcome),
        };
        let mut ended = if let Err(outcome) = dispatched {
            Some(outcome)
        } else {
            stream(&mut peer, &mut turn, &mut cancel, &mut journal, deadline).await
        };
        let abort = match ended {
            Some(Outcome::Cancelled | Outcome::Timeout) => {
                turn.stop_and_abort(ended == Some(Outcome::Timeout))
            }
            _ => None,
        };
        let mut trailing_frame = false;
        let mut clean = if ended.is_none() && turn.status() == Some(pi::Status::Review) {
            match peer.finish_review().await {
                Ok(()) => true,
                Err(failure) => {
                    trailing_frame = matches!(failure, Failure::Protocol);
                    ended = Some(failure.outcome());
                    false
                }
            }
        } else {
            peer.stop(abort).await
        };
        if clean && ended.is_none() && qualified.worktree.is_some() {
            let final_check = tokio::select! {
                biased;
                _ = cancel.wait_for(|set| *set) => Err(Failure::Interrupted),
                result = timeout_at(deadline, self.require_worktree(&qualified)) => {
                    result.unwrap_or(Err(Failure::Timeout))
                },
            };
            if let Err(failure) = final_check {
                if matches!(failure, Failure::Changed) {
                    self.invalidate(&qualified);
                }
                clean = false;
                ended = Some(if *cancel.borrow() {
                    Outcome::Cancelled
                } else {
                    failure.outcome()
                });
            }
        }
        let mut result = turn.finish(clean);
        if trailing_frame {
            result.progress.status = Some(pi::Status::Invalid);
        }
        let outcome = ended.unwrap_or_else(|| status_outcome(result.progress.status));
        if !journal.finish(&result.progress).await {
            return (ended.unwrap_or(Outcome::Failed), None);
        }
        // The only retained content is a complete reply for review.
        let reply = result.reply.filter(|_| outcome == Outcome::Completed);
        (outcome, reply)
    }

    async fn prepare(
        &self,
        qualified: &Qualification,
    ) -> Result<(Scratch, Peer, pi::Model), Failure> {
        let scratch = self.scratch().await?;
        let version = scratch.version().await?;
        if version != qualified.version {
            return Err(Failure::Changed);
        }
        self.require_worktree(qualified).await?;
        let mut peer = scratch.rpc(&self.model, self.loopback_port, qualified.worktree.as_ref())?;
        let outcome = peer
            .readiness(&version, Instant::now() + SETUP_TIMEOUT)
            .await;
        match outcome {
            Ok(model) if model == qualified.model && self.current().as_ref() == Some(qualified) => {
                if let Err(failure) = self.require_worktree(qualified).await {
                    peer.stop(None).await;
                    return Err(failure);
                }
                Ok((scratch, peer, model))
            }
            result => {
                peer.stop(None).await;
                Err(result.err().unwrap_or(Failure::Changed))
            }
        }
    }
}

fn report(
    enabled: bool,
    version: Option<&str>,
    protocol: &str,
    model: &str,
    policy: &str,
    selection: Option<&pi::Model>,
) -> Value {
    let mut view = json!({"enabled":enabled,"executable":"found","version":version,"protocol":protocol,
        "model":model,"policy":policy,"synthetic":false});
    if let Some(selection) = selection {
        view["selection"] = json!([selection.provider, selection.id]);
        view["qualification"] = json!("rpc-only");
    }
    view
}

fn failure_report(version: Option<&str>, failure: Failure) -> Value {
    let (protocol, model, policy) = match failure {
        Failure::Changed => ("unchecked", "unchecked", "changed"),
        Failure::Unsupported => ("unsupported", "unchecked", "disabled"),
        Failure::MissingModel => ("compatible", "missing", "probe-only"),
        Failure::Timeout => ("timeout", "unchecked", "disabled"),
        Failure::Missing | Failure::Invalid => ("unchecked", "unchecked", "disabled"),
        _ => ("incompatible", "unchecked", "disabled"),
    };
    let mut view = report(false, version, protocol, model, policy, None);
    match failure {
        Failure::Missing => view["executable"] = json!("missing"),
        Failure::Invalid => view["executable"] = json!("invalid"),
        _ => {}
    }
    view
}

impl Failure {
    fn outcome(self) -> storage::Outcome {
        match self {
            Self::Timeout => storage::Outcome::Timeout,
            Self::Interrupted => storage::Outcome::Interrupted,
            Self::Protocol => storage::Outcome::Failed,
            _ => storage::Outcome::Unavailable,
        }
    }
}

fn status_outcome(status: Option<pi::Status>) -> storage::Outcome {
    match status {
        Some(pi::Status::Review) => storage::Outcome::Completed,
        Some(pi::Status::Cancelled) => storage::Outcome::Cancelled,
        Some(pi::Status::Timeout) => storage::Outcome::Timeout,
        Some(pi::Status::Interrupted) | None => storage::Outcome::Interrupted,
        Some(pi::Status::Rejected | pi::Status::Handled) => storage::Outcome::Unavailable,
        _ => storage::Outcome::Failed,
    }
}

async fn stream(
    peer: &mut Peer,
    turn: &mut pi::Turn,
    cancel: &mut watch::Receiver<bool>,
    journal: &mut Journal,
    deadline: Instant,
) -> Option<storage::Outcome> {
    while turn.status().is_none() {
        let event = tokio::select! {
            biased;
            _ = cancel.wait_for(|set| *set) => return Some(storage::Outcome::Cancelled),
            result = peer.line(deadline, MAX_LINE) => result,
        };
        let line = match event {
            Ok(bytes) => bytes,
            Err(failure) => {
                if matches!(failure, Failure::Protocol) {
                    turn.receive(b"");
                }
                return Some(failure.outcome());
            }
        };
        turn.receive(&line);
        if !journal.record_event(turn.progress()).await {
            return Some(storage::Outcome::Failed);
        }
    }
    None
}

struct Scratch {
    _directory: tempfile::TempDir,
    home: PathBuf,
    pin: String,
}

impl Scratch {
    fn new(
        executable: &Path,
        pin: &str,
        model: &str,
        port: Option<u16>,
        root: &Path,
    ) -> Result<Self, Failure> {
        if !Path::new(SANDBOX).is_file() {
            return Err(Failure::Missing);
        }
        use rustix::fs::{Mode, OFlags, open};
        use rustix::io::Errno;
        let mut file = open(
            executable,
            OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
            Mode::empty(),
        )
        .map(File::from)
        .map_err(|error| {
            if error == Errno::NOENT {
                Failure::Missing
            } else {
                Failure::Invalid
            }
        })?;
        let info = file.metadata().map_err(|_| Failure::Invalid)?;
        if !info.is_file()
            || info.permissions().mode() & 0o111 == 0
            || info.len() == 0
            || info.len() > MAX_BINARY
        {
            return Err(Failure::Invalid);
        }
        if !reviewable(&file) {
            return Err(Failure::Invalid);
        }
        let mut bytes = Vec::new();
        Read::by_ref(&mut file)
            .take(MAX_BINARY + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| Failure::Invalid)?;
        if bytes.len() as u64 > MAX_BINARY || bytes.len() as u64 != info.len() || !mach_o(&bytes) {
            return Err(Failure::Invalid);
        }
        if format!("{:x}", Sha256::digest(&bytes)) != pin {
            return Err(Failure::Changed);
        }
        let directory = tempfile::Builder::new()
            .prefix("vk-pi-")
            .tempdir_in(root)
            .map_err(|_| Failure::Unavailable)?;
        let path = directory
            .path()
            .canonicalize()
            .map_err(|_| Failure::Unavailable)?;
        let runtime = path.join("pi");
        let home = path.join("home");
        let profile = home.join("profile");
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o500)
            .open(&runtime)
            .and_then(|mut output| output.write_all(&bytes))
            .map_err(|_| Failure::Unavailable)?;
        if let Some(manifest) = manifest(executable)? {
            OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o400)
                .open(path.join(MANIFEST))
                .and_then(|mut output| output.write_all(manifest.to_string().as_bytes()))
                .map_err(|_| Failure::Unavailable)?;
        }
        fs::create_dir(&home).map_err(|_| Failure::Unavailable)?;
        fs::create_dir(&profile).map_err(|_| Failure::Unavailable)?;
        if let Some(port) = port {
            let models = json!({"providers":{"local":{
                "baseUrl":format!("http://127.0.0.1:{port}/v1"),
                "api":"openai-completions","apiKey":"local-only","models":[{"id":model}]
            }}});
            let output = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(profile.join("models.json"))
                .map_err(|_| Failure::Unavailable)?;
            serde_json::to_writer(output, &models).map_err(|_| Failure::Unavailable)?;
        }
        Ok(Self {
            _directory: directory,
            home,
            pin: pin.to_owned(),
        })
    }

    fn launch(
        &self,
        model: Option<&str>,
        port: Option<u16>,
        worktree: Option<&Binding>,
    ) -> Result<Peer, Failure> {
        // The host alone holds this socket. Closing it, even on SIGKILL,
        // tells the supervisor to reap its own child without any PID file.
        let (mut lease, control) = UnixStream::pair().map_err(|_| Failure::Unavailable)?;
        control
            .set_nonblocking(true)
            .map_err(|_| Failure::Unavailable)?;
        lease.write_all(b"P").map_err(|_| Failure::Unavailable)?;
        let mut command = Command::new(std::env::current_exe().map_err(|_| Failure::Unavailable)?);
        command
            .arg("__pi-peer")
            .current_dir(&self.home)
            .env_clear()
            .env("VK_PI_PIN", &self.pin)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::from(OwnedFd::from(control)));
        if let Some(model) = model {
            command.env("VK_PI_MODEL", model);
        }
        if let Some(port) = port {
            command.env("VK_PI_PORT", port.to_string());
        }
        if let Some(worktree) = worktree {
            command
                .env("VK_PI_WORKTREE", &worktree.root)
                .env("VK_PI_WORKTREE_ID", &worktree.identity);
        }
        let mut child = command.spawn().map_err(|_| Failure::Unavailable)?;
        let input = child.stdin.take().ok_or(Failure::Unavailable)?;
        let output = child.stdout.take().ok_or(Failure::Unavailable)?;
        Ok(Peer {
            child,
            lease: Some(lease),
            input: Some(input),
            output: BufReader::new(output),
        })
    }

    fn rpc(
        &self,
        model: &str,
        port: Option<u16>,
        worktree: Option<&Binding>,
    ) -> Result<Peer, Failure> {
        self.launch(Some(model), port, worktree)
    }

    async fn version(&self) -> Result<String, Failure> {
        let mut peer = self.launch(None, None, None)?;
        let version = peer.line(Instant::now() + SETUP_TIMEOUT, 32).await;
        let clean = peer.stop(None).await;
        let bytes = version?;
        if !clean {
            return Err(Failure::Interrupted);
        }
        let version = std::str::from_utf8(&bytes)
            .map_err(|_| Failure::Protocol)?
            .trim();
        if version.split('.').count() != 3
            || version
                .split('.')
                .any(|part| part.is_empty() || !part.bytes().all(|byte| byte.is_ascii_digit()))
        {
            return Err(Failure::Protocol);
        }
        Ok(version.to_owned())
    }
}

/// Internal entry point. Stdin and stdout go directly to the sandbox.
/// Descriptor 2 is a private control socket and is never passed to Pi.
pub fn supervise_pi_peer() -> bool {
    supervise().unwrap_or(false)
}

fn supervise() -> Result<bool, Failure> {
    use rustix::{
        fs::{FileType, Mode, OFlags, fcntl_getfl, fstat, open},
        io::{Errno, read},
    };
    let control = std::io::stderr();
    let info = fstat(&control).map_err(|_| Failure::Invalid)?;
    let mut marker = [0u8; 1];
    if !cfg!(target_os = "macos")
        || rustix::process::geteuid().is_root()
        || FileType::from_raw_mode(info.st_mode) != FileType::Socket
        || !fcntl_getfl(&control).is_ok_and(|flags| flags.contains(OFlags::NONBLOCK))
        || read(&control, &mut marker) != Ok(1)
        || marker != *b"P"
    {
        return Err(Failure::Invalid);
    }
    let home = std::env::current_dir().map_err(|_| Failure::Invalid)?;
    let directory = home.parent().ok_or(Failure::Invalid)?;
    if home.file_name().is_none_or(|s| s != "home")
        || !directory
            .file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s.starts_with("vk-pi-"))
    {
        return Err(Failure::Invalid);
    }
    let runtime = directory.join("pi");
    let pin = std::env::var("VK_PI_PIN").map_err(|_| Failure::Invalid)?;
    let mut file = open(
        &runtime,
        OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
        Mode::empty(),
    )
    .map(File::from)
    .map_err(|_| Failure::Unavailable)?;
    if !reviewable(&file)
        || !file
            .metadata()
            .is_ok_and(|meta| meta.is_file() && meta.len() <= MAX_BINARY)
    {
        return Err(Failure::Invalid);
    }
    let mut hash = Sha256::new();
    std::io::copy(&mut file, &mut hash).map_err(|_| Failure::Invalid)?;
    if format!("{:x}", hash.finalize()) != pin {
        return Err(Failure::Changed);
    }
    let model = std::env::var("VK_PI_MODEL").ok();
    let port = std::env::var("VK_PI_PORT")
        .ok()
        .map(|v| v.parse::<std::num::NonZeroU16>())
        .transpose()
        .map_err(|_| Failure::Invalid)?;
    let profile = home.join("profile");
    let worktree = match (
        std::env::var_os("VK_PI_WORKTREE"),
        std::env::var("VK_PI_WORKTREE_ID"),
    ) {
        (None, Err(std::env::VarError::NotPresent)) => None,
        (Some(path), Ok(identity)) if model.is_some() => {
            let binding = Binding::inspect(Path::new(&path))?;
            if binding.identity != identity
                || binding.root.starts_with(directory)
                || directory.starts_with(&binding.root)
            {
                return Err(Failure::Changed);
            }
            Some(binding.root)
        }
        _ => return Err(Failure::Invalid),
    };
    let mut command = std::process::Command::new(SANDBOX);
    let policy = sandbox_policy(&runtime, &home, port.map(|p| p.get()), worktree.as_deref())?;
    command
        .args(["-p", &policy])
        .arg(&runtime)
        .current_dir(worktree.as_deref().unwrap_or(&home))
        .env_clear()
        .env("HOME", &home)
        .env("TMPDIR", &home)
        .env("PATH", "/usr/bin:/bin")
        .env("PI_CODING_AGENT_DIR", &profile)
        .env("PI_OFFLINE", "1")
        .env("PI_SKIP_VERSION_CHECK", "1")
        .stderr(Stdio::null());
    if let Some(model) = model {
        command
            .args(FLAGS)
            .args(["--provider", "local", "--model", &model]);
    } else {
        command.arg("--version");
    }
    let connected = || read(&control, &mut [0u8; 1]) == Err(Errno::AGAIN);
    if !connected() {
        return Ok(false);
    }
    let mut child = command.spawn().map_err(|_| Failure::Unavailable)?;
    let limit = std::time::Instant::now() + TURN_TIMEOUT + SETUP_TIMEOUT * 2;
    while connected() && std::time::Instant::now() < limit {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status.success()),
            Ok(None) => std::thread::sleep(Duration::from_millis(10)),
            Err(_) => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    Ok(false)
}

fn sandbox_policy(
    runtime: &Path,
    home: &Path,
    port: Option<u16>,
    worktree: Option<&Path>,
) -> Result<String, Failure> {
    let executable = quoted(runtime)?;
    let manifest = quoted(&runtime.with_file_name(MANIFEST))?;
    let home = quoted(home)?;
    // An unqualified file-read denial also stops Darwin loader activity.
    // Restrict regular-file data and executable mappings while leaving
    // the directory metadata that the runtime needs.
    let mut readable = format!(
        r#"(literal {executable}) (literal {manifest}) (subpath {home}) (subpath "/System/Library") (subpath "/usr/lib") (subpath "/usr/share") (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random")"#
    );
    let git_pointer = if let Some(root) = worktree {
        readable.push_str(&format!(" (subpath {})", quoted(root)?));
        format!(
            "(deny file-read-data (literal {}))",
            quoted(&root.join(".git"))?
        )
    } else {
        String::new()
    };
    let base = format!(
        r#"(version 1)
(allow default)
(deny network* process-fork process-exec process-info* file-write* mach-lookup ipc-posix* signal)
(allow process-exec (literal {executable}))
(deny file-read-data (require-all (vnode-type REGULAR-FILE) (require-not (require-any {readable}))))
(deny file-map-executable)
(allow file-map-executable (literal {executable}) (subpath "/System/Library") (subpath "/usr/lib"))
(allow file-write* (subpath {home}))
{git_pointer}
"#
    );
    let policy = if let Some(port) = port {
        format!(r#"{base}(allow network-outbound (remote ip "localhost:{port}"))"#)
    } else {
        base
    };
    Ok(policy)
}

/// The published Pi build reads its version from a file beside the executable.
/// Copy the name and version only. Nothing else in that file reaches Pi.
fn manifest(executable: &Path) -> Result<Option<Value>, Failure> {
    use rustix::fs::{Mode, OFlags, open};
    let file = match open(
        executable.with_file_name(MANIFEST),
        OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
        Mode::empty(),
    ) {
        Ok(file) => File::from(file),
        Err(rustix::io::Errno::NOENT) => return Ok(None),
        Err(_) => return Err(Failure::Invalid),
    };
    if !file.metadata().is_ok_and(|info| info.is_file()) {
        return Err(Failure::Invalid);
    }
    let mut text = Vec::new();
    file.take(MAX_MANIFEST + 1)
        .read_to_end(&mut text)
        .map_err(|_| Failure::Invalid)?;
    if text.len() as u64 > MAX_MANIFEST {
        return Err(Failure::Invalid);
    }
    let source: Value = serde_json::from_slice(&text).map_err(|_| Failure::Invalid)?;
    let (Some(name), Some(version)) = (source["name"].as_str(), source["version"].as_str()) else {
        return Err(Failure::Invalid);
    };
    Ok(Some(json!({"name":name,"version":version})))
}

fn mach_o(bytes: &[u8]) -> bool {
    matches!(
        bytes.get(..4),
        Some([0xcf, 0xfa, 0xed, 0xfe] | [0xca, 0xfe, 0xba, 0xbe] | [0xca, 0xfe, 0xba, 0xbf])
    )
}

#[cfg(target_os = "macos")]
fn reviewable(file: &File) -> bool {
    rustix::fs::fgetxattr_query(file, c"com.apple.quarantine") == Err(rustix::io::Errno::NOATTR)
}

#[cfg(not(target_os = "macos"))]
fn reviewable(_file: &File) -> bool {
    false
}

fn quoted(path: &Path) -> Result<String, Failure> {
    serde_json::to_string(path.to_str().ok_or(Failure::Invalid)?).map_err(|_| Failure::Invalid)
}

struct Peer {
    lease: Option<UnixStream>,
    child: Child,
    input: Option<ChildStdin>,
    output: BufReader<ChildStdout>,
}

impl Peer {
    async fn send(&mut self, command: pi::Command, deadline: Instant) -> Result<(), Failure> {
        let mut data = serde_json::to_vec(&command).map_err(|_| Failure::Protocol)?;
        data.push(b'\n');
        let input = self.input.as_mut().ok_or(Failure::Interrupted)?;
        timeout_at(deadline, input.write_all(&data))
            .await
            .map_err(|_| Failure::Timeout)?
            .map_err(|_| Failure::Interrupted)
    }

    async fn line(&mut self, deadline: Instant, max: u64) -> Result<Vec<u8>, Failure> {
        let mut bounded = (&mut self.output).take(max + 1);
        let mut line = Vec::new();
        let read = timeout_at(deadline, bounded.read_until(b'\n', &mut line))
            .await
            .map_err(|_| Failure::Timeout)?
            .map_err(|_| Failure::Interrupted)?;
        if read == 0 {
            return Err(Failure::Interrupted);
        }
        if read as u64 > max || line.last() != Some(&b'\n') {
            return Err(Failure::Protocol);
        }
        Ok(line)
    }

    async fn readiness(&mut self, version: &str, deadline: Instant) -> Result<pi::Model, Failure> {
        let (mut probe, requests) = pi::Probe::new(Some(version), true)?;
        let expected = requests.len();
        for command in requests {
            self.send(command, deadline).await?;
        }
        for _ in 0..expected {
            let frame = self.line(deadline, MAX_LINE).await?;
            probe.receive(&frame)?;
        }
        Ok(probe.finish()?)
    }

    async fn stop(&mut self, abort: Option<pi::Command>) -> bool {
        if let Some(command) = abort {
            let _ = self.send(command, Instant::now() + ABORT_WRITE).await;
        }
        // Dropping the pipe is the EOF signal for the admitted peer.
        drop(self.input.take());
        if let Ok(Ok(status)) = timeout(CLOSE_GRACE, self.child.wait()).await {
            return status.success();
        }
        self.kill().await;
        false
    }

    async fn finish_review(&mut self) -> Result<(), Failure> {
        // The settled frame ends a review. Require EOF and a successful exit
        // before admitting the reply, with one shared deadline for both.
        drop(self.input.take());
        let deadline = Instant::now() + CLOSE_GRACE;
        let failure = match timeout_at(deadline, self.output.fill_buf()).await {
            Ok(Ok([])) => match timeout_at(deadline, self.child.wait()).await {
                Ok(Ok(status)) if status.success() => return Ok(()),
                _ => Failure::Interrupted,
            },
            Ok(Ok(_)) => Failure::Protocol,
            _ => Failure::Interrupted,
        };
        self.kill().await;
        Err(failure)
    }

    async fn kill(&mut self) {
        drop(self.lease.take());
        let _ = timeout(ABORT_WRITE, self.child.wait()).await;
    }
}
