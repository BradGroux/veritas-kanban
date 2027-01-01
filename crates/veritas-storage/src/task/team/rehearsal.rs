//! Restore an older SQLite image in isolation. The live file stays untouched.
use super::*;
use std::fs::OpenOptions;
use std::os::unix::fs::OpenOptionsExt;

#[test]
fn old_copy_cannot_reissue_spent_credentials_or_resume_queued_work() {
    let dir = tempfile::tempdir().unwrap();
    let live = Store::open(dir.path()).unwrap();
    let workspace = live.preview_workspace().unwrap();
    let actor = live
        .preview_setup_with_recovery(
            "owner",
            "Owner",
            "previous",
            "one-use",
            "old-session",
            1,
            5000,
        )
        .unwrap()
        .id;
    live.change_agent_token(
        actor,
        "old-session",
        2,
        1,
        tokens::TokenChange::Issue {
            label: "Read",
            digest: "agent-digest",
        },
    )
    .unwrap();
    let queued = admission::Admission {
        workspace,
        actor,
        operation: Uuid::new_v4(),
        capability: admission::Capability::LocalWorker,
    };
    live.reserve_operation(queued, "old-session", false, 3)
        .unwrap();

    use crate::task::jobs::{Owner, WorkerAuth, WorkerKind};
    let manager = Owner {
        actor,
        session: "old-session",
    };
    let digest = "b".repeat(64);
    let worker = live
        .job_enroll(manager, 3, WorkerKind::Remote, Some(&digest))
        .unwrap();
    live.job_set_paused(manager, 3, false).unwrap();
    let worker_auth = WorkerAuth::Remote {
        workspace,
        worker,
        digest: &digest,
    };
    assert!(live.job_claim(worker_auth, 3).unwrap().is_none());
    let archive = tempfile::tempdir().unwrap();
    let path = archive.path().canonicalize().unwrap().join(DATABASE);
    OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(&path)
        .unwrap();
    let db = live
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap();
    db.backup("main", &path, None::<fn(rusqlite::backup::Progress)>)
        .unwrap();
    live.preview_recover(
        "owner",
        "one-use",
        "replacement",
        "new-recovery",
        "new-session",
        4,
        5000,
    )
    .unwrap();
    let current = live.preview_authority_watermark().unwrap();

    let restored = Store::open(archive.path()).unwrap();
    assert_eq!(restored.preview_workspace().unwrap(), workspace);
    let mut foreign = current.clone();
    foreign.workspace = Uuid::new_v4();
    assert!(restored.preview_restore_authority(&foreign, 5).is_err());
    restored.preview_restore_authority(&current, 6).unwrap();
    assert!(
        restored
            .preview_session("old-session", 7)
            .unwrap()
            .is_none()
    );
    assert!(restored.preview_login("owner").unwrap().is_none());
    assert!(
        restored
            .preview_recover(
                "owner",
                "one-use",
                "invalid",
                "another",
                "bad-session",
                7,
                5000
            )
            .is_err()
    );
    assert!(restored.agent_summary("agent-digest", 7).is_err());
    assert!(restored.claim_operation(queued, 7).is_err());
    assert!(matches!(
        restored.job_claim(worker_auth, 7),
        Err(TaskError::Denied(_))
    ));
    assert!(live.preview_session("new-session", 7).unwrap().is_some());
    let db = restored
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap();
    assert!(
        db.query_row("SELECT paused FROM native_worker_control", [], |r| r
            .get::<_, bool>(0))
            .unwrap()
    );
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM preview_accounts WHERE role='owner'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        1
    );
    for action in ["setup", "recover", "restore"] {
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM preview_identity_audit WHERE action=?1",
                [action],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1,
            "{action}"
        );
    }
}

#[test]
fn interrupted_enrollment_and_recovery_leave_one_retryable_owner() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let id = store.preview_workspace().unwrap();
    let plan = store
        .plan_team("private.host.ts.net", "Team", "chief")
        .unwrap();
    let db = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    let interrupt = || {
        db.execute_batch(
            "CREATE TRIGGER interrupt BEFORE INSERT ON preview_identity_audit
        BEGIN SELECT RAISE(ABORT,'interrupted'); END;",
        )
        .unwrap()
    };
    let resume = || db.execute_batch("DROP TRIGGER interrupt").unwrap();
    let enroll =
        || store.preview_enroll_team(id, &plan.host, &plan.name, &plan.username, "one-use", 1);
    let board_revision = || {
        db.query_row("SELECT revision FROM preview_workspace", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap()
    };
    assert!(
        store
            .preview_enroll_team(
                Uuid::new_v4(),
                &plan.host,
                &plan.name,
                &plan.username,
                "wrong-workspace",
                1,
            )
            .is_err()
    );
    interrupt();
    assert!(enroll().is_err());
    assert!(!store.registered_team().unwrap().unwrap().enrolled);
    resume();
    let actor = enroll().unwrap();
    assert_eq!(actor.id, plan.owner);
    assert_eq!(enroll(), Err(TaskError::AlreadySetup));
    assert_eq!(board_revision(), 0);
    let before = store.preview_authority_watermark().unwrap();
    let recover = || {
        store.preview_recover(
            "chief",
            "one-use",
            "password",
            "replacement",
            "session",
            2,
            1000,
        )
    };
    interrupt();
    assert!(recover().is_err());
    assert!(store.preview_session("session", 3).unwrap().is_none());
    assert_eq!(store.preview_authority_watermark().unwrap(), before);
    resume();
    assert_eq!(recover().unwrap(), actor);
    assert!(recover().is_err());
    assert_eq!(board_revision(), 0);
    let authority = store.preview_authority_watermark().unwrap();
    assert_eq!(authority.accounts.len(), 1);
    assert_eq!(
        authority
            .audit
            .iter()
            .map(|r| r.action.as_str())
            .collect::<Vec<_>>(),
        ["enroll", "recover"]
    );
}

#[test]
fn browser_sessions_keep_only_coarse_device_labels() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    store.preview_workspace().unwrap();
    let owner = store
        .for_browser("Windows Chrome Safari Edg fictional-detail")
        .preview_setup("owner", "Owner", "phc", "session", 10000)
        .unwrap();
    let rows = store
        .preview_browser_sessions(owner.id, "session", 1)
        .unwrap();
    assert_eq!(rows[0].client, "Edge on Windows");
    assert_eq!(
        store
            .for_browser("iPhone CriOS Safari private")
            .client_label,
        "Chrome on iOS"
    );
    assert_eq!(
        store.for_browser("unrecognized raw header").client_label,
        "Browser"
    );
}
