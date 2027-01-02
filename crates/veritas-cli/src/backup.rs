use std::{
    env,
    ffi::OsString,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use veritas_storage::{Store, task::backup};

const RESTORE: &str = "Use restore FILE NEW_DIRECTORY [--authority-from STOPPED_SOURCE_COPY | --model-approvals-from STOPPED_SOURCE_COPY].";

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
        [action, file, destination, options @ ..] if action == "restore" => {
            let mut restore = backup::RestoreOptions::default();
            match options {
                [] => (),
                [flag, directory] if flag == "--authority-from" => restore.authority_from = Some(Path::new(directory)),
                [flag, directory] if flag == "--model-approvals-from" => restore.model_approvals_from = Some(Path::new(directory)),
                _ => return Err(RESTORE.into()),
            }
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|_| "Invalid clock.")?
                .as_millis()
                .try_into()
                .map_err(|_| "Invalid clock.")?;
            backup::restore_with_options(Path::new(file), Path::new(destination), now, restore)
        }
        _ => return Err("Use backup FILE, verify FILE or restore FILE NEW_DIRECTORY [--model-approvals-from STOPPED_SOURCE_COPY].".into()),
    }
    .map_err(|e| e.to_string())?;
    println!("{report}");
    Ok(())
}
