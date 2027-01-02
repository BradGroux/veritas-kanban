use std::{
    env,
    fs::{self, DirBuilder, OpenOptions},
    os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt},
    path::PathBuf,
    time::Duration,
};

use rusqlite::{Connection, OptionalExtension, params};

const OPEN: &str = "Could not open the private rehearsal receipts.";
const STALE: &str = "Check the latest receipt.";

pub(super) struct Row {
    pub edition: String,
    pub next: usize,
    pub pending: bool,
}

pub(super) struct Receipts(Connection);

impl Receipts {
    pub(super) fn open() -> Result<Self, String> {
        let home = env::var_os("HOME")
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .ok_or(OPEN)?;
        let directory = home.join(".veritas-browser-work");
        let created = DirBuilder::new().mode(0o700).create(&directory);
        if created.is_err_and(|error| error.kind() != std::io::ErrorKind::AlreadyExists) {
            return Err(OPEN.into());
        }
        let metadata = fs::symlink_metadata(&directory).map_err(|_| OPEN)?;
        if !metadata.is_dir() || metadata.permissions().mode() & 0o077 != 0 {
            return Err(OPEN.into());
        }
        let path = directory.join("receipts.sqlite");
        let opened = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(&path);
        if opened.is_err_and(|error| error.kind() != std::io::ErrorKind::AlreadyExists) {
            return Err(OPEN.into());
        }
        if !fs::symlink_metadata(&path).is_ok_and(|metadata| metadata.is_file()) {
            return Err(OPEN.into());
        }
        let db = Connection::open(path).map_err(|_| OPEN)?;
        db.busy_timeout(Duration::from_millis(2000))
            .map_err(|_| OPEN)?;
        db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL;
            CREATE TABLE IF NOT EXISTS browser_receipts(id TEXT PRIMARY KEY, edition TEXT, next INTEGER, pending INTEGER);")
            .map_err(|_| OPEN)?;
        Ok(Self(db))
    }

    pub(super) fn read(&self, key: &str, edition: &str) -> Result<Row, String> {
        Ok(self
            .0
            .query_row(
                "SELECT edition,next,pending FROM browser_receipts WHERE id=?",
                [key],
                |row| {
                    Ok(Row {
                        edition: row.get(0)?,
                        next: row.get::<_, u32>(1)? as usize,
                        pending: row.get(2)?,
                    })
                },
            )
            .optional()
            .map_err(|_| OPEN)?
            .unwrap_or_else(|| Row {
                edition: edition.into(),
                next: 0,
                pending: false,
            }))
    }

    pub(super) fn begin(&self, key: &str, row: &Row) -> Result<(), String> {
        let tx = self.0.unchecked_transaction().map_err(|_| STALE)?;
        tx.execute(
            "INSERT OR IGNORE INTO browser_receipts VALUES(?,?,0,0)",
            params![key, row.edition],
        )
        .map_err(|_| STALE)?;
        let updated = tx.execute("UPDATE browser_receipts SET pending=1 WHERE id=? AND edition=? AND next=? AND pending=0",
            params![key,row.edition,row.next as i64]).map_err(|_| STALE)?;
        if updated != 1 {
            return Err(STALE.into());
        }
        tx.commit().map_err(|_| STALE.into())
    }

    pub(super) fn finish(&self, key: &str, row: &Row) -> Result<(), String> {
        let updated = self.0.execute("UPDATE browser_receipts SET next=next+1,pending=0 WHERE id=? AND edition=? AND next=? AND pending=1",
            params![key,row.edition,row.next as i64]).map_err(|_| STALE)?;
        if updated != 1 {
            return Err(STALE.into());
        }
        Ok(())
    }
}
