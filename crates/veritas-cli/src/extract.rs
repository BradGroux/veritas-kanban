use std::{
    ffi::OsString, fs::OpenOptions, io::Read, os::unix::fs::OpenOptionsExt, path::Path, sync::mpsc,
    time::Duration,
};

use veritas_core::extract::{INPUT_LIMIT, document};

pub(super) fn run(args: &[OsString]) -> Result<(), String> {
    let [file] = args else {
        return Err("Usage: vk extract FILE".into());
    };
    let path = Path::new(file);
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("Choose a document with a UTF-8 filename.")?
        .to_owned();
    let input = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(|_| "Could not read the selected document.")?;
    let metadata = input
        .metadata()
        .map_err(|_| "Could not read the selected document.")?;
    if !metadata.is_file() || metadata.len() == 0 || metadata.len() > INPUT_LIMIT as u64 {
        return Err("Choose a regular nonempty file up to 8 MiB.".into());
    }
    let mut data = Vec::new();
    input
        .take((INPUT_LIMIT + 1) as u64)
        .read_to_end(&mut data)
        .map_err(|_| "Could not read the selected document.")?;
    let (sender, receiver) = mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let _ = sender.send(document(&name, &data));
    });
    let result = receiver
        .recv_timeout(Duration::from_secs(8))
        .map_err(|error| {
            if error == mpsc::RecvTimeoutError::Timeout {
                "Document preview timed out. Choose a smaller section."
            } else {
                "Could not read the selected document."
            }
        })?
        .map_err(|error| error.to_string())?;
    println!(
        "{}",
        serde_json::to_string(&result).map_err(|_| "Could not write document preview.")?
    );
    Ok(())
}
