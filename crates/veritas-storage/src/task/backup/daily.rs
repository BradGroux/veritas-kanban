//! Daily private copies. Rotate only verified archives of this workspace.
use super::*;
use std::sync::{Arc, Mutex};

#[derive(Default, Clone)]
pub struct Daily(Arc<Mutex<Status>>);
#[derive(Default)]
struct Status {
    last: Option<String>,
    error: bool,
}
impl Daily {
    pub fn check(&self, store: &Store, now: i64, force: bool) -> Result<Value> {
        let mut status = self.0.lock().map_err(|_| FAILED)?;
        let day = time::OffsetDateTime::from_unix_timestamp_nanos(i128::from(now) * 1_000_000)
            .map_err(|_| FAILED)?
            .date()
            .to_string();
        let db = store.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let (workspace,ready,restored):(String,bool,Option<i64>)=db.query_row(
            "SELECT id,EXISTS(SELECT 1 FROM preview_accounts WHERE slot=0 AND role='owner'),
            (SELECT max(at) FROM preview_identity_audit WHERE actor='operator' AND action='restore') FROM preview_workspace",
            [],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
        drop(db);
        if ready && (force || status.last.as_ref() != Some(&day) || status.error) {
            if save_daily(store, &workspace, &day).is_ok() {
                status.last = Some(day);
                status.error = false;
            } else {
                if !status.error {
                    eprintln!(
                        "Automatic backup or verification failed. Check the automatic-backups directory."
                    )
                }
                status.error = true;
            }
        }
        Ok(json!({"last":status.last,"error":status.error,"restoredAt":restored}))
    }
}
fn save_daily(store: &Store, workspace: &str, day: &str) -> Result<()> {
    let folder = store.directory.join("automatic-backups");
    if !folder.try_exists().map_err(|_| FAILED)? {
        DirBuilder::new()
            .mode(0o700)
            .create(&folder)
            .map_err(|_| FAILED)?;
        sync(&store.directory)?;
    }
    validate_directory(&folder)?;
    ensure(
        fs::symlink_metadata(&folder)
            .map_err(|_| FAILED)?
            .permissions()
            .mode()
            & 0o077
            == 0,
    )?;
    let path = folder.join(format!("{day}.vknative"));
    let report = if path.try_exists().map_err(|_| FAILED)? {
        verify(&path)?
    } else {
        store.backup(&path)?
    };
    ensure(report["workspace"] == workspace)?;
    let mut entries = vec![];
    for item in fs::read_dir(&folder).map_err(|_| FAILED)? {
        let item = item.map_err(|_| FAILED)?;
        let name = item.file_name();
        let Some(date) = name.to_str().and_then(|s| s.strip_suffix(".vknative")) else {
            continue;
        };
        if date.len() == 10
            && date <= day
            && date.bytes().enumerate().all(|(n, c)| {
                if n == 4 || n == 7 {
                    c == b'-'
                } else {
                    c.is_ascii_digit()
                }
            })
        {
            entries.push(item.path());
        }
    }
    entries.sort();
    for expired in entries.iter().rev().skip(7) {
        ensure(verify(expired)?["workspace"] == workspace)?;
        fs::remove_file(expired).map_err(|_| FAILED)?;
    }
    sync(&folder)
}
