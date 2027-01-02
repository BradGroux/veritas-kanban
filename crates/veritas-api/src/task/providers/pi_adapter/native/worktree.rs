//! Host-approved worktree data. Git is used only for bounded read-only checks.
use super::*;
use std::os::unix::fs::MetadataExt;

const WORKTREE_CHECK: Duration = Duration::from_secs(3);
const LIMIT: u64 = 65_536;
const GIT_POLICY: &str = r#"(version 1)
(allow default)
(deny network* process-fork file-write*)
(allow file-write-data (literal "/dev/null"))"#;

pub(super) struct Worktree {
    root: PathBuf,
    revision: String,
}

pub(super) struct Destination {
    admin: PathBuf,
    revision: String,
}

impl Destination {
    pub(super) fn check(&self, binding: &Binding) -> Result<(), Failure> {
        use rustix::fs::{Mode, OFlags, open};
        if Binding::inspect(&binding.root)? != *binding {
            return Err(Failure::Changed);
        }
        let read_pointer = |path: &Path| {
            let file = open(
                path,
                OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
                Mode::empty(),
            )
            .map(File::from)
            .map_err(|_| Failure::Changed)?;
            if !file
                .metadata()
                .is_ok_and(|info| info.is_file() && info.len() <= 4096)
            {
                return Err(Failure::Changed);
            }
            let mut text = String::new();
            file.take(4097)
                .read_to_string(&mut text)
                .map_err(|_| Failure::Changed)?;
            if text.len() > 4096 {
                return Err(Failure::Changed);
            }
            Ok(text)
        };
        let pointer = read_pointer(&binding.root.join(".git"))?;
        let admin = pointer
            .strip_prefix("gitdir: ")
            .and_then(|text| text.strip_suffix('\n'))
            .ok_or(Failure::Changed)?;
        if binding
            .root
            .join(admin)
            .canonicalize()
            .map_err(|_| Failure::Changed)?
            != self.admin
            || read_pointer(&self.admin.join("HEAD"))? != format!("{}\n", self.revision)
        {
            return Err(Failure::Changed);
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Binding {
    pub(super) root: PathBuf,
    pub(super) identity: String,
}

impl Binding {
    pub(super) fn inspect(root: &Path) -> Result<Self, Failure> {
        let metadata = root.symlink_metadata().map_err(|_| Failure::Changed)?;
        if !metadata.is_dir()
            || metadata.uid() != rustix::process::geteuid().as_raw()
            || metadata.mode() & 0o022 != 0
            || root.canonicalize().map_err(|_| Failure::Changed)? != root
            || !root
                .join(".git")
                .symlink_metadata()
                .is_ok_and(|metadata| metadata.is_file())
        {
            return Err(Failure::Changed);
        }
        let agents = root.join(".agents");
        let skills = agents.join("skills");
        if skills.canonicalize().map_err(|_| Failure::Changed)? != skills
            || skills
                .read_dir()
                .map_err(|_| Failure::Changed)?
                .next()
                .is_some()
        {
            return Err(Failure::Changed);
        }
        Ok(Self {
            root: root.to_owned(),
            identity: format!("{}:{}", metadata.dev(), metadata.ino()),
        })
    }
}

impl Worktree {
    pub(super) fn new(root: PathBuf, revision: String, data: &Path) -> Option<Self> {
        let path = root.to_str()?;
        if !root.is_absolute()
            || !(2..=1024).contains(&path.len())
            || path.chars().any(|value| value.is_control())
            || !matches!(revision.len(), 40 | 64)
            || !revision
                .bytes()
                .all(|value| value.is_ascii_digit() || (b'a'..=b'f').contains(&value))
            || data.starts_with(&root)
            || root.starts_with(data)
        {
            return None;
        }
        Some(Self { root, revision })
    }

    pub(super) async fn check(&self) -> Result<Binding, Failure> {
        timeout(WORKTREE_CHECK, self.measure())
            .await
            .map_err(|_| Failure::Timeout)?
    }

    pub(super) async fn export_destination(
        &self,
        binding: &Binding,
    ) -> Result<Destination, Failure> {
        timeout(WORKTREE_CHECK, async {
            if self.measure().await? != *binding {
                return Err(Failure::Changed);
            }
            let bytes = self.git(&["rev-parse", "--absolute-git-dir"]).await?;
            let admin = std::str::from_utf8(&bytes)
                .ok()
                .and_then(|path| path.strip_suffix('\n'))
                .map(PathBuf::from)
                .ok_or(Failure::Changed)?;
            if !admin.is_absolute() || admin.canonicalize().map_err(|_| Failure::Changed)? != admin
            {
                return Err(Failure::Changed);
            }
            let destination = Destination {
                admin,
                revision: self.revision.clone(),
            };
            destination.check(binding)?;
            Ok(destination)
        })
        .await
        .map_err(|_| Failure::Timeout)?
    }

    async fn measure(&self) -> Result<Binding, Failure> {
        let before = Binding::inspect(&self.root)?;
        let state = self
            .git(&[
                "rev-parse",
                "--show-toplevel",
                "HEAD",
                "--abbrev-ref",
                "HEAD",
            ])
            .await?;
        if state != format!("{}\n{}\nHEAD\n", self.root.display(), self.revision).as_bytes() {
            return Err(Failure::Changed);
        }
        let list = self.git(&["worktree", "list", "--porcelain", "-z"]).await?;
        let root = format!("worktree {}", self.root.display());
        let head = format!("HEAD {}", self.revision);
        if !list
            .split(|byte| *byte == 0)
            .collect::<Vec<_>>()
            .split(|line| line.is_empty())
            .any(|record| {
                record.first() == Some(&root.as_bytes())
                    && record.contains(&head.as_bytes())
                    && record.contains(&b"detached".as_slice())
            })
        {
            return Err(Failure::Changed);
        }
        let status = self
            .git(&[
                "status",
                "--porcelain=v1",
                "-z",
                "--untracked-files=all",
                "--ignored=matching",
                "--ignore-submodules=none",
            ])
            .await?;
        let ignored_boundary = matches!(
            status.as_slice(),
            b"!! .agents/\0" | b"!! .agents/skills/\0"
        ) && self
            .root
            .join(".agents")
            .read_dir()
            .map_err(|_| Failure::Changed)?
            .count()
            == 1;
        if (!status.is_empty() && !ignored_boundary) || before != Binding::inspect(&self.root)? {
            return Err(Failure::Changed);
        }
        Ok(before)
    }

    async fn git(&self, args: &[&str]) -> Result<Vec<u8>, Failure> {
        let mut child = Command::new(SANDBOX)
            .args([
                "-p",
                GIT_POLICY,
                "/usr/bin/git",
                "--no-replace-objects",
                "-c",
                "core.fsmonitor=false",
                "-c",
                "core.hooksPath=/dev/null",
            ])
            .args(args)
            .current_dir(&self.root)
            .env_clear()
            .env("PATH", "/usr/bin:/bin")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_NO_LAZY_FETCH", "1")
            .env("GIT_TERMINAL_PROMPT", "0")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|_| Failure::Unavailable)?;
        let mut result = Vec::new();
        child
            .stdout
            .take()
            .ok_or(Failure::Unavailable)?
            .take(LIMIT + 1)
            .read_to_end(&mut result)
            .await
            .map_err(|_| Failure::Changed)?;
        if result.len() as u64 > LIMIT
            || !child.wait().await.map_err(|_| Failure::Changed)?.success()
        {
            return Err(Failure::Changed);
        }
        Ok(result)
    }
}
