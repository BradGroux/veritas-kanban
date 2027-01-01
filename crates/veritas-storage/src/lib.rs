#![forbid(unsafe_code)]

mod maintenance;
mod pool;
mod schema;
pub mod task;

use std::fmt;
use std::fs::{self, DirBuilder};
use std::io;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, ErrorCode, OpenFlags};

use schema::VERSION;

const DATABASE: &str = "veritas-rust.sqlite";
const LEGACY_MARKERS: [&str; 3] = ["veritas.sqlite", "team-plan.json", ".restoring"];
const APPLICATION_ID: i64 = 0x5652_4b53;
const BUSY_TIMEOUT: Duration = Duration::from_millis(250);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Error {
    DirectoryUnavailable,
    LegacyData,
    StoreUnavailable,
    InvalidIdentity,
    UnsupportedVersion,
    NewerVersion,
    AlteredHistory,
    UpgradeRequired,
    Busy,
    Full,
    /// SQLite's extended result code. It identifies the cause without content.
    Sqlite(i32),
}

impl Error {
    /// A next step without paths, database text or workspace content.
    pub const fn message(self) -> &'static str {
        match self {
            Self::DirectoryUnavailable => "Choose an accessible, owner-controlled data directory.",
            Self::LegacyData => {
                "Legacy data requires a separate migration. Choose a new data directory."
            }
            Self::Full => "The disk is full. Nothing was saved. Free some space, then try again.",
            Self::StoreUnavailable | Self::Sqlite(_) => {
                "The native data store is unavailable. Check file permissions."
            }
            Self::InvalidIdentity => "The selected file is not a VERITAS native data store.",
            Self::UnsupportedVersion => "The native data store version is unsupported.",
            Self::NewerVersion => {
                "A newer VERITAS saved this workspace. Update VERITAS, then open it again."
            }
            Self::AlteredHistory => {
                "This workspace's upgrade history doesn't match this release. Nothing was changed. Open it with the VERITAS version that last used it, or restore a verified backup."
            }
            Self::UpgradeRequired => {
                "An earlier VERITAS saved this workspace. Run vk serve once to upgrade it, then try again."
            }
            Self::Busy => "The native data store is busy. Try again.",
        }
    }
}

impl fmt::Display for Error {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.message())
    }
}

impl std::error::Error for Error {}

/// A verified native store. Clones share idle connections. Each health check
/// opens its own read-only connection with a bounded busy wait.
#[derive(Clone)]
pub struct Store {
    client_label: String,
    directory: PathBuf,
    pool: pool::Pool,
}

impl Store {
    pub fn open(directory: &Path) -> Result<Self, Error> {
        let mut builder = DirBuilder::new();
        builder.recursive(true).mode(0o700);
        builder
            .create(directory)
            .map_err(|_| Error::DirectoryUnavailable)?;
        validate_directory(directory)?;
        let directory = directory
            .canonicalize()
            .map_err(|_| Error::DirectoryUnavailable)?;
        let store = Self {
            directory,
            client_label: "Browser".into(),
            pool: pool::Pool::default(),
        };
        reject_legacy(&store.directory)?;

        let path = store.directory.join(DATABASE);
        if !private_file_exists(&path)? {
            initialize(&store.directory, &path)?;
        }
        store.health()?;
        schema::check(&connect(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)?)?;
        Ok(store)
    }

    /// Canonical directory of this verified store.
    pub fn data_directory(&self) -> &Path {
        &self.directory
    }

    pub fn health(&self) -> Result<(), Error> {
        validate_directory(&self.directory)?;
        reject_legacy(&self.directory)?;
        let path = self.directory.join(DATABASE);
        if !private_file_exists(&path)? {
            return Err(Error::StoreUnavailable);
        }
        let connection = connect(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let application_id: i64 = connection
            .pragma_query_value(None, "application_id", |row| row.get(0))
            .map_err(sqlite_error)?;
        if application_id != APPLICATION_ID {
            return Err(Error::InvalidIdentity);
        }
        let version: i64 = connection
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .map_err(sqlite_error)?;
        supported(version)?;
        let singleton: i64 = connection
            .query_row("SELECT singleton FROM veritas_storage", [], |row| {
                row.get(0)
            })
            .map_err(sqlite_error)?;
        if singleton != 1 {
            return Err(Error::InvalidIdentity);
        }
        Ok(())
    }
}

fn supported(version: i64) -> Result<(), Error> {
    match version {
        1..=VERSION => Ok(()),
        n if n > VERSION => Err(Error::NewerVersion),
        _ => Err(Error::UnsupportedVersion),
    }
}

fn validate_directory(directory: &Path) -> Result<(), Error> {
    let metadata = fs::symlink_metadata(directory).map_err(|_| Error::DirectoryUnavailable)?;
    if !metadata.is_dir() || metadata.permissions().mode() & 0o022 != 0 {
        return Err(Error::DirectoryUnavailable);
    }
    Ok(())
}

fn reject_legacy(directory: &Path) -> Result<(), Error> {
    for marker in LEGACY_MARKERS {
        match fs::symlink_metadata(directory.join(marker)) {
            Ok(_) => return Err(Error::LegacyData),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return Err(Error::DirectoryUnavailable),
        }
    }
    Ok(())
}

fn private_file_exists(path: &Path) -> Result<bool, Error> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.is_file() && metadata.permissions().mode() & 0o077 == 0 => {
            Ok(true)
        }
        Ok(_) => Err(Error::StoreUnavailable),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err(Error::StoreUnavailable),
    }
}

fn initialize(directory: &Path, path: &Path) -> Result<(), Error> {
    // Stage a complete database beside the final path. A concurrent installer
    // can win publication. An interrupted install cannot publish an empty file.
    let staging = tempfile::Builder::new()
        .prefix(".veritas-rust-")
        .tempfile_in(directory)
        .map_err(|_| Error::StoreUnavailable)?;
    {
        let mut connection = connect(staging.path(), OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let transaction = connection.transaction().map_err(sqlite_error)?;
        transaction
            .pragma_update(None, "application_id", APPLICATION_ID)
            .map_err(sqlite_error)?;
        transaction
            .execute_batch(
                "CREATE TABLE veritas_storage (
                    singleton INTEGER PRIMARY KEY CHECK (singleton = 1)
                ) STRICT;
                INSERT INTO veritas_storage VALUES (1);",
            )
            .map_err(sqlite_error)?;
        schema::install(&transaction)?;
        transaction.commit().map_err(sqlite_error)?;
    }

    reject_legacy(directory)?;
    match fs::hard_link(staging.path(), path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(()),
        Err(_) => Err(Error::StoreUnavailable),
    }
}

fn connect(path: &Path, flags: OpenFlags) -> Result<Connection, Error> {
    let connection = Connection::open_with_flags(path, flags | OpenFlags::SQLITE_OPEN_NOFOLLOW)
        .map_err(sqlite_error)?;
    connection
        .busy_timeout(BUSY_TIMEOUT)
        .map_err(sqlite_error)?;
    Ok(connection)
}

fn sqlite_error(error: rusqlite::Error) -> Error {
    match error.sqlite_error().map(|error| error.code) {
        Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked) => Error::Busy,
        Some(ErrorCode::NotADatabase | ErrorCode::DatabaseCorrupt) => Error::InvalidIdentity,
        Some(ErrorCode::DiskFull) => Error::Full,
        Some(_) => error
            .sqlite_error()
            .map_or(Error::StoreUnavailable, |error| {
                Error::Sqlite(error.extended_code.get())
            }),
        None => Error::StoreUnavailable,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;
    use std::sync::{Arc, Barrier};
    use std::thread;
    use std::time::Instant;

    #[test]
    fn a_full_disk_and_other_failures_keep_their_cause() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE notes(body TEXT UNIQUE) STRICT; PRAGMA max_page_count=4;")
            .unwrap();
        let full = db.execute("INSERT INTO notes VALUES (hex(zeroblob(100000)))", []);
        assert_eq!(sqlite_error(full.unwrap_err()), Error::Full);
        db.execute("INSERT INTO notes VALUES ('once')", []).unwrap();
        let repeated = db.execute("INSERT INTO notes VALUES ('once')", []);
        assert_eq!(sqlite_error(repeated.unwrap_err()), Error::Sqlite(2067));
    }

    #[test]
    fn install_and_reopen_a_private_store() {
        let parent = tempfile::tempdir().unwrap();
        let directory = parent.path().join("new/workspace");
        let store = Store::open(&directory).unwrap();
        assert_eq!(store.health(), Ok(()));
        assert_eq!(
            fs::metadata(&directory).unwrap().permissions().mode() & 0o777,
            0o700
        );
        assert_eq!(
            fs::metadata(directory.join(DATABASE))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
        let cloned = store.clone();
        drop(store);
        assert_eq!(
            thread::spawn(move || cloned.health()).join().unwrap(),
            Ok(())
        );
        assert_eq!(Store::open(&directory).unwrap().health(), Ok(()));
    }

    #[test]
    fn concurrent_installs_publish_one_complete_store() {
        let parent = tempfile::tempdir().unwrap();
        let directory = parent.path().join("workspace");
        let started = Arc::new(Barrier::new(2));
        thread::scope(|scope| {
            let open = || {
                started.wait();
                Store::open(&directory).and_then(|store| store.health())
            };
            let first = scope.spawn(open);
            assert_eq!(open(), Ok(()));
            assert_eq!(first.join().unwrap(), Ok(()));
        });
        assert_eq!(fs::read_dir(&directory).unwrap().count(), 1);
    }

    #[test]
    fn legacy_files_and_dangling_markers_are_left_in_place() {
        for marker in LEGACY_MARKERS {
            let directory = tempfile::tempdir().unwrap();
            let path = directory.path().join(marker);
            fs::write(&path, b"retained reference").unwrap();
            assert_eq!(Store::open(directory.path()).err(), Some(Error::LegacyData));
            assert_eq!(fs::read(&path).unwrap(), b"retained reference");
            fs::remove_file(&path).unwrap();
            symlink(directory.path().join("missing"), &path).unwrap();
            assert_eq!(Store::open(directory.path()).err(), Some(Error::LegacyData));
            assert!(path.is_symlink());
            assert!(!directory.path().join(DATABASE).exists());
        }
    }

    #[test]
    fn foreign_empty_file_and_database_symlink_are_not_opened_for_initialization() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join(DATABASE);
        let mut options = fs::OpenOptions::new();
        use std::os::unix::fs::OpenOptionsExt;
        options.create_new(true).write(true).mode(0o600);
        drop(options.open(&path).unwrap());
        assert_eq!(
            Store::open(directory.path()).err(),
            Some(Error::InvalidIdentity)
        );
        assert_eq!(fs::metadata(&path).unwrap().len(), 0);

        fs::remove_file(&path).unwrap();
        let other = directory.path().join("other");
        fs::write(&other, b"foreign file").unwrap();
        symlink(&other, &path).unwrap();
        assert_eq!(
            Store::open(directory.path()).err(),
            Some(Error::StoreUnavailable)
        );
        assert_eq!(fs::read(&other).unwrap(), b"foreign file");
    }

    #[test]
    fn newer_version_is_rejected_without_rewriting_it() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::open(directory.path()).unwrap();
        let connection = connect(
            &store.directory.join(DATABASE),
            OpenFlags::SQLITE_OPEN_READ_WRITE,
        )
        .unwrap();
        connection
            .pragma_update(None, "user_version", VERSION + 1)
            .unwrap();
        assert_eq!(store.health(), Err(Error::NewerVersion));
        assert_eq!(
            Store::open(directory.path()).err(),
            Some(Error::NewerVersion)
        );
        let version: i64 = connection
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap();
        assert_eq!(version, VERSION + 1);
    }

    #[test]
    fn an_exclusive_lock_returns_redacted_busy_and_recovers() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::open(directory.path()).unwrap();
        let connection = connect(
            &store.directory.join(DATABASE),
            OpenFlags::SQLITE_OPEN_READ_WRITE,
        )
        .unwrap();
        connection.execute_batch("BEGIN EXCLUSIVE").unwrap();
        let start = Instant::now();
        let error = store.health().unwrap_err();
        assert_eq!(error, Error::Busy);
        assert!(start.elapsed() < Duration::from_secs(3));
        assert_eq!(
            error.to_string(),
            "The native data store is busy. Try again."
        );
        connection.execute_batch("ROLLBACK").unwrap();
        assert_eq!(store.health(), Ok(()));
    }
}
