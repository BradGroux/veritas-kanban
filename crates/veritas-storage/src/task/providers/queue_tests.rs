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
        "SELECT payload FROM native_provider_pending WHERE request=?1",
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

// Emulate the immediately preceding schema, which had the same receipt fields
// and foreign keys but disallowed queued status.
fn use_previous_schema(store: &Store) {
    let db = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    db.execute_batch("BEGIN IMMEDIATE;
        DROP TRIGGER native_provider_end_session;
        DROP TRIGGER native_provider_release_payload;
        DROP TABLE native_provider_pending;
        DROP TABLE native_rex_views;
        DROP TABLE native_provider_attempts;
        CREATE TABLE native_provider_attempts (
            request TEXT PRIMARY KEY, queue TEXT NOT NULL UNIQUE, attempt TEXT NOT NULL UNIQUE,
            workspace TEXT NOT NULL REFERENCES preview_workspace(id),
            actor TEXT NOT NULL, session TEXT NOT NULL, signature TEXT NOT NULL,
            thread TEXT NOT NULL, task INTEGER, engine TEXT NOT NULL, mode TEXT NOT NULL,
            created INTEGER NOT NULL, deadline INTEGER NOT NULL, revision INTEGER NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('running','completed','cancelled','interrupted','failed','timeout','unavailable')),
            reply TEXT, synthetic INTEGER NOT NULL DEFAULT 1 CHECK(synthetic IN (0,1)), notice TEXT,
            executor_attempt TEXT, executor_session TEXT
        ) STRICT;
        CREATE UNIQUE INDEX native_provider_active_thread ON native_provider_attempts(workspace,actor,thread) WHERE status='running';
        CREATE UNIQUE INDEX native_provider_active_task ON native_provider_attempts(workspace,task) WHERE status='running' AND task IS NOT NULL;").unwrap();
    db.execute_batch(oversight::SCHEMA).unwrap();
    db.execute_batch(rex::SCHEMA).unwrap();
    db.execute_batch("COMMIT;").unwrap();
}

fn prior_attempt(db: &Connection, claim: &Access<'_>, status: &str, reply: Option<&str>) -> Lookup {
    let item = launch(HARNESS);
    let queue = Uuid::new_v4();
    db.execute("INSERT INTO native_provider_attempts
        (request,queue,attempt,workspace,actor,session,signature,thread,engine,mode,created,deadline,revision,status,reply,synthetic)
        VALUES (?1,?2,?3,?4,?5,(SELECT id FROM preview_sessions WHERE digest=?6),?7,?8,?9,?10,?11,?12,3,?13,?14,0)",
        params![item.request.to_string(),queue.to_string(),item.attempt.to_string(),claim.workspace.to_string(),
                claim.actor.to_string(),claim.hash,item.signature,item.thread.to_string(),item.engine,item.mode,
                NOW,NOW+30_000,status,reply]).unwrap();
    Lookup {
        request_id: item.request,
        thread_id: item.thread,
        queue_id: Some(queue),
        attempt_id: Some(item.attempt),
    }
}

#[test]
fn prior_receipts_and_rex_child_survive_check_constraint_migration() {
    let fixture = Fixture::new();
    use_previous_schema(&fixture.store);
    let db = fixture
        .store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    let completed = prior_attempt(&db, &fixture.claim, "completed", Some("Already completed"));
    let active = prior_attempt(&db, &fixture.claim, "running", None);
    let terminal = Uuid::new_v4().to_string();
    let window = Uuid::new_v4().to_string();
    let block = Uuid::new_v4().to_string();
    let active_attempt = active.attempt_id.unwrap().to_string();
    db.execute("INSERT INTO native_rex_views (attempt,terminal_session,checkout,window,block) VALUES(?1,?2,?3,?4,?5)",
               params![active_attempt,terminal,"fixture checkout",window,block]).unwrap();
    drop(db);
    let reopened = fixture.reopen();
    for (key, status, reply) in [
        (completed, "completed", Some("Already completed")),
        (active, "running", None),
    ] {
        let receipt = read(&reopened, &fixture.claim, key);
        assert_eq!(receipt.status, status);
        assert_eq!(receipt.reply.as_deref(), reply);
        assert_eq!(receipt.queue_id, key.queue_id.unwrap());
        assert_eq!(receipt.attempt_id, key.attempt_id.unwrap());
        assert_eq!(receipt.revision, 3);
    }
    let db = reopened
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap();
    let view: (String, String, String, String) = db
        .query_row(
            "SELECT terminal_session,checkout,window,block FROM native_rex_views WHERE attempt=?1",
            [&active_attempt],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    assert_eq!(view, (terminal, "fixture checkout".into(), window, block));
    assert!(
        !db.prepare("PRAGMA foreign_key_check")
            .unwrap()
            .exists([])
            .unwrap()
    );
    assert!(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='native_attempt_task' AND tbl_name='native_provider_attempts'").unwrap().exists([]).unwrap());
    drop(db);
    assert_eq!(
        read(&fixture.reopen(), &fixture.claim, completed).status,
        "completed"
    );
}
