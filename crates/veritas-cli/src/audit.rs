use std::{
    env,
    ffi::OsString,
    path::{Path, PathBuf},
    process::ExitCode,
    time::{SystemTime, UNIX_EPOCH},
};
use veritas_storage::Store;

/// Exit 2 when the live history differs from the digest.
pub(super) fn run(args: &[OsString]) -> Result<ExitCode, String> {
    let [action, file] = args else {
        return Err("Use audit digest NEW_FILE or audit compare FILE.".into());
    };
    let directory = env::var_os("VERITAS_DATA").map_or_else(|| ".data".into(), PathBuf::from);
    if !directory.join("veritas-rust.sqlite").is_file() {
        return Err("Choose an existing native workspace using VERITAS_DATA.".into());
    }
    let store = Store::open(&directory).map_err(|e| e.to_string())?;
    let file = Path::new(file);
    let report = match action.to_str() {
        Some("digest") => {
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .ok()
                .and_then(|now| now.as_millis().try_into().ok())
                .ok_or("Invalid clock.")?;
            store.audit_digest(file, now)
        }
        Some("compare") => store.compare_audit(file),
        _ => return Err("Use audit digest NEW_FILE or audit compare FILE.".into()),
    }
    .map_err(|e| e.to_string())?;
    println!("{report}");
    Ok(if report["matches"] == false {
        ExitCode::from(2)
    } else {
        ExitCode::SUCCESS
    })
}
