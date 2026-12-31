use rustix::fs::{self, AtFlags, Mode, OFlags, RenameFlags};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs::{File, OpenOptions},
    io::{self, Read, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
};
use tempfile::{Builder, TempDir};

pub(super) fn safe_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 80
        && name
            .bytes()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == b'-' || ch == b'_')
}

pub(super) fn destination_parent(path: &Path) -> Result<PathBuf, String> {
    std::fs::canonicalize(path)
        .ok()
        .filter(|path| path.is_dir())
        .ok_or_else(|| "Choose an accessible destination folder.".into())
}

pub(super) fn create_private(path: &Path) -> io::Result<PathBuf> {
    std::fs::DirBuilder::new()
        .mode(0o700)
        .recursive(true)
        .create(path)?;
    private_folder(path)?;
    std::fs::canonicalize(path)
}

pub(super) fn private_folder(path: &Path) -> io::Result<()> {
    let data = path.symlink_metadata()?;
    if data.is_dir() && same_user(&data) && data.mode() & 0o077 == 0 {
        Ok(())
    } else {
        Err(io::ErrorKind::PermissionDenied.into())
    }
}

pub(super) fn staging(parent: &Path, prefix: &str) -> io::Result<TempDir> {
    Builder::new()
        .prefix(prefix)
        .rand_bytes(6)
        .permissions(std::fs::Permissions::from_mode(0o700))
        .tempdir_in(parent)
}

pub(super) fn json(data: &Value) -> Result<Vec<u8>, String> {
    serde_json::to_vec_pretty(data).map_err(|_| "Cannot write the recording metadata.".into())
}

pub(super) fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

pub(super) fn write(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = OpenOptions::new()
        .mode(0o600)
        .create_new(true)
        .write(true)
        .open(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

pub(super) fn read_private(path: &Path, max: usize) -> io::Result<Vec<u8>> {
    read_regular(path, max, true)
}

pub(super) fn read_frame(path: &Path, max: usize) -> io::Result<Vec<u8>> {
    read_regular(path, max, false)
}

fn read_regular(path: &Path, max: usize, private: bool) -> io::Result<Vec<u8>> {
    let file = File::from(fs::open(
        path,
        OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
        Mode::empty(),
    )?);
    let data = file.metadata()?;
    if !data.is_file()
        || !same_user(&data)
        || private && data.mode() & 0o077 != 0
        || data.nlink() != 1
        || data.len() > max as u64
    {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let mut bytes = Vec::new();
    file.take(max as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > max {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok(bytes)
}

pub(super) fn same_user(data: &std::fs::Metadata) -> bool {
    data.uid() == rustix::process::geteuid().as_raw()
}

pub(super) fn publish(stage: TempDir, parent: &Path, prefix: &str) -> io::Result<PathBuf> {
    let stage_name = stage
        .path()
        .file_name()
        .ok_or(io::ErrorKind::InvalidInput)?;
    let name = stage_name.to_str().ok_or(io::ErrorKind::InvalidInput)?;
    let suffix = name
        .get(
            name.len()
                .checked_sub(6)
                .ok_or(io::ErrorKind::InvalidInput)?..,
        )
        .ok_or(io::ErrorKind::InvalidInput)?;
    let destination = format!("{prefix}-{suffix}");
    let dir = fs::open(
        parent,
        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
        Mode::empty(),
    )?;
    let staged = fs::openat(
        &dir,
        stage_name,
        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
        Mode::empty(),
    )?;
    fs::fsync(&staged)?;
    if fs::statat(&dir, stage_name, AtFlags::SYMLINK_NOFOLLOW)?.st_ino != fs::fstat(&staged)?.st_ino
    {
        return Err(io::ErrorKind::InvalidData.into());
    }
    fs::renameat_with(
        &dir,
        stage_name,
        &dir,
        destination.as_str(),
        RenameFlags::NOREPLACE,
    )?;
    // The rename is the publication point. After it succeeds, do not report a
    // retryable save failure or remove a folder another reader can now open.
    let _ = fs::fsync(&dir);
    let _ = stage.keep();
    Ok(parent.join(destination))
}
