//! Read-only migration previews. The only output is a new private report.
mod reconcile;
mod rollback;
mod trees;

use std::process::ExitCode;
use std::{
    collections::BTreeSet,
    ffi::{OsStr, OsString},
    fs::{self, File, OpenOptions},
    io::{self, BufWriter, Read, Write},
    os::unix::fs::OpenOptionsExt,
    path::Path,
};

use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use veritas_core::{
    SaveLimit,
    board::BoardError,
    migration::{MIGRATION_LIMIT, issues, legacy, personal, portable},
};

const USAGE: &str = "Use vk migration inventory, legacy, server, personal, transfer, issues or rollback. Run vk migration --help for arguments.";
const HELP: &str = "vk migration inventory BUNDLE NEW_REPORT\nvk migration legacy BUNDLE DESTINATION_JSON NEW_REPORT [SELECTED_FILE ...]\nvk migration server BACKUP NEW_REPORT\nvk migration personal BACKUP NEW_REPORT\nvk migration transfer TRANSFER_FILE DESTINATION_JSON NEW_REPORT\nvk migration issues ORIGIN EXPORT DESTINATION_JSON PROJECT NEW_REPORT [--columns ID TITLE] [--repository OWNER/REPO]\nvk migration rollback BASELINE POST_CUTOVER NEW_REPORT --tree FROZEN COPY [--tree FROZEN COPY ...] [--decisions PRIVATE_JSON]\nRollback exits 2 for missing decisions or safeguards. Reports are private. Inputs are read only.";

fn read(path: &Path, max: Option<usize>) -> Result<Vec<u8>, String> {
    let invalid = "Choose a readable regular file in the isolated copy.";
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(|_| invalid)?;
    let metadata = file.metadata().map_err(|_| invalid)?;
    if !metadata.is_file() {
        return Err(invalid.into());
    }
    let allowance = max.map_or(u64::MAX, |n| n as u64);
    if metadata.len() > allowance {
        return Err("The selected file exceeds the format size limit.".into());
    }
    let mut bytes = Vec::new();
    file.take(allowance.saturating_add(1))
        .read_to_end(&mut bytes)
        .map_err(|_| invalid)?;
    if bytes.len() as u64 > allowance {
        return Err("The selected file exceeds the format size limit.".into());
    }
    Ok(bytes)
}

fn directory(path: &Path) -> Result<(), String> {
    if fs::symlink_metadata(path).is_ok_and(|m| m.is_dir()) {
        Ok(())
    } else {
        Err("Choose an unlinked private backup or report directory.".into())
    }
}

fn report(path: &Path, value: &Value) -> Result<(), String> {
    let parent = path
        .parent()
        .filter(|value| !value.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    directory(parent)?;
    let exists = "Choose a new report file. Existing files were preserved.";
    match fs::symlink_metadata(path) {
        Ok(_) => return Err(exists.into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(_) => return Err("Could not check the private report path.".into()),
    }
    let failure = "Could not write the private report. Check destination storage.";
    let stage = tempfile::NamedTempFile::new_in(parent).map_err(|_| failure)?;
    {
        let mut writer = BufWriter::new(stage.as_file());
        serde_json::to_writer_pretty(&mut writer, value).map_err(|_| failure)?;
        writer.write_all(b"\n").map_err(|_| failure)?;
        writer.flush().map_err(|_| failure)?;
    }
    stage.as_file().sync_all().map_err(|_| failure)?;
    stage.persist_noclobber(path).map_err(|error| {
        if error.error.kind() == io::ErrorKind::AlreadyExists {
            exists
        } else {
            failure
        }
    })?;
    File::open(parent)
        .and_then(|directory| directory.sync_all())
        .map_err(|_| "Report saved, but its directory could not be synced.".to_owned())
}

fn bundle(root: &Path, save_tasks: bool) -> Result<(Value, Vec<u8>), String> {
    let data = root.join("data");
    let tables = data.join("sqlite");
    for path in [root, &data, &tables] {
        directory(path)?;
    }
    let labels: BTreeSet<_> = fs::read_dir(&tables)
        .map_err(|_| "Could not read the complete backup.")?
        .map(|entry| entry.map(|entry| entry.file_name()))
        .collect::<io::Result<_>>()
        .map_err(|_| "Could not read the complete backup.")?;
    let expected: BTreeSet<_> = legacy::TABLES
        .iter()
        .map(|name| OsString::from(format!("{name}.json")))
        .collect();
    if labels != expected {
        return Err("Expected all 40 table files in the 6.4 export.".into());
    }
    let manifest = read(&root.join("manifest.json"), None)?;
    let mut tasks = Vec::new();
    let output = legacy::inspect_bundle(&manifest, |name| {
        let file = tables.join(format!("{name}.json"));
        let bytes =
            read(&file, (name == "tasks").then_some(MIGRATION_LIMIT)).map_err(|message| {
                BoardError {
                    status: 400,
                    message,
                }
            })?;
        if name == "tasks" && save_tasks {
            tasks = bytes.clone();
        }
        Ok(bytes)
    })
    .map_err(|error| error.message)?;
    Ok((output, tasks))
}

fn snapshot(path: &Path) -> Result<Value, String> {
    let source = read(path, Some(MIGRATION_LIMIT))?;
    let invalid = "Choose a destination snapshot with workspace, revision, version, name, saveMiB and shared board.";
    let value: Value = serde_json::from_slice(&source).map_err(|_| invalid)?;
    let board = &value["shared"];
    if value["workspace"]
        .as_str()
        .is_none_or(|text| text.trim().is_empty() || text.contains('\0'))
        || value["name"]
            .as_str()
            .is_none_or(|text| text.trim().is_empty())
        || value["saveMiB"]
            .as_u64()
            .and_then(|n| u8::try_from(n).ok())
            .and_then(SaveLimit::from_mib)
            .is_none()
        || ["revision", "version"].iter().any(|name| {
            !value[name]
                .as_i64()
                .is_some_and(|number| (0..=9_007_199_254_740_991).contains(&number))
        })
        || !["projects", "types", "tasks"]
            .iter()
            .all(|name| board[name].is_array())
    {
        return Err(invalid.into());
    }
    veritas_core::board::validate_graph(board)
        .map_err(|_| "Check the destination task relationships.")?;
    Ok(value)
}

fn legacy_report(root: &Path, destination: &Path, files: &[OsString]) -> Result<Value, String> {
    let state = snapshot(destination)?;
    let (inventory, raw) = bundle(root, true)?;
    let mut plan = legacy::plan(&state["shared"], &raw).map_err(|error| error.message)?;
    let fingerprint = plan
        .verify_inventory(&inventory)
        .map_err(|error| error.message)?;
    let mut selected = Vec::new();
    for file in files {
        let path = Path::new(file);
        let name = path
            .file_name()
            .and_then(OsStr::to_str)
            .ok_or("Choose each attachment by its UTF-8 stored filename.")?;
        selected.push((name, read(path, Some(262_144))?));
    }
    let selected = selected
        .iter()
        .map(|(stored_name, bytes)| legacy::SelectedFile { stored_name, bytes })
        .collect::<Vec<_>>();
    plan.attach_selected(&selected)
        .map_err(|error| error.message)?;
    let limit = state["saveMiB"].as_u64().expect("checked snapshot") as usize * (1 << 20);
    let target = legacy::Destination {
        workspace: state["workspace"].as_str().expect("checked snapshot"),
        revision: state["revision"].as_i64().expect("checked snapshot"),
        version: state["version"].as_i64().expect("checked snapshot"),
        name: state["name"].as_str().expect("checked snapshot"),
        limit,
    };
    let mut reconciled = plan.reconciliation(&target, Some(&fingerprint), "preview", None);
    reconciled["accountVersion"] = state["version"].clone();
    reconciled["inventory"] = inventory["inventory"].clone();
    reconciled["originalFilesVerified"] = json!(false);
    Ok(reconciled)
}

fn personal_report(source: &Path) -> Result<Value, String> {
    let raw = read(source, None)?;
    let backup = personal::read(&raw).map_err(|error| error.message)?;
    let state = &backup.state;
    let board = &state["shared"];
    let rows = board["tasks"]
        .as_array()
        .ok_or("The personal backup has no task inventory.")?;
    let tasks = rows.iter().map(|task| {
        let files = task["sources"].as_array().into_iter().flatten().map(|file| {
            let bytes = STANDARD.decode(file["bytes"].as_str().unwrap_or("")).map_err(|_| "The personal backup has an invalid attachment.")?;
            Ok(json!({"name":file["name"],"bytes":bytes.len(),"sha256":format!("{:x}",Sha256::digest(&bytes))}))
        }).collect::<Result<Vec<_>,String>>()?;
        Ok(json!({"id":task["id"],"project":task["p"],"type":task["type"],"parent":task["parent"],
            "links":task["links"],"files":files,"editions":task["versions"].as_array().map(|rows| rows.iter()
                .enumerate().map(|(i,value)| json!({"edition":i+1,"sha256":personal::digest_json(value)})).collect::<Vec<_>>()),
            "sha256":personal::digest_json(task)}))
    }).collect::<Result<Vec<_>,String>>()?;
    let indexed = |object: &Value| -> serde_json::Map<String, Value> {
        object.as_object().into_iter().flatten().map(|(key,value)| {
            let rows = value.as_array().map(|items| items.iter().enumerate().map(|(i,item)|
                json!({"index":i,"id":item["id"],"sha256":personal::digest_json(item)})).collect::<Vec<_>>());
            (key.clone(),json!({"sha256":personal::digest_json(value),"rows":rows}))
        }).collect()
    };
    let recordings = backup.recordings.iter().map(|recording| json!({"sha256":recording.index["id"],
        "tasks":recording.index["tasks"],"size":recording.bytes.len(),"type":recording.index["type"],
        "indexSha256":personal::digest_json(&recording.index)})).collect::<Vec<_>>();
    Ok(
        json!({"format":"veritas-personal-verification","version":1,"phase":"verified",
        "sourceWorkspace":state["workspace"],"revision":state["revision"],"created":backup.created,
        "sha256":backup.sha256,"tasks":tasks,"stateFields":indexed(state),"boardFields":indexed(board),
        "recordings":recordings,"restored":false}),
    )
}

fn transfer_report(file: &Path, destination: &Path) -> Result<Value, String> {
    let state = snapshot(destination)?;
    let raw = read(file, Some(MIGRATION_LIMIT))?;
    let content = portable::read(&raw).map_err(|error| error.message)?;
    let scope = state["workspace"].as_str().expect("checked snapshot");
    let plan = portable::plan(&state["shared"], &content, scope).map_err(|error| error.message)?;
    let rows = plan.data["tasks"]
        .as_array()
        .ok_or("Check the remapped tasks.")?;
    let map: Vec<_> = plan.pairs.iter().zip(rows.iter().skip(rows.len()-plan.pairs.len())).map(|((from,to), task)|
        json!({"source":from,"target":to,"project":task["p"],"type":task["type"],
            "priority":task["priority"],"stage":task["s"],"area":task["bin"],"parent":task["parent"],"links":task["links"]})).collect();
    Ok(
        json!({"format":"veritas-work-transfer-reconciliation","version":1,"phase":"preview",
        "sourceWorkspace":content["source"],"destination":scope,"baseRevision":state["revision"],
        "accountVersion":state["version"],"projects":plan.data["projects"],"rows":map,
        "originalOnly":["Chats","History","Approvals","Results","Files","Automations","Library","Credentials"]}),
    )
}

fn columns(value: &OsStr) -> Result<usize, String> {
    value
        .to_str()
        .and_then(|value| value.parse::<usize>().ok())
        .ok_or_else(|| "Choose zero-based column and project numbers.".into())
}

fn issue_report(
    origin: &OsStr,
    file: &Path,
    destination: &Path,
    project: &OsStr,
    args: &[OsString],
) -> Result<Value, String> {
    let origin_name = origin.to_str().ok_or("Choose jira, linear or github.")?;
    let origin = issues::Origin::parse(origin_name).map_err(|error| error.message)?;
    let snapshot = snapshot(destination)?;
    let data = read(file, Some(issues::LIMIT))?;
    let parsed = issues::parse(origin, &data).map_err(|error| error.message)?;
    let mut mapping = None;
    let mut repo = None;
    let mut args = args;
    while !args.is_empty() {
        match args {
            [flag, id, title, rest @ ..] if flag == "--columns" && mapping.is_none() => {
                mapping = Some([columns(id)?, columns(title)?]);
                args = rest;
            }
            [flag, replacement, rest @ ..] if flag == "--repository" && repo.is_none() => {
                repo = Some(
                    replacement
                        .to_str()
                        .ok_or("Choose a UTF-8 repository scope.")?,
                );
                args = rest;
            }
            _ => return Err(USAGE.into()),
        }
    }
    let project = columns(project)?;
    let mapping = mapping
        .or_else(|| Some([parsed.defaults[0]?, parsed.defaults[1]?]))
        .ok_or("Map two different columns with --columns.")?;
    let rows = issues::preview(
        &snapshot["shared"],
        project,
        &parsed,
        mapping,
        repo.unwrap_or(""),
    )
    .map_err(|error| error.message)?;
    let errors = rows.iter().filter(|row| row.get("error").is_some()).count();
    let duplicate = rows.iter().filter(|row| row["duplicate"] == true).count();
    Ok(
        json!({"format":"veritas-issue-import-preview","version":1,"phase":"preview","origin":origin_name,
        "destination":snapshot["workspace"],"baseRevision":snapshot["revision"],"accountVersion":snapshot["version"],
        "project":project,"headers":parsed.headers,"mapping":mapping,"new":rows.len()-errors-duplicate,
        "errors":errors,"duplicates":duplicate,"rows":rows}),
    )
}

fn outside_bundle(output: &Path, root: &Path) -> Result<(), String> {
    let parent = output
        .parent()
        .filter(|value| !value.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let root = fs::canonicalize(root).map_err(|_| "Choose an isolated backup directory.")?;
    let parent =
        fs::canonicalize(parent).map_err(|_| "Choose an existing private report directory.")?;
    if parent.starts_with(root) {
        return Err("Save the private report outside the source backup.".into());
    }
    Ok(())
}

pub(super) fn run(args: &[OsString]) -> Result<ExitCode, String> {
    let (output, value) = match args {
        [help] if help == "--help" || help == "-h" => {
            println!("{HELP}");
            return Ok(ExitCode::SUCCESS);
        }
        [action, rest @ ..] if action == "rollback" => return rollback::run(rest),
        [action, bundle_path, output] if action == "inventory" => {
            outside_bundle(Path::new(output), Path::new(bundle_path))?;
            (output, bundle(Path::new(bundle_path), false)?.0)
        }
        [action, bundle_path, board, output, files @ ..] if action == "legacy" => {
            outside_bundle(Path::new(output), Path::new(bundle_path))?;
            (
                output,
                legacy_report(Path::new(bundle_path), Path::new(board), files)?,
            )
        }
        [action, backup, output] if action == "server" => (
            output,
            veritas_storage::task::backup::inventory(Path::new(backup))
                .map_err(|e| e.to_string())?,
        ),
        [action, backup, output] if action == "personal" => {
            (output, personal_report(Path::new(backup))?)
        }
        [action, transfer, board, output] if action == "transfer" => (
            output,
            transfer_report(Path::new(transfer), Path::new(board))?,
        ),
        [action, origin, file, board, project, output, options @ ..] if action == "issues" => (
            output,
            issue_report(origin, Path::new(file), Path::new(board), project, options)?,
        ),
        _ => return Err(USAGE.into()),
    };
    report(Path::new(output), &value)?;
    println!("Private migration report saved.");
    Ok(ExitCode::SUCCESS)
}
