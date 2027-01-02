use std::{
    ffi::{OsStr, OsString},
    fs,
    os::unix::fs::{MetadataExt, PermissionsExt},
    path::{Path, PathBuf},
    process::Stdio,
};

use rustix::{
    fs::{Mode, OFlags},
    process::{Pid, Signal, kill_process_group, test_kill_process_group},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use tokio::{
    io::AsyncReadExt,
    process::{Child, Command},
    time::{Duration, Instant},
};

use super::{
    Cancellation, Error, GitCommit, MAX_CHECKOUT, MAX_PATCH, TIMEOUT, Tooling, valid_relative,
};

const GIT: &str = "/usr/bin/git";
const OUTPUT_LIMIT: u64 = 1_048_576;

pub(super) struct Deadline<'a> {
    end: Instant,
    cancel: &'a Cancellation,
}
impl<'a> Deadline<'a> {
    pub(super) fn new(cancel: &'a Cancellation) -> Self {
        Self {
            end: Instant::now() + TIMEOUT,
            cancel,
        }
    }
    fn check(&self) -> Result<(), Error> {
        self.cancel.check()?;
        if Instant::now() >= self.end {
            Err(Error::TimedOut)
        } else {
            Ok(())
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Checkout {
    pub(super) root: PathBuf,
    pub(super) revision: String,
    pub(super) linked: bool,
    pub(super) branch: Option<String>,
    root_id: (u64, u64),
    metadata_id: (u64, u64),
    common_id: (u64, u64),
}

impl Checkout {
    pub(super) fn digest(&self) -> Result<String, Error> {
        let record = json!([
            self.root,
            self.revision,
            self.linked,
            self.branch,
            self.root_id,
            self.metadata_id,
            self.common_id
        ]);
        let data = serde_json::to_vec(&record).map_err(|_| Error::Repository)?;
        Ok(format!("{:x}", Sha256::digest(data)))
    }

    /// Share a kernel lock across attempts, scratch roots and linked worktrees.
    /// Use the existing directory inode so a release never removes a lock file.
    pub(super) async fn lock_repository(
        &self,
        tooling: &Tooling,
        clean: bool,
        deadline: &Deadline<'_>,
    ) -> Result<fs::File, Error> {
        let (actual, common) = inspect_location(tooling, &self.root, clean, deadline).await?;
        if &actual != self {
            return Err(Error::Changed);
        }
        let directory = rustix::fs::open(
            &common,
            OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::empty(),
        )
        .map(fs::File::from)
        .map_err(|_| Error::Repository)?;
        let metadata = directory.metadata().map_err(|_| Error::Repository)?;
        if !metadata.is_dir() || (metadata.dev(), metadata.ino()) != self.common_id {
            return Err(Error::Changed);
        }
        match directory.try_lock() {
            Ok(()) => Ok(directory),
            Err(fs::TryLockError::WouldBlock) => Err(Error::Busy),
            Err(_) => Err(Error::Repository),
        }
    }
}

struct GitOutput {
    ok: bool,
    stdout: Vec<u8>,
}

async fn git(
    tooling: &Tooling,
    work: &Path,
    args: impl IntoIterator<Item = impl AsRef<OsStr>>,
    deadline: &Deadline<'_>,
) -> Result<GitOutput, Error> {
    deadline.check()?;
    if tooling.disabled
        || !fs::metadata(GIT)
            .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
    {
        return Err(Error::MissingGit);
    }
    let mut command = Command::new(GIT);
    command
        .args([
            "--no-pager",
            "--no-replace-objects",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.attributesfile=/dev/null",
            "-c",
            "core.quotePath=true",
            "-c",
            "core.autocrlf=false",
            "-c",
            "protocol.allow=never",
            "-c",
            "protocol.file.allow=always",
            "-c",
            "submodule.recurse=false",
        ])
        .args(args)
        .env_clear()
        .envs([
            ("PATH", "/usr/bin:/bin"),
            ("LANG", "C"),
            ("GIT_CONFIG_NOSYSTEM", "1"),
            ("GIT_CONFIG_GLOBAL", "/dev/null"),
            ("GIT_OPTIONAL_LOCKS", "0"),
            ("GIT_TERMINAL_PROMPT", "0"),
            ("GIT_NO_REPLACE_OBJECTS", "1"),
            ("GIT_NO_LAZY_FETCH", "1"),
        ])
        .current_dir(work);
    collect(command, deadline).await
}

/// Git starts helpers, such as index-pack during a clone. Keep them in one
/// process group so that stopping Git stops every writer.
struct ProcessGroup(Option<Pid>);
impl ProcessGroup {
    async fn stop(mut self, child: &mut Child) {
        let Some(group) = self.0.take() else { return };
        let _ = kill_process_group(group, Signal::KILL);
        let _ = child.kill().await;
        // A helper can outlive the parent for a moment. Wait until none is left,
        // so the caller can delete the checkout.
        let end = Instant::now() + Duration::from_secs(1);
        while test_kill_process_group(group).is_ok() && Instant::now() < end {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }
}
impl Drop for ProcessGroup {
    fn drop(&mut self) {
        if let Some(group) = self.0 {
            let _ = kill_process_group(group, Signal::KILL);
        }
    }
}

async fn collect(mut command: Command, deadline: &Deadline<'_>) -> Result<GitOutput, Error> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .process_group(0)
        .kill_on_drop(true);
    let mut child = command.spawn().map_err(|_| Error::MissingGit)?;
    let mut group = ProcessGroup(
        child
            .id()
            .and_then(|id| i32::try_from(id).ok())
            .and_then(Pid::from_raw),
    );
    let mut stdout = child
        .stdout
        .take()
        .ok_or(Error::Repository)?
        .take(OUTPUT_LIMIT + 1);
    let operation = async {
        let mut bytes = Vec::new();
        stdout
            .read_to_end(&mut bytes)
            .await
            .map_err(|_| Error::Repository)?;
        if bytes.len() as u64 > OUTPUT_LIMIT {
            return Err(Error::Patch);
        }
        let status = child.wait().await.map_err(|_| Error::Repository)?;
        Ok(GitOutput {
            ok: status.success(),
            stdout: bytes,
        })
    };
    let result = tokio::select! {
        result=operation=>result,
        _=tokio::time::sleep_until(deadline.end)=>Err(Error::TimedOut),
        _=deadline.cancel.wait()=>Err(Error::Cancelled),
    };
    if result.is_err() {
        group.stop(&mut child).await;
    } else {
        group.0 = None;
    }
    result
}

fn checked(output: GitOutput, error: Error) -> Result<Vec<u8>, Error> {
    if output.ok {
        Ok(output.stdout)
    } else {
        Err(error)
    }
}
fn string(bytes: Vec<u8>, error: Error) -> Result<String, Error> {
    String::from_utf8(bytes).map_err(|_| error)
}
fn id(path: &Path) -> Result<(u64, u64), Error> {
    let info = fs::symlink_metadata(path).map_err(|_| Error::Repository)?;
    if !info.is_dir() {
        return Err(Error::Repository);
    }
    Ok((info.dev(), info.ino()))
}

pub(super) fn full_revision(revision: &str) -> bool {
    matches!(revision.len(), 40 | 64)
        && revision
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}

async fn allowed_config(
    tooling: &Tooling,
    root: &Path,
    kind: &str,
    deadline: &Deadline<'_>,
) -> Result<(), Error> {
    let bytes = checked(
        git(
            tooling,
            root,
            [
                "config",
                kind,
                "--no-includes",
                "--null",
                "--name-only",
                "--list",
            ],
            deadline,
        )
        .await?,
        Error::Repository,
    )?;
    let config = string(bytes, Error::Repository)?;
    if config.split('\0').any(|key| {
        let key = key.to_ascii_lowercase();
        key.starts_with("filter.")
            || key.starts_with("include.")
            || key.starts_with("includeif.")
            || key == "uploadpack.packobjectshook"
            || key == "core.worktree"
    }) {
        return Err(Error::Repository);
    }
    Ok(())
}

pub(super) async fn inspect(
    tooling: &Tooling,
    repository: &Path,
    clean: bool,
    deadline: &Deadline<'_>,
) -> Result<Checkout, Error> {
    Ok(inspect_location(tooling, repository, clean, deadline)
        .await?
        .0)
}

async fn inspect_location(
    tooling: &Tooling,
    repository: &Path,
    clean: bool,
    deadline: &Deadline<'_>,
) -> Result<(Checkout, PathBuf), Error> {
    deadline.check()?;
    if !repository.is_absolute()
        || repository
            .to_str()
            .is_none_or(|value| value.chars().any(char::is_control))
    {
        return Err(Error::Repository);
    }
    let root = repository.canonicalize().map_err(|_| Error::Repository)?;
    let root_id = id(&root)?;
    let marker = root.join(".git");
    let marker_info = fs::symlink_metadata(&marker).map_err(|_| Error::Repository)?;
    if !marker_info.is_file() && !marker_info.is_dir() {
        return Err(Error::Repository);
    }
    allowed_config(tooling, &root, "--local", deadline).await?;
    let paths = checked(
        git(
            tooling,
            &root,
            [
                "rev-parse",
                "--path-format=absolute",
                "--show-toplevel",
                "--absolute-git-dir",
                "--git-common-dir",
            ],
            deadline,
        )
        .await?,
        Error::Repository,
    )?;
    let paths = string(paths, Error::Repository)?;
    let lines: Vec<_> = paths.lines().collect();
    let [top, administration, common] = lines.as_slice() else {
        return Err(Error::Repository);
    };
    let administration = PathBuf::from(administration);
    let common = PathBuf::from(common);
    if Path::new(top) != root
        || administration.canonicalize().ok().as_ref() != Some(&administration)
        || common.canonicalize().ok().as_ref() != Some(&common)
    {
        return Err(Error::Repository);
    }
    let linked = marker_info.is_file();
    if linked {
        let config = git(
            tooling,
            &root,
            [
                "config",
                "--local",
                "--no-includes",
                "--bool",
                "extensions.worktreeConfig",
            ],
            deadline,
        )
        .await?;
        if config.ok && config.stdout == b"true\n" {
            allowed_config(tooling, &root, "--worktree", deadline).await?;
        }
        if administration == common
            || administration.parent() != Some(common.join("worktrees").as_path())
        {
            return Err(Error::Repository);
        }
        let marker_backlink = administration.join("gitdir");
        let back =
            super::scratch::bounded_read(&marker_backlink, 4096).map_err(|_| Error::Repository)?;
        let back = PathBuf::from(string(back, Error::Repository)?.trim_end_matches(['\r', '\n']));
        let back = if back.is_absolute() {
            back
        } else {
            administration.join(back)
        };
        if back.canonicalize().ok().as_ref() != Some(&marker) {
            return Err(Error::Repository);
        }
        let list = checked(
            git(
                tooling,
                &root,
                ["worktree", "list", "--porcelain", "-z"],
                deadline,
            )
            .await?,
            Error::Repository,
        )?;
        if !string(list, Error::Repository)?.split('\0').any(|line| {
            line.strip_prefix("worktree ")
                .is_some_and(|path| Path::new(path) == root)
        }) {
            return Err(Error::Repository);
        }
    } else if administration != marker || common != marker {
        return Err(Error::Repository);
    }
    let revision = checked(
        git(
            tooling,
            &root,
            ["rev-parse", "--verify", "HEAD^{commit}"],
            deadline,
        )
        .await?,
        Error::Repository,
    )?;
    let revision = string(revision, Error::Repository)?.trim_end().to_owned();
    if !full_revision(&revision) {
        return Err(Error::Repository);
    }
    let symbolic = git(
        tooling,
        &root,
        ["symbolic-ref", "--quiet", "HEAD"],
        deadline,
    )
    .await?;
    let branch = if symbolic.ok {
        Some(
            string(symbolic.stdout, Error::Repository)?
                .trim_end()
                .to_owned(),
        )
    } else {
        None
    };
    if clean && !status(tooling, &root, deadline).await?.is_empty() {
        return Err(Error::Uncommitted);
    }
    let checkout = Checkout {
        root,
        revision,
        linked,
        branch,
        root_id,
        metadata_id: id(&administration)?,
        common_id: id(&common)?,
    };
    Ok((checkout, common))
}

async fn status(tooling: &Tooling, root: &Path, deadline: &Deadline<'_>) -> Result<Vec<u8>, Error> {
    checked(
        git(
            tooling,
            root,
            [
                "status",
                "--porcelain=v1",
                "-z",
                "--untracked-files=all",
                "--ignore-submodules=all",
                "--no-renames",
            ],
            deadline,
        )
        .await?,
        Error::Repository,
    )
}

pub(super) async fn only_staged(
    tooling: &Tooling,
    root: &Path,
    deadline: &Deadline<'_>,
) -> Result<bool, Error> {
    let status = status(tooling, root, deadline).await?;
    Ok(!status.is_empty()
        && status
            .split_terminator_bytes()
            .all(|row| row.len() > 3 && row[0] != b'?' && row[1] == b' '))
}

pub(super) async fn check_size(
    tooling: &Tooling,
    root: &Path,
    deadline: &Deadline<'_>,
) -> Result<(), Error> {
    let bytes = checked(
        git(
            tooling,
            root,
            ["ls-tree", "-r", "-l", "-z", "HEAD"],
            deadline,
        )
        .await?,
        Error::Repository,
    )?;
    let listing = string(bytes, Error::Repository)?;
    let mut total = 0_u64;
    for row in listing.split_terminator('\0') {
        let (metadata, _) = row.split_once('\t').ok_or(Error::Repository)?;
        let fields: Vec<_> = metadata.split_whitespace().collect();
        let [_, kind, _, size] = fields.as_slice() else {
            return Err(Error::Repository);
        };
        if *kind == "blob" {
            total = total
                .checked_add(size.parse::<u64>().map_err(|_| Error::Repository)?)
                .ok_or(Error::Scratch)?;
            if total > MAX_CHECKOUT {
                return Err(Error::Scratch);
            }
        }
    }
    Ok(())
}

pub(super) async fn index_digest(
    tooling: &Tooling,
    root: &Path,
    deadline: &Deadline<'_>,
) -> Result<String, Error> {
    let bytes = checked(
        git(tooling, root, ["ls-files", "--stage", "-z"], deadline).await?,
        Error::Patch,
    )?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

pub(super) async fn clone_checkout(
    tooling: &Tooling,
    checkout: &Checkout,
    root: &Path,
    deadline: &Deadline<'_>,
) -> Result<(), Error> {
    let destination = root.join("checkout");
    let mut args = [
        "clone",
        "--no-local",
        "--no-hardlinks",
        "--depth=1",
        "--single-branch",
        "--no-tags",
        "--no-checkout",
        "--template=",
        "--",
    ]
    .map(OsString::from)
    .to_vec();
    args.push(checkout.root.as_os_str().into());
    args.push(destination.as_os_str().into());
    checked(git(tooling, root, args, deadline).await?, Error::Repository)?;
    checked(
        git(
            tooling,
            &destination,
            ["remote", "remove", "origin"],
            deadline,
        )
        .await?,
        Error::Repository,
    )?;
    checked(
        git(
            tooling,
            &destination,
            ["checkout", "--detach", &checkout.revision, "--"],
            deadline,
        )
        .await?,
        Error::Changed,
    )?;
    let found = inspect(tooling, &destination, true, deadline).await?;
    if found.revision != checkout.revision || found.branch.is_some() {
        return Err(Error::Changed);
    }
    Ok(())
}

pub(super) async fn resolve_commit(
    tooling: &Tooling,
    root: &Path,
    id: &str,
    deadline: &Deadline<'_>,
) -> Result<GitCommit, Error> {
    let unavailable = Error::CommitRepositoryError;
    let disambiguate = format!("--disambiguate={}", id.to_ascii_lowercase());
    let bytes = git(tooling, root, ["rev-parse", &disambiguate], deadline)
        .await
        .map_err(|_| unavailable)?;
    let text = string(checked(bytes, unavailable)?, unavailable)?;
    let revision = classify_objects(&text)?.to_owned();
    let kind = git(tooling, root, ["cat-file", "-t", &revision], deadline)
        .await
        .map_err(|_| unavailable)?;
    if checked(kind, unavailable)? != b"commit\n" {
        return Err(Error::NotCommit);
    }
    let timestamp = git(
        tooling,
        root,
        [
            "show",
            "--no-patch",
            "--no-show-signature",
            "--no-notes",
            "--format=%cI",
            &revision,
            "--",
        ],
        deadline,
    )
    .await
    .map_err(|_| unavailable)?;
    let committed = commit_time(string(checked(timestamp, unavailable)?, unavailable)?.trim_end())?;
    Ok(GitCommit {
        revision,
        committed,
    })
}

fn commit_time(raw: &str) -> Result<String, Error> {
    // Git versions differ on the UTC spelling. The stored evidence uses a numeric offset.
    let committed = match raw.strip_suffix('Z') {
        Some(local) if local.len() == 19 => format!("{local}+00:00"),
        _ => raw.to_owned(),
    };
    let bytes = committed.as_bytes();
    if bytes.len() != 25
        || !bytes.iter().enumerate().all(|(i, byte)| match i {
            4 | 7 => *byte == b'-',
            10 => *byte == b'T',
            13 | 16 | 22 => *byte == b':',
            19 => matches!(*byte, b'+' | b'-'),
            _ => byte.is_ascii_digit(),
        })
    {
        return Err(Error::CommitTimeUnavailable);
    }
    Ok(committed)
}

fn classify_objects(text: &str) -> Result<&str, Error> {
    let mut ids = text.lines();
    let first = ids.next().ok_or(Error::NoMatchingObject)?;
    if ids.next().is_some() {
        return Err(Error::AmbiguousObject);
    }
    if !full_revision(first) {
        return Err(Error::NotCommit);
    }
    Ok(first)
}

pub(super) async fn validate_patch(
    tooling: &Tooling,
    root: &Path,
    file: &Path,
    allowed: &[PathBuf],
    deadline: &Deadline<'_>,
) -> Result<(), Error> {
    let patch = super::scratch::bounded_read(file, MAX_PATCH).map_err(|_| Error::Patch)?;
    let patch_text = std::str::from_utf8(&patch).map_err(|_| Error::Patch)?;
    if !patch_text.starts_with("diff --git ")
        || patch_text.contains('\0')
        || patch_text.lines().any(|line| {
            line == "GIT binary patch"
                || line.starts_with("Binary files ")
                || line.starts_with("old mode ")
                || line.starts_with("new mode ")
                || line.starts_with("rename ")
                || line.starts_with("copy ")
                || (line.starts_with("new file mode ") && line != "new file mode 100644")
                || (line.starts_with("deleted file mode ") && line != "deleted file mode 100644")
        })
    {
        return Err(Error::OutsideScope);
    }
    let stat_args = [
        OsStr::new("apply"),
        OsStr::new("--numstat"),
        OsStr::new("-z"),
        OsStr::new("--"),
        file.as_os_str(),
    ];
    let counts = checked(git(tooling, root, stat_args, deadline).await?, Error::Patch)?;
    let counts = string(counts, Error::Patch)?;
    let mut paths = std::collections::HashSet::new();
    for entry in counts.split_terminator('\0') {
        let mut parts = entry.splitn(3, '\t');
        let parsed = parts
            .next()
            .and_then(|add| add.parse::<usize>().ok())
            .is_some()
            && parts
                .next()
                .and_then(|delete| delete.parse::<usize>().ok())
                .is_some();
        let path = Path::new(parts.next().unwrap_or_default());
        if !parsed
            || !valid_relative(path)
            || !allowed.iter().any(|approved| approved == path)
            || !paths.insert(path)
        {
            return Err(Error::OutsideScope);
        }
        verify_target(root, path)?;
    }
    if paths.is_empty() {
        return Err(Error::Patch);
    }
    let check_args = [
        OsStr::new("apply"),
        OsStr::new("--check"),
        OsStr::new("--index"),
        OsStr::new("--whitespace=error"),
        OsStr::new("--"),
        file.as_os_str(),
    ];
    checked(
        git(tooling, root, check_args, deadline).await?,
        Error::Patch,
    )?;
    Ok(())
}

fn verify_target(root: &Path, target: &Path) -> Result<(), Error> {
    let mut path = root.to_path_buf();
    let mut parts = target.components().peekable();
    while let Some(piece) = parts.next() {
        path.push(piece.as_os_str());
        match fs::symlink_metadata(&path) {
            Ok(meta)
                if if parts.peek().is_some() {
                    meta.is_dir()
                } else {
                    meta.is_file() && meta.permissions().mode() & 0o111 == 0
                } => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => break,
            _ => return Err(Error::OutsideScope),
        }
    }
    Ok(())
}

pub(super) async fn apply(
    tooling: &Tooling,
    root: &Path,
    file: &Path,
    deadline: &Deadline<'_>,
) -> Result<(), Error> {
    let args = [
        OsStr::new("apply"),
        OsStr::new("--index"),
        OsStr::new("--whitespace=error"),
        OsStr::new("--"),
        file.as_os_str(),
    ];
    checked(git(tooling, root, args, deadline).await?, Error::Patch)?;
    Ok(())
}

pub(super) async fn diff(
    tooling: &Tooling,
    root: &Path,
    deadline: &Deadline<'_>,
) -> Result<String, Error> {
    let bytes = checked(
        git(
            tooling,
            root,
            [
                "diff",
                "--cached",
                "--binary",
                "--no-ext-diff",
                "--no-textconv",
                "--no-renames",
                "HEAD",
                "--",
            ],
            deadline,
        )
        .await?,
        Error::Patch,
    )?;
    if bytes.is_empty() || bytes.len() > MAX_PATCH {
        return Err(Error::Patch);
    }
    string(bytes, Error::Patch)
}

pub(super) async fn diff_check(
    tooling: &Tooling,
    root: &Path,
    deadline: &Deadline<'_>,
) -> Result<bool, Error> {
    Ok(git(
        tooling,
        root,
        [
            "diff",
            "--cached",
            "--check",
            "--no-ext-diff",
            "--no-textconv",
            "HEAD",
            "--",
        ],
        deadline,
    )
    .await?
    .ok)
}

trait NulFields {
    fn split_terminator_bytes(&self) -> impl Iterator<Item = &[u8]>;
}
impl NulFields for [u8] {
    fn split_terminator_bytes(&self) -> impl Iterator<Item = &[u8]> {
        self.strip_suffix(&[0])
            .unwrap_or(self)
            .split(|byte| *byte == 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cancelling_stops_helpers_before_the_checkout_is_removed() {
        let root = tempfile::tempdir().unwrap();
        let checkout = root.path().join("checkout");
        let mut command = Command::new("/bin/sh");
        // The parent waits while a helper keeps creating files, like a clone.
        command.current_dir(root.path()).args([
            "-c",
            "mkdir checkout; (i=0; while mkdir -p checkout/$i; do i=$((i+1)); done) & wait",
        ]);
        let cancel = Cancellation::default();
        let deadline = Deadline::new(&cancel);
        let stop = async {
            while !checkout.join("5").exists() {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
            cancel.cancel();
        };
        let (result, ()) = tokio::join!(collect(command, &deadline), stop);
        assert!(matches!(result, Err(Error::Cancelled)));
        fs::remove_dir_all(&checkout).unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!checkout.exists());
    }

    #[test]
    fn git_utc_spelling_preserves_the_stored_offset_format() {
        for zone in ["Z", "+00:00", "-06:00", "+05:30"] {
            let expected = if zone == "Z" { "+00:00" } else { zone };
            assert_eq!(
                commit_time(&format!("2025-01-06T01:02:03{zone}")).unwrap(),
                format!("2025-01-06T01:02:03{expected}")
            );
        }
        for suffix in ["", "z", "ZZ", "+00:00Z", "+0000"] {
            assert!(commit_time(&format!("2025-01-06T01:02:03{suffix}")).is_err());
        }
    }

    #[test]
    fn a_disambiguation_response_must_identify_exactly_one_object() {
        let one = "1111111111111111111111111111111111111111";
        let two = "1111222222222222222222222222222222222222";
        assert_eq!(classify_objects(""), Err(Error::NoMatchingObject));
        assert_eq!(
            classify_objects(&format!("{one}\n{two}\n")),
            Err(Error::AmbiguousObject)
        );
        assert_eq!(classify_objects(&format!("{one}\n")), Ok(one));
        assert_eq!(classify_objects("not-an-object"), Err(Error::NotCommit));
    }
}
