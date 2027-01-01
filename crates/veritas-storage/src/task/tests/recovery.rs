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

#[test]
fn promotion_and_restore_cannot_revive_a_demoted_admin_exception() {
    use std::os::unix::fs::OpenOptionsExt;
    let (_dir, store, _, owner) = setup();
    store
        .preview_admin(
            owner,
            HASH,
            1,
            Admin::Invite {
                label: "Reviewer".into(),
                username: None,
                role: None,
                verified: false,
                replace: None,
                digest: "invite".into(),
            },
        )
        .unwrap();
    let admin = store
        .preview_join(Join {
            username: "reviewer".into(),
            name: "Reviewer".into(),
            password_hash: "secret".into(),
            recovery_hash: "recovery".into(),
            invitation_hash: "invite".into(),
            existing_password_hash: None,
            session_hash: Some("reviewer-session".into()),
            now: 2,
            hard_expires: 10000,
        })
        .unwrap()
        .actor
        .id;
    let role = |now, role: &str| {
        store
            .preview_admin(
                owner,
                HASH,
                now,
                Admin::SetRole {
                    id: admin,
                    role: role.into(),
                    previous: None,
                },
            )
            .unwrap()
    };
    role(3, "admin");
    let update = |at, actor, hash: &str, change: &dyn Fn(&mut Value)| {
        let state = store.preview_state(actor).unwrap();
        let mut data = state.shared.unwrap_or_else(|| board("Verify release"));
        change(&mut data);
        store
            .preview_save(
                actor,
                hash,
                at,
                Save {
                    revision: state.revision,
                    version: state.version,
                    mutation: Uuid::new_v4(),
                    name: state.actor.name,
                    data,
                },
            )
            .unwrap();
    };
    update(4, owner, HASH, &|data| {
        data["tasks"][0]["output"] = json!("Edition 1");
    });
    update(5, owner, HASH, &|data| {
        data["tasks"][0]["gate"] = json!({"approval":true,"proof":1});
    });
    let task = store.preview_state(owner).unwrap().shared.unwrap()["tasks"][0].clone();
    let scope = json!([
        veritas_core::planning::review_evidence(&task),
        1,
        true,
        "",
        []
    ])
    .to_string();
    let append = |at, actor, hash: &str, kind: &str, mut extra: Value| {
        let id = Uuid::new_v4();
        extra.as_object_mut().unwrap().extend(
            json!({"id":id,"at":at,"actor":actor,"task":1,"kind":kind})
                .as_object()
                .unwrap()
                .clone(),
        );
        update(at, actor, hash, &|data| {
            data.as_object_mut()
                .unwrap()
                .entry("goalEvents")
                .or_insert_with(|| json!([]))
                .as_array_mut()
                .unwrap()
                .push(extra.clone())
        });
        id
    };
    let goal = append(6, owner, HASH, "create", json!({"title":"Verify release"}));
    let check = append(
        7,
        owner,
        HASH,
        "add",
        json!({"goal":goal,"method":"Human review","title":"Check the copy"}),
    );
    let permission = append(
        8,
        owner,
        HASH,
        "allow",
        json!({"goal":goal,"check":check,"scope":scope,"product":1,"revision":1,"edition":1}),
    );
    append(
        9,
        admin,
        "reviewer-session",
        "waive",
        json!({"goal":goal,"check":check,"permission":permission,"expires":8000,"role":"admin","note":"Verify later"}),
    );
    let archive = tempfile::tempdir().unwrap();
    let path = archive.path().canonicalize().unwrap().join(crate::DATABASE);
    std::fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(&path)
        .unwrap();
    store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap()
        .backup("main", &path, None::<fn(rusqlite::backup::Progress)>)
        .unwrap();
    role(10, "member");
    role(11, "admin");
    let restored = Store::open(archive.path()).unwrap();
    restored
        .preview_restore_authority(&store.preview_authority_watermark().unwrap(), 12)
        .unwrap();
    for copy in [&store, &restored] {
        let state = copy.preview_state(owner).unwrap();
        assert_eq!(state.accounts[1].role, "admin");
        let data = state.shared.unwrap();
        let log = data["goalEvents"].as_array().unwrap();
        assert_eq!(log.len(), 5);
        assert_eq!(log[4]["kind"], "revoke");
        assert_eq!(log[4]["actor"], owner.to_string());
        assert_eq!(log[4]["permission"], permission.to_string());
    }
}

#[test]
fn private_backup_roundtrip_rejects_damage_and_preserves_newer_writes() {
    use std::fs;
    use std::os::unix::fs::{PermissionsExt, symlink};
    let (dir, store, workspace, owner) = setup();
    let mut initial = save(1, 0, "Original edition");
    initial.data["draft"] = json!("Personal text");
    initial.data["tasks"][0]["sources"] = json!([{"name":"fixture.bin","bytes":"AP+A"}]);
    store.preview_save(owner, HASH, 1, initial).unwrap();
    let before = evidence(&store, owner);
    let copy = dir.path().join("first.vknative");
    let meta = store.backup(&copy).unwrap();
    assert_eq!(before, evidence(&store, owner));
    assert_eq!(meta["workspace"], workspace.to_string());
    assert_eq!(meta["inventory"]["attachments"]["bytes"], 3);
    let data = fs::read_to_string(&copy).unwrap();
    for secret in ["opaque password hash", HASH] {
        assert!(!data.contains(secret));
    }
    for private in ["Original edition", "Personal text", "fixture.bin"] {
        assert!(data.contains(private));
        assert!(!meta.to_string().contains(private));
    }
    assert!(store.backup(&copy).is_err());
    assert_eq!(backup::verify(&copy).unwrap(), meta);
    assert!(backup::restore(&copy, dir.path(), 2).is_err());
    let link = dir.path().join("link");
    symlink(&copy, &link).unwrap();
    assert!(backup::verify(&link).is_err());
    let other = dir.path().join("bad");
    let target = dir.path().join("restored");
    for altered in [
        data.replace("Original edition", "Altered edition"),
        data[..data.len() - 1].to_owned(),
        data.clone() + "x",
    ] {
        fs::write(&other, altered).unwrap();
        fs::set_permissions(&other, fs::Permissions::from_mode(0o600)).unwrap();
        assert!(backup::restore(&other, &target, 3).is_err());
        assert!(!target.exists());
    }
    store
        .preview_save(owner, HASH, 4, save(2, 1, "Later work"))
        .unwrap();
    let recent = evidence(&store, owner);
    let report = backup::restore(&copy, &target, 5).unwrap();
    assert_eq!(report["locked"], 1);
    let restored = Store::open(&target).unwrap();
    assert_eq!(restored.preview_workspace().unwrap(), workspace);
    assert!(restored.preview_session(HASH, 6).unwrap().is_none());
    assert!(restored.preview_login("owner").unwrap().is_none());
    let after = evidence(&restored, owner);
    for key in ["shared", "prefs", "version", "cursor"] {
        assert_eq!(after[key], before[key], "{key}")
    }
    for table in [
        "preview_journal",
        "preview_mutations",
        "preview_room_messages",
        "preview_rounds",
    ] {
        assert_eq!(after["tables"][table], before["tables"][table], "{table}");
    }
    assert_ne!(
        after["tables"]["preview_stream"],
        before["tables"]["preview_stream"]
    );
    assert!(backup::restore(&copy, &target, 6).is_err());
    assert_eq!(evidence(&store, owner), recent);
    assert_eq!(fs::read_to_string(&copy).unwrap(), data);
    let new_copy = dir.path().join("later.vknative");
    store.backup(&new_copy).unwrap();
    let later = dir.path().join("later");
    backup::restore(&new_copy, &later, 7).unwrap();
    assert_eq!(
        evidence(&Store::open(&later).unwrap(), owner)["shared"],
        recent["shared"]
    );
}

#[test]
fn daily_retention_rotates_only_after_verification_and_preserves_damage() {
    use std::fs;
    let (dir, store, _, _) = setup();
    let daily = backup::Daily::default();
    let folder = dir.path().join("automatic-backups");
    let day = 86_400_000;
    let now = 1_800_000_000_000;
    let mut names = vec![];
    for i in 0..9 {
        let result = daily.check(&store, now + i * day, false).unwrap();
        assert_eq!(result["error"], false);
        names.push(folder.join(format!("{}.vknative", result["last"].as_str().unwrap())));
    }
    assert!(!names[0].exists() && !names[1].exists());
    for path in &names[2..] {
        assert!(backup::verify(path).is_ok())
    }
    let newest = &names[8];
    fs::write(newest, b"truncated").unwrap();
    assert_eq!(
        daily.check(&store, now + 8 * day, true).unwrap()["error"],
        true
    );
    assert_eq!(fs::read(newest).unwrap(), b"truncated");
    assert_eq!(fs::read_dir(&folder).unwrap().count(), 7);
}
