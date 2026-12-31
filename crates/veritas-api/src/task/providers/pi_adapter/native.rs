//! One reviewed executable per process. The browser supplies task context
//! only. Configuration, executable pin and isolation policy are host-owned.
use super::*;
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    os::unix::fs::{OpenOptionsExt, PermissionsExt},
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

const SANDBOX: &str = "/usr/bin/sandbox-exec";
const MAX_BINARY: u64 = 64 * 1024 * 1024;
const MAX_LINE: u64 = 131_072;
const SETUP_TIMEOUT: Duration = Duration::from_secs(5);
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
}

pub(in crate::task::providers) struct Native {
    executable: PathBuf,
    pin: String,
    model: String,
    loopback_port: Option<u16>,
    // Keep the current immutable selection while a harmless probe is running.
    // An unsuccessful probe clears it when the attempt ends.
    ready: RwLock<Option<Qualification>>,
    probing: AsyncMutex<()>,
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
    pub(in crate::task::providers) fn from_environment() -> Option<Arc<Self>> {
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
            ready: RwLock::new(None),
            probing: AsyncMutex::new(()),
        }))
    }

    pub(in crate::task::providers) fn current(&self) -> Option<Qualification> {
        self.ready.read().ok()?.clone()
    }

    async fn scratch(&self) -> Result<Scratch, Failure> {
        let executable = self.executable.clone();
        let pin = self.pin.clone();
        let model = self.model.clone();
        let port = self.loopback_port;
        timeout(
            SETUP_TIMEOUT,
            tokio::task::spawn_blocking(move || Scratch::new(&executable, &pin, &model, port)),
        )
        .await
        .map_err(|_| Failure::Timeout)?
        .map_err(|_| Failure::Unavailable)?
    }

    pub(in crate::task::providers) async fn probe(&self) -> Value {
        let Ok(_lock) = self.probing.try_lock() else {
            return json!({"enabled":false,"executable":"found","version":null,"protocol":"busy",
                "model":"unchecked","policy":"checking","synthetic":false});
        };
        let measured = self.measure().await;
        let Ok(mut ready) = self.ready.write() else {
            return failure_report(None, Failure::Unavailable);
        };
        match measured {
            Ok((version, model)) => {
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
                    .filter(|checked| checked.version == version && checked.model == model)
                    .map_or_else(Uuid::new_v4, |checked| checked.generation);
                *ready = Some(Qualification {
                    generation,
                    version: version.clone(),
                    model: model.clone(),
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

    async fn measure(&self) -> Result<(String, pi::Model), (Option<String>, Failure)> {
        let scratch = self.scratch().await.map_err(|failure| (None, failure))?;
        let version = scratch.version().await.map_err(|failure| (None, failure))?;
        if !matches!(version.as_str(), "1.8.0" | "1.10.0" | "1.12.0") {
            return Err((Some(version), Failure::Unsupported));
        }
        let mut peer = scratch
            .rpc(&self.model, None)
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
        Ok((version, model))
    }

    pub(in crate::task::providers) async fn turn(
        &self,
        qualified: Qualification,
        authorized: Authorized,
        mut cancel: watch::Receiver<bool>,
        progress: Progresses,
    ) -> (storage::Outcome, Option<String>) {
        use storage::Outcome;
        let binding = authorized.preview().binding;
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
                    if let Ok(mut ready) = self.ready.write()
                        && ready.as_ref() == Some(&qualified)
                    {
                        *ready = None;
                    }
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
            stream(
                &mut peer,
                &mut turn,
                binding,
                &mut cancel,
                &progress,
                deadline,
            )
            .await
        };
        let abort = match ended {
            Some(Outcome::Cancelled | Outcome::Timeout) => {
                turn.stop_and_abort(ended == Some(Outcome::Timeout))
            }
            _ => None,
        };
        let mut trailing_frame = false;
        let clean = if ended.is_none() && turn.status() == Some(pi::Status::Review) {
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
        let mut result = turn.finish(clean);
        if trailing_frame {
            result.progress.status = Some(pi::Status::Invalid);
        }
        let outcome = ended.unwrap_or_else(|| status_outcome(result.progress.status));
        progress.publish(binding, result.progress);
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
        let mut peer = scratch.rpc(&self.model, self.loopback_port)?;
        let outcome = peer
            .readiness(&version, Instant::now() + SETUP_TIMEOUT)
            .await;
        match outcome {
            Ok(model) if model == qualified.model && self.current().as_ref() == Some(qualified) => {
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
    binding: Attempt,
    cancel: &mut watch::Receiver<bool>,
    progress: &Progresses,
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
        if let Ok(snapshot) = turn.resume(binding, true) {
            progress.publish(binding, snapshot.clone());
        }
    }
    None
}

struct Scratch {
    _directory: tempfile::TempDir,
    runtime: PathBuf,
    home: PathBuf,
    profile: PathBuf,
}

impl Scratch {
    fn new(executable: &Path, pin: &str, model: &str, port: Option<u16>) -> Result<Self, Failure> {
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
            .tempdir()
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
            runtime,
            home,
            profile,
        })
    }

    fn launch(&self, args: &[&str], port: Option<u16>) -> Result<Peer, Failure> {
        let executable = quoted(&self.runtime)?;
        let home = quoted(&self.home)?;
        // An unqualified file-read denial also stops Darwin loader activity.
        // Restrict regular-file data and executable mappings while leaving
        // the directory metadata that the runtime needs.
        let readable = format!(
            r#"(literal {executable}) (subpath {home}) (subpath "/System/Library") (subpath "/usr/lib") (subpath "/usr/share") (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random")"#
        );
        let base = format!(
            r#"(version 1)
(allow default)
(deny network* process-fork process-exec process-info* file-write* mach-lookup ipc-posix* signal)
(allow process-exec (literal {executable}))
(deny file-read-data (require-all (vnode-type REGULAR-FILE) (require-not (require-any {readable}))))
(deny file-map-executable)
(allow file-map-executable (literal {executable}) (subpath "/System/Library") (subpath "/usr/lib"))
(allow file-write* (subpath {home}))
"#
        );
        let policy = if let Some(port) = port {
            format!(r#"{base}(allow network-outbound (remote ip "localhost:{port}"))"#)
        } else {
            base
        };
        let mut child = Command::new(SANDBOX)
            .args(["-p", &policy])
            .arg(&self.runtime)
            .args(args)
            .current_dir(&self.home)
            .env_clear()
            .env("HOME", &self.home)
            .env("TMPDIR", &self.home)
            .env("PATH", "/usr/bin:/bin")
            .env("PI_CODING_AGENT_DIR", &self.profile)
            .env("PI_OFFLINE", "1")
            .env("PI_SKIP_VERSION_CHECK", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|_| Failure::Unavailable)?;
        let input = child.stdin.take().ok_or(Failure::Unavailable)?;
        let output = child.stdout.take().ok_or(Failure::Unavailable)?;
        Ok(Peer {
            child,
            input: Some(input),
            output: BufReader::new(output),
        })
    }

    fn rpc(&self, model: &str, port: Option<u16>) -> Result<Peer, Failure> {
        let mut args = FLAGS.to_vec();
        args.extend(["--provider", "local", "--model", model]);
        self.launch(&args, port)
    }

    async fn version(&self) -> Result<String, Failure> {
        let mut peer = self.launch(&["--version"], None)?;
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
        let _ = self.child.start_kill();
        let _ = timeout(ABORT_WRITE, self.child.wait()).await;
    }
}
