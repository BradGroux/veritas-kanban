//! Offline evidence only. Never reopen a prior tree for writing or switch writers.
use super::*;
use std::{fs::Metadata, io::BufReader, os::unix::fs::MetadataExt};

const USAGE: &str = "Use vk migration rollback BASELINE POST_CUTOVER NEW_REPORT --tree FROZEN COPY [--tree FROZEN COPY ...] [--decisions PRIVATE_JSON]";
const PRIVATE: &str = "Provide owner-only regular files.";
const CHANGED: &str = "Freeze writes before taking the rollback inventory.";
const INVALID: &str = "The native backup verifier rejected an archive.";

struct Input<'a> {
    path: &'a Path,
    file: File,
    metadata: Metadata,
}

impl<'a> Input<'a> {
    fn open(path: &'a Path) -> Result<Self, String> {
        let file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(path)
            .map_err(|_| PRIVATE)?;
        let metadata = file.metadata().map_err(|_| PRIVATE)?;
        if !metadata.is_file() || metadata.mode() & 0o077 != 0 {
            return Err(PRIVATE.into());
        }
        Ok(Self {
            path,
            file,
            metadata,
        })
    }

    fn unchanged(&self) -> Result<(), String> {
        let m = fs::symlink_metadata(self.path).map_err(|_| CHANGED)?;
        let before = &self.metadata;
        if m.dev() != before.dev()
            || m.ino() != before.ino()
            || m.len() != before.len()
            || m.mtime() != before.mtime()
            || m.mtime_nsec() != before.mtime_nsec()
            || m.ctime() != before.ctime()
            || m.ctime_nsec() != before.ctime_nsec()
        {
            return Err(CHANGED.into());
        }
        Ok(())
    }

    fn inspect(&mut self) -> Result<Value, String> {
        // The inventory and file digest must describe exactly the same bytes.
        let mut isolated = tempfile::NamedTempFile::new().map_err(|_| INVALID)?;
        let mut hash = Sha256::new();
        let mut buffer = vec![0; 128 * 1024];
        let mut input = (&mut self.file).take(self.metadata.len());
        while input.limit() != 0 {
            let n = input.read(&mut buffer).map_err(|_| INVALID)?;
            if n == 0 {
                return Err(CHANGED.into());
            }
            isolated.write_all(&buffer[..n]).map_err(|_| INVALID)?;
            hash.update(&buffer[..n]);
        }
        self.unchanged()?;
        let inventory =
            veritas_storage::task::backup::inventory(isolated.path()).map_err(|_| INVALID)?;
        let mut entry = json!({"archiveSha256": format!("{:x}", hash.finalize())});
        entry["inventory"] = inventory;
        Ok(entry)
    }
}

pub(super) fn run(args: &[OsString]) -> Result<ExitCode, String> {
    let [before, after, output, options @ ..] = args else {
        return Err(USAGE.into());
    };
    let output = Path::new(output);
    let mut flags = options;
    let mut roots = Vec::new();
    let mut decisions = None;
    while !flags.is_empty() {
        match flags {
            [flag, source, copy, rest @ ..] if flag == "--tree" => {
                for root in [source, copy] {
                    outside_bundle(output, Path::new(root))?;
                }
                roots.push((Path::new(source), Path::new(copy)));
                flags = rest;
            }
            [flag, file, rest @ ..] if flag == "--decisions" && decisions.is_none() => {
                decisions = Some(Input::open(Path::new(file))?);
                flags = rest;
            }
            _ => return Err(USAGE.into()),
        }
    }
    if roots.is_empty() {
        return Err(USAGE.into());
    }
    let mut baseline = Input::open(Path::new(before))?;
    let mut latest = Input::open(Path::new(after))?;
    if baseline.metadata.dev() == latest.metadata.dev()
        && baseline.metadata.ino() == latest.metadata.ino()
    {
        return Err("Choose two distinct native archive files.".into());
    }
    let evidence: Option<Value> = decisions
        .as_ref()
        .map(|source| {
            serde_json::from_reader(BufReader::new(&source.file))
                .map_err(|_| "Check the private decisions JSON.")
        })
        .transpose()?;
    let mut prior = roots
        .into_iter()
        .map(|(source, copy)| trees::compare(source, copy))
        .collect::<Result<Vec<_>, _>>()?;
    prior.sort_by(|a, b| a["sha256"].as_str().cmp(&b["sha256"].as_str()));
    let review = reconcile::reconciliation(
        &baseline.inspect()?,
        &latest.inspect()?,
        &prior,
        evidence.as_ref(),
    )?;
    baseline.unchanged()?;
    latest.unchanged()?;
    if let Some(input) = decisions {
        input.unchanged()?;
    }
    report(output, &review)?;
    println!(
        "{}",
        json!({"status":review["status"],"unreviewed":review["unreviewed"]})
    );
    Ok(if review["status"] == "evidence-complete" {
        ExitCode::SUCCESS
    } else {
        ExitCode::from(2)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{PermissionsExt, symlink};

    #[test]
    fn rollback_inputs_reject_shared_files_links_and_replacement() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("private");
        fs::write(&file, b"baseline").unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(Input::open(&file).is_err());
        fs::set_permissions(&file, fs::Permissions::from_mode(0o600)).unwrap();
        let link = root.path().join("link");
        symlink(&file, &link).unwrap();
        assert!(Input::open(&link).is_err());
        let opened = Input::open(&file).unwrap();
        opened.unchanged().unwrap();
        fs::rename(&file, root.path().join("prior")).unwrap();
        fs::write(&file, b"baseline").unwrap();
        assert_eq!(opened.unchanged().unwrap_err(), CHANGED);
    }

    #[test]
    fn rollback_rejects_output_under_frozen_or_restored_tree() {
        let root = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        for target in [root.path(), other.path()] {
            let file = target.join("report.json");
            let args = [
                "a".into(),
                "b".into(),
                file.clone().into_os_string(),
                "--tree".into(),
                root.path().to_owned().into_os_string(),
                other.path().to_owned().into_os_string(),
            ];
            assert!(run(&args).unwrap_err().contains("outside the source"));
            assert!(!file.exists());
        }
    }
}
