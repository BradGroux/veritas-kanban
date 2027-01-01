//! Recover model IDs and their approval revision from an operator's stopped
//! source copy. The standalone archive carries no provider policy or usage.
use super::*;

const SOURCE: TaskError = TaskError::InvalidInput(
    "Choose a private, stopped standalone source copy matching this team archive.",
);

fn absent(path: &Path) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(false),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(true),
        Err(_) => Err(SOURCE),
    }
}

fn stopped(directory: &Path, name: &str) -> Result<()> {
    for suffix in ["-wal", "-shm", "-journal"] {
        if !absent(&directory.join(format!("{name}{suffix}")))? {
            return Err(SOURCE);
        }
    }
    Ok(())
}

fn reader(directory: &Path, name: &str) -> Result<Connection> {
    stopped(directory, name)?;
    let path = directory.join(name);
    source(&path).map_err(|_| SOURCE)?;
    // The original board uses WAL. A plain read-only open can still create
    // shared memory beside it. Only use immutable mode after rejecting sidecars.
    let db = Connection::open_with_flags(
        records::immutable_uri(&path),
        OpenFlags::SQLITE_OPEN_READ_ONLY
            | OpenFlags::SQLITE_OPEN_NOFOLLOW
            | OpenFlags::SQLITE_OPEN_URI,
    )
    .map_err(|_| SOURCE)?;
    db.execute_batch("PRAGMA trusted_schema=OFF;")
        .map_err(|_| SOURCE)?;
    Ok(db)
}

fn table(db: &Connection, name: &str) -> Result<()> {
    let table = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_list WHERE schema='main' AND name=?1 AND type='table')",
        [name],
        |row| row.get::<_, bool>(0),
    ).map_err(|_| SOURCE)?;
    if table { Ok(()) } else { Err(SOURCE) }
}

fn source_policy(
    directory: &Path,
    expected: &(String, String, String, i64),
) -> Result<Option<(i64, String)>> {
    let metadata = fs::symlink_metadata(directory).map_err(|_| SOURCE)?;
    if !metadata.is_dir() || metadata.permissions().mode() & 0o077 != 0 {
        return Err(SOURCE);
    }
    // Resolve platform aliases in the parent path, such as /var on macOS.
    let canonical = fs::canonicalize(directory).map_err(|_| SOURCE)?;
    let directory = canonical.as_path();
    let board = reader(directory, "veritas.sqlite")?;
    table(&board, "installation")?;
    table(&board, "board")?;
    let mut query = board.prepare(
        "SELECT i.id,i.host,i.owner,b.revision FROM installation i CROSS JOIN board b WHERE b.id=1 LIMIT 2",
    ).map_err(|_| SOURCE)?;
    let mut rows = query.query([]).map_err(|_| SOURCE)?;
    let row = rows.next().map_err(|_| SOURCE)?.ok_or(SOURCE)?;
    let actual: (String, String, String, i64) = (
        row.get(0).map_err(|_| SOURCE)?,
        row.get(1).map_err(|_| SOURCE)?,
        row.get(2).map_err(|_| SOURCE)?,
        row.get(3).map_err(|_| SOURCE)?,
    );
    if &actual != expected || rows.next().map_err(|_| SOURCE)?.is_some() {
        return Err(SOURCE);
    }
    let policy = if absent(&directory.join("team-chat.sqlite"))? {
        None
    } else {
        let models = reader(directory, "team-chat.sqlite")?;
        table(&models, "approved_models")?;
        let mut query = models.prepare(
            "SELECT id,revision,CASE WHEN length(CAST(models AS BLOB))<=16000 THEN models END FROM approved_models LIMIT 2",
        ).map_err(|_| SOURCE)?;
        let mut rows = query.query([]).map_err(|_| SOURCE)?;
        if let Some(row) = rows.next().map_err(|_| SOURCE)? {
            let (id, revision, raw): (i64, i64, String) = (
                row.get(0).map_err(|_| SOURCE)?,
                row.get(1).map_err(|_| SOURCE)?,
                row.get(2).map_err(|_| SOURCE)?,
            );
            let approved: Vec<String> = serde_json::from_str(&raw).map_err(|_| SOURCE)?;
            if id != 1
                || !(1..=MAX_NUMBER).contains(&revision)
                || !providers::valid_managed_models(&approved)
                || rows.next().map_err(|_| SOURCE)?.is_some()
            {
                return Err(SOURCE);
            }
            Some((revision, json!(approved).to_string()))
        } else {
            None
        }
    };
    stopped(directory, "veritas.sqlite")?;
    stopped(directory, "team-chat.sqlite")?;
    Ok(policy)
}

pub(super) fn restore(
    tx: &Transaction<'_>,
    stopped_source: Option<&Path>,
) -> Result<Option<Value>> {
    let team = tx
        .query_row(
            "SELECT w.id,t.host,a.id,w.revision FROM preview_workspace w
         JOIN preview_team t ON t.singleton=1 JOIN preview_accounts a ON a.slot=0",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()?;
    let Some(team) = team else {
        return if stopped_source.is_some() {
            Err(SOURCE)
        } else {
            Ok(None)
        };
    };
    let approved = stopped_source
        .map(|directory| source_policy(directory, &team))
        .transpose()?
        .flatten();
    let imported = approved.is_some();
    let (revision, names) = approved.unwrap_or_else(|| (1, "[]".to_owned()));
    let inserted = tx.execute(
        "INSERT INTO native_provider_models(workspace,revision,approved) VALUES (?1,?2,?3)
         ON CONFLICT(workspace) DO NOTHING",
        params![team.0, revision, names],
    )?;
    let source = match (inserted, imported) {
        (0, _) => "native-archive",
        (_, true) => "stopped-standalone",
        _ => "approval-required",
    };
    let approved = providers::approved_snapshot(tx, read_uuid(team.0)?)?
        .approved
        .ok_or(INVALID)?;
    Ok(Some(json!({"source":source,"approved":approved.len()})))
}

#[cfg(test)]
mod tests {
    use super::*;
    use veritas_core::migration::personal::digest_json;

    const HOST: &str = "fixture.test-tailnet.ts.net";

    fn standalone_archive(file: &Path, workspace: Uuid, owner: Uuid) {
        let payload = json!({
            "team":{"host":HOST,"name":"Fixture team"},"workspace":workspace,"revision":1,
            "accounts":[{"slot":0,"id":owner,"username":"operator","name":"Operator","role":"owner",
                "prefs":json!({"dark":false,"notify":true,"views":[],"alerts":[]}).to_string(),"version":0}],
            "data":null,"audit":[],"pending":[]
        });
        let doc = json!({"payload":payload,"manifest":{
            "format":"veritas-web-7","version":1,"excluded":ACCESS_EXCLUSIONS,
            "counts":{"accounts":1,"tasks":0,"audit":0,"pending":0},"sha256":digest_json(&payload),
            "scope":"All persisted workspace content and account profiles. Access must be reissued."
        }});
        fs::write(file, doc.to_string()).unwrap();
        fs::set_permissions(file, fs::Permissions::from_mode(0o600)).unwrap();
    }

    fn policy_at(directory: &Path, workspace: Uuid) -> providers::ApprovedModels {
        let store = Store::open(directory).unwrap();
        let db = store
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
            .unwrap();
        providers::approved_snapshot(&db, workspace).unwrap()
    }

    #[test]
    fn restore_preserves_proven_managed_approvals_and_denies_missing_policy() {
        let root = tempfile::tempdir().unwrap();
        let archive = root.path().join("fixture.json");
        let (workspace, owner) = (Uuid::new_v4(), Uuid::new_v4());
        standalone_archive(&archive, workspace, owner);
        let stopped_copy = root.path().join("source");
        DirBuilder::new().mode(0o700).create(&stopped_copy).unwrap();
        let workspace_db = stopped_copy.join("veritas.sqlite");
        let sidecar = stopped_copy.join("team-chat.sqlite");
        let board = Connection::open(&workspace_db).unwrap();
        board.execute_batch("PRAGMA journal_mode=WAL; CREATE TABLE installation(id TEXT PRIMARY KEY,name TEXT,host TEXT,owner TEXT);
            CREATE TABLE board(id INTEGER PRIMARY KEY,revision INTEGER,data TEXT); INSERT INTO board VALUES(1,1,NULL);").unwrap();
        board
            .execute(
                "INSERT INTO installation VALUES(?1,'Fixture team',?2,?3)",
                params![workspace.to_string(), HOST, owner.to_string()],
            )
            .unwrap();
        let models = Connection::open(&sidecar).unwrap();
        models.execute_batch("CREATE TABLE approved_models(id INTEGER PRIMARY KEY,revision INTEGER NOT NULL,models TEXT NOT NULL);
            INSERT INTO approved_models VALUES(1,7,'[\"other\"]');").unwrap();
        for file in [&workspace_db, &sidecar] {
            fs::set_permissions(file, fs::Permissions::from_mode(0o600)).unwrap();
        }
        drop(board);
        drop(models);

        let missing = root.path().join("archive-only");
        let report = super::super::restore(&archive, &missing, 6).unwrap();
        assert_eq!(
            report["workspaceModelApprovals"],
            json!({"source":"approval-required","approved":0})
        );
        assert_eq!(policy_at(&missing, workspace).approved, Some(vec![]));

        let expected_sidecar = fs::read(&sidecar).unwrap();
        let recovered = root.path().join("recovered-with-approvals");
        let report =
            restore_with_model_approvals(&archive, &recovered, 7, Some(&stopped_copy)).unwrap();
        assert_eq!(
            report["workspaceModelApprovals"],
            json!({"source":"stopped-standalone","approved":1})
        );
        assert_eq!(fs::read(&sidecar).unwrap(), expected_sidecar);
        let policy = policy_at(&recovered, workspace);
        assert_eq!(policy.revision, 7);
        assert_eq!(policy.approved, Some(vec!["other".into()]));

        let native = root.path().join("native.archive");
        Store::open(&recovered).unwrap().backup(&native).unwrap();
        let second = root.path().join("native-restore");
        let report = super::super::restore(&native, &second, 8).unwrap();
        assert_eq!(
            report["workspaceModelApprovals"],
            json!({"source":"native-archive","approved":1})
        );
        assert_eq!(policy_at(&second, workspace), policy);

        let invalid = root.path().join("invalid");
        let models = Connection::open(&sidecar).unwrap();
        models
            .execute(
                "UPDATE approved_models SET models='[\"other\",\"other\"]'",
                [],
            )
            .unwrap();
        drop(models);
        assert_eq!(
            restore_with_model_approvals(&archive, &invalid, 9, Some(&stopped_copy)),
            Err(SOURCE)
        );
        assert!(!invalid.exists());

        let models = Connection::open(&sidecar).unwrap();
        models
            .execute_batch(
                "DROP TABLE approved_models;
            CREATE VIEW approved_models AS SELECT 1 AS id,7 AS revision,'[\"other\"]' AS models",
            )
            .unwrap();
        drop(models);
        assert_eq!(
            restore_with_model_approvals(&archive, &invalid, 10, Some(&stopped_copy)),
            Err(SOURCE)
        );
        assert!(!invalid.exists());

        fs::remove_file(&sidecar).unwrap();
        let absent_sidecar = root.path().join("absent-sidecar");
        let report =
            restore_with_model_approvals(&archive, &absent_sidecar, 11, Some(&stopped_copy))
                .unwrap();
        assert_eq!(
            report["workspaceModelApprovals"],
            json!({"source":"approval-required","approved":0})
        );
        assert_eq!(policy_at(&absent_sidecar, workspace).approved, Some(vec![]));

        let board = Connection::open(&workspace_db).unwrap();
        board
            .execute(
                "UPDATE installation SET id=?1",
                [Uuid::new_v4().to_string()],
            )
            .unwrap();
        drop(board);
        assert_eq!(
            restore_with_model_approvals(&archive, &invalid, 12, Some(&stopped_copy)),
            Err(SOURCE)
        );
        assert!(!invalid.exists());
    }

    #[test]
    fn restored_team_without_a_policy_is_distinct_from_fresh_installation() {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(root.path()).unwrap();
        let workspace = store.preview_workspace().unwrap();
        let owner = store
            .preview_setup(
                "operator",
                "Operator",
                "fictional-password",
                "fixture-session",
                10_000,
            )
            .unwrap();
        let db = store
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
            .unwrap();
        db.execute(
            "INSERT INTO preview_team VALUES(1,?1,'Fixture team','operator',?2)",
            params![HOST, owner.id.to_string()],
        )
        .unwrap();
        assert_eq!(
            providers::approved_snapshot(&db, workspace)
                .unwrap()
                .approved,
            None
        );
        db.execute(
            "INSERT INTO preview_identity_audit(actor,action,at) VALUES('operator','restore',1)",
            [],
        )
        .unwrap();
        assert_eq!(
            providers::approved_snapshot(&db, workspace)
                .unwrap()
                .approved,
            Some(vec![])
        );
    }
}
