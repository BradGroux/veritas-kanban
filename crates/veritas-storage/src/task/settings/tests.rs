use super::*;

const AUTH: &str = "test auth";
const NOW: i64 = 1_900_000_000_000;

fn fixture() -> (tempfile::TempDir, Store, Uuid) {
    let directory = tempfile::tempdir().unwrap();
    let store = Store::open(directory.path()).unwrap();
    store.preview_workspace().unwrap();
    let actor = store
        .preview_setup_with_recovery(
            "owner",
            "Fixture",
            "test pw",
            "test recovery",
            AUTH,
            NOW,
            NOW + 10_000,
        )
        .unwrap()
        .id;
    store.preview_save(actor, AUTH, NOW, Save {
        revision: 1, version: 0, mutation: Uuid::new_v4(), name: "Fixture".into(),
        data: json!({"projects":["Trial"],"types":["Task"],"tasks":[],"templates":[],"messages":[],"draft":"kept"})
    }).unwrap();
    (directory, store, actor)
}

#[test]
fn reset_uses_private_version_and_keeps_board_and_draft() {
    let (_directory, store, actor) = fixture();
    let before = store.preview_state(actor).unwrap();
    let request = json!({"operation":"reset","actor":actor,"role":"owner","confirmed":true,"version":before.version});
    let result = store.transfer_settings(actor, AUTH, NOW, &request).unwrap();
    let after = store.preview_state(actor).unwrap();
    assert_eq!(result["version"], before.version + 1);
    assert_eq!(before.revision, after.revision);
    assert_eq!(before.shared, after.shared);
    assert_eq!(after.prefs["draft"], "kept");
    assert_eq!(after.prefs["boardDefaults"]["layout"], "project");
    assert_eq!(
        store.transfer_settings(actor, AUTH, NOW, &request),
        Err(PREFERENCES_CHANGED)
    );
}

#[test]
fn failed_system_journal_rolls_back_tick_and_restart_cannot_repeat_task() {
    let (directory, store, actor) = fixture();
    let before = store.preview_state(actor).unwrap();
    let request = json!({
        "action":"add","revision":before.revision,"project":0,"title":"Scheduled",
        "kind":"task","frequency":"daily","next":NOW
    });
    store
        .configure_recurring(actor, AUTH, NOW, &request, &[])
        .unwrap();
    assert!(matches!(
        store.configure_recurring(actor, AUTH, NOW, &request, &[]),
        Err(TaskError::AccountChanged(_))
    ));
    let db = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    db.execute_batch(
        "CREATE TRIGGER stop_schedule BEFORE INSERT ON preview_journal
                       WHEN NEW.origin='system' BEGIN SELECT RAISE(ABORT,'test'); END;",
    )
    .unwrap();
    assert!(store.run_recurring(NOW, &[]).is_err());
    let rejected = store.preview_state(actor).unwrap();
    assert_eq!(rejected.revision, before.revision + 1);
    assert_eq!(rejected.shared.unwrap()["tasks"], json!([]));
    db.execute_batch("DROP TRIGGER stop_schedule;").unwrap();
    drop(db);
    drop(store);
    let store = Store::open(directory.path()).unwrap();
    assert!(store.run_recurring(NOW, &[]).unwrap());
    assert!(!store.run_recurring(NOW, &[]).unwrap());
    let after = store.preview_state(actor).unwrap();
    assert_eq!(after.revision, rejected.revision + 1);
    assert_eq!(after.version, before.version);
    assert_eq!(after.shared.unwrap()["tasks"].as_array().unwrap().len(), 1);
    let history = store.preview_history(actor, 1, None).unwrap();
    assert_eq!(history.rows.len(), 1);
    assert_eq!(history.rows[0]["origin"], "system");
}
