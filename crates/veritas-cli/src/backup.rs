use std::{
    env,
    ffi::OsString,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use veritas_storage::{Store, task::backup};
pub(super) fn run(args: &[OsString]) -> Result<(), String> {
    let report = match args {
        [action, file] if action == "backup" => {
            let directory = env::var_os("VERITAS_DATA")
                .map(PathBuf::from)
                .unwrap_or_else(|| ".data".into());
            if !directory.join("veritas-rust.sqlite").is_file() {
                return Err("Choose an existing native workspace using VERITAS_DATA.".into());
            }
            Store::open(&directory)
                .map_err(|e| e.to_string())?
                .backup(Path::new(file))
        }
        [action, file] if action == "verify" => backup::verify(Path::new(file)),
        [action, file, destination] if action == "restore" => {
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|_| "Invalid clock.")?
                .as_millis()
                .try_into()
                .map_err(|_| "Invalid clock.")?;
            backup::restore(Path::new(file), Path::new(destination), now)
        }
        _ => return Err("Use backup FILE, verify FILE or restore FILE NEW_DIRECTORY.".into()),
    }
    .map_err(|e| e.to_string())?;
    println!("{report}");
    Ok(())
}
