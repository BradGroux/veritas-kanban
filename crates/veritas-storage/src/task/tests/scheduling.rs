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
        let (dir, store, workspace, owner) = setup();
        let steps = if live {
            json!([{"kind":"agent","label":"Summarize","field":"title","retries":1,"next":1},{"kind":"result","label":"Summary","field":"reply1"}])
        } else {
            json!([{"kind":"wait","seconds":1,"next":1},{"kind":"approval","label":"Owner","next":2},{"kind":"result","label":"Reviewed","field":"title"}])
        };
        let workflow = Uuid::new_v4();
        let mut edit = save(1, 0, "Rehearsal");
        edit.data["workflows"] = json!([{"id":workflow,"archived":false,"editions":[{"name":"Launch","trigger":"manual","edition":1,"steps":steps}]}]);
        store.preview_save(owner, HASH, 1, edit).unwrap();
        let mut request = json!({"workspace":workspace,"workflow":workflow,"action":"schedule","edition":1,"due":100,"project":0,"task":1,"id":Uuid::new_v4(),"event":{"title":"Ignored","ready":true,"units":2}});
        if live {
            request["liveAgent"] = json!(true)
        } else {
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
