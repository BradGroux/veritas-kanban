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
    let launch = Launch {
        thread,
        task: Some(7),
        engine: "Pi".into(),
        monthly_limit: 200,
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
