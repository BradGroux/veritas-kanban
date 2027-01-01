//! A local, owner-authorized Rex pane running only the status viewer.
use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use std::{
    collections::BTreeSet,
    fs, io,
    io::{IsTerminal, Write},
    os::unix::{
        ffi::OsStrExt,
        fs::{FileTypeExt, MetadataExt, PermissionsExt},
    },
    path::{Path, PathBuf},
    process::Stdio,
};
use std::{num::NonZeroU16, sync::Mutex};
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{UnixListener, UnixStream},
    process::Command as Process,
    sync::Semaphore,
    time::{sleep, timeout},
};

type Local<T> = Result<T, ()>;
enum LaunchFailure {
    NotStarted,
    Unknown,
}
const FLAGS: [&str; 5] = ["--shell", "--cwd", "--json", "--session", "--focus"];
const WAIT: Duration = Duration::from_secs(3);

pub(in crate::task) struct Host {
    binary: PathBuf,
    pin: String,
    terminal: PathBuf,
    relay: PathBuf,
    worktree: PathBuf,
    revision: String,
    viewer: PathBuf,
    active: Mutex<BTreeSet<Uuid>>,
    commands: Semaphore,
    ready: std::sync::atomic::AtomicBool,
}

impl Host {
    pub(in crate::task) fn configured() -> Option<Self> {
        if !cfg!(target_os = "macos") || std::env::var("VERITAS_NATIVE_REX").as_deref() != Ok("1") {
            return None;
        }
        let get = |key| std::env::var(key).ok();
        let binary = path(&get("VERITAS_NATIVE_REX_EXECUTABLE")?)?;
        let pin = get("VERITAS_NATIVE_REX_SHA256")?;
        let terminal = path(&get("VERITAS_NATIVE_REX_SOCKET")?)?;
        let relay = path(&get("VERITAS_NATIVE_REX_RELAY")?)?;
        let worktree = path(&get("VERITAS_NATIVE_REX_WORKTREE")?)?;
        let revision = get("VERITAS_NATIVE_REX_REVISION")?;
        if !hex(&pin, &[64]) || !hex(&revision, &[40, 64]) || relay == terminal {
            return None;
        }
        Some(Self {
            binary,
            pin,
            terminal,
            relay,
            worktree,
            revision,
            viewer: std::env::current_exe().ok()?.canonicalize().ok()?,
            active: Mutex::default(),
            commands: Semaphore::new(8),
            ready: false.into(),
        })
    }

    pub(in crate::task) fn available(&self) -> bool {
        self.ready.load(std::sync::atomic::Ordering::Acquire)
    }

    async fn cli(&self, args: &[&str], terminal: bool) -> Result<Vec<u8>, LaunchFailure> {
        let _permit = self
            .commands
            .try_acquire()
            .map_err(|_| LaunchFailure::NotStarted)?;
        let binary = self.binary.clone();
        let pin = self.pin.clone();
        tokio::task::spawn_blocking(move || {
            let info = binary.symlink_metadata().map_err(|_| ())?;
            if !info.is_file()
                || info.uid() != uid() && info.uid() != 0
                || info.mode() & 0o022 != 0
                || info.len() > 128 * 1024 * 1024
                || binary.canonicalize().map_err(|_| ())? != binary
            {
                return Err(());
            }
            let file = fs::File::open(&binary).map_err(|_| ())?;
            let mut digest = Sha256::new();
            io::copy(
                &mut io::Read::take(file, 128 * 1024 * 1024 + 1),
                &mut digest,
            )
            .map_err(|_| ())?;
            (format!("{:x}", digest.finalize()) == pin)
                .then_some(())
                .ok_or(())
        })
        .await
        .map_err(|_| LaunchFailure::NotStarted)?
        .map_err(|_| LaunchFailure::NotStarted)?;
        let mut cmd = Process::new(&self.binary);
        if terminal {
            own_socket(&self.terminal, false).map_err(|_| LaunchFailure::NotStarted)?;
            cmd.arg("-S")
                .arg(format!("unix://{}", self.terminal.display()))
                .arg("--autostart=false");
        }
        command(cmd.args(args), 131_072).await
    }

    async fn checkout(&self) -> Local<[u8; 32]> {
        let data = self.worktree.symlink_metadata().map_err(|_| ())?;
        if !data.is_dir()
            || data.uid() != uid()
            || data.mode() & 0o022 != 0
            || self.worktree.canonicalize().map_err(|_| ())? != self.worktree
            || !self
                .worktree
                .join(".git")
                .symlink_metadata()
                .map_err(|_| ())?
                .is_file()
        {
            return Err(());
        }
        let mut cmd = Process::new("/usr/bin/sandbox-exec");
        cmd.current_dir(&self.worktree).args([
            "-p",
            "(version 1)(allow default)(deny network* process-fork file-write*)(allow file-write-data (literal \"/dev/null\"))",
            "/usr/bin/git", "--no-replace-objects", "-c", "core.fsmonitor=false",
            "rev-parse", "--show-toplevel", "HEAD", "--abbrev-ref", "HEAD",
        ]);
        let state = command(&mut cmd, 8192).await.map_err(|_| ())?;
        if state != format!("{}\n{}\nHEAD\n", self.worktree.display(), self.revision).as_bytes() {
            return Err(());
        }
        Ok(Sha256::digest(format!(
            "{}:{}:{}:{}",
            self.worktree.display(),
            self.revision,
            data.dev(),
            data.ino()
        ))
        .into())
    }

    async fn inspect(&self, terminal: Uuid, pane: Option<(Uuid, Uuid)>) -> Local<()> {
        let terminal = format!("session:{terminal}");
        let bytes = self
            .cli(&["session", "inspect", &terminal, "--json"], true)
            .await
            .map_err(|_| ())?;
        let report: Value = serde_json::from_slice(&bytes).map_err(|_| ())?;
        let windows = report["windows"].as_array().ok_or(())?;
        if report["session_id"] != terminal
            || pane.is_some_and(|(window, block)| {
                !windows.iter().any(|row| {
                    row["window_id"] == format!("window:{window}")
                        && row["focused_block_id"] == format!("block:{block}")
                })
            })
        {
            return Err(());
        }
        Ok(())
    }

    async fn open(&self, terminal: Uuid, attempt: Uuid) -> Result<(Uuid, Uuid), LaunchFailure> {
        let terminal = format!("session:{terminal}");
        let result = self
            .cli(
                &[
                    "window",
                    "new",
                    "-s",
                    &terminal,
                    "--focus=false",
                    "--shell=none",
                    "--json",
                    "--cwd",
                    self.worktree.to_str().ok_or(LaunchFailure::NotStarted)?,
                    "VERITAS",
                    "--",
                    self.viewer.to_str().ok_or(LaunchFailure::NotStarted)?,
                    "rex-viewer",
                    self.relay.to_str().ok_or(LaunchFailure::NotStarted)?,
                    &attempt.to_string(),
                ],
                true,
            )
            .await?;
        let data: Value = serde_json::from_slice(&result).map_err(|_| LaunchFailure::Unknown)?;
        let blocks = data["block_ids"]
            .as_array()
            .filter(|items| items.len() == 1)
            .ok_or(LaunchFailure::Unknown)?;
        Ok((
            id(
                data["window_id"].as_str().ok_or(LaunchFailure::Unknown)?,
                "window:",
            )
            .map_err(|_| LaunchFailure::Unknown)?,
            id(blocks[0].as_str().ok_or(LaunchFailure::Unknown)?, "block:")
                .map_err(|_| LaunchFailure::Unknown)?,
        ))
    }
}

async fn command(cmd: &mut Process, max: u64) -> Result<Vec<u8>, LaunchFailure> {
    let mut child = cmd
        .env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| LaunchFailure::NotStarted)?;
    let stdout = child.stdout.take().ok_or(LaunchFailure::Unknown)?;
    timeout(WAIT, async {
        let mut bytes = Vec::new();
        stdout
            .take(max + 1)
            .read_to_end(&mut bytes)
            .await
            .map_err(|_| ())?;
        if bytes.len() as u64 > max || !child.wait().await.map_err(|_| ())?.success() {
            return Err(());
        }
        Ok(bytes)
    })
    .await
    .map_err(|_| LaunchFailure::Unknown)?
    .map_err(|_| LaunchFailure::Unknown)
}

fn uid() -> u32 {
    rustix::process::geteuid().as_raw()
}

fn path(raw: &str) -> Option<PathBuf> {
    let path = PathBuf::from(raw);
    (path.is_absolute() && raw.len() <= 1024 && !raw.chars().any(char::is_control)).then_some(path)
}

fn hex(raw: &str, sizes: &[usize]) -> bool {
    sizes.contains(&raw.len())
        && raw
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn private_parent(socket: &Path) -> Local<()> {
    let parent = socket.parent().ok_or(())?;
    let data = parent.symlink_metadata().map_err(|_| ())?;
    if !data.is_dir()
        || data.uid() != uid()
        || data.mode() & 0o077 != 0
        || parent.canonicalize().map_err(|_| ())? != parent
        || socket.as_os_str().as_bytes().len() > 103
    {
        return Err(());
    }
    Ok(())
}

fn own_socket(socket: &Path, private: bool) -> Local<()> {
    if private {
        private_parent(socket)?;
    }
    let data = socket.symlink_metadata().map_err(|_| ())?;
    if !data.file_type().is_socket()
        || data.uid() != uid()
        || private && data.mode() & 0o077 != 0
        || socket.canonicalize().map_err(|_| ())? != socket
    {
        return Err(());
    }
    Ok(())
}

pub(in crate::task) fn start(preview: &Preview) {
    let Some(host) = preview.providers.native_rex.clone() else {
        return;
    };
    if preview.team_origin.is_some() {
        return;
    }
    let Some(port) = port(preview) else {
        return;
    };
    let store = preview.store.clone();
    tokio::spawn(async move {
        let Ok(help) = host.cli(&["window", "new", "--help"], false).await else {
            return;
        };
        if !FLAGS
            .iter()
            .all(|flag| String::from_utf8_lossy(&help).contains(flag))
            || host.checkout().await.is_err()
            || own_socket(&host.terminal, false).is_err()
        {
            return;
        }
        let Ok(listener) = listener(&host.relay).await else {
            return;
        };
        host.ready.store(true, std::sync::atomic::Ordering::Release);
        let permits = Arc::new(Semaphore::new(8));
        while let Ok((stream, _)) = listener.accept().await {
            let Ok(permit) = permits.clone().try_acquire_owned() else {
                continue;
            };
            let host = host.clone();
            let store = store.clone();
            tokio::spawn(async move {
                let _permit = permit;
                let _ = serve_peer(host, store, stream, port).await;
            });
        }
        host.ready
            .store(false, std::sync::atomic::Ordering::Release);
    });
}

async fn listener(socket: &Path) -> Local<UnixListener> {
    private_parent(socket)?;
    match socket.symlink_metadata() {
        Ok(_) => {
            own_socket(socket, true)?;
            if UnixStream::connect(socket).await.err().map(|e| e.kind())
                != Some(io::ErrorKind::ConnectionRefused)
            {
                return Err(());
            }
            fs::remove_file(socket).map_err(|_| ())?;
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(_) => return Err(()),
    }
    let listener = UnixListener::bind(socket).map_err(|_| ())?;
    fs::set_permissions(socket, fs::Permissions::from_mode(0o600)).map_err(|_| ())?;
    Ok(listener)
}

fn port(preview: &Preview) -> Option<NonZeroU16> {
    let origin = preview.origin.parse::<axum::http::Uri>().ok()?;
    (origin.host() == Some("127.0.0.1")).then_some(())?;
    NonZeroU16::new(origin.port_u16()?)
}

fn status_wire(state: rex::State) -> &'static str {
    match state {
        rex::State::Working => "working",
        rex::State::Blocked => "blocked",
        rex::State::Permission => "permission",
        rex::State::Finished => "finished",
        rex::State::Failed => "failed",
    }
}

fn current(view: &storage::RexView, digest: [u8; 32]) -> Local<rex::Current> {
    if view.checkout != digest_hex(digest) {
        return Err(());
    }
    let (window, block) = view.pane.ok_or(())?;
    Ok(rex::Current {
        identity: rex::Identity {
            binding: Attempt {
                workspace: view.workspace,
                task: u64::try_from(view.task).map_err(|_| ())?,
                session: view.browser,
                attempt: view.attempt,
            },
            client: view.actor,
            terminal_session: view.terminal,
        },
        pane: rex::Pane {
            checkout_digest: digest,
            window,
            block,
        },
        allowed: true,
        local: true,
        capability: rex::Capability::StatusProtocol,
        state: super::state(&view.status),
    })
}

fn digest_hex(digest: [u8; 32]) -> String {
    format!("{:x}", sha2::digest::Output::<Sha256>::from(digest))
}

async fn peer_view(store: &Store, attempt: Uuid) -> Local<storage::RexView> {
    let store = store.clone();
    provider_db(move || store.provider_rex_peer(attempt, now()))
        .await
        .map_err(|_| ())
}

struct ActivePeer(Arc<Host>, Uuid);
impl Drop for ActivePeer {
    fn drop(&mut self) {
        if let Ok(mut active) = self.0.active.lock() {
            active.remove(&self.1);
        }
    }
}

async fn read_line(reader: &mut (impl AsyncBufRead + Unpin), capacity: u64) -> Local<String> {
    let mut bytes = Vec::new();
    reader
        .take(capacity)
        .read_until(b'\n', &mut bytes)
        .await
        .map_err(|_| ())?;
    if bytes.pop() != Some(b'\n') {
        return Err(());
    }
    String::from_utf8(bytes).map_err(|_| ())
}

async fn serve_peer(
    host: Arc<Host>,
    store: Store,
    mut stream: UnixStream,
    port: NonZeroU16,
) -> Local<()> {
    if stream.peer_cred().map_err(|_| ())?.uid() != uid() {
        return Err(());
    }
    let mut request = BufReader::new(&mut stream);
    let handshake = timeout(WAIT, read_line(&mut request, 84))
        .await
        .map_err(|_| ())??;
    if !request.buffer().is_empty() {
        return Err(());
    }
    let (attempt, block) = handshake.split_once(' ').ok_or(())?;
    let attempt = uuid(attempt).ok_or(())?;
    let block = id(block, "block:").map_err(|_| ())?;
    // Rex starts the fixed viewer as part of creating the pane. Give the browser
    // time to durably confirm the returned IDs. A stale reservation emits nothing.
    timeout(Duration::from_secs(8), async {
        loop {
            if let Some((_, expected)) = peer_view(&store, attempt).await?.pane {
                return (expected == block).then_some(()).ok_or(());
            }
            sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .map_err(|_| ())??;
    if !host.active.lock().map_err(|_| ())?.insert(attempt) {
        return Err(());
    }
    let _active = ActivePeer(host.clone(), attempt);
    let mut watchers = rex::Viewers::default();
    let mut viewer = None;
    loop {
        let initial = peer_view(&store, attempt).await?;
        let initial_pane = initial.pane.ok_or(())?;
        if initial_pane.1 != block {
            return Err(());
        }
        host.inspect(initial.terminal, Some(initial_pane)).await?;
        let digest = host.checkout().await?;
        let live = current(&peer_view(&store, attempt).await?, digest)?;
        if (live.pane.window, live.pane.block) != initial_pane
            || live.identity.terminal_session != initial.terminal
        {
            return Err(());
        }
        let selected = match viewer {
            Some(viewer) => viewer,
            None => {
                let record = rex::Viewers::bind(live.identity, live).map_err(|_| ())?;
                let connected = watchers.attach(record, live).map_err(|_| ())?;
                viewer = Some(connected);
                connected
            }
        };
        let report = watchers.poll(selected, live, port).map_err(|_| ())?;
        timeout(
            WAIT,
            stream
                .write_all(format!("{} {}\n", status_wire(report.status), report.link).as_bytes()),
        )
        .await
        .map_err(|_| ())?
        .map_err(|_| ())?;
        let mut unexpected = [0_u8; 1];
        tokio::select! {
            _ = stream.read(&mut unexpected) => return Ok(()),
            _ = sleep(Duration::from_secs(1)) => {}
        }
    }
}

fn uuid(raw: &str) -> Option<Uuid> {
    let id = raw.parse::<Uuid>().ok()?;
    (!id.is_nil() && id.to_string() == raw).then_some(id)
}

pub(super) async fn browser(
    host: &Host,
    preview: &Preview,
    who: Caller,
    cmd: super::Command,
    terminal: Uuid,
    expected: Option<(Uuid, Uuid)>,
) -> Reply {
    let port = port(preview).ok_or(MISSING_VIEW)?;
    let digest = host.checkout().await.map_err(|_| UNAVAILABLE_VIEW)?;
    let checkout = digest_hex(digest);
    let opening = matches!(cmd.action, Action::Open);
    host.inspect(terminal, expected)
        .await
        .map_err(|_| UNAVAILABLE_VIEW)?;
    let db = |operation| {
        let (store, who, reference, checkout) = (
            preview.store.clone(),
            who.clone(),
            cmd.reference.clone(),
            checkout.clone(),
        );
        async move {
            provider_db(move || {
                store.provider_rex_browser(
                    &who.claim(),
                    cmd.task,
                    &reference,
                    terminal,
                    &checkout,
                    operation,
                )
            })
            .await
        }
    };
    use storage::{RexLaunchOutcome, RexOperation};
    let mut view = db(if opening {
        RexOperation::Reserve
    } else {
        RexOperation::Read
    })
    .await?;
    if opening {
        let (window, block) = if let Some(reservation) = view.reservation.take() {
            let store = preview.store.clone();
            let record = |outcome| {
                provider_db(move || store.provider_rex_launch_outcome(&reservation, outcome))
            };
            match host.open(terminal, view.attempt).await {
                Ok((window, block)) => {
                    record(RexLaunchOutcome::Opened(window, block)).await?;
                    (window, block)
                }
                Err(LaunchFailure::NotStarted) => {
                    record(RexLaunchOutcome::NotStarted).await?;
                    return Err(UNAVAILABLE_VIEW);
                }
                Err(LaunchFailure::Unknown) => return Err(UNAVAILABLE_VIEW),
            }
        } else {
            view.pane.or(view.opened).ok_or(UNAVAILABLE_VIEW)?
        };
        host.inspect(terminal, Some((window, block)))
            .await
            .map_err(|_| UNAVAILABLE_VIEW)?;
        if host.checkout().await.map_err(|_| UNAVAILABLE_VIEW)? != digest {
            return Err(UNAVAILABLE_VIEW);
        }
        view = db(RexOperation::Confirm(window, block)).await?;
    }
    if expected.is_some() && expected != view.pane {
        return Err(UNAVAILABLE_VIEW);
    }
    if matches!(cmd.action, Action::Disconnect) {
        return Err(INVALID);
    }
    let current = current(&view, digest).map_err(|_| UNAVAILABLE_VIEW)?;
    let record = rex::Viewers::bind(current.identity, current).map_err(|_| UNAVAILABLE_VIEW)?;
    let mut watchers = rex::Viewers::default();
    let viewer = watchers
        .attach(record, current)
        .map_err(|_| UNAVAILABLE_VIEW)?;
    let report = watchers
        .poll(viewer, current, port)
        .map_err(|_| UNAVAILABLE_VIEW)?;
    Ok(Json(json!({
        "window":format!("window:{}",current.pane.window), "block":format!("block:{}",current.pane.block),
        "status":report.status, "label":report.text, "link":report.link,
        "programStatus":rex::report_status(Some(report.status),current.capability),
    })))
}

fn resume(executable: &Path, socket: &Path, attempt: &str) -> Option<String> {
    let token = std::env::var("OSC7577_TOKEN")
        .ok()
        .filter(|token| !token.is_empty() && token.len() <= 4096)?;
    let arguments = [
        executable.to_str()?,
        "rex-viewer",
        socket.to_str()?,
        attempt,
    ];
    let argv = arguments.map(|arg| STANDARD.encode(arg)).join(",");
    let body = format!(
        "pid={}:time={}:argv={argv}",
        std::process::id(),
        now() / 1000
    );
    let mac = Sha256::digest(format!("{body}:{token}"));
    Some(format!("\x1b]7577;{body}:mac={mac:x}\x1b\\"))
}

pub async fn run_viewer(socket: &Path, attempt: &str) -> Result<(), &'static str> {
    let result = viewer(socket, attempt).await;
    result.map_err(|_| "Monitor unavailable. Select the current attempt in VERITAS.")
}

fn status_frame(line: &str) -> Local<(rex::State, &str)> {
    let (status, link) = line.split_once(' ').ok_or(())?;
    let status = rex::State::parse(status).ok_or(())?;
    let (port, task) = link
        .strip_prefix("http://127.0.0.1:")
        .and_then(|suffix| suffix.split_once("/#task/VK-"))
        .ok_or(())?;
    let safe_number = |value: &str, limit| {
        !value.is_empty()
            && value.len() <= limit
            && !value.starts_with('0')
            && value.bytes().all(|byte| byte.is_ascii_digit())
    };
    if !safe_number(port, 5) || port.parse::<NonZeroU16>().is_err() || !safe_number(task, 16) {
        return Err(());
    }
    Ok((status, link))
}

async fn viewer(socket: &Path, attempt: &str) -> Local<()> {
    uuid(attempt).ok_or(())?;
    own_socket(socket, true)?;
    let block = std::env::var("REX_BLOCK").map_err(|_| ())?;
    id(&block, "block:").map_err(|_| ())?;
    let mut stream = timeout(WAIT, UnixStream::connect(socket))
        .await
        .map_err(|_| ())?
        .map_err(|_| ())?;
    if stream.peer_cred().map_err(|_| ())?.uid() != uid() {
        return Err(());
    }
    stream
        .write_all(format!("{attempt} {block}\n").as_bytes())
        .await
        .map_err(|_| ())?;
    let mut reader = BufReader::new(stream);
    let rich = io::stdout().is_terminal() && std::env::var("TERM").as_deref() != Ok("dumb");
    let mut last = None;
    let result = loop {
        let Ok(Ok(line)) = timeout(Duration::from_secs(12), read_line(&mut reader, 128)).await
        else {
            break Ok(());
        };
        let Ok((status, link)) = status_frame(&line) else {
            // The relay sent an invalid frame. Clear any displayed status
            // before reporting failure, just as when authorization ends.
            break Err(());
        };
        let mut out = io::stdout().lock();
        if last.is_none() {
            if rich
                && let Ok(binary) = std::env::current_exe()
                && let Some(report) = resume(&binary, socket, attempt)
            {
                write!(out, "{report}").map_err(|_| ())?;
            }
            writeln!(out, "{link}").map_err(|_| ())?;
        }
        if last != Some(status) {
            if rich {
                write!(
                    out,
                    "{}",
                    rex::report_status(Some(status), rex::Capability::StatusProtocol)
                )
                .map_err(|_| ())?;
            }
            writeln!(
                out,
                "{}",
                rex::report_status(Some(status), rex::Capability::Plain)
            )
            .map_err(|_| ())?;
            out.flush().map_err(|_| ())?;
            last = Some(status);
        }
    };
    if last.is_none() {
        return Err(());
    }
    if rich {
        print!(
            "{}",
            rex::report_status(None, rex::Capability::StatusProtocol)
        );
    }
    println!("{}", rex::report_status(None, rex::Capability::Plain));
    result
}
