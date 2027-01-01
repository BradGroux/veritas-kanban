use super::*;
const HASH: &str = "opaque session hash";
struct Fixture {
    dir: tempfile::TempDir,
    store: Store,
    owner: Uuid,
    request: Value,
}
impl Fixture {
    fn new(live: bool) -> Self {
        let steps = if live {
            json!([{"kind":"agent","label":"Summarize","field":"title","retries":1,"next":1},{"kind":"result","label":"Summary","field":"reply1"}])
        } else {
            json!([{"kind":"wait","seconds":1,"next":1},{"kind":"approval","label":"Owner","next":2},{"kind":"result","label":"Reviewed","field":"title"}])
        };
        Self::with_steps(steps, live)
    }
    fn with_steps(steps: Value, live: bool) -> Self {
        let (dir, store, workspace, owner) = setup();
        let approval = steps
            .as_array()
            .unwrap()
            .iter()
            .any(|s| s["kind"] == "approval");
        let workflow = Uuid::new_v4();
        let mut edit = save(1, 0, "Rehearsal");
        edit.data["workflows"] = json!([{"id":workflow,"archived":false,"editions":[{"name":"Launch","trigger":"manual","edition":1,"steps":steps}]}]);
        store.preview_save(owner, HASH, 1, edit).unwrap();
        let mut request = json!({"workspace":workspace,"workflow":workflow,"action":"schedule","edition":1,"due":100,"project":0,"task":1,"id":Uuid::new_v4(),"event":{"title":"Ignored","ready":true,"units":2}});
        if live {
            request["liveAgent"] = json!(true)
        }
        if approval {
            request["approver"] = json!(owner)
        }
        Self {
            dir,
            store,
            owner,
            request,
        }
    }
    fn run(&self, doc: &Value, at: i64) -> Result<Value, TaskError> {
        self.store
            .workflow_command(self.owner, HASH, at, doc, Some(("fixture", "sample")))
    }
    fn current(&self, at: i64) -> Value {
        self.run(&json!({"workspace":self.request["workspace"],"action":"list","workflow":self.request["workflow"]}),at).unwrap()[0].clone()
    }
}
#[test]
fn workflow_concurrent_tick_restart_and_stale_decision() {
    let f = Fixture::new(false);
    let r = f.run(&f.request, 2).unwrap();
    assert_eq!(r["event"]["title"], "Rehearsal");
    assert_eq!(f.run(&f.request, 3).unwrap(), r);
    let mut changed = f.request.clone();
    changed["due"] = json!(101);
    assert!(f.run(&changed, 4).is_err());
    let other = Store::open(f.dir.path()).unwrap();
    std::thread::scope(|s| {
        let first = s.spawn(|| f.store.workflow_tick(100).unwrap());
        let second = s.spawn(|| other.workflow_tick(100).unwrap());
        assert_eq!(first.join().unwrap() + second.join().unwrap(), 1);
    });
    let waiting = f.current(101);
    assert_eq!(waiting["status"], "wait");
    assert_eq!(other.workflow_tick(1099).unwrap(), 0);
    assert_eq!(other.workflow_tick(1100).unwrap(), 1);
    let decision = f.current(1101);
    assert_eq!(decision["status"], "approval");
    let approve = json!({"workspace":f.request["workspace"],"action":"approve","revision":decision["revision"],"id":r["id"]});
    assert_eq!(f.run(&approve, 1102).unwrap()["status"], "complete");
    assert!(f.run(&approve, 1103).is_err());
    assert_eq!(other.workflow_tick(5000).unwrap(), 0);
    assert_eq!(f.current(5001)["events"].as_array().unwrap().len(), 3);
}
#[test]
fn workflow_lost_response_and_late_reply_do_not_repeat_dispatch() {
    let f = Fixture::new(true);
    f.run(&f.request, 2).unwrap();
    f.store.workflow_tick(100).unwrap();
    let job = f
        .store
        .workflow_claim(101, Some("fixture"), 1)
        .unwrap()
        .unwrap();
    assert_eq!(job.input, "Rehearsal");
    let reopened = Store::open(f.dir.path()).unwrap();
    assert!(
        reopened
            .workflow_claim(102, Some("fixture"), 1)
            .unwrap()
            .is_none()
    );
    let copy = f.dir.path().join("busy.vknative");
    f.store.backup(&copy).unwrap();
    let restored = f.dir.path().join("locked");
    backup::restore(&copy, &restored, 103).unwrap();
    let locked = Store::open(&restored).unwrap();
    assert_eq!(locked.workflow_tick(200000).unwrap(), 0);
    assert!(!locked.workflow_reply(104, &job, Some("Stale")).unwrap());
    assert!(
        locked
            .workflow_claim(200001, Some("fixture"), 9)
            .unwrap()
            .is_none()
    );
    assert_eq!(reopened.workflow_tick(120101).unwrap(), 1);
    assert!(
        !reopened
            .workflow_reply(120102, &job, Some("Stale"))
            .unwrap()
    );
    assert!(
        reopened
            .workflow_claim(120103, Some("fixture"), 9)
            .unwrap()
            .is_none()
    );
    let db = reopened
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap();
    assert_eq!(
        db.query_row(
            "SELECT json_extract(record,'$.status') FROM preview_workflow_runs",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "uncertain"
    );
}
#[test]
fn workflow_budget_reservation_and_approval_expiry() {
    let f = Fixture::new(true);
    f.run(&f.request, 2).unwrap();
    f.store.workflow_tick(100).unwrap();
    let job = f
        .store
        .workflow_claim(101, Some("fixture"), 1)
        .unwrap()
        .unwrap();
    assert!(f.store.workflow_reply(102, &job, Some("Bounded")).unwrap());
    assert!(!f.store.workflow_reply(103, &job, Some("Late")).unwrap());
    assert_eq!(f.current(104)["status"], "complete");
    let mut next = f.request.clone();
    next["id"] = json!(Uuid::new_v4());
    f.run(&next, 105).unwrap();
    f.store.workflow_tick(106).unwrap();
    assert!(
        f.store
            .workflow_claim(107, Some("fixture"), 1)
            .unwrap()
            .is_none()
    );
    assert_eq!(f.current(108)["status"], "failed");
    let f = Fixture::new(false);
    f.run(&f.request, 2).unwrap();
    f.store.workflow_tick(100).unwrap();
    f.store.workflow_tick(1100).unwrap();
    assert_eq!(f.store.workflow_tick(3600100).unwrap(), 1);
    let db = f
        .store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap();
    assert_eq!(
        db.query_row(
            "SELECT json_extract(record,'$.status') FROM preview_workflow_runs",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "expired"
    );
}

// Read the entire durable record, including due time, dispatch revision and history.
fn snapshot(store: &Store, held: bool) -> (String, i64) {
    let db = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap();
    let rows = db
        .prepare("SELECT record,due,held FROM preview_workflow_runs")
        .unwrap()
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, bool>(2)?,
            ))
        })
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].2, held);
    (rows[0].0.clone(), rows[0].1)
}

impl Fixture {
    fn interrupted<T>(&self, status: &str, op: impl Fn(&Store) -> Result<T, TaskError>) -> T {
        let before = snapshot(&self.store, false);
        // Roll back after the new record reaches SQLite, before it can commit.
        let db = self
            .store
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
            .unwrap();
        db.execute_batch(
            "CREATE TRIGGER interrupt_run AFTER UPDATE ON preview_workflow_runs
          BEGIN SELECT RAISE(ROLLBACK, 'interrupted run'); END;",
        )
        .unwrap();
        assert!(op(&self.store).is_err());
        db.execute_batch("DROP TRIGGER interrupt_run").unwrap();
        drop(db);
        let reopened = Store::open(self.dir.path()).unwrap();
        assert_eq!(snapshot(&reopened, false), before);
        let result = op(&reopened).unwrap();
        let committed = snapshot(&reopened, false);
        drop(reopened);
        let restarted = Store::open(self.dir.path()).unwrap();
        assert_eq!(snapshot(&restarted, false), committed);
        let record: Value = serde_json::from_str(&committed.0).unwrap();
        assert_eq!(record["status"], status);
        let folder = tempfile::tempdir().unwrap();
        let copy = folder.path().join("history.vknative");
        restarted.backup(&copy).unwrap();
        let restored = folder.path().join("restored");
        backup::restore(&copy, &restored, 3000).unwrap();
        let restored = Store::open(&restored).unwrap();
        assert_eq!(restored.workflow_tick(4000000).unwrap(), 0);
        assert!(
            restored
                .workflow_claim(4000001, Some("fixture"), 10)
                .unwrap()
                .is_none()
        );
        assert_eq!(snapshot(&restored, true), committed);
        result
    }
}

#[test]
fn workflow_interrupted_transitions_preserve_history_and_dispatch() {
    let f = Fixture::with_steps(
        json!([
            {"kind":"condition","field":"title","equals":"Rehearsal","yes":1,"no":5},
            {"kind":"wait","seconds":1,"next":2},
            {"kind":"approval","label":"Owner","next":3},
            {"kind":"agent","label":"Summarize","field":"title","retries":1,"next":4},
            {"kind":"result","label":"Summary","field":"reply4"},
            {"kind":"result","label":"Other","field":"title"}
        ]),
        true,
    );
    let run = f.run(&f.request, 2).unwrap();
    assert_eq!(f.interrupted("wait", |s| s.workflow_tick(100)), 1);
    assert_eq!(f.store.workflow_tick(100).unwrap(), 0);
    assert_eq!(f.interrupted("approval", |s| s.workflow_tick(1100)), 1);
    let decision = f.current(1101);
    let approve = json!({"workspace":f.request["workspace"],"action":"approve","revision":decision["revision"],"id":run["id"]});
    f.interrupted("agent", |s| {
        s.workflow_command(f.owner, HASH, 1102, &approve, Some(("fixture", "sample")))
    });
    assert!(f.run(&approve, 1103).is_err());
    let job = f
        .interrupted("dispatching", |s| {
            s.workflow_claim(1104, Some("fixture"), 1)
        })
        .unwrap();
    assert!(
        f.store
            .workflow_claim(1105, Some("fixture"), 2)
            .unwrap()
            .is_none()
    );
    assert!(f.interrupted("complete", |s| s.workflow_reply(
        1106,
        &job,
        Some("Verified")
    )));
    let done = f.current(1107);
    assert!(
        !f.store
            .workflow_reply(1108, &job, Some("Duplicate"))
            .unwrap()
    );
    assert_eq!(f.run(&f.request, 1109).unwrap(), done);
    assert_eq!(done["run"]["result"], "Verified");
    assert_eq!(
        done["run"]["trace"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v["step"].as_u64().unwrap())
            .collect::<Vec<_>>(),
        [0, 1, 2, 2, 3, 3, 4]
    );
    assert_eq!(
        done["events"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["at"].as_i64().unwrap())
            .collect::<Vec<_>>(),
        [2, 100, 1102, 1104, 1106]
    );
}

#[test]
fn workflow_uncertain_receipt_reconciles_once_without_sending_or_finishing() {
    for outcome in ["processed", "notProcessed"] {
        let f = Fixture::new(true);
        f.run(&f.request, 2).unwrap();
        f.store.workflow_tick(100).unwrap();
        let job = f
            .store
            .workflow_claim(101, Some("fixture"), 1)
            .unwrap()
            .unwrap();
        let mut note = json!({"action":"reconcile","workspace":f.request["workspace"],"id":job.id,
            "revision":job.revision,"outcome":outcome,"evidenceSha256":"a".repeat(64)});
        assert!(f.run(&note, 102).is_err());
        assert!(f.store.workflow_reply(103, &job, None).unwrap());
        assert!(f.run(&note, 104).is_err());
        let unknown = f.current(105);
        note["revision"] = unknown["revision"].clone();
        for (key, value) in [
            ("evidenceSha256", "private receipt text"),
            ("outcome", "succeeded"),
        ] {
            let mut bad = note.clone();
            bad[key] = json!(value);
            assert!(f.run(&bad, 106).is_err());
        }
        let saved = f.interrupted("uncertain", |s| {
            s.workflow_command(f.owner, HASH, 107, &note, None)
        });
        assert_eq!(saved["run"], unknown["run"]);
        assert_eq!(saved["reconciliation"]["outcome"], outcome);
        assert_eq!(
            saved["events"].as_array().unwrap().len(),
            unknown["events"].as_array().unwrap().len() + 1
        );
        assert_eq!(f.run(&note, 108).unwrap(), saved);
        note["revision"] = saved["revision"].clone();
        assert!(f.run(&note, 109).is_err());
        assert!(!f.store.workflow_reply(110, &job, Some("Late")).unwrap());
        assert!(
            f.store
                .workflow_claim(111, Some("fixture"), 9)
                .unwrap()
                .is_none()
        );
        assert_eq!(f.current(112), saved);
    }
}

#[test]
fn workflow_dispatch_observes_remaining_run_time() {
    let deadline = 100 + 3_600_000;
    for (offset, tick_first) in [(-1, false), (0, false), (1, true)] {
        let f = Fixture::new(true);
        f.run(&f.request, 2).unwrap();
        f.store.workflow_tick(100).unwrap();
        let job = f
            .store
            .workflow_claim(deadline - 500, Some("fixture"), 1)
            .unwrap()
            .unwrap();
        let reopened = Store::open(f.dir.path()).unwrap();
        let (raw, due) = snapshot(&reopened, false);
        let pending: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(job.deadline_ms, deadline);
        assert_eq!(due, deadline);
        assert_eq!(pending["checkAfter"], deadline);
        assert_eq!(reopened.workflow_tick(deadline - 1).unwrap(), 0);
        if tick_first {
            assert_eq!(reopened.workflow_tick(deadline).unwrap(), 1);
        }
        assert_eq!(
            reopened
                .workflow_reply(deadline + offset, &job, Some("Only on time"))
                .unwrap(),
            !tick_first
        );
        let (raw, _) = snapshot(&reopened, false);
        let saved: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(
            saved["status"],
            if offset < 0 { "complete" } else { "uncertain" }
        );
        assert_eq!(raw.contains("Only on time"), offset < 0);
        assert_eq!(raw.contains("Workspace model reply saved"), offset < 0);
        assert_eq!(raw.matches("Workspace model request started").count(), 1);
        assert!(
            reopened
                .workflow_claim(deadline + 2, Some("fixture"), 2)
                .unwrap()
                .is_none()
        );
    }
}

#[test]
fn workflow_cancel_fences_the_slot_until_disconnect_or_recovery() {
    for interrupted in [false, true] {
        let f = Fixture::new(true);
        f.run(&f.request, 2).unwrap();
        f.store.workflow_tick(100).unwrap();
        let job = f
            .store
            .workflow_claim(101, Some("fixture"), 2)
            .unwrap()
            .unwrap();
        let revision = f
            .store
            .workflow_dispatch_active(&job, None)
            .unwrap()
            .unwrap();
        let cancel = json!({"action":"cancel","id":job.id,"workspace":f.request["workspace"],"revision":job.revision});
        let pending = f.run(&cancel, 102).unwrap();
        assert_eq!(pending["cancelRequested"], true);
        assert!(f.run(&cancel, 103).is_err());
        let mut next = f.request.clone();
        next["id"] = json!(Uuid::new_v4());
        f.run(&next, 104).unwrap();
        f.store.workflow_tick(105).unwrap();
        let reopened = Store::open(f.dir.path()).unwrap();
        assert_eq!(
            reopened
                .workflow_dispatch_active(&job, Some(revision))
                .unwrap(),
            None
        );
        assert!(
            reopened
                .workflow_claim(106, Some("fixture"), 2)
                .unwrap()
                .is_none()
        );
        if interrupted {
            assert_eq!(reopened.workflow_tick(job.deadline_ms).unwrap(), 1);
        } else {
            assert!(
                reopened
                    .workflow_reply(107, &job, Some("Racing reply"))
                    .unwrap()
            );
        }
        assert!(
            !reopened
                .workflow_reply(job.deadline_ms + 1, &job, Some("Late reply"))
                .unwrap()
        );
        // The short-lived fixture session has expired by the recovery deadline.
        let db = reopened
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
            .unwrap();
        let raw: String = db
            .query_row(
                "SELECT record FROM preview_workflow_runs WHERE id=?",
                [&job.id],
                |r| r.get(0),
            )
            .unwrap();
        let record: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(record["status"], "uncertain");
        assert!(!record.to_string().contains("Racing reply"));
        let following = reopened
            .workflow_claim(job.deadline_ms + 3, Some("fixture"), 2)
            .unwrap()
            .unwrap();
        assert_eq!(following.id, next["id"]);
    }
}

#[test]
fn workflow_policy_change_during_dispatch_requires_reconciliation() {
    let f = Fixture::new(true);
    f.run(&f.request, 2).unwrap();
    f.store.workflow_tick(100).unwrap();
    let job = f
        .store
        .workflow_claim(101, Some("fixture"), 1)
        .unwrap()
        .unwrap();
    let revision = f
        .store
        .workflow_dispatch_active(&job, None)
        .unwrap()
        .unwrap();
    let db = f
        .store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    db.execute(
        "INSERT INTO native_provider_models SELECT id,1,'[]' FROM preview_workspace",
        [],
    )
    .unwrap();
    assert_eq!(
        f.store
            .workflow_dispatch_active(&job, Some(revision))
            .unwrap(),
        None
    );
    assert!(
        f.store
            .workflow_reply(103, &job, Some("Withdrawn reply"))
            .unwrap()
    );
    let saved = f.current(104);
    assert_eq!(saved["status"], "uncertain");
    assert!(!saved.to_string().contains("Withdrawn reply"));
}
