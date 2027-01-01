//! Native recovery copies contain private work. Never export login credentials,
//! live sessions, outstanding invitations, reader codes or worker keys.
mod authority;
mod daily;
mod model_approvals;
mod standalone;
mod stream;
use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
pub use daily::Daily;
use rusqlite::Transaction;
use std::{
    fs::{self, DirBuilder, File, OpenOptions},
    io::{BufWriter, Read},
    os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt},
    path::Path,
};
type Result<T> = std::result::Result<T, TaskError>;
const INVALID: TaskError = TaskError::InvalidInput("Invalid or incomplete workspace backup.");
const FAILED: TaskError = TaskError::InvalidInput("Cannot save or verify this private backup.");
const EXISTS: TaskError = TaskError::InvalidInput("Choose a new destination.");

pub(super) fn initialize(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS preview_import_audit(seq INTEGER PRIMARY KEY REFERENCES preview_identity_audit(seq),original_id TEXT NOT NULL UNIQUE,pending INTEGER NOT NULL CHECK(pending IN (0,1))) STRICT;
    CREATE TABLE IF NOT EXISTS preview_import_manifest(workspace TEXT PRIMARY KEY REFERENCES preview_workspace(id),digest TEXT NOT NULL,report TEXT NOT NULL CHECK(json_valid(report))) STRICT;")?;
    Ok(())
}
fn ensure(ok: bool) -> Result<()> {
    if ok { Ok(()) } else { Err(INVALID) }
}
fn sync(parent: &Path) -> Result<()> {
    File::open(parent)
        .and_then(|f| f.sync_all())
        .map_err(|_| FAILED)
}
fn directory(path: &Path) -> Result<&Path> {
    let parent = path.parent().ok_or(FAILED)?;
    Ok(if parent.as_os_str().is_empty() {
        Path::new(".")
    } else {
        parent
    })
}
fn source(path: &Path) -> Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(|_| INVALID)?;
    let metadata = file.metadata().map_err(|_| INVALID)?;
    ensure(metadata.is_file() && metadata.permissions().mode() & 0o077 == 0)?;
    Ok(file)
}

fn require_stopped(directory: &Path, name: &str) -> Result<()> {
    for suffix in ["-wal", "-shm", "-journal"] {
        match fs::symlink_metadata(directory.join(format!("{name}{suffix}"))) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
            _ => return Err(INVALID),
        }
    }
    Ok(())
}

fn open_stopped(directory: &Path, name: &str) -> Result<Connection> {
    require_stopped(directory, name)?;
    let path = directory.join(name);
    source(&path)?;
    // Immutable mode avoids creating SQLite shared memory in the source copy.
    let db = Connection::open_with_flags(
        records::immutable_uri(&path),
        OpenFlags::SQLITE_OPEN_READ_ONLY
            | OpenFlags::SQLITE_OPEN_NOFOLLOW
            | OpenFlags::SQLITE_OPEN_URI,
    )?;
    db.execute_batch("PRAGMA trusted_schema=OFF;")?;
    Ok(db)
}
// Keep the operator-facing exclusion names shared with the web importer.
// stream::projections clears account secrets and stream::OMIT drops access tables.
const ACCESS_EXCLUSIONS: [&str; 6] = [
    "sessions",
    "invites",
    "users.password",
    "users.recovery",
    "server environment and provider tokens",
    "agent_tokens",
];

fn checked(tx: &Transaction<'_>, digest: &str) -> Result<Value> {
    ensure(tx.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))? == "ok")?;
    ensure(!tx.prepare("PRAGMA foreign_key_check")?.exists([])?)?;
    let (id, revision): (String, i64) =
        tx.query_row("SELECT id, revision FROM preview_workspace", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })?;
    providers::approved_snapshot(tx, read_uuid(id.clone())?)?;
    ensure((0..=MAX_NUMBER).contains(&revision))?;
    let users = identity::accounts(tx)?;
    ensure(
        users.first().is_some_and(|a| a.role == "owner")
            && users.iter().enumerate().all(|(n, a)| a.slot == n as i64),
    )?;
    let accounts = users.len();
    let board = records::read(tx)?.unwrap_or(Value::Null);
    if !board.is_null() {
        veritas_core::task::validate_workspace_change(None, &board, accounts as i64)
            .map_err(|_| INVALID)?;
        board::validate_graph(&board).map_err(|_| INVALID)?;
    }
    let mut drafts = 0;
    let mut chats = 0;
    for row in tx
        .prepare("SELECT prefs FROM preview_accounts")?
        .query_map([], |r| r.get::<_, String>(0))?
    {
        let prefs = decode_json(&row?)?;
        ensure(prefs.is_object())?;
        drafts += usize::from(
            prefs.get("taskDraft").is_some_and(|d| !d.is_null())
                || prefs["draft"].as_str().is_some_and(|d| !d.is_empty()),
        );
        chats += rows(&prefs["chats"]).len();
    }
    let tasks = rows(&board["tasks"]);
    let mut files = 0;
    let mut bytes = 0;
    let mut archived = 0;
    for t in tasks {
        for f in rows(&t["sources"]) {
            if let Some(raw) = f["bytes"].as_str() {
                let content = STANDARD.decode(raw).map_err(|_| INVALID)?;
                ensure(STANDARD.encode(&content) == raw)?;
                files += 1;
                bytes += content.len();
                archived += usize::from(t["bin"] == "archive");
            }
        }
    }
    let recordings = media::verify(tx, &board)?;
    let count = |table: &str| -> Result<i64> {
        Ok(tx.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))?)
    };
    ensure(!tx.query_row("SELECT EXISTS(SELECT 1 FROM preview_journal WHERE revision>?1 OR NOT json_valid(delta)) OR EXISTS(SELECT 1 FROM preview_mutations WHERE revision>?1) OR EXISTS(SELECT 1 FROM preview_rounds WHERE workspace<>?2 OR json_type(data,'$.id') IS NOT 'text' OR json_extract(data,'$.mode') NOT IN ('choice','result','advice')) OR EXISTS(SELECT 1 FROM native_jobs WHERE workspace<>?2)", params![revision,id],|r|r.get::<_,bool>(0))?)?;
    Ok(
        json!({"format":"veritas-native-7.1","excluded":ACCESS_EXCLUSIONS,"recordings":recordings,"workspace":id,"revision":revision,"sha256":digest,
      "counts":{"accounts":accounts,"tasks":tasks.len(),"audit":count("preview_identity_audit")?,"pending":0},
      "inventory":{"projects":rows(&board["projects"]).len(),"attachments":{"files":files,"bytes":bytes,"archivedFiles":archived},
        "procedures":rows(&board["sops"]).len(),"privateDrafts":drafts,"privateChats":chats,
        "boardMessages":count("preview_room_messages")?,"privateReviews":count("preview_rounds")?,
        "historyEntries":count("preview_journal")?,"workerJobs":count("native_jobs")?,"connectionRequests":count("preview_connection_jobs")?,"workflowRuns":count("preview_workflow_runs")?,
        "schedulesToPause":rows(&board["recurring"]).iter().filter(|r|r["paused"]!=true).count()}}),
    )
}
fn rows(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}

fn load(file: File, path: &Path) -> Result<(Store, Value)> {
    let store = Store::open(path)?;
    store.preview_workspace()?;
    let mut db = store.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    let tx = db.transaction()?;
    use std::os::unix::fs::FileExt;
    let mut start = [0u8; 1];
    file.read_exact_at(&mut start, 0).map_err(|_| INVALID)?;
    let mut report = if start[0] == b'{' {
        standalone::load(&tx, file)?
    } else {
        let (digest, format) = stream::load(&tx, file)?;
        let mut report = checked(&tx, &digest)?;
        report["format"] = json!(format);
        report
    };
    report["counts"]["pending"] = json!(tx.query_row(
        "SELECT count(*) FROM preview_import_audit WHERE pending=1",
        [],
        |r| r.get::<_, i64>(0)
    )?);
    report["counts"]["audit"] = json!(
        report["counts"]["audit"].as_i64().ok_or(INVALID)?
            - report["counts"]["pending"].as_i64().ok_or(INVALID)?
    );
    tx.commit()?;
    Ok((store, report))
}

// The default temporary directory mode depends on the operator's umask.
// A verified copy can contain every task and private conversation.
fn private_workspace() -> Result<tempfile::TempDir> {
    tempfile::Builder::new()
        .permissions(fs::Permissions::from_mode(0o700))
        .tempdir()
        .map_err(|_| FAILED)
}

#[test]
fn verification_workspace_is_private() {
    let temp = private_workspace().unwrap();
    assert_eq!(
        fs::metadata(temp.path()).unwrap().permissions().mode() & 0o777,
        0o700
    );
}

pub fn verify(file: &Path) -> Result<Value> {
    let tmp = private_workspace()?;
    let (_, report) = load(source(file)?, tmp.path())?;
    Ok(report)
}
impl Store {
    pub fn backup(&self, path: &Path) -> Result<Value> {
        let parent = directory(path)?;
        if path.try_exists().map_err(|_| FAILED)? {
            return Err(EXISTS);
        }
        let stage = tempfile::NamedTempFile::new_in(parent).map_err(|_| FAILED)?;
        let digest = {
            let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            let tx = db.transaction()?;
            let digest = stream::dump(&tx, BufWriter::new(stage.as_file()))?;
            tx.commit()?;
            digest
        };
        stage.as_file().sync_all().map_err(|_| FAILED)?;
        let report = verify(stage.path())?;
        ensure(report["sha256"] == digest)?;
        stage.persist_noclobber(path).map_err(|_| FAILED)?;
        sync(parent)?;
        Ok(report)
    }
}

fn lock_copy(
    store: &Store,
    now: i64,
    options: RestoreOptions<'_>,
    report: &mut Value,
) -> Result<String> {
    let mut db = store.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut models = model_approvals::restore(&tx, options.model_approvals_from)?;
    let current_revision = if let Some(directory) = options.authority_from {
        let applied = authority::carry(&tx, directory)?;
        report["authority"] = json!({"auditRecords":applied.audit_records,
            "sourceRevision":applied.revision,"revokedGrants":applied.revoked_grants});
        models = applied.models;
        Some(applied.revision)
    } else {
        None
    };
    if let Some(models) = models {
        report["workspaceModelApprovals"] = models;
    }
    let users = identity::accounts(&tx)?;
    let owner = users.first().ok_or(INVALID)?.id.to_string();
    tx.execute("UPDATE preview_accounts SET password_hash=NULL,recovery_hash=NULL,role=CASE WHEN slot=0 OR role='removed' THEN role ELSE 'viewer' END",[])?;
    let mut board = records::read(&tx)?;
    for user in users.iter().skip(1) {
        reviews::withdraw(&tx, &user.id.to_string())?;
        collaboration::prune_member_inbox(&tx, user.id)?;
        if let Some(data) = board.as_mut() {
            veritas_core::planning::revoke_grants(data, &owner, &user.id.to_string(), now)?;
        }
    }
    if let Some(data) = board.as_mut() {
        veritas_core::settings::pause(data, None);
        for task in data["tasks"].as_array_mut().ok_or(INVALID)? {
            let decision = rows(&task["events"])
                .iter()
                .rev()
                .find(|e| e[3] == "decision");
            if task["decision"] == "Approved"
                && (task["reviewer"].as_i64().is_some_and(|n| n > 0)
                    || decision.is_none_or(|e| e[0] != 0))
            {
                task["decision"] = json!("Earlier decision · review updated work");
            }
        }
    }
    if board.is_some() || current_revision.is_some() {
        let archived_revision: i64 =
            tx.query_row("SELECT revision FROM preview_workspace", [], |row| {
                row.get(0)
            })?;
        let revision =
            increment(archived_revision.max(current_revision.unwrap_or(archived_revision)))?;
        tx.execute("UPDATE preview_workspace SET revision=?1", [revision])?;
        if let Some(data) = board {
            records::commit(&tx, revision, &data)?;
        }
    }
    workflows::hold(&tx)?;
    jobs::pause_restored(&tx, now)?;
    connections::pause_restored(&tx, now)?;
    providers::pause_restored(&tx)?;
    identity::audit(&tx, "operator", "restore", None, now)?;
    let digest = stream::dump(&tx, std::io::sink())?;
    tx.commit()?;
    Ok(digest)
}
/// Check that a separately reopened restore cannot resume work or reuse access.
fn verify_lockdown(tx: &Transaction<'_>) -> Result<()> {
    let active: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM preview_accounts WHERE password_hash IS NOT NULL OR recovery_hash IS NOT NULL
                           OR (slot>0 AND role NOT IN ('viewer','removed')))
          OR EXISTS(SELECT 1 FROM preview_sessions)
          OR EXISTS(SELECT 1 FROM preview_invitations)
          OR EXISTS(SELECT 1 FROM preview_agent_tokens)
          OR EXISTS(SELECT 1 FROM preview_admission)
          OR EXISTS(SELECT 1 FROM preview_pending)
          OR NOT EXISTS(SELECT 1 FROM native_worker_control WHERE singleton=1 AND paused=1)
          OR EXISTS(SELECT 1 FROM native_workers WHERE kind='remote' AND enabled<>0)
          OR EXISTS(SELECT 1 FROM native_worker_consent)
          OR EXISTS(SELECT 1 FROM native_jobs WHERE status IN ('leased','running'))
          OR EXISTS(SELECT 1 FROM native_job_attempts WHERE status IN ('leased','running'))
          OR EXISTS(SELECT 1 FROM native_job_handoffs WHERE state='pending')
          OR NOT EXISTS(SELECT 1 FROM preview_connection_control WHERE singleton=1 AND paused=1)
          OR EXISTS(SELECT 1 FROM preview_connection_grants WHERE state NOT IN ('paused','revoked'))
          OR EXISTS(SELECT 1 FROM preview_connection_jobs WHERE status='running')
          OR EXISTS(SELECT 1 FROM preview_workflow_runs WHERE held<>1)
          OR EXISTS(SELECT 1 FROM native_provider_attempts)
          OR EXISTS(SELECT 1 FROM native_pi_journal)
          OR NOT EXISTS(SELECT 1 FROM native_provider_controls WHERE paused=1 AND profiles='{}')
          OR (EXISTS(SELECT 1 FROM preview_team) AND NOT EXISTS(SELECT 1 FROM native_provider_models))
          OR EXISTS(SELECT 1 FROM native_provider_monitors)
          OR EXISTS(SELECT 1 FROM native_rex_views)
          OR EXISTS(SELECT 1 FROM native_provider_transfers WHERE binding IS NOT NULL OR status='Pending')",
        [],
        |row| row.get(0),
    )?;
    ensure(!active)?;
    if let Some(board) = records::read(tx)? {
        ensure(
            rows(&board["recurring"])
                .iter()
                .all(|rule| rule["paused"] == true),
        )?;
    }
    Ok(())
}

pub fn restore(file: &Path, destination: &Path, now: i64) -> Result<Value> {
    restore_with_options(file, destination, now, RestoreOptions::default())
}

pub fn restore_with_model_approvals(
    file: &Path,
    destination: &Path,
    now: i64,
    stopped_source: Option<&Path>,
) -> Result<Value> {
    restore_with_options(
        file,
        destination,
        now,
        RestoreOptions {
            model_approvals_from: stopped_source,
            ..RestoreOptions::default()
        },
    )
}

#[derive(Clone, Copy, Default)]
pub struct RestoreOptions<'a> {
    pub model_approvals_from: Option<&'a Path>,
    pub authority_from: Option<&'a Path>,
}

pub fn restore_with_options(
    file: &Path,
    destination: &Path,
    now: i64,
    options: RestoreOptions<'_>,
) -> Result<Value> {
    let parent = directory(destination)?;
    if destination.try_exists().map_err(|_| FAILED)? {
        return Err(EXISTS);
    }
    let tmp = tempfile::Builder::new()
        .permissions(fs::Permissions::from_mode(0o700))
        .tempdir_in(parent)
        .map_err(|_| FAILED)?;
    let (store, mut report) = load(source(file)?, tmp.path())?;
    if options.model_approvals_from.is_some() {
        ensure(matches!(
            report["format"].as_str(),
            Some("veritas-web-7.1" | "veritas-web-7.2")
        ))?;
    }
    if options.authority_from.is_some() {
        let native = report["format"]
            .as_str()
            .is_some_and(|format| format.starts_with("veritas-native-"));
        if !native {
            return Err(TaskError::InvalidInput(
                "Use --authority-from with a native workspace archive.",
            ));
        }
    }
    let expected = lock_copy(&store, now, options, &mut report)?;
    {
        let mut db = store.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        ensure(stream::dump(&tx, std::io::sink())? == expected)?;
        let reopened = checked(&tx, &expected)?;
        ensure(reopened["workspace"] == report["workspace"])?;
        verify_lockdown(&tx)?;
        report["owner"] = json!(tx.query_row(
            "SELECT username FROM preview_accounts WHERE slot=0",
            [],
            |r| r.get::<_, String>(0)
        )?);
        report["restoredRevision"] = reopened["revision"].clone();
        report["locked"] = report["counts"]["accounts"].clone();
    }
    let db = tmp.path().join(DATABASE);
    File::open(&db)
        .and_then(|f| f.sync_all())
        .map_err(|_| FAILED)?;
    // Keep SQLite scratch files out of the published directory. The destination
    // must never be visible as an empty workspace, even on a process crash.
    let ready = tmp.path().join("ready");
    DirBuilder::new()
        .mode(0o700)
        .create(&ready)
        .map_err(|_| FAILED)?;
    fs::rename(db, ready.join(DATABASE)).map_err(|_| FAILED)?;
    sync(&ready)?;
    sync(tmp.path())?;
    publish(&ready, destination)?;
    sync(parent).map_err(|_| {
        TaskError::InvalidInput(
            "Restore published. Directory sync failed. Check the destination before retrying.",
        )
    })?;
    Ok(report)
}

fn publish(ready: &Path, destination: &Path) -> Result<()> {
    use rustix::fs::{CWD, RenameFlags, renameat_with};
    use rustix::io::Errno;
    // A second restore or a new workspace may have won the race after verification.
    // Plain rename can replace an existing empty directory.
    match renameat_with(CWD, ready, CWD, destination, RenameFlags::NOREPLACE) {
        Ok(()) => Ok(()),
        Err(Errno::EXIST | Errno::NOTEMPTY) => Err(EXISTS),
        Err(_) => Err(FAILED),
    }
}

#[test]
fn restore_publication_never_replaces_a_competing_directory() {
    let root = tempfile::tempdir().unwrap();
    let destination = root.path().join("destination");
    let ready = root.path().join("ready");
    fs::create_dir(&ready).unwrap();
    fs::write(ready.join(DATABASE), b"verified").unwrap();
    assert!(!destination.exists());
    fs::create_dir(&destination).unwrap();
    assert_eq!(publish(&ready, &destination), Err(EXISTS));
    assert_eq!(fs::read_dir(&destination).unwrap().count(), 0);
    fs::remove_dir(&destination).unwrap();
    publish(&ready, &destination).unwrap();
    assert!(!ready.exists());
    assert_eq!(fs::read(destination.join(DATABASE)).unwrap(), b"verified");
    fs::create_dir(&ready).unwrap();
    fs::write(ready.join(DATABASE), b"second").unwrap();
    assert_eq!(publish(&ready, &destination), Err(EXISTS));
    assert_eq!(fs::read(destination.join(DATABASE)).unwrap(), b"verified");
    assert_eq!(fs::read(ready.join(DATABASE)).unwrap(), b"second");
}

/// This private report describes the verified copy before access is reset.
/// A later native backup can be inspected independently to identify changes.
pub fn inventory(file: &Path) -> Result<Value> {
    let tmp = private_workspace()?;
    let (store, report) = load(source(file)?, tmp.path())?;
    let mut db = store.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let tx = db.transaction()?;
    let board = records::read(&tx)?.unwrap_or(Value::Null);
    let mut collections = json!({});
    if let Some(map) = board.as_object() {
        for (name, values) in map {
            let mut items = vec![];
            for (index, item) in rows(values).iter().enumerate() {
                let editions=rows(&item["editions"]).iter().map(|edition| json!({"edition":edition["edition"],"sha256":veritas_core::migration::personal::digest_json(edition)})).collect::<Vec<_>>();
                items.push(json!({"index":index,"id":item["id"],"editions":editions,"sha256":veritas_core::migration::personal::digest_json(item)}));
            }
            collections[name] = json!({"sha256":veritas_core::migration::personal::digest_json(values),"items":items});
        }
    }
    let mut current = standalone::board_inventory(&board)?;
    current["collections"] = collections;
    let original = tx
        .query_row("SELECT report FROM preview_import_manifest", [], |r| {
            r.get::<_, String>(0)
        })
        .optional()?
        .map(|raw| decode_json(&raw))
        .transpose()?;
    let records = stream::inventory(&tx)?;
    Ok(
        json!({"verified":report,"board":current,"records":records,"originalImport":original,
       "inventoryVersion":2,
       "requiresReview":["Roles and grants reset on restore","Review changes after cutover before switching writers","Credentials, sessions, invitations and in-flight provider requests excluded"]}),
    )
}
