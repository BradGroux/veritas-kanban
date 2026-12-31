//! Hold the directory lock for the life of each native writer. Supporting
//! operators must stop the service before changing enrollment or credentials.
use super::*;
use std::{fs::File, time::Instant};

impl Store {
    pub fn writer_lock(&self) -> Result<File, Error> {
        let file = File::open(&self.directory).map_err(|_| Error::DirectoryUnavailable)?;
        let start = Instant::now();
        loop {
            match file.try_lock() {
                Ok(()) => return Ok(file),
                Err(fs::TryLockError::WouldBlock) if start.elapsed() < BUSY_TIMEOUT => {
                    std::thread::sleep(Duration::from_millis(10))
                }
                Err(fs::TryLockError::WouldBlock) => return Err(Error::Busy),
                Err(_) => return Err(Error::DirectoryUnavailable),
            }
        }
    }

    /// Run before starting a schema-changing transaction with no other writers.
    /// Never reuse or overwrite a previous backup after an interrupted upgrade.
    pub fn snapshot_before_upgrade(&self) -> Result<Option<PathBuf>, Error> {
        let db = connect(
            &self.directory.join(DATABASE),
            OpenFlags::SQLITE_OPEN_READ_ONLY,
        )?;
        let version: i64 = db
            .pragma_query_value(None, "user_version", |r| r.get(0))
            .map_err(sqlite_error)?;
        if version == VERSION {
            return Ok(None);
        }
        if !(1..VERSION).contains(&version) {
            return Err(Error::UnsupportedVersion);
        }
        let stage = tempfile::Builder::new()
            .prefix(".upgrade-")
            .tempfile_in(&self.directory)
            .map_err(|_| Error::StoreUnavailable)?;
        db.backup("main", stage.path(), None::<fn(rusqlite::backup::Progress)>)
            .map_err(sqlite_error)?;
        let copy = connect(stage.path(), OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let check: String = copy
            .query_row("PRAGMA quick_check", [], |r| r.get(0))
            .map_err(sqlite_error)?;
        if check != "ok" {
            return Err(Error::InvalidIdentity);
        }
        drop(copy);
        stage
            .as_file()
            .sync_all()
            .map_err(|_| Error::StoreUnavailable)?;
        let path = self.directory.join(format!(
            "before-schema-{version}-{}.sqlite",
            uuid::Uuid::new_v4()
        ));
        stage
            .persist_noclobber(&path)
            .map_err(|_| Error::StoreUnavailable)?;
        File::open(&self.directory)
            .and_then(|d| d.sync_all())
            .map_err(|_| Error::StoreUnavailable)?;
        Ok(Some(path))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn operator_exclusion_and_original_schema_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();
        let lock = store.writer_lock().unwrap();
        assert_eq!(store.writer_lock().unwrap_err(), Error::Busy);
        assert!(store.snapshot_before_upgrade().unwrap().is_none());
        let db = connect(
            &store.directory.join(DATABASE),
            OpenFlags::SQLITE_OPEN_READ_WRITE,
        )
        .unwrap();
        db.pragma_update(None, "user_version", VERSION - 1).unwrap();
        let file = store.snapshot_before_upgrade().unwrap().unwrap();
        assert!(private_file_exists(&file).unwrap());
        db.pragma_update(None, "user_version", VERSION).unwrap();
        let backup = connect(&file, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        assert_eq!(
            backup
                .pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
                .unwrap(),
            VERSION - 1
        );
        drop(lock);
        assert!(store.writer_lock().is_ok());
    }
}
