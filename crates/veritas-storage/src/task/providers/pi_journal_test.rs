use super::*;

fn prepare() -> (Fixture, Uuid) {
    let fixture = Fixture::new();
    let thread = Uuid::new_v4();
    let state = fixture.store.preview_state(fixture.actor).unwrap();
    fixture.store.preview_save(
        fixture.actor,
        HASH,
        NOW,
        Save {
            revision: state.revision,
            version: state.version,
            mutation: Uuid::new_v4(),
            name: "Operator".to_owned(),
            data: json!({
                "projects":["Project"],"types":["Work"],"templates":[],"messages":[],
                "tasks":[{"id":7,"p":0,"s":0,"type":0,"title":"Synthetic task","desc":"","date":"",
                    "priority":2,"bin":"","owner":-1,"reviewer":-1,"events":[],"checks":[],"minutes":0,"output":""}],
                "chats":[{"id":thread,"title":"Review","project":0,"task":7,"messages":[]}],
                "dark":false,"notify":true,"views":[],"alerts":[]
            }),
        },
    ).unwrap();
    (fixture, thread)
}

fn launch(fixture: &Fixture, thread: Uuid) -> Lookup {
    launch_provider(fixture, thread, "Pi", true)
}

fn launch_provider(fixture: &Fixture, thread: Uuid, engine: &str, synthetic: bool) -> Lookup {
    let launch = Launch {
        thread,
        task: Some(7),
        engine: engine.into(),
        monthly_limit: 200,
        synthetic,
        ..sample_launch()
    };
    let request = launch.request;
    let (receipt, created) = fixture
        .store
        .provider_start(&fixture.access(), launch)
        .unwrap();
    assert!(created);
    receipt.lookup(request)
}

#[test]
fn pi_export_keeps_exact_reply_and_original_browser_fence_through_publication() {
    let (fixture, thread) = prepare();
    let store = &fixture.store;
    let claim = fixture.access();
    let key = launch_provider(&fixture, thread, "Pi", false);
    let attempt = key.attempt_id.unwrap();
    assert!(
        store
            .provider_pi_review(&claim, attempt, thread, 7)
            .is_err()
    );
    let text = "  Reviewed finding.\nSeparate context remains private.\n";
    store
        .provider_complete(&claim, key, Outcome::Completed, Some(text), || Some(()))
        .unwrap();
    assert_eq!(
        store
            .provider_pi_review(&claim, attempt, thread, 7)
            .unwrap(),
        text
    );

    let other = "pi-export-other-browser";
    store
        .preview_sign_in_checked(
            claim.actor,
            "fictional password",
            other,
            NOW,
            NOW + identity::DAY,
        )
        .unwrap();
    let peer = Access {
        hash: other,
        ..fixture.access()
    };
    let expired = Access {
        now: NOW + identity::DAY,
        ..fixture.access()
    };
    let foreign = Access {
        workspace: Uuid::new_v4(),
        ..fixture.access()
    };
    for (scope, id, thread_id, task) in [
        (&peer, attempt, thread, 7),
        (&expired, attempt, thread, 7),
        (&foreign, attempt, thread, 7),
        (&claim, Uuid::new_v4(), thread, 7),
        (&claim, attempt, Uuid::new_v4(), 7),
        (&claim, attempt, thread, 8),
    ] {
        assert!(
            store
                .provider_pi_review(scope, id, thread_id, task)
                .is_err()
        );
        assert!(
            store
                .provider_pi_export::<()>(scope, id, thread_id, task, |_| panic!(
                    "Out-of-scope reply reached publication"
                ))
                .is_err()
        );
    }

    let competing = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    competing.busy_timeout(std::time::Duration::ZERO).unwrap();
    let published = store
        .provider_pi_export(&claim, attempt, thread, 7, |reply| {
            // The callback holds the same writer reservation as the authority check.
            let error = competing
                .execute("DELETE FROM preview_sessions WHERE digest=?1", [HASH])
                .unwrap_err();
            assert_eq!(
                error.sqlite_error_code(),
                Some(rusqlite::ErrorCode::DatabaseBusy)
            );
            Ok(reply.to_owned())
        })
        .unwrap();
    assert_eq!(published.as_bytes(), text.as_bytes());

    competing.execute("UPDATE preview_accounts SET prefs=json_set(prefs,'$.chats[0].archived',json('true')) WHERE id=?1", [claim.actor.to_string()]).unwrap();
    assert!(
        store
            .provider_pi_export::<()>(&claim, attempt, thread, 7, |_| panic!(
                "An archived chat reached publication"
            ))
            .is_err()
    );
    competing.execute("UPDATE preview_accounts SET prefs=json_remove(prefs,'$.chats[0].archived') WHERE id=?1", [claim.actor.to_string()]).unwrap();
    assert_eq!(
        store
            .provider_pi_review(&claim, attempt, thread, 7)
            .unwrap(),
        text
    );
    store.preview_logout(HASH).unwrap();
    assert!(
        store
            .provider_pi_export::<()>(&claim, attempt, thread, 7, |_| panic!(
                "A signed-out browser reached publication"
            ))
            .is_err()
    );
}

#[test]
fn pi_export_rejects_synthetic_other_engine_transferred_team_and_restored_attempts() {
    let (fixture, thread) = prepare();
    let claim = fixture.access();
    let store = &fixture.store;
    for (engine, synthetic) in [("Pi", true), ("Veritas", false)] {
        let key = launch_provider(&fixture, thread, engine, synthetic);
        store
            .provider_complete(
                &claim,
                key,
                Outcome::Completed,
                Some("Export is unavailable for this outcome."),
                || Some(()),
            )
            .unwrap();
        assert!(
            store
                .provider_pi_review(&claim, key.attempt_id.unwrap(), thread, 7)
                .is_err()
        );
    }
    let failed = launch_provider(&fixture, thread, "Pi", false);
    store
        .provider_complete(&claim, failed, Outcome::Cancelled, None, || Some(()))
        .unwrap();
    assert!(
        store
            .provider_pi_review(&claim, failed.attempt_id.unwrap(), thread, 7)
            .is_err()
    );

    let key = launch_provider(&fixture, thread, "Pi", false);
    let attempt = key.attempt_id.unwrap();
    store
        .provider_complete(
            &claim,
            key,
            Outcome::Completed,
            Some("A complete, local reply."),
            || Some(()),
        )
        .unwrap();
    let db = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    db.execute(
        "UPDATE native_provider_attempts SET executor_attempt=?1 WHERE attempt=?2",
        params![Uuid::new_v4().to_string(), attempt.to_string()],
    )
    .unwrap();
    assert!(
        store
            .provider_pi_review(&claim, attempt, thread, 7)
            .is_err()
    );
    db.execute(
        "UPDATE native_provider_attempts SET executor_attempt=NULL WHERE attempt=?1",
        [attempt.to_string()],
    )
    .unwrap();
    db.execute("INSERT INTO preview_team VALUES(1,'fixture.test-tailnet.ts.net','Fixture team','operator',?1)", [claim.actor.to_string()]).unwrap();
    assert!(matches!(
        store.provider_pi_review(&claim, attempt, thread, 7),
        Err(Error::Task(TaskError::Denied(_)))
    ));
    db.execute("DELETE FROM preview_team", []).unwrap();
    drop(db);

    let archive = fixture.directory.path().join("pi-export.vknative");
    let destination = fixture.directory.path().join("restored-export");
    store.backup(&archive).unwrap();
    crate::task::backup::restore(&archive, &destination, NOW + 10).unwrap();
    let restored = Store::open(&destination).unwrap();
    restored
        .preview_reset_credentials("operator", "new recovery", NOW + 11)
        .unwrap();
    restored
        .preview_recover(
            "operator",
            "new recovery",
            "new password",
            "next recovery",
            "restored browser",
            NOW + 12,
            NOW + 10_000,
        )
        .unwrap();
    let restored_claim = Access {
        hash: "restored browser",
        now: NOW + 12,
        ..fixture.access()
    };
    assert!(matches!(
        restored.provider_pi_review(&restored_claim, attempt, thread, 7),
        Err(Error::Task(TaskError::Missing(_)))
    ));
}

fn event(sequence: usize, activity: PiEvent, input: u64) -> PiUpdate {
    PiUpdate::Event(PiStep {
        sequence,
        event: activity,
        usage: PiUsage { input, output: 0 },
    })
}

#[test]
fn pi_journal_survives_restart_without_new_authority_or_portable_history() {
    let (fixture, thread) = prepare();
    let key = launch(&fixture, thread);
    let store = &fixture.store;
    let claim = fixture.access();
    assert!(
        store
            .record_pi_activity(&claim, key, event(1, PiEvent::Accepted, 0))
            .unwrap()
    );
    assert!(
        !store
            .record_pi_activity(&claim, key, event(1, PiEvent::Incomplete, 0))
            .unwrap()
    );
    assert!(
        !store
            .record_pi_activity(&claim, key, event(3, PiEvent::UnexpectedTool, 0))
            .unwrap()
    );
    assert!(
        store
            .record_pi_activity(&claim, key, event(2, PiEvent::CompactionEnd, 28))
            .unwrap()
    );
    assert!(
        !store
            .record_pi_activity(
                &claim,
                key,
                event(MAX_PI_EVENTS + 1, PiEvent::Incomplete, 0),
            )
            .unwrap()
    );
    assert!(
        !store
            .record_pi_activity(
                &claim,
                key,
                event(3, PiEvent::Incomplete, MAX_NUMBER as u64 + 1),
            )
            .unwrap()
    );

    let other = "fixture-second-browser";
    store
        .preview_sign_in_checked(
            claim.actor,
            "fictional password",
            other,
            NOW,
            NOW + identity::DAY,
        )
        .unwrap();
    let foreign = Access {
        hash: other,
        ..fixture.access()
    };
    assert!(store.provider_inspect(&foreign, key, false, true).is_err());
    let foreign_key = Lookup {
        attempt_id: Some(Uuid::new_v4()),
        ..key
    };
    assert!(
        store
            .provider_inspect(&claim, foreign_key, false, true)
            .is_err()
    );

    let (_, before) = store.provider_inspect(&claim, key, false, true).unwrap();
    let before = before.unwrap();
    assert_eq!(before["phase"], "compaction_end");
    let store = Store::open(fixture.directory.path()).unwrap();
    store
        .provider_interrupt_pending(claim.workspace, NOW + 10)
        .unwrap();
    let (receipt, after) = store.provider_inspect(&claim, key, false, true).unwrap();
    let after = after.unwrap();
    assert_eq!(receipt.status, "interrupted");
    assert_eq!(receipt.reply, None);
    assert_eq!(after["phase"], "interrupted");
    assert_eq!(after["events"], before["events"]);
    assert_eq!(after["usage"], json!({"input":28,"output":0}));
    assert!(
        !store
            .record_pi_activity(&claim, key, event(3, PiEvent::Assistant, 29))
            .unwrap()
    );

    let archive = fixture.directory.path().join("private-archive.vknative");
    store.backup(&archive).unwrap();
    let destination = fixture.directory.path().join("private-recovery");
    crate::task::backup::restore(&archive, &destination, NOW + 20).unwrap();
    let recovered = Store::open(&destination).unwrap();
    let db = recovered
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap();
    let count: i64 = db
        .query_row("SELECT count(*) FROM native_pi_journal", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(count, 0);

    store.preview_logout(HASH).unwrap();
    assert!(store.provider_inspect(&claim, key, false, true).is_err());
}

#[test]
fn pi_journal_prunes_completed_activity_without_removing_original_receipts() {
    let (fixture, thread) = prepare();
    let claim = fixture.access();
    let store = &fixture.store;
    let mut first = None;
    let mut last = None;
    for _ in 0..129 {
        let key = launch(&fixture, thread);
        assert!(
            store
                .record_pi_activity(&claim, key, event(1, PiEvent::Streaming, 0))
                .unwrap()
        );
        assert!(
            store
                .record_pi_activity(&claim, key, PiUpdate::Terminal(PiPhase::Timeout))
                .unwrap()
        );
        assert!(
            !store
                .record_pi_activity(&claim, key, event(2, PiEvent::UnexpectedTool, 0))
                .unwrap()
        );
        store
            .provider_complete(&claim, key, Outcome::Timeout, None, || Some(()))
            .unwrap();
        first.get_or_insert(key);
        last = Some(key);
    }
    let db = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap();
    let count: i64 = db
        .query_row("SELECT count(*) FROM native_pi_journal", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(count, 128);
    let (old, old_activity) = store
        .provider_inspect(&claim, first.unwrap(), false, true)
        .unwrap();
    assert_eq!(old.status, "failed");
    assert_eq!(old_activity, None);
    let (latest, latest_activity) = store
        .provider_inspect(&claim, last.unwrap(), false, true)
        .unwrap();
    assert_eq!(latest.status, "failed");
    assert_eq!(latest_activity.unwrap()["events"][0]["event"], "streaming");
}
