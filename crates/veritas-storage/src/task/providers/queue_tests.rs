use super::*;

const NOW: i64 = 1_767_225_600_000;
const HASH: &str = "fixture-provider-queue-session";
const HARNESS: &str = "My harness";
const VERITAS: &str = "Veritas";
const LIMIT_FOR_TEST: u32 = 50;

struct Fixture {
    directory: tempfile::TempDir,
    store: Store,
    claim: Access<'static>,
}

impl Fixture {
    fn new() -> Self {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::open(directory.path()).unwrap();
        let workspace = store.preview_workspace().unwrap();
        let actor = store
            .preview_setup_with_recovery(
                "operator",
                "Operator",
                "fictional password",
                "fictional recovery",
                HASH,
                NOW,
                NOW + identity::DAY,
            )
            .unwrap()
            .id;
        Self {
            directory,
            store,
            claim: Access {
                workspace,
                actor,
                hash: HASH,
                now: NOW,
            },
        }
    }

    fn reopen(&self) -> Store {
        let store = Store::open(self.directory.path()).unwrap();
        assert_eq!(store.preview_workspace().unwrap(), self.claim.workspace);
        store
    }
}

fn endpoint(marker: char) -> String {
    marker.to_string().repeat(64)
}

fn launch(engine: &str) -> Launch {
    Launch {
        request: Uuid::new_v4(),
        thread: Uuid::new_v4(),
        attempt: Uuid::new_v4(),
        task: None,
        engine: engine.to_owned(),
        mode: "follow-up".into(),
        signature: endpoint('1'),
        billing: Billing::Actor,
        monthly_limit: LIMIT_FOR_TEST,
        synthetic: false,
        model_revision: None,
    }
}

fn admit(
    fixture: &Fixture,
    launch: Launch,
    endpoint: String,
    description: &str,
) -> Result<(Receipt, bool)> {
    fixture.store.provider_start_reviewed(
        &fixture.claim,
        launch,
        0,
        Some(Pending {
            endpoint,
            legacy: false,
            payload: payload(description),
        }),
        || Some(()),
    )
}

fn payload(description: &str) -> String {
    json!([{"role":"user","content":description}]).to_string()
}

fn pending(store: &Store, request: Uuid) -> Option<String> {
    let db = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap();
    db.query_row(
        "SELECT payload FROM provider_pending WHERE request=?1",
        [request.to_string()],
        |row| row.get(0),
    )
    .optional()
    .unwrap()
}

fn usage(store: &Store, claim: &Access<'_>) -> u64 {
    controls::used(
        &store
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
            .unwrap(),
        claim,
    )
    .unwrap()
}

fn read(store: &Store, claim: &Access<'_>, key: Lookup) -> Receipt {
    store.provider_status(claim, key, false).unwrap()
}

fn admit_key(fixture: &Fixture, engine: &str, config: char, message: &str, status: &str) -> Lookup {
    let input = launch(engine);
    let request = input.request;
    let (receipt, start) = admit(fixture, input, endpoint(config), message).unwrap();
    assert_eq!(receipt.status, status);
    assert_eq!(start, status == "running");
    receipt.lookup(request)
}

#[test]
fn one_active_allows_twenty_waiting_and_rejects_first_over_without_spending() {
    let fixture = Fixture::new();
    admit_key(&fixture, HARNESS, '1', "Active", "running");
    for _ in 0..20 {
        let queued = admit_key(&fixture, HARNESS, '1', "Waiting", "queued");
        assert!(pending(&fixture.store, queued.request_id).is_some());
    }
    assert_eq!(usage(&fixture.store, &fixture.claim), 1);
    let overflow = launch(HARNESS);
    let key = Lookup {
        request_id: overflow.request,
        thread_id: overflow.thread,
        queue_id: None,
        attempt_id: None,
    };
    let signature = overflow.signature.clone();
    assert_eq!(
        admit(&fixture, overflow, endpoint('1'), "First over"),
        Err(Error::Quota(FULL))
    );
    assert_eq!(
        fixture
            .store
            .provider_replay(&fixture.claim, key, &signature)
            .unwrap(),
        None
    );
    assert_eq!(pending(&fixture.store, key.request_id), None);
    assert_eq!(usage(&fixture.store, &fixture.claim), 1);
}

#[test]
fn fifo_promotes_one_at_a_time_and_cancelled_turn_leaves_no_pending_payload() {
    let fixture = Fixture::new();
    let first = admit_key(&fixture, HARNESS, 'a', "First active", "running");
    let cancelled = admit_key(&fixture, HARNESS, 'a', "Cancel this", "queued");
    let next = admit_key(&fixture, HARNESS, 'a', "Next", "queued");
    let last = admit_key(&fixture, HARNESS, 'a', "Last", "queued");
    let running = read(&fixture.store, &fixture.claim, first);
    assert_eq!(running.revision, 1);
    assert_eq!(json!(running)["synthetic"], false);
    let targets = [(HARNESS.to_owned(), endpoint('a'))];
    assert!(
        fixture
            .store
            .provider_next(NOW + 1, &targets, LIMIT_FOR_TEST)
            .unwrap()
            .is_none()
    );
    let cancelled_receipt = fixture
        .store
        .provider_status(&fixture.claim, cancelled, true)
        .unwrap();
    assert_eq!(cancelled_receipt.status, "cancelled");
    assert_eq!(pending(&fixture.store, cancelled.request_id), None);
    let prior = read(&fixture.store, &fixture.claim, next);
    assert_eq!(prior.revision, 0);
    assert_eq!(json!(prior)["synthetic"], false);
    fixture
        .store
        .provider_complete(
            &fixture.claim,
            first,
            Outcome::Completed,
            Some("First reply"),
            || Some(()),
        )
        .unwrap();
    let promoted = fixture
        .store
        .provider_next(NOW + 1, &targets, LIMIT_FOR_TEST)
        .unwrap()
        .unwrap();
    assert_eq!(promoted.key.request_id, next.request_id);
    assert_eq!(promoted.key.thread_id, next.thread_id);
    assert_eq!(promoted.key.attempt_id, next.attempt_id);
    assert_eq!(promoted.key.queue_id, next.queue_id);
    assert_eq!(promoted.payload, payload("Next"));
    assert_eq!(pending(&fixture.store, next.request_id), None);
    assert_eq!(
        pending(&fixture.store, last.request_id),
        Some(payload("Last"))
    );
    let after = read(&fixture.store, &fixture.claim, next);
    assert_eq!(after.status, "running");
    assert_eq!(after.revision, 1);
    assert_eq!(usage(&fixture.store, &fixture.claim), 2);
    assert!(
        fixture
            .store
            .provider_next(NOW + 2, &targets, LIMIT_FOR_TEST)
            .unwrap()
            .is_none()
    );
    fixture
        .store
        .provider_complete(
            &fixture.claim,
            next,
            Outcome::Completed,
            Some("Next reply"),
            || Some(()),
        )
        .unwrap();
    let completed = read(&fixture.store, &fixture.claim, next);
    assert_eq!(completed.status, "completed");
    assert_eq!(completed.revision, 2);
    assert_eq!(json!(completed)["synthetic"], false);
    let promoted = fixture
        .store
        .provider_next(NOW + 2, &targets, LIMIT_FOR_TEST)
        .unwrap()
        .unwrap();
    assert_eq!(promoted.key.request_id, last.request_id);
    assert_eq!(pending(&fixture.store, last.request_id), None);
    assert_eq!(
        read(&fixture.store, &fixture.claim, cancelled),
        cancelled_receipt
    );
    assert_eq!(usage(&fixture.store, &fixture.claim), 3);
}

#[test]
fn restart_cancels_removed_and_changed_endpoints_without_replaying_or_resurrecting_turns() {
    let fixture = Fixture::new();
    let first = admit_key(&fixture, HARNESS, '1', "Already sent", "running");
    let removed = admit_key(&fixture, VERITAS, '2', "Removed endpoint", "queued");
    let changed = admit_key(&fixture, HARNESS, '1', "Changed endpoint", "queued");
    let still_valid = admit_key(&fixture, HARNESS, '3', "Approved endpoint", "queued");
    let reopened = fixture.reopen();
    reopened
        .provider_interrupt_pending(fixture.claim.workspace, NOW + 1)
        .unwrap();
    let targets = [(HARNESS.to_owned(), endpoint('3'))];
    let promoted = reopened
        .provider_next(NOW + 1, &targets, LIMIT_FOR_TEST)
        .unwrap()
        .unwrap();
    assert_eq!(promoted.key.request_id, still_valid.request_id);
    assert_eq!(promoted.payload, payload("Approved endpoint"));
    assert_eq!(read(&reopened, &fixture.claim, first).status, "interrupted");
    for key in [removed, changed] {
        let receipt = read(&reopened, &fixture.claim, key);
        assert_eq!(receipt.status, "cancelled");
        assert_eq!(receipt.queue_id, key.queue_id.unwrap());
        assert_eq!(receipt.attempt_id, key.attempt_id.unwrap());
        assert_eq!(pending(&reopened, key.request_id), None);
    }
    reopened
        .provider_complete(
            &fixture.claim,
            still_valid,
            Outcome::Completed,
            Some("Safe reply"),
            || Some(()),
        )
        .unwrap();
    let restored_targets = [
        (HARNESS.to_owned(), endpoint('1')),
        (VERITAS.to_owned(), endpoint('2')),
    ];
    assert!(
        reopened
            .provider_next(NOW + 2, &restored_targets, LIMIT_FOR_TEST)
            .unwrap()
            .is_none()
    );
    assert_eq!(usage(&reopened, &fixture.claim), 2);
}
