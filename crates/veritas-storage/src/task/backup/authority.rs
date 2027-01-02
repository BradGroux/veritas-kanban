//! Carry restrictions from a trusted, stopped current native copy into an older archive.
use super::*;

const SOURCE: TaskError = TaskError::InvalidInput(
    "Choose a private, stopped native source copy with the same workspace, owner and audit history.",
);

pub(super) struct Applied {
    pub audit_records: usize,
    pub revoked_grants: usize,
    pub models: Option<Value>,
    pub revision: i64,
}

pub(super) fn carry(tx: &Transaction<'_>, directory: &Path) -> Result<Applied> {
    let metadata = fs::symlink_metadata(directory).map_err(|_| SOURCE)?;
    if !metadata.is_dir() || metadata.permissions().mode() & 0o077 != 0 {
        return Err(SOURCE);
    }
    let directory = fs::canonicalize(directory).map_err(|_| SOURCE)?;
    let current = open_stopped(&directory, DATABASE).map_err(|_| SOURCE)?;
    let application: i64 = current
        .pragma_query_value(None, "application_id", |row| row.get(0))
        .map_err(|_| SOURCE)?;
    let version: i64 = current
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(|_| SOURCE)?;
    if application != APPLICATION_ID || crate::schema::check(&current).is_err() {
        return Err(SOURCE);
    }
    // The stopped source stays untouched. Convert an earlier build's copy.
    let scratch = private_workspace()?;
    let current = if version < VERSION {
        let path = scratch.path().join(DATABASE);
        current
            .backup("main", &path, None::<fn(rusqlite::backup::Progress)>)
            .map_err(|_| SOURCE)?;
        let mut copy = connect(&path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        crate::schema::upgrade(&mut copy)?;
        copy
    } else {
        current
    };
    let singleton: i64 = current
        .query_row("SELECT singleton FROM veritas_storage", [], |row| {
            row.get(0)
        })
        .map_err(|_| SOURCE)?;
    if singleton != 1 {
        return Err(SOURCE);
    }
    let current_revision: i64 = current
        .query_row(
            "SELECT revision FROM workspace WHERE singleton=1",
            [],
            |row| row.get(0),
        )
        .map_err(|_| SOURCE)?;
    let archived_revision: i64 = tx.query_row(
        "SELECT revision FROM workspace WHERE singleton=1",
        [],
        |row| row.get(0),
    )?;
    let current_host = identity::state_team(&current)
        .map_err(|_| SOURCE)?
        .map(|team| team.host);
    let archived_host = identity::state_team(tx)?.map(|team| team.host);
    if !(archived_revision..=MAX_NUMBER).contains(&current_revision)
        || current_host != archived_host
    {
        return Err(SOURCE);
    }

    let watermark = identity::authority(&current).map_err(|_| SOURCE)?;
    let prefix = identity::apply_fences(tx, &watermark).map_err(|_| SOURCE)?;
    let revoked_grants = restrict_grants(tx, &current)?;
    let models = if archived_host.is_some() {
        let older = providers::approved_snapshot(tx, watermark.workspace)?;
        let latest =
            providers::approved_snapshot(&current, watermark.workspace).map_err(|_| SOURCE)?;
        let mut approved = older.approved.unwrap_or_default();
        let allowed = latest.approved.unwrap_or_default();
        approved.retain(|name| allowed.contains(name));
        let revision = increment(older.revision.max(latest.revision))?;
        tx.execute(
            "INSERT INTO provider_models(workspace,revision,approved) VALUES (?1,?2,?3)
             ON CONFLICT(workspace) DO UPDATE SET revision=excluded.revision,approved=excluded.approved",
            params![watermark.workspace.to_string(),revision,json!(approved).to_string()],
        )?;
        Some(json!({"source":"authority-intersection","approved":approved.len()}))
    } else {
        None
    };
    require_stopped(&directory, DATABASE).map_err(|_| SOURCE)?;
    Ok(Applied {
        audit_records: watermark.audit.len() - prefix,
        revoked_grants,
        models,
        revision: current_revision,
    })
}

fn restrict_grants(tx: &Transaction<'_>, current: &Connection) -> Result<usize> {
    let archived = tx
        .prepare("SELECT id,generation FROM connection_grants WHERE state<>'revoked'")?
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let mut latest = current
        .prepare("SELECT state,generation FROM connection_grants WHERE id=?1")
        .map_err(|_| SOURCE)?;
    let mut revoked = 0;
    for (id, generation) in archived {
        let status = latest
            .query_row([&id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })
            .optional()
            .map_err(|_| SOURCE)?;
        let (state, latest_generation) = status
            .as_ref()
            .map_or(("revoked", generation), |(state, generation)| {
                (state.as_str(), *generation)
            });
        let fence = generation.max(latest_generation);
        if state == "revoked" {
            tx.execute(
                "UPDATE connection_grants SET state='revoked',generation=?2 WHERE id=?1",
                params![id, fence],
            )?;
            tx.execute("UPDATE connection_jobs SET status='cancelled' WHERE grant_id=?1 AND status IN ('pending approval','queued')", [&id])?;
            revoked += 1;
        } else {
            // Normal restore will rotate once more when it pauses this grant.
            if !matches!(state, "active" | "paused") || !(1..MAX_NUMBER).contains(&fence) {
                return Err(SOURCE);
            }
            tx.execute(
                "UPDATE connection_grants SET generation=?2 WHERE id=?1",
                params![id, fence],
            )?;
        }
    }
    Ok(revoked)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SESSION: &str = "original owner session";

    fn team(directory: &Path) -> (Store, Uuid, Uuid) {
        let store = Store::open(directory).unwrap();
        let workspace = store.preview_workspace().unwrap();
        let owner = store
            .preview_setup_with_recovery(
                "operator",
                "Operator",
                "old password",
                "old recovery",
                SESSION,
                1,
                50_000,
            )
            .unwrap()
            .id;
        let db = store
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
            .unwrap();
        db.execute(
            "INSERT INTO team VALUES(1,'fixture.test-tailnet.ts.net','Fixture team','operator',?1)",
            [owner.to_string()],
        )
        .unwrap();
        (store, workspace, owner)
    }

    #[test]
    fn restore_carries_later_removals_reservations_and_only_shared_model_approvals() {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().join("current");
        let (live, workspace, owner) = team(&directory);
        let db = live
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
            .unwrap();
        let removed = Uuid::new_v4();
        let reserved = Uuid::new_v4();
        db.execute(
            "INSERT INTO accounts(slot,id,username,name,role,credential,prefs)
            VALUES(1,?1,'member','Member','member',1,'{}')",
            [removed.to_string()],
        )
        .unwrap();
        db.execute(
            "INSERT INTO reserved_names VALUES('reserved',?1,1)",
            [reserved.to_string()],
        )
        .unwrap();
        db.execute(
            "INSERT INTO provider_models VALUES(?1,2,'[\"common\",\"old-only\"]')",
            [workspace.to_string()],
        )
        .unwrap();
        let revoked = Uuid::new_v4().to_string();
        let active = Uuid::new_v4().to_string();
        let grant = json!({"caller":"Fixture","project":"0","action":"project.summary","edition":"1",
            "fields":["revision"],"expires":10_000,"maxRequests":10,"maxConcurrent":1,
            "maxMillis":100,"maxCents":0,"approval":false});
        for id in [&revoked, &active] {
            db.execute(
                "INSERT INTO connection_grants(id,workspace,policy,state,generation)
                VALUES(?1,?2,?3,'active',1)",
                params![id, workspace.to_string(), grant.to_string()],
            )
            .unwrap();
        }
        for status in ["queued", "running"] {
            db.execute("INSERT INTO connection_jobs(id,grant_id,request_key,fingerprint,edition,status,created,deadline,request)
                VALUES(?1,?2,?3,zeroblob(32),'1',?3,1,10_000,'{}')", params![Uuid::new_v4().to_string(),revoked,status]).unwrap();
        }
        drop(db);
        let archive = root.path().join("older.vknative");
        live.backup(&archive).unwrap();
        live.preview_admin(
            owner,
            SESSION,
            2,
            Admin::Remove {
                id: removed,
                previous: Some("member".into()),
            },
        )
        .unwrap();
        live.preview_recover(
            "operator",
            "old recovery",
            "new password",
            "new recovery",
            "current session",
            3,
            50_000,
        )
        .unwrap();
        let later = Uuid::new_v4();
        let db = live
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
            .unwrap();
        db.execute(
            "INSERT INTO accounts(slot,id,username,name,role,credential,prefs)
            VALUES(2,?1,'later','Later','member',1,'{}')",
            [later.to_string()],
        )
        .unwrap();
        db.execute(
            "UPDATE reserved_names SET credential=3 WHERE username='reserved'",
            [],
        )
        .unwrap();
        db.execute(
            "UPDATE provider_models SET revision=4,approved='[\"common\",\"new-only\"]'",
            [],
        )
        .unwrap();
        db.execute("UPDATE workspace SET revision=8", []).unwrap();
        db.execute(
            "UPDATE connection_grants SET state='revoked',generation=3 WHERE id=?1",
            [&revoked],
        )
        .unwrap();
        db.execute(
            "UPDATE connection_grants SET generation=3 WHERE id=?1",
            [&active],
        )
        .unwrap();
        drop(db);
        let current = live.preview_authority_watermark().unwrap();
        let before = fs::read(directory.join(DATABASE)).unwrap();

        let destination = root.path().join("restored");
        let options = RestoreOptions {
            authority_from: Some(&directory),
            ..RestoreOptions::default()
        };
        let report = restore_with_options(&archive, &destination, 4, options).unwrap();
        assert_eq!(report["authority"]["auditRecords"], 2);
        assert_eq!(report["authority"]["revokedGrants"], 1);
        assert_eq!(report["restoredRevision"], 9);
        assert_eq!(
            report["workspaceModelApprovals"],
            json!({"source":"authority-intersection","approved":1})
        );
        let restored = Store::open(&destination).unwrap();
        let after = restored.preview_authority_watermark().unwrap();
        assert_eq!(after.owner, owner);
        assert!(after.audit.starts_with(&current.audit));
        assert_eq!(after.audit.len(), current.audit.len() + 1);
        assert_eq!(after.audit.last().unwrap().action, "restore");
        assert_eq!(
            restored
                .preview_actor_authority(removed)
                .unwrap()
                .unwrap()
                .role,
            "removed"
        );
        assert!(restored.preview_actor_authority(later).unwrap().is_none());
        assert_eq!(
            after
                .accounts
                .iter()
                .find(|fence| fence.actor == later)
                .unwrap()
                .role,
            "removed"
        );
        assert_eq!(
            after
                .accounts
                .iter()
                .find(|fence| fence.actor == reserved)
                .unwrap()
                .credential,
            3
        );
        assert_eq!(
            restored
                .preview_actor_authority(owner)
                .unwrap()
                .unwrap()
                .credential,
            current
                .accounts
                .iter()
                .find(|fence| fence.actor == owner)
                .unwrap()
                .credential
        );
        assert!(restored.preview_login("operator").unwrap().is_none());
        assert!(
            restored
                .preview_session("current session", 5)
                .unwrap()
                .is_none()
        );
        assert!(
            live.preview_session("current session", 5)
                .unwrap()
                .is_some()
        );
        assert_eq!(fs::read(directory.join(DATABASE)).unwrap(), before);
        let db = restored
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
            .unwrap();
        let policy = providers::approved_snapshot(&db, workspace).unwrap();
        assert_eq!(policy.revision, 5);
        assert_eq!(policy.approved, Some(vec!["common".into()]));
        let grant = |id: &str| {
            db.query_row(
                "SELECT state,generation FROM connection_grants WHERE id=?1",
                [id],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
            )
            .unwrap()
        };
        assert_eq!(grant(&revoked), ("revoked".into(), 3));
        assert_eq!(grant(&active), ("paused".into(), 4));
        let receipt = |key: &str| {
            db.query_row(
                "SELECT status FROM connection_jobs WHERE grant_id=?1 AND request_key=?2",
                params![revoked, key],
                |row| row.get::<_, String>(0),
            )
            .unwrap()
        };
        assert_eq!(receipt("queued"), "cancelled");
        assert_eq!(receipt("running"), "uncertain");

        let db = live
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
            .unwrap();
        db.execute("DELETE FROM provider_models", []).unwrap();
        drop(db);
        let destination = root.path().join("unapproved");
        let report = restore_with_options(&archive, &destination, 6, options).unwrap();
        assert_eq!(report["workspaceModelApprovals"]["approved"], 0);
        let restored = Store::open(&destination).unwrap();
        let db = restored
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
            .unwrap();
        assert_eq!(
            providers::approved_snapshot(&db, workspace)
                .unwrap()
                .approved,
            Some(vec![])
        );
    }

    #[test]
    fn restore_rejects_foreign_forked_and_uncheckpointed_authority_copies() {
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().join("current");
        let (live, _, _) = team(&directory);
        let archive = root.path().join("older.vknative");
        live.backup(&archive).unwrap();
        let foreign = root.path().join("foreign");
        team(&foreign);
        let destination = root.path().join("restore");
        let denied = |source| {
            assert_eq!(
                restore_with_options(
                    &archive,
                    &destination,
                    4,
                    RestoreOptions {
                        authority_from: Some(source),
                        ..RestoreOptions::default()
                    }
                ),
                Err(SOURCE)
            );
            assert!(!destination.exists());
        };
        denied(&foreign);
        let journal = directory.join(format!("{DATABASE}-wal"));
        fs::write(&journal, b"uncheckpointed").unwrap();
        denied(&directory);
        fs::remove_file(journal).unwrap();
        let db = live
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
            .unwrap();
        db.execute_batch(
            "DROP TRIGGER identity_audit_update;
            UPDATE identity_audit SET at=at+1 WHERE action='setup';",
        )
        .unwrap();
        drop(db);
        denied(&directory);
    }
}
