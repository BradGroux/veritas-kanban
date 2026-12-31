use super::*;
use std::cell::Cell;

const HASH: &str = "opaque session hash";

fn evidence(store: &Store, actor: Uuid) -> Value {
    let state = store.preview_state(actor).unwrap();
    let db = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap();
    let mut tables = json!({});
    let mut schema=db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").unwrap();
    for row in schema.query_map([], |r| r.get::<_, String>(0)).unwrap() {
        let name = row.unwrap();
        let mut statement = db
            .prepare(&format!("SELECT * FROM \"{}\"", name.replace('"', "\"\"")))
            .unwrap();
        let columns = statement.column_count();
        let mut rows = statement
            .query_map([], |r| {
                (0..columns)
                    .map(|i| r.get_ref(i).map(|v| format!("{v:?}")))
                    .collect::<Result<Vec<_>, _>>()
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        rows.sort();
        tables[name] = json!(rows);
    }
    json!({"tables":tables,"shared":state.shared,"prefs":state.prefs,"revision":state.revision,"version":state.version,"cursor":state.cursor})
}

#[test]
fn failures_on_both_sides_of_commit_survive_reopen() {
    for after in [false, true] {
        let (dir, store, workspace, actor) = setup();
        store
            .preview_save(actor, HASH, 1, save(1, 0, "Initial"))
            .unwrap();
        store.publish_pending(|| {}).unwrap();
        let before = evidence(&store, actor);
        let mut request = save(2, 1, "Accepted");
        request.data["dark"] = json!(true);
        let failed = store.apply_edit(actor, HASH, 2, Edit::Save(request.clone()), |committed| {
            if committed == after {
                Err(Error::StoreUnavailable.into())
            } else {
                Ok(())
            }
        });
        assert_eq!(failed, Err(TaskError::Storage(Error::StoreUnavailable)));
        let observed = evidence(&store, actor);
        drop(store);
        let store = Store::open(dir.path()).unwrap();
        assert_eq!(store.preview_workspace().unwrap(), workspace);
        assert_eq!(evidence(&store, actor), observed);
        if after {
            assert_eq!(observed["revision"], 3);
            assert_eq!(observed["prefs"]["dark"], true);
            assert_eq!(observed["shared"]["tasks"][0]["title"], "Accepted");
            assert_eq!(
                observed["tables"]["preview_pending"]
                    .as_array()
                    .unwrap()
                    .len(),
                1
            );
        } else {
            assert_eq!(observed, before);
        }
        let receipt = store.preview_save(actor, HASH, 3, request).unwrap();
        assert_eq!(
            receipt,
            Receipt {
                revision: 3,
                version: 2
            }
        );
        if after {
            // A successful interactive retry refreshes the session idle limit.
            // Every other column must remain unchanged, including hard expiry.
            let mut expected = observed;
            let idle = &mut expected["tables"]["preview_sessions"][0][4];
            assert_eq!(*idle, json!(format!("Integer({})", identity::DAY + 2)));
            *idle = json!(format!("Integer({})", identity::DAY + 3));
            assert!(
                evidence(&store, actor) == expected,
                "Replay changed more than the session activity time"
            );
        }
        let wakes = Cell::new(0);
        for _ in 0..2 {
            store
                .publish_pending(|| wakes.set(wakes.get() + 1))
                .unwrap();
        }
        assert_eq!(wakes.get(), 1);
        assert_eq!(store.preview_history(actor, 1, None).unwrap().rows.len(), 2);
    }
}

#[test]
fn restore_rechecks_the_base_and_keeps_later_changes() {
    let (_dir, store, _, actor) = setup();
    store
        .preview_save(actor, HASH, 1, save(1, 0, "Before"))
        .unwrap();
    store
        .preview_save(actor, HASH, 2, save(2, 1, "After"))
        .unwrap();
    let mut request = Restore {
        revision: 3,
        version: 2,
        task: 1,
        seq: 2,
        field: "title".into(),
        mutation: Uuid::new_v4(),
    };
    let mut assign = save(3, 2, "After");
    assign.data["tasks"][0]["owner"] = json!(0);
    store.preview_save(actor, HASH, 3, assign).unwrap();
    assert_eq!(
        store.preview_restore(actor, HASH, 4, request.clone()),
        Err(TaskError::Conflict)
    );
    request.revision = 4;
    request.version = 3;
    for field in ["output", "decision", "attemptId", "checks"] {
        let mut forbidden = request.clone();
        forbidden.field = field.into();
        assert!(store.preview_restore(actor, HASH, 4, forbidden).is_err());
    }
    let saved = store
        .preview_restore(actor, HASH, 5, request.clone())
        .unwrap();
    assert_eq!(saved.revision, 5);
    assert_eq!(
        store.preview_restore(actor, HASH, 6, request).unwrap(),
        saved
    );
    let board = store.preview_state(actor).unwrap().shared.unwrap();
    assert_eq!(board["tasks"][0]["title"], "Before");
    assert_eq!(board["tasks"][0]["owner"], 0);
    let rows = store.preview_history(actor, 1, None).unwrap().rows;
    assert_eq!(rows.len(), 4);
    assert_eq!(rows[0]["delta"], json!({"title":["After","Before"]}));
    let db = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    assert!(db.execute("DELETE FROM preview_journal", []).is_err());
    assert!(
        db.execute("UPDATE preview_journal SET delta='{}'", [])
            .is_err()
    );
}

#[test]
fn exhausted_writer_wait_leaves_no_partial_effect() {
    let (_dir, store, _, actor) = setup();
    let before = evidence(&store, actor);
    let db = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    db.execute_batch("BEGIN IMMEDIATE").unwrap();
    let started = std::time::Instant::now();
    let result = store.preview_save(actor, HASH, 1, save(1, 0, "Blocked"));
    assert!(started.elapsed() < std::time::Duration::from_secs(5));
    assert_eq!(
        result.unwrap_err().to_string(),
        "The native data store is busy. Try again."
    );
    db.execute_batch("ROLLBACK").unwrap();
    assert_eq!(evidence(&store, actor), before);
}

#[test]
fn schema_upgrade_and_marker_commit_together() {
    let (_dir, store, _, _) = setup();
    let db = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    db.pragma_update(None, "user_version", 1).unwrap();
    db.execute_batch(
        "DELETE FROM preview_record_snapshots; UPDATE preview_workspace SET board='broken'",
    )
    .unwrap();
    assert!(store.preview_workspace().is_err());
    let version = || {
        db.pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0))
            .unwrap()
    };
    assert_eq!(version(), 1);
    db.execute(
        "UPDATE preview_workspace SET board=?1",
        [board("First").to_string()],
    )
    .unwrap();
    store.preview_workspace().unwrap();
    assert_eq!(version(), VERSION);
}
