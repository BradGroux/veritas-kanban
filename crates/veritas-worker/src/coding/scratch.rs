use std::{
    fs::{self, DirBuilder, File, OpenOptions},
    io::{Read, Write},
    os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize, de::DeserializeOwned};
use uuid::Uuid;

use super::{
    Approval, Authorization, Error, Evidence, LIMITS, MAX_LOG, MAX_PATCH, Preflight,
    evidence_digest,
    git::{Checkout, full_revision},
    valid_relative,
};

const EVIDENCE_LIMIT: usize = MAX_PATCH * 7 + MAX_LOG + 16384;
const RECORDS: [&str; 6] = [
    "authorization",
    "started",
    "evidence",
    "approval",
    "apply-intent",
    "applied",
];

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SavedAuthorization {
    checkout: Checkout,
    review: Preflight,
}

#[derive(Clone)]
pub struct Scratch {
    path: PathBuf,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recovery {
    pub removed_checkout: bool,
    pub has_evidence: bool,
    pub apply_needs_reconciliation: bool,
}

impl Scratch {
    pub fn open(directory: &Path) -> Result<Self, Error> {
        let mut builder = DirBuilder::new();
        builder.recursive(true).mode(0o700);
        builder.create(directory).map_err(|_| Error::Scratch)?;
        Self::open_existing(directory)
    }

    pub fn open_existing(directory: &Path) -> Result<Self, Error> {
        private_directory(directory)?;
        let path = directory.canonicalize().map_err(|_| Error::Scratch)?;
        Ok(Self { path })
    }

    fn artifact(&self, id: Uuid, kind: &str) -> PathBuf {
        self.path.join(format!("{id}.{kind}"))
    }

    pub(super) fn claim(&self, id: Uuid) -> Result<Claim, Error> {
        private_directory(&self.path)?;
        if id.is_nil() {
            return Err(Error::Invalid);
        }
        let lock = self.artifact(id, "lock");
        if let Ok(meta) = fs::symlink_metadata(&lock)
            && (!meta.is_file() || meta.permissions().mode() & 0o077 != 0)
        {
            return Err(Error::Scratch);
        }
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .open(&lock)
            .map_err(|_| Error::Scratch)?;
        file.try_lock().map_err(|_| Error::Busy)?;
        Ok(Claim {
            lock: file,
            checkout: self.artifact(id, "work"),
        })
    }

    pub(super) fn touched(&self, id: Uuid) -> Result<bool, Error> {
        Ok(present(&self.artifact(id, "started"))? || present(&self.artifact(id, "evidence"))?)
    }

    pub(super) fn start(&self, review: &Preflight) -> Result<(), Error> {
        self.publish(review.attempt, "started", review)
    }

    /// Persist the authorization obtained by comparing the operator's review
    /// against the currently selected checkout.
    pub fn save_authorization(&self, authorization: &Authorization) -> Result<(), Error> {
        let id = authorization.review.attempt;
        let _guard = self.claim(id)?;
        let saved = SavedAuthorization {
            checkout: authorization.checkout.clone(),
            review: authorization.review.clone(),
        };
        self.publish(id, "authorization", &saved)
    }

    /// Read the private local operator record. Execute and apply independently
    /// recheck the physical destination before any effect.
    pub fn read_authorization(&self, id: Uuid) -> Result<Authorization, Error> {
        let SavedAuthorization { checkout, review } = self
            .read(id, "authorization")
            .map_err(|_| Error::Approval)?;
        if review.attempt != id
            || id.is_nil()
            || review.workspace.is_nil()
            || review.actor.is_nil()
            || !checkout.root.is_absolute()
            || !full_revision(&review.revision)
            || checkout.revision != review.revision
            || checkout.digest()? != review.destination
            || checkout.linked != review.linked
            || checkout.branch.is_none() != review.detached
            || review.verification.label() != review.command
            || review.profile.action_command() != review.action_command.as_deref()
            || review.limits != LIMITS
            || review.allowed_paths.is_empty()
            || review.allowed_paths.len() > 32
            || !review.allowed_paths.iter().all(|path| valid_relative(path))
        {
            return Err(Error::Approval);
        }
        Ok(Authorization { checkout, review })
    }

    pub fn read_evidence(&self, id: Uuid) -> Result<Evidence, Error> {
        let evidence: Evidence = self.read(id, "evidence").map_err(|_| Error::Evidence)?;
        if evidence.attempt != id || evidence.digest != evidence_digest(&evidence)? {
            return Err(Error::Evidence);
        }
        Ok(evidence)
    }

    pub fn read_approval(&self, id: Uuid) -> Result<Approval, Error> {
        let approval: Approval = self.read(id, "approval").map_err(|_| Error::Approval)?;
        if id.is_nil() || approval.attempt != id || approval.reviewer.is_nil() {
            return Err(Error::Approval);
        }
        Ok(approval)
    }

    pub(super) fn publish_evidence(&self, evidence: &Evidence) -> Result<(), Error> {
        self.publish(evidence.attempt, "evidence", evidence)
    }
    pub(super) fn publish_approval(&self, approval: &Approval) -> Result<(), Error> {
        self.publish(approval.attempt, "approval", approval)
    }
    pub(super) fn publish_intent(&self, approval: &Approval) -> Result<(), Error> {
        self.publish(approval.attempt, "apply-intent", approval)
    }
    pub(super) fn publish_applied(&self, approval: &Approval) -> Result<(), Error> {
        self.publish(approval.attempt, "applied", approval)
    }
    pub(super) fn apply_started(&self, id: Uuid) -> Result<bool, Error> {
        present(&self.artifact(id, "apply-intent"))
    }

    pub fn recover(&self, id: Uuid) -> Result<Recovery, Error> {
        let claim = self.claim(id)?;
        let removed_checkout = present(claim.path())?;
        if removed_checkout {
            let started: Preflight = self.read(id, "started")?;
            if started.attempt != id {
                return Err(Error::Scratch);
            }
            private_directory(claim.path())?;
            fs::remove_dir_all(claim.path()).map_err(|_| Error::Scratch)?;
        }
        for kind in RECORDS {
            let part = self.artifact(id, &format!("{kind}.part"));
            match fs::symlink_metadata(&part) {
                Ok(info) if info.is_file() && info.permissions().mode() & 0o077 == 0 => {
                    fs::remove_file(part).map_err(|_| Error::Scratch)?
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                _ => return Err(Error::Scratch),
            }
        }
        Ok(Recovery {
            removed_checkout,
            has_evidence: present(&self.artifact(id, "evidence"))?,
            apply_needs_reconciliation: self.apply_started(id)?
                && !present(&self.artifact(id, "applied"))?,
        })
    }

    fn read<T: DeserializeOwned>(&self, id: Uuid, kind: &str) -> Result<T, Error> {
        private_directory(&self.path)?;
        let path = self.artifact(id, kind);
        let info = fs::symlink_metadata(&path).map_err(|_| Error::Scratch)?;
        if info.permissions().mode() & 0o077 != 0 {
            return Err(Error::Scratch);
        }
        let bytes = bounded_read(&path, EVIDENCE_LIMIT)?;
        serde_json::from_slice(&bytes).map_err(|_| Error::Scratch)
    }

    fn publish<T: Serialize>(&self, id: Uuid, kind: &str, value: &T) -> Result<(), Error> {
        let bytes = serde_json::to_vec(value).map_err(|_| Error::Scratch)?;
        if bytes.len() > EVIDENCE_LIMIT {
            return Err(Error::Scratch);
        }
        let final_path = self.artifact(id, kind);
        let temporary = self.artifact(id, &format!("{kind}.part"));
        write_private(&temporary, &bytes)?;
        let result = match fs::hard_link(&temporary, &final_path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                if bounded_read(&final_path, EVIDENCE_LIMIT).is_ok_and(|prior| prior == bytes) {
                    Ok(())
                } else {
                    Err(Error::Evidence)
                }
            }
            Err(_) => Err(Error::Scratch),
        };
        let cleanup = fs::remove_file(&temporary).map_err(|_| Error::Scratch);
        result.and(cleanup)?;
        File::open(&self.path)
            .and_then(|directory| directory.sync_all())
            .map_err(|_| Error::Scratch)
    }
}

pub(super) struct Claim {
    lock: File,
    checkout: PathBuf,
}
impl Drop for Claim {
    fn drop(&mut self) {
        let _ = self.lock.unlock();
    }
}
impl Claim {
    pub(super) fn path(&self) -> &Path {
        &self.checkout
    }
    pub(super) fn create_checkout(&self) -> Result<CheckoutDir, Error> {
        let mut builder = DirBuilder::new();
        builder.mode(0o700);
        builder.create(&self.checkout).map_err(|_| Error::Scratch)?;
        Ok(CheckoutDir {
            path: self.checkout.clone(),
        })
    }
}
pub(super) struct CheckoutDir {
    path: PathBuf,
}
impl CheckoutDir {
    pub(super) fn path(&self) -> &Path {
        &self.path
    }
    pub(super) fn remove(self) -> Result<(), Error> {
        fs::remove_dir_all(&self.path).map_err(|_| Error::Scratch)
    }
}
impl Drop for CheckoutDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn present(path: &Path) -> Result<bool, Error> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err(Error::Scratch),
    }
}

fn private_directory(path: &Path) -> Result<(), Error> {
    let info = fs::symlink_metadata(path).map_err(|_| Error::Scratch)?;
    if !info.is_dir() || info.permissions().mode() & 0o077 != 0 {
        return Err(Error::Scratch);
    }
    Ok(())
}

pub(super) fn bounded_read(path: &Path, cap: usize) -> Result<Vec<u8>, Error> {
    let info = fs::symlink_metadata(path).map_err(|_| Error::Scratch)?;
    if !info.is_file() || info.len() > cap as u64 {
        return Err(Error::Scratch);
    }
    let mut data = Vec::new();
    File::open(path)
        .map_err(|_| Error::Scratch)?
        .take(cap as u64 + 1)
        .read_to_end(&mut data)
        .map_err(|_| Error::Scratch)?;
    if data.len() > cap {
        return Err(Error::Scratch);
    }
    Ok(data)
}

pub(super) fn write_private(path: &Path, bytes: &[u8]) -> Result<(), Error> {
    let mut file = OpenOptions::new()
        .mode(0o600)
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|_| Error::Scratch)?;
    let result = file.write_all(bytes).and_then(|()| file.sync_all());
    if result.is_err() {
        drop(file);
        let _ = fs::remove_file(path);
    }
    result.map_err(|_| Error::Scratch)
}
