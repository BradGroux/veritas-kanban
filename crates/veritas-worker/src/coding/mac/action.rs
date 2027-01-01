//! The optional user-installed Mac action. The operator reviews its installed
//! file digest before using it, and the child gets a private stdio invocation.
use super::{MAC_REPLY_LIMIT_BYTES, MacActionReply};
use crate::coding::{
    Assignment, Cancellation, Error, Preflight, Scratch, scratch, scratch::MacStage,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, DirBuilder},
    os::unix::fs::{DirBuilderExt, MetadataExt},
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::Command,
    time::timeout,
};

const LOCATION: &str = "Library/Application Scripts/io.digitalmeld.veritas.mac";
const SETUP_LIMIT: Duration = Duration::from_secs(10);
const RUN_LIMIT: Duration = Duration::from_secs(600);
const SNAPSHOT_LIMIT: usize = 32 * 1024 * 1024;
const FILE_LIMIT: usize = 2048;

pub struct MacAction {
    home: PathBuf,
    node: PathBuf,
    launcher: Vec<u8>,
    runner: String,
    files: Vec<(PathBuf, Vec<u8>)>,
    digest: String,
}

impl MacAction {
    pub fn load(home: &Path, user: u32) -> Result<Self, Error> {
        if !home.is_absolute() {
            return Err(Error::MacAction);
        }
        let home = home.canonicalize().map_err(|_| Error::MacAction)?;
        if owner_directory(&home)?.uid() != user {
            return Err(Error::MacAction);
        }
        let location = home.join(LOCATION);
        if location.canonicalize().map_err(|_| Error::MacAction)? != location
            || owner_directory(&location)?.uid() != user
        {
            return Err(Error::MacAction);
        }
        let loader = location.join("veritas-run");
        let launcher = read_owned(&loader, user, 16_384, true)?;
        let (node, runner) = parse_launcher(&launcher)?;
        let node = PathBuf::from(node)
            .canonicalize()
            .map_err(|_| Error::MacAction)?;
        let interpreter = fs::symlink_metadata(&node).map_err(|_| Error::MacAction)?;
        if interpreter.uid() != 0 && interpreter.uid() != user {
            return Err(Error::MacAction);
        }
        let node_bytes = read_owned(&node, interpreter.uid(), 256 * 1024 * 1024, true)?;
        let runner = runner.to_owned();
        let mut files = Vec::new();
        let mut remaining = SNAPSHOT_LIMIT;
        collect(
            &location.join(&runner),
            Path::new(""),
            user,
            &mut remaining,
            &mut files,
        )?;
        if ![
            "run.mjs",
            "providers.mjs",
            "node_modules/@openai/codex-sdk/package.json",
        ]
        .iter()
        .all(|file| files.iter().any(|(path, _)| path == Path::new(file)))
        {
            return Err(Error::MacAction);
        }
        let mut hash = Sha256::new();
        add_hash(&mut hash, b"veritas mac action v1");
        add_hash(&mut hash, node.as_os_str().as_encoded_bytes());
        add_hash(&mut hash, &node_bytes);
        add_hash(&mut hash, &launcher);
        for (path, body) in &files {
            add_hash(&mut hash, path.as_os_str().as_encoded_bytes());
            add_hash(&mut hash, body);
        }
        let digest = format!("{:x}", hash.finalize());
        Ok(Self {
            home,
            node,
            launcher,
            runner,
            files,
            digest,
        })
    }

    pub fn digest(&self) -> &str {
        &self.digest
    }

    /// Whether this edition names the evidence a reviewed run needs. The run
    /// negotiates it again. This lets a worker explain an old installation
    /// before anyone approves work.
    pub fn is_current(&self) -> bool {
        self.files
            .iter()
            .find(|(path, _)| path == Path::new("run.mjs"))
            .and_then(|(_, body)| std::str::from_utf8(body).ok())
            .is_some_and(|body| body.contains("'attempt-v1'") && body.contains("'paths-v1'"))
    }

    pub(in crate::coding) async fn run(
        self,
        directory: &Path,
        request: &Assignment,
        review: &Preflight,
        repository: &Path,
        scratch: &Scratch,
        cancel: &Cancellation,
    ) -> Result<MacActionReply, Error> {
        cancel.check()?;
        let selected = directory.join(&self.runner);
        let mut builder = DirBuilder::new();
        builder.recursive(true).mode(0o700);
        builder.create(&selected).map_err(|_| Error::Scratch)?;
        for (path, bytes) in &self.files {
            let target = selected.join(path);
            builder
                .create(target.parent().ok_or(Error::Scratch)?)
                .map_err(|_| Error::Scratch)?;
            scratch::write_private(&target, bytes)?;
        }
        let launcher = directory.join("veritas-run");
        scratch::write_private(&launcher, &self.launcher)?;
        let repository = repository.to_str().ok_or(Error::MacAction)?;
        let check = self.call(&launcher, json!({"operation":"check","profile":"codex-sdk","repository":repository,"test":"node"}),
            SETUP_LIMIT,(scratch, review.attempt, MacStage::Setup),cancel).await?;
        let status = &check["result"];
        if status["protocol"] != "setup-v1"
            || status["evidence"] != "attempt-v1"
            || status["verificationScope"] != "paths-v1"
            || status["profile"] != "codex-sdk"
            || status["test"] != "node"
            || status["revision"] != review.revision
            || status["agent"] != "available"
            || status["verification"] != "available"
            || status["scratch"] != "available"
            || status.get("problem").is_some()
        {
            return Err(Error::MacAction);
        }
        let reply = self
            .call(
                &launcher,
                json!({
                    "profile":"codex-sdk","test":"node","repository":repository,
                    "attempt":review.attempt,"expectedRevision":review.revision,
                    "title":request.title,"description":request.description,"allowedPaths":review.allowed_paths,
                }),
                RUN_LIMIT,
                (scratch, review.attempt, MacStage::Turn),
                cancel,
            )
            .await?;
        serde_json::from_value(reply).map_err(|_| Error::Evidence)
    }

    async fn call(
        &self,
        launcher: &Path,
        body: Value,
        limit: Duration,
        dispatch: (&Scratch, uuid::Uuid, MacStage),
        cancel: &Cancellation,
    ) -> Result<Value, Error> {
        cancel.check()?;
        let mut command = Command::new(&self.node);
        command
            .arg(launcher)
            .current_dir(launcher.parent().ok_or(Error::MacAction)?)
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("HOME", &self.home)
            .env("TMPDIR", launcher.parent().ok_or(Error::MacAction)?)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        let mut child = command.spawn().map_err(|_| Error::MacAction)?;
        let (scratch, attempt, stage) = dispatch;
        // The child has no request yet. A failed record or a killed
        // worker closes the pipe before an untracked dispatch can begin.
        scratch.record_mac_child(attempt, stage, child.id().ok_or(Error::MacAction)?)?;
        let mut input = child.stdin.take().ok_or(Error::MacAction)?;
        let mut output = BufReader::new(child.stdout.take().ok_or(Error::MacAction)?)
            .take(MAC_REPLY_LIMIT_BYTES as u64 + 1);
        let mut bytes = serde_json::to_vec(&body).map_err(|_| Error::Invalid)?;
        bytes.push(b'\n');
        let read = async {
            input
                .write_all(&bytes)
                .await
                .map_err(|_| Error::MacAction)?;
            input.flush().await.map_err(|_| Error::MacAction)?;
            let mut terminal = None;
            for _ in 0..128 {
                let mut line = Vec::new();
                let size = output
                    .read_until(b'\n', &mut line)
                    .await
                    .map_err(|_| Error::MacAction)?;
                if size == 0 {
                    break;
                }
                if output.limit() == 0 || line.last() != Some(&b'\n') || terminal.is_some() {
                    return Err(Error::MacAction);
                }
                let envelope: Value =
                    serde_json::from_slice(&line).map_err(|_| Error::MacAction)?;
                if envelope.as_object().is_none_or(|object| object.len() != 1) {
                    return Err(Error::MacAction);
                }
                if envelope["status"]
                    .as_str()
                    .is_some_and(|value| value.len() <= 512)
                {
                    continue;
                }
                // These two fixed sentences come from the action itself. Any other
                // text may quote the provider, so it stays private.
                match envelope["error"].as_str() {
                    Some("The provider returned no file changes.") => {
                        return Err(Error::NoChanges);
                    }
                    Some("The provider changed files outside the reviewed scope.") => {
                        return Err(Error::OutsideScope);
                    }
                    Some(_) => return Err(Error::MacAction),
                    None => {}
                }
                if !envelope["result"].is_object() {
                    return Err(Error::MacAction);
                }
                terminal = Some(envelope);
            }
            if !child.wait().await.map_err(|_| Error::MacAction)?.success() {
                return Err(Error::MacAction);
            }
            terminal.ok_or(Error::MacAction)
        };
        let result = tokio::select! {
            result = timeout(limit,read) => result.unwrap_or(Err(Error::TimedOut)),
            _ = cancel.wait() => Err(Error::Cancelled),
        };
        if result.is_err() {
            // EOF cancels the installed action's AbortController and lets it
            // dispose its provider process and temporary checkout.
            drop(input);
            if timeout(Duration::from_secs(2), child.wait()).await.is_err() {
                let _ = child.start_kill();
                let _ = timeout(Duration::from_secs(1), child.wait()).await;
            }
        }
        if child.try_wait().is_ok_and(|status| status.is_some()) {
            scratch.clear_mac_child(attempt, stage);
        }
        result
    }
}

fn parse_launcher(bytes: &[u8]) -> Result<(&str, &str), Error> {
    let text = std::str::from_utf8(bytes).map_err(|_| Error::MacAction)?;
    let mut lines = text.lines();
    let node = lines
        .next()
        .and_then(|line| line.strip_prefix("#!"))
        .filter(|line| {
            line.starts_with('/')
                && !line.contains(':')
                && !line.chars().any(|ch| ch.is_whitespace() || ch.is_control())
        })
        .ok_or(Error::MacAction)?;
    let settings = lines
        .next()
        .and_then(|line| line.strip_prefix("Object.assign(process.env,"))
        .and_then(|line| line.strip_suffix(");"))
        .ok_or(Error::MacAction)?;
    let object: Value = serde_json::from_str(settings).map_err(|_| Error::MacAction)?;
    if object
        .as_object()
        .is_none_or(|settings| !settings.is_empty())
    {
        // OpenClaw settings are outside the SDK assignment's execution scope.
        return Err(Error::MacAction);
    }
    let runner = lines
        .next()
        .and_then(|line| line.strip_prefix("import(\"./"))
        .and_then(|line| line.strip_suffix("/run.mjs\").then(m=>m.main());"))
        .ok_or(Error::MacAction)?;
    if lines.next().is_some()
        || runner.strip_prefix("runner.").is_none_or(|name| {
            name.is_empty() || name.len() > 32 || !name.bytes().all(|b| b.is_ascii_alphanumeric())
        })
    {
        return Err(Error::MacAction);
    }
    Ok((node, runner))
}

fn add_hash(hash: &mut Sha256, bytes: &[u8]) {
    hash.update((bytes.len() as u64).to_le_bytes());
    hash.update(bytes);
}

fn owner_directory(path: &Path) -> Result<fs::Metadata, Error> {
    let info = path.symlink_metadata().map_err(|_| Error::MacAction)?;
    if !info.is_dir() || info.mode() & 0o022 != 0 {
        return Err(Error::MacAction);
    }
    Ok(info)
}

fn read_owned(path: &Path, user: u32, cap: usize, executable: bool) -> Result<Vec<u8>, Error> {
    let data = path.symlink_metadata().map_err(|_| Error::MacAction)?;
    if !data.is_file()
        || data.uid() != user
        || data.mode() & 0o022 != 0
        || executable && data.mode() & 0o111 == 0
    {
        return Err(Error::MacAction);
    }
    scratch::bounded_read(path, cap).map_err(|_| Error::MacAction)
}

fn collect(
    root: &Path,
    relative: &Path,
    user: u32,
    remaining: &mut usize,
    files: &mut Vec<(PathBuf, Vec<u8>)>,
) -> Result<(), Error> {
    if owner_directory(&root.join(relative))?.uid() != user || relative.components().count() > 20 {
        return Err(Error::MacAction);
    }
    let mut entries = fs::read_dir(root.join(relative))
        .map_err(|_| Error::MacAction)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| Error::MacAction)?;
    entries.sort_by_key(fs::DirEntry::file_name);
    for entry in entries {
        if files.len() >= FILE_LIMIT {
            return Err(Error::MacAction);
        }
        let name = relative.join(entry.file_name());
        // npm shims are unused: this SDK selects the host's approved CLI.
        if name == Path::new("node_modules/.bin") {
            continue;
        }
        let kind = entry.file_type().map_err(|_| Error::MacAction)?;
        if kind.is_dir() {
            collect(root, &name, user, remaining, files)?;
        } else {
            let bytes = read_owned(&entry.path(), user, *remaining, false)?;
            *remaining -= bytes.len();
            files.push((name, bytes));
        }
    }
    Ok(())
}
