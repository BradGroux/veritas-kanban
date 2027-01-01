//! Local operator commands. Publish the single-use key only after commit.
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    env,
    ffi::OsString,
    fs::{File, OpenOptions},
    io::Write,
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;
use veritas_storage::{Store, task::TaskError};
type Result<T> = std::result::Result<T, &'static str>;
const PLAN: &str = "Check the directory, team host, name, username and workspace ID.";
const KEY: &str = "Credentials changed but the private key file could not be saved. Stop the server and run the operator reset for this account.";
const BUSY: &str = "The workspace is busy. Wait for the current operation to finish and try again.";

fn now() -> Result<i64> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "Invalid system clock.")?
        .as_millis()
        .try_into()
        .map_err(|_| "Invalid system clock.")
}

fn issue() -> Result<(String, String)> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| "Cannot generate an enrollment key.")?;
    let code = URL_SAFE_NO_PAD.encode(bytes);
    let digest = format!("{:x}", Sha256::digest(code.as_bytes()));
    Ok((code, digest))
}

fn publish(path: &Path, contents: &str) -> std::io::Result<()> {
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)?;
    writeln!(file, "{contents}")?;
    file.sync_all()?;
    File::open(path.parent().unwrap_or(Path::new(".")))?.sync_all()
}

fn open(dir: &Path, create: bool) -> Result<(Store, File)> {
    if !create && !dir.join("veritas-rust.sqlite").is_file() {
        return Err(PLAN);
    }
    let store = Store::open(dir).map_err(|_| PLAN)?;
    let lock = store.writer_lock().map_err(|_| BUSY)?;
    store
        .snapshot_before_upgrade()
        .map_err(|_| "Cannot save the original database before upgrade.")?;
    store.preview_workspace().map_err(failure)?;
    Ok((store, lock))
}

fn failure(error: TaskError) -> &'static str {
    match error {
        TaskError::Storage(veritas_storage::Error::Busy) => BUSY,
        _ => PLAN,
    }
}

fn reset(username: &str) -> Result<Value> {
    let dir = PathBuf::from(
        env::var_os("VERITAS_DATA").ok_or("Set VERITAS_DATA to the existing workspace.")?,
    );
    let (store, _lock) = open(&dir, false)?;
    let (code, digest) = issue()?;
    store
        .preview_reset_credentials(username, &digest, now()?)
        .map_err(|error| match error {
            TaskError::Missing(_) => {
                "Account unavailable. Check the workspace and choose an active account."
            }
            other => failure(other),
        })?;
    let key = dir.join(format!("reset-{}.key", Uuid::new_v4()));
    publish(&key, &code).map_err(|_| KEY)?;
    Ok(json!({"keyFile":key}))
}

pub fn run(args: &[OsString]) -> Result<()> {
    let values = args
        .iter()
        .map(|s| s.to_str().ok_or(PLAN))
        .collect::<Result<Vec<_>>>()?;
    let result = match values.as_slice() {
        ["reset", username] => reset(username)?,
        ["plan-team", dir, host, name, user] => prepare(Path::new(dir), host, name, user, None)?,
        ["enroll-team", dir, host, name, user, id] => prepare(
            Path::new(dir),
            host,
            name,
            user,
            Some(Uuid::parse_str(id).map_err(|_| PLAN)?),
        )?,
        _ => return Err(super::HELP),
    };
    writeln!(std::io::stdout().lock(), "{result}")
        .map_err(|_| "Could not report the operator result. Check the workspace and key file before retrying.")
}

fn prepare(
    dir: &Path,
    host: &str,
    name: &str,
    username: &str,
    confirm: Option<Uuid>,
) -> Result<Value> {
    let (store, _lock) = open(dir, confirm.is_none())?;
    let team = if let Some(id) = confirm {
        let team = store.registered_team().map_err(failure)?.ok_or(PLAN)?;
        if team.workspace != id
            || team.host != host
            || team.name != name
            || team.username != username
        {
            return Err(PLAN);
        }
        team
    } else {
        store.plan_team(host, name, username).map_err(failure)?
    };
    let mut result = json!({"dir":dir,"workspace":team.workspace,"host":host,"name":name,"username":username,"status":"already enrolled"});
    if team.enrolled {
        return Ok(result);
    }
    result["status"] = json!("awaiting confirmation");
    if confirm.is_none() {
        return Ok(result);
    }
    let (code, digest) = issue()?;
    let backup = dir.join(format!("before-owner-{}.json", Uuid::new_v4()));
    let evidence = json!({"schema":1,"plan":team,"accounts":[],"revision":0,"board":null});
    publish(&backup, &evidence.to_string())
        .map_err(|_| "Cannot save the empty enrollment record.")?;
    match store.preview_enroll_team(team.workspace, host, name, username, &digest, now()?) {
        Ok(actor) if actor.id == team.owner => {}
        Err(TaskError::AlreadySetup) => {
            result["status"] = json!("already enrolled");
            return Ok(result);
        }
        Err(e) => return Err(failure(e)),
        _ => return Err(KEY),
    }
    let key = dir.join(format!("enrollment-{}.key", team.owner));
    publish(&key, &code).map_err(|_| KEY)?;
    result["status"] = json!("enrolled");
    result["backup"] = json!(backup);
    result["keyFile"] = json!(key);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    const HOST: &str = "host.fixture.ts.net";
    #[test]
    fn planned_owner_survives_key_file_failure_and_cannot_be_enrolled_twice() {
        let directory = tempfile::tempdir().unwrap();
        let dir = directory.path();
        let plan = prepare(dir, HOST, "Studio", "owner", None).unwrap();
        let workspace = Uuid::parse_str(plan["workspace"].as_str().unwrap()).unwrap();
        let store = Store::open(dir).unwrap();
        let reserved = store.registered_team().unwrap().unwrap();
        assert!(!reserved.enrolled);
        let file = dir.join(format!("enrollment-{}.key", reserved.owner));
        publish(&file, "keep").unwrap();
        assert_eq!(
            prepare(dir, HOST, "Studio", "owner", Some(workspace)),
            Err(KEY)
        );
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "keep\n");
        let retry = prepare(dir, HOST, "Studio", "owner", Some(workspace)).unwrap();
        assert_eq!(retry["status"], "already enrolled");
        assert!(retry.get("keyFile").is_none());
        assert_eq!(
            store.preview_authority_watermark().unwrap().owner,
            reserved.owner
        );
        assert!(prepare(dir, HOST, "Studio", "another", None).is_err());
        store
            .preview_reset_credentials("owner", "replacement digest", 10)
            .unwrap();
        assert!(
            store
                .preview_recover(
                    "owner",
                    "replacement digest",
                    "new hash",
                    "new recovery",
                    "session",
                    11,
                    1000
                )
                .is_ok()
        );
    }
}
