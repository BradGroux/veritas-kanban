//! Private workspace Pi scratch roots. A host owns its root only while its
//! lease file is locked. Startup never removes a root held by another host.

use rustix::fs::{FlockOperation, Mode, OFlags, flock, open};
use std::{
    fs::{self, DirBuilder, File, Metadata, Permissions},
    io::{self, Read, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt},
    path::Path,
};

const DIRECTORY: &str = ".pi-runtime";
const PREFIX: &str = "host-";
const LEASE: &str = "lease.lock";
const MARKER: &[u8] = b"VERITAS Pi scratch v1\n";
const SUFFIX: usize = 12;

pub(super) struct Runtime {
    // Remove this host's scratch before releasing its ownership lock.
    directory: tempfile::TempDir,
    _lease: File,
}

impl Runtime {
    pub(super) fn open(data: &Path) -> io::Result<Self> {
        let root = data.join(DIRECTORY);
        match DirBuilder::new().mode(0o700).create(&root) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
        if !private_directory(&fs::symlink_metadata(&root)?) || root.canonicalize()? != root {
            return Err(io::ErrorKind::PermissionDenied.into());
        }

        let startup = lock_file(&root.join("startup.lock"), OFlags::CREATE)?;
        flock(&startup, FlockOperation::NonBlockingLockExclusive)?;
        for entry in root.read_dir()? {
            let entry = entry?;
            if entry.file_name().to_str().is_some_and(host_name) {
                reap(&entry.path())?;
            }
        }

        let directory = tempfile::Builder::new()
            .prefix(PREFIX)
            .rand_bytes(SUFFIX)
            .permissions(Permissions::from_mode(0o700))
            .tempdir_in(&root)?;
        let mut lease = lock_file(&directory.path().join(LEASE), OFlags::CREATE | OFlags::EXCL)?;
        lease.write_all(MARKER)?;
        flock(&lease, FlockOperation::NonBlockingLockExclusive)?;
        Ok(Self {
            directory,
            _lease: lease,
        })
    }

    pub(super) fn path(&self) -> &Path {
        self.directory.path()
    }
}

fn host_name(name: &str) -> bool {
    name.strip_prefix(PREFIX).is_some_and(|suffix| {
        suffix.len() == SUFFIX && suffix.bytes().all(|byte| byte.is_ascii_alphanumeric())
    })
}

fn private_directory(metadata: &Metadata) -> bool {
    metadata.is_dir()
        && metadata.uid() == rustix::process::geteuid().as_raw()
        && metadata.mode() & 0o077 == 0
}

fn lock_file(path: &Path, flags: OFlags) -> io::Result<File> {
    let file = File::from(open(
        path,
        OFlags::RDWR | OFlags::NONBLOCK | OFlags::NOFOLLOW | OFlags::CLOEXEC | flags,
        Mode::RUSR | Mode::WUSR,
    )?);
    let metadata = file.metadata()?;
    if !metadata.is_file()
        || metadata.uid() != rustix::process::geteuid().as_raw()
        || metadata.mode() & 0o077 != 0
        || metadata.nlink() != 1
    {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(file)
}

fn reap(path: &Path) -> io::Result<()> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    if !private_directory(&metadata) {
        return Ok(());
    }
    let lease = match lock_file(&path.join(LEASE), OFlags::empty()) {
        Ok(lease) => lease,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            // Recover an empty directory left before its lease was created.
            // The startup lock excludes another host still creating its lease.
            return match fs::remove_dir(path) {
                Ok(()) => Ok(()),
                Err(error)
                    if matches!(
                        error.kind(),
                        io::ErrorKind::NotFound | io::ErrorKind::DirectoryNotEmpty
                    ) =>
                {
                    Ok(())
                }
                Err(error) => Err(error),
            };
        }
        Err(_) => return Ok(()),
    };
    match flock(&lease, FlockOperation::NonBlockingLockExclusive) {
        Ok(()) => {}
        Err(rustix::io::Errno::WOULDBLOCK) => return Ok(()),
        Err(error) => return Err(error.into()),
    }
    let mut marker = Vec::new();
    (&lease)
        .take((MARKER.len() + 1) as u64)
        .read_to_end(&mut marker)?;
    if marker == MARKER {
        match fs::remove_dir_all(path) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn pi_scratch_startup_only_reaps_abandoned_marked_roots_in_its_workspace() {
        let left = tempfile::tempdir().unwrap();
        let right = tempfile::tempdir().unwrap();
        let left_data = left.path().canonicalize().unwrap();
        let right_data = right.path().canonicalize().unwrap();
        let original_mode = fs::symlink_metadata(&left_data).unwrap().mode();
        let first = Runtime::open(&left_data).unwrap();
        let other = Runtime::open(&right_data).unwrap();
        let root = left_data.join(DIRECTORY);
        let private = |name| {
            let path = root.join(name);
            DirBuilder::new().mode(0o700).create(&path).unwrap();
            path
        };
        let abandoned = Runtime::open(&left_data).unwrap();
        let abandoned_path = abandoned.directory.keep();
        drop(abandoned._lease);
        fs::write(abandoned_path.join("fixture"), b"abandoned").unwrap();
        let empty = private("host-000000000000");
        let foreign = private("host-111111111111");
        fs::write(foreign.join("fixture"), b"unmarked").unwrap();
        let alias = root.join("host-222222222222");
        symlink(other.path(), &alias).unwrap();

        let next = Runtime::open(&left_data).unwrap();
        assert!(next.path().is_dir() && first.path().is_dir() && other.path().is_dir());
        assert!(!abandoned_path.exists() && !empty.exists());
        assert_eq!(fs::read(foreign.join("fixture")).unwrap(), b"unmarked");
        assert!(fs::symlink_metadata(alias).unwrap().is_symlink());
        assert_eq!(
            fs::symlink_metadata(&left_data).unwrap().mode(),
            original_mode
        );
    }
}
