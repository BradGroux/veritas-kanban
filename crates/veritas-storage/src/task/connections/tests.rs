use super::*;
use crate::task::Save;
use serde_json::json;

#[path = "capacity.rs"]
pub(super) mod capacity;
#[path = "local_worker_test.rs"]
mod local_worker_test;

struct Fixture {
    dir: tempfile::TempDir,
    store: Store,
    workspace: Uuid,
    owner: Owner,
}

impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(&dir.path().join("workspace")).unwrap();
        let workspace = store.preview_workspace().unwrap();
        let owner = store
            .preview_setup_with_recovery(
                "owner",
                "Owner",
                "fixture-password",
                "fixture-recovery",
                "fixture-session",
                0,
                10_000_000,
            )
            .unwrap();
        let fixture = Self {
            dir,
            store,
            workspace,
            owner: Owner {
                id: owner.id,
                session: "fixture-session".to_owned(),
            },
        };
        fixture.board(vec![task(1, "Existing task")], 1);
        fixture
    }

    fn board(&self, tasks: Vec<Value>, now: i64) {
        let state = self.store.preview_state(self.owner.id).unwrap();
        self.store.preview_save(self.owner.id,&self.owner.session,now,Save {
            revision:state.revision,version:state.version,mutation:Uuid::new_v4(),name:"Owner".into(),
            data:json!({"projects":["Fixture"],"types":["Task"],"tasks":tasks,"templates":[],"messages":[]}),
        }).unwrap();
    }

    fn manage(&self, body: Value, now: i64) -> Result<Value, TaskError> {
        self.store.preview_connection_owner(&self.owner, body, now)
    }

    fn caller(&self, action: &str, fields: &[&str], source: Option<Value>) -> Caller {
        let mut policy = json!({"caller":"Fixture caller","project":"0","action":action,"edition":"1","fields":fields,
            "expires":600_000,"maxRequests":10,"maxConcurrent":1,"maxMillis":15000,"maxCents":0,"approval":action!="project.summary"});
        if let Some(source) = source {
            policy["source"] = source;
        }
        let grant = self
            .manage(
                json!({"command":"create","policy":policy,"events":["task.created"]}),
                2,
            )
            .unwrap();
        let id = super::id(&grant, "grantId").unwrap();
        self.manage(json!({"command":"resume","grantId":id}), 2)
            .unwrap();
        Caller {
            owner: self.owner.clone(),
            grant: id,
            generation: 1,
            test_receipt: None,
            pairing: None,
            confirmed: true,
        }
    }

    fn call(&self, caller: &Caller, body: Value, now: i64) -> Result<Value, TaskError> {
        self.store
            .preview_connection_call(caller, body, "synthetic signing key", now)
    }

    fn revision(&self) -> String {
        self.store
            .preview_state(self.owner.id)
            .unwrap()
            .revision
            .to_string()
    }
}

fn task(id: i64, title: &str) -> Value {
    json!({"id":id,"p":0,"title":title,"desc":"","owner":-1,"reviewer":-1,"s":0,"type":0,"minutes":0,
        "date":"","bin":"","priority":2,"checks":[],"events":[]})
}

#[test]
fn deadline_and_grant_checks_skip_settled_connection_history() {
    use rusqlite::StatementStatus;

    let fixture = Fixture::new();
    let grant = fixture.caller("project.summary", &["revision"], None).grant;
    let other = fixture.caller("project.summary", &["revision"], None).grant;
    let db = fixture
        .store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    // Start with the schema of an existing workspace, before the index upgrade.
    db.execute_batch("DROP INDEX preview_connection_running_deadline")
        .unwrap();
    db.execute(
        "WITH RECURSIVE rows(n) AS (
             VALUES(1) UNION ALL SELECT n+1 FROM rows WHERE n<4096
         )
         INSERT INTO preview_connection_jobs(id,grant_id,request_key,fingerprint,edition,status,created,deadline,request)
         SELECT 'settled-'||n,CASE WHEN n%2=0 THEN ?1 ELSE ?2 END,n,x'01','1','succeeded',0,1,'{}' FROM rows",
        params![grant.to_string(), other.to_string()],
    )
    .unwrap();
    db.execute(
        "INSERT INTO preview_connection_jobs(id,grant_id,request_key,fingerprint,edition,status,created,deadline,request)
         VALUES('due',?1,'due',x'01','1','running',0,8,'{}'),
               ('future',?1,'future',x'01','1','running',0,9,'{}'),
               ('unknown',?1,'unknown',x'01','1','uncertain',0,1,'{}'),
               ('other-due',?2,'other-due',x'01','1','running',0,7,'{}'),
               ('queued',?1,'queued',x'01','1','queued',0,1,'{}')",
        params![grant.to_string(), other.to_string()],
    )
    .unwrap();
    drop(db);

    let store = Store::open(fixture.store.data_directory()).unwrap();
    assert_eq!(store.preview_workspace().unwrap(), fixture.workspace);
    let db = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();

    // Bound SQLite work units instead of relying on wall-clock speed.
    let mut expiry = db.prepare(EXPIRE_RUNNING).unwrap();
    assert_eq!(expiry.execute([8]).unwrap(), 2);
    assert!(expiry.get_status(StatementStatus::VmStep) < 512);
    let mut count = db.prepare(ACTIVE_FOR_GRANT).unwrap();
    assert_eq!(
        count
            .query_row([grant.to_string()], |row| row.get::<_, i64>(0))
            .unwrap(),
        3
    );
    assert!(count.get_status(StatementStatus::VmStep) < 512);
    assert_eq!(active(&db, Some(other)).unwrap(), 1);
    assert_eq!(active(&db, None).unwrap(), 4);

    for (job, expected) in [
        ("due", "uncertain"),
        ("future", "running"),
        ("unknown", "uncertain"),
        ("other-due", "uncertain"),
        ("queued", "queued"),
        ("settled-1", "succeeded"),
    ] {
        let status: String = db
            .query_row(
                "SELECT status FROM preview_connection_jobs WHERE id=?1",
                [job],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(status, expected, "{job}");
    }
}

#[test]
fn receipt_replay_and_owner_approval_bind_one_board_mutation() {
    let fixture = Fixture::new();
    let caller = fixture.caller("task.create", &["revision", "title", "desc"], None);
    let revision = fixture.revision();
    let proposal = json!({"command":"submit","request":{"key":"fixture","project":"0","edition":"1","action":"task.create",
        "fields":{"revision":revision,"title":"Reviewed fixture","desc":"Shared work"}}});
    let original = fixture.call(&caller, proposal.clone(), 3).unwrap();
    assert_eq!(original["status"], "pending approval");
    let job = original["id"].clone();
    assert_eq!(
        fixture.call(&caller, proposal.clone(), 4).unwrap(),
        original
    );
    let mut changed = proposal.clone();
    changed["request"]["fields"]["desc"] = json!("Unexpected change");
    assert_eq!(
        fixture.call(&caller, changed, 5).unwrap_err(),
        conflict("Use a new request key for changed input.")
    );
    let preview = fixture
        .manage(
            json!({"command":"preview","grantId":caller.grant,"job":job}),
            6,
        )
        .unwrap();
    assert_eq!(preview["title"], "Reviewed fixture");
    let approval = json!({"command":"accept","grantId":caller.grant,"job":job,"revision":preview["revision"],"reason":"Approved fixture"});
    let finished = fixture.manage(approval.clone(), 7).unwrap();
    assert_eq!(finished["status"], "succeeded");
    assert!(finished["result"].as_str().unwrap().starts_with("VK-"));
    assert_eq!(fixture.manage(approval, 8).unwrap(), finished);
    assert_eq!(fixture.call(&caller, proposal, 9).unwrap(), finished);
    let reopened = Store::open(&fixture.dir.path().join("workspace")).unwrap();
    let count = reopened
        .preview_state(fixture.owner.id)
        .unwrap()
        .shared
        .unwrap()["tasks"]
        .as_array()
        .unwrap()
        .len();
    assert_eq!(count, 2);
    let replacement = fixture
        .manage(json!({"command":"rotate","grantId":caller.grant}), 10)
        .unwrap();
    assert_eq!(replacement["generation"], 2);
    assert_eq!(
        fixture
            .call(&caller, json!({"command":"status","job":job}), 11)
            .unwrap_err(),
        PAUSED
    );
}

#[test]
fn event_retry_keeps_receipt_signature_and_current_attempt() {
    use hmac::{Hmac, Mac};
    use sha2::Sha256;

    let fixture = Fixture::new();
    let caller = fixture.caller("events.read", &["task", "revision"], None);
    fixture.board(vec![task(1, "Existing task"), task(2, "Notification")], 3);
    let waiting = fixture.call(&caller, json!({"command":"next"}), 4).unwrap();
    let body = waiting["body"].as_str().unwrap();
    let event: Value = serde_json::from_str(body).unwrap();
    assert_eq!(event["types"], json!(["task.created"]));
    assert_eq!(event["fields"]["task"], 2);
    let mut mac = Hmac::<Sha256>::new_from_slice(b"synthetic signing key").unwrap();
    mac.update(body.as_bytes());
    let expected = mac
        .finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    assert_eq!(waiting["signature"], expected);
    assert_eq!(
        fixture.call(&caller, json!({"command":"next"}), 5).unwrap()["retryAfterMs"],
        14999
    );
    let deferral = json!({"command":"ack","event":event["id"],"attempt":1,"retryAfterMs":2500});
    fixture.call(&caller, deferral.clone(), 5).unwrap();
    fixture.call(&caller, deferral, 7).unwrap();
    let retried: Value = serde_json::from_str(
        fixture
            .call(&caller, json!({"command":"next"}), 2505)
            .unwrap()["body"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(retried["receipt"], event["receipt"]);
    assert_eq!(retried["attempt"], 2);
    let ack = json!({"command":"ack","event":event["id"],"attempt":2});
    let delivered = fixture.call(&caller, ack.clone(), 2506).unwrap();
    assert_eq!(delivered["status"], "delivered");
    assert_eq!(fixture.call(&caller, ack, 2507).unwrap(), delivered);
    assert_eq!(
        fixture
            .call(
                &caller,
                json!({"command":"next","cursor":delivered["cursor"]}),
                2508
            )
            .unwrap()["more"],
        false
    );
}

#[test]
fn registered_event_maps_only_approved_fields_and_deduplicates_original_id() {
    let fixture = Fixture::new();
    let caller = fixture.caller(
        "task.create",
        &["title", "revision"],
        Some(json!({
            "type":"request","map":{"title":"subject","revision":"boardRevision"}
        })),
    );
    let request = json!({"command":"event","event":{"id":"relay-1","originalId":"fixture-1","at":100,
        "type":"request","fields":{"subject":"Incoming fixture","boardRevision":fixture.revision()}}});
    let result = fixture.call(&caller, request.clone(), 100).unwrap();
    assert_eq!(result["status"], "pending approval");
    let mut replay = request.clone();
    replay["event"]["id"] = json!("relay-2");
    assert_eq!(fixture.call(&caller, replay, 101).unwrap(), result);
    let mut bad = request;
    bad["event"]["fields"]["extra"] = json!("ignore me");
    assert!(matches!(
        fixture.call(&caller, bad, 102),
        Err(TaskError::Board(400, _))
    ));
}

#[test]
fn legacy_hydration_keeps_ids_and_counters_without_enabling_running_work() {
    let fixture = Fixture::new();
    let grant = Uuid::new_v4();
    let job = Uuid::new_v4();
    let payload = json!({"project":"0","action":"task.create","edition":"1","key":"legacy","fields":{"title":"Old task","revision":"2"}});
    let fields = serde_json::from_value(payload["fields"].clone()).unwrap();
    let digest = model::fingerprint("0", "task.create", "1", &fields)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    let policy = json!({"caller":"Legacy","project":"0","action":"task.create","edition":"1","fields":["title","revision"],
        "expires":60000,"maxRequests":10,"maxConcurrent":1,"maxMillis":15000,"maxCents":0,"approval":true});
    let backup = json!({"connection_stop":[{"paused":0}],
        "connection_policies":[{"id":grant,"policy":policy.to_string(),"state":"active","generation":2,"used":1,"cents":0}],
        "connection_jobs":[{"seq":5,"id":job,"grantId":grant,"requestKey":"legacy","edition":"1","fingerprint":digest,
            "status":"running","created":1,"deadline":10,"cents":0,"result":null}],
        "connection_inputs":[{"job":job,"payload":payload.to_string()}]});
    let mut db = fixture
        .store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    let tx = db.transaction().unwrap();
    import(&tx, &fixture.workspace.to_string(), &backup).unwrap();
    tx.commit().unwrap();
    let status = fixture
        .manage(json!({"command":"inspect","grantId":grant}), 3)
        .unwrap();
    assert_eq!(status["generation"], 2);
    assert_eq!(status["used"], 1);
    assert_eq!(status["state"], "paused");
    assert_eq!(status["pausedAll"], true);
    let jobs = fixture
        .manage(json!({"command":"requests","grantId":grant}), 3)
        .unwrap();
    assert_eq!(jobs["entries"][0]["status"], "uncertain");
    assert_eq!(jobs["entries"][0]["id"], job.to_string());
    assert_eq!(jobs["entries"][0]["seq"], 5);
}

#[test]
fn read_only_review_history_redacts_imported_reconciliation_reference() {
    let fixture = Fixture::new();
    let grant = Uuid::new_v4();
    let job = Uuid::new_v4();
    let payload = json!({"project":"0","action":"review.read","edition":"1","key":"legacy-review",
        "fields":{"payload":"Fixture review","binding":"fixture-binding"}});
    let fields = serde_json::from_value(payload["fields"].clone()).unwrap();
    let fingerprint = model::fingerprint("0", "review.read", "1", &fields)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    let policy = json!({"caller":"Legacy reviewer","project":"0","action":"review.read","edition":"1",
        "fields":["payload","binding"],"expires":60000,"maxRequests":10,"maxConcurrent":1,
        "maxMillis":15000,"maxCents":2,"approval":false});
    let backup = json!({
        "connection_stop":[],
        "connection_policies":[{"id":grant,"policy":policy.to_string(),"state":"active","generation":2,"used":1,"cents":2}],
        "connection_jobs":[{"seq":5,"id":job,"grantId":grant,"requestKey":"legacy-review","edition":"1",
            "fingerprint":fingerprint,"status":"failed","created":1,"deadline":10,"cents":2,"result":"private-reference"}],
        "connection_inputs":[{"job":job,"payload":payload.to_string()}]
    });
    let mut db = fixture
        .store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    let tx = db.transaction().unwrap();
    import(&tx, &fixture.workspace.to_string(), &backup).unwrap();
    tx.commit().unwrap();

    let page = fixture
        .manage(json!({"command":"requests","grantId":grant}), 3)
        .unwrap();
    assert_eq!(
        page["entries"][0],
        json!({"seq":5,"id":job,"requestKey":"legacy-review","edition":"1",
            "status":"failed","created":1,"deadline":10,"cents":2,"result":null})
    );
    assert_eq!(
        runs::job(&db, grant, job).unwrap().receipt["result"],
        "private-reference"
    );
}

#[test]
fn pinned_procedure_produces_one_checked_task_without_invoking_tools() {
    let fixture = Fixture::new();
    let sop = json!({"name":"Review the launch","author":fixture.owner.id,"change":"First edition",
        "steps":["Check the description","Confirm the result"],"owner":0,"kind":0,"version":1,
        "history":[],"tools":[],"allowed":[]});
    let state = fixture.store.preview_state(fixture.owner.id).unwrap();
    fixture.store.board_request(fixture.owner.id,&fixture.owner.session,2,"workspace",json!({
        "workspace":fixture.workspace,"action":"replace","resource":"procedures","patch":{"sops":[sop]},
        "revision":state.revision,"version":state.version,"mutation":Uuid::new_v4()
    })).unwrap();
    let state = fixture.store.preview_state(fixture.owner.id).unwrap();
    let grant=fixture.manage(json!({"command":"create","workflow":0,"workflowVersion":1,
        "workflowName":"Review the launch","revision":state.revision,
        "policy":{"caller":"Fixture","project":"0","action":"workflow.start","edition":"1","fields":["title","revision"],
        "expires":30000,"maxRequests":2,"maxConcurrent":1,"maxMillis":15000,"maxCents":0,"approval":true}}),3).unwrap();
    let grant_id = id(&grant, "grantId").unwrap();
    fixture
        .manage(json!({"command":"resume","grantId":grant_id}), 4)
        .unwrap();
    let caller = Caller {
        owner: fixture.owner.clone(),
        grant: grant_id,
        generation: 1,
        test_receipt: None,
        pairing: None,
        confirmed: false,
    };
    let proposal = json!({"command":"submit","request":{"key":"approved procedure","project":"0",
        "action":"workflow.start","edition":"1","fields":{"title":"Confirm launch","revision":state.revision.to_string()}}});
    let receipt = fixture.call(&caller, proposal.clone(), 5).unwrap();
    let job = id(&receipt, "id").unwrap();
    let preview = fixture
        .manage(json!({"command":"preview","grantId":grant_id,"job":job}), 6)
        .unwrap();
    assert_eq!(preview["workflow"]["steps"], sop["steps"]);
    let approve = json!({"command":"accept","grantId":grant_id,"job":job,"revision":preview["revision"],"reason":"Approved exact steps"});
    let done = fixture.manage(approve.clone(), 7).unwrap();
    assert_eq!(done["status"], "succeeded");
    assert_eq!(fixture.manage(approve, 8).unwrap(), done);
    assert_eq!(fixture.call(&caller, proposal, 9).unwrap(), done);
    let state = fixture.store.preview_state(fixture.owner.id).unwrap();
    let tasks = state.shared.unwrap()["tasks"].as_array().unwrap().clone();
    assert_eq!(tasks.len(), 2);
    assert_eq!(tasks[0]["procedure"]["version"], 1);
    assert_eq!(
        tasks[0]["checks"],
        json!([
            ["Check the description", false],
            ["Confirm the result", false]
        ])
    );

    let listed = |now| {
        let page = fixture.manage(json!({"command":"list"}), now).unwrap();
        let entry = &page["entries"][0];
        assert_eq!(entry["grantId"], grant["grantId"]);
        assert_eq!(entry["workflow"], grant["workflow"]);
        entry.get("workflowBlocked").cloned()
    };
    assert_eq!(listed(10), None);
    let mut edited = sop.clone();
    edited["version"] = json!(2);
    edited["change"] = json!("Review costs");
    edited["steps"] = json!(["Check the new budget"]);
    let mut previous = sop;
    previous.as_object_mut().unwrap().remove("history");
    edited["history"] = json!([previous]);
    fixture.store.board_request(fixture.owner.id,&fixture.owner.session,11,"workspace",json!({
        "workspace":fixture.workspace,"action":"replace","resource":"procedures","patch":{"sops":[edited]},
        "revision":state.revision,"version":state.version,"mutation":Uuid::new_v4()
    })).unwrap();
    assert_eq!(listed(12), Some(json!(true)));
}

#[test]
fn executor_needs_an_enrolled_route_and_one_receipt_bound_owner_approval() {
    let fixture = Fixture::new();
    let state = fixture.store.preview_state(fixture.owner.id).unwrap();
    let mut unauthorized = task(2, "Unapproved routing");
    unauthorized["executor"] = json!("My harness");
    let browser_save = Save {
        revision: state.revision,
        version: state.version,
        mutation: Uuid::new_v4(),
        name: "Owner".into(),
        data: json!({"projects":["Fixture"],"types":["Task"],"tasks":[task(1,"Existing task"),unauthorized],
            "templates":[],"messages":[]}),
    };
    assert!(matches!(
        fixture
            .store
            .preview_save(fixture.owner.id, &fixture.owner.session, 2, browser_save),
        Err(TaskError::Board(400, _))
    ));
    let policy = json!({"caller":"Fixture","project":"0","action":"task.create","edition":"1",
        "fields":["title","revision","executor"],"expires":60_000,"maxRequests":3,"maxConcurrent":1,
        "maxMillis":15000,"maxCents":0,"approval":true,"executor":"My harness"});
    let create = json!({"command":"create","policy":policy});
    assert_eq!(
        fixture.manage(create.clone(), 3).unwrap_err(),
        TaskError::InvalidInput("Choose an available task agent for direct creation requests.")
    );
    let routes = ["My harness".to_owned()];
    let grant = fixture
        .store
        .preview_connection_owner_with_routes(&fixture.owner, create, 3, &routes)
        .unwrap();
    let grant_id = id(&grant, "grantId").unwrap();
    fixture
        .manage(json!({"command":"resume","grantId":grant_id}), 4)
        .unwrap();
    let caller = Caller {
        owner: fixture.owner.clone(),
        grant: grant_id,
        generation: 1,
        test_receipt: None,
        pairing: None,
        confirmed: false,
    };
    let mut submission = json!({"command":"submit","request":{"key":"attempt","project":"0","edition":"1","action":"task.create",
        "fields":{"title":"Scoped fixture","revision":state.revision.to_string(),"executor":"Veritas"}}});
    assert_eq!(
        fixture.call(&caller, submission.clone(), 5).unwrap_err(),
        conflict("Review the project, edition, action and fields.")
    );
    submission["request"]["fields"]["executor"] = json!("My harness");
    let job = fixture.call(&caller, submission, 5).unwrap()["id"].clone();
    let accept = json!({"command":"accept","grantId":grant_id,"job":job,"revision":state.revision,"reason":"Owner approved the task route"});
    assert_eq!(
        fixture.manage(accept.clone(), 6).unwrap_err(),
        conflict("Agent unavailable. Check its workload and project settings.")
    );
    let result = fixture
        .store
        .preview_connection_owner_with_routes(&fixture.owner, accept.clone(), 6, &routes)
        .unwrap();
    assert_eq!(result["status"], "succeeded");
    assert_eq!(
        fixture
            .store
            .preview_connection_owner_with_routes(&fixture.owner, accept, 7, &routes)
            .unwrap(),
        result
    );
    let state = fixture.store.preview_state(fixture.owner.id).unwrap();
    assert_eq!(state.shared.unwrap()["tasks"][0]["executor"], "My harness");
    let db = fixture
        .store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap();
    assert_eq!(
        db.query_row("SELECT count(*) FROM native_provider_attempts", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap(),
        0
    );
}

#[test]
fn recording_requires_current_approval_and_one_private_atomic_link() {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use sha2::{Digest, Sha256};
    let f = Fixture::new();
    let manage = |v: Value, now| {
        f.store
            .preview_connection_owner_with_routes(&f.owner, v, now, &["demo.record".into()])
    };
    let policy = json!({"caller":"Fixture","project":"0","action":"demo.record","edition":"1","fields":["revision","task","scene","theme"],"expires":90_000,"maxRequests":10,"maxConcurrent":1,"maxMillis":15000,"maxCents":0,"approval":true});
    let create = json!({"command":"create","policy":policy});
    assert!(f.manage(create.clone(), 2).is_err());
    let grant = id(&manage(create, 2).unwrap(), "grantId").unwrap();
    manage(json!({"command":"resume","grantId":grant}), 3).unwrap();
    let caller = Caller {
        owner: f.owner.clone(),
        grant,
        generation: 1,
        test_receipt: None,
        pairing: None,
        confirmed: true,
    };
    let list = || {
        f.store
            .recording(
                f.owner.id,
                &f.owner.session,
                90000,
                &json!({"workspace":f.workspace,"action":"list","task":1}),
            )
            .unwrap()["items"]
            .clone()
    };
    let begin = |key: &str, t| {
        let revision = f.revision();
        let submit = json!({"command":"submit","request":{"project":"0","edition":"1","key":key,"action":"demo.record","fields":{"task":"1","revision":revision,"theme":"light","scene":"review"}}});
        let mut unsafe_scene = submit.clone();
        unsafe_scene["request"]["fields"]["scene"] = json!("other");
        assert!(f.call(&caller, unsafe_scene, t).is_err());
        let pending = f.call(&caller, submit.clone(), t).unwrap();
        let job = id(&pending, "id").unwrap();
        assert_eq!(pending["status"], "pending approval");
        let plan = manage(
            json!({"command":"preview","grantId":grant,"job":job}),
            t + 1,
        )
        .unwrap();
        assert_eq!(plan["demo"]["expected"], "In review");
        let approve = json!({"command":"accept","grantId":grant,"job":job,"revision":plan["revision"],"reason":"Reviewed"});
        let running = manage(approve.clone(), t + 2).unwrap();
        assert_eq!(running["_capture"]["scene"], "review");
        assert!(manage(approve, t + 3).unwrap().get("_capture").is_none());
        assert_eq!(f.call(&caller, submit, t + 4).unwrap()["status"], "running");
        assert!(f.store.demo_active(&f.owner, grant, job, 1, t + 5).unwrap());
        job
    };
    let bytes = b"0000ftypfixture";
    let clip = json!({"type":"video/mp4","data":STANDARD.encode(bytes),"guide":{"version":1,"video":format!("{:x}",Sha256::digest(bytes)),"title":"Send the example task to review.","audience":"Project members","steps":[{"time":0,"title":"Review","action":"Send","outcome":"In review","note":""}]}});
    let finish = |job, now| {
        f.store
            .finish_demo(&f.owner, grant, job, 1, Some(&clip), now)
            .unwrap()
    };
    let first = begin("changed", 10);
    f.board(vec![task(1, "Changed")], 16);
    finish(first, 17);
    assert_eq!(list(), json!([]));
    let timed = begin("expired", 20);
    let stale = manage(
        json!({"command":"reconcile","grantId":grant,"job":timed}),
        16000,
    )
    .unwrap();
    assert_eq!(stale["status"], "failed");
    finish(timed, 16001);
    assert_eq!(list(), json!([]));
    let approved = begin("approved", 16010);
    finish(approved, 16016);
    finish(approved, 16017);
    let saved = list();
    assert_eq!(saved.as_array().unwrap().len(), 1);
    let stopped = begin("revoked", 16020);
    manage(json!({"command":"revoke","grantId":grant}), 16026).unwrap();
    assert!(
        !f.store
            .demo_active(&f.owner, grant, stopped, 1, 16027)
            .unwrap()
    );
    finish(stopped, 16028);
    assert_eq!(list(), saved);
    let db = f
        .store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap();
    for table in ["preview_clip_jobs", "preview_clip_history", "preview_clips"] {
        assert_eq!(
            db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
    }
    assert_eq!(
        runs::job(&db, grant, approved).unwrap().status(),
        "succeeded"
    );
    assert_eq!(runs::job(&db, grant, stopped).unwrap().status(), "failed");
}

#[test]
fn checklist_consent_and_replay_bind_the_exact_work_and_current_owner() {
    let fixture = Fixture::new();
    let added = fixture
        .manage(
            json!({"command":"addWorker","project":0,"label":"Fixture","worker":"Open items"}),
            2,
        )
        .unwrap();
    let grant_id = id(&added, "grantId").unwrap();
    fixture
        .manage(json!({"command":"resume","grantId":grant_id}), 3)
        .unwrap();
    let input = json!({"action":"checklist.open","text":"- [ ] Fixture"});
    let preview = fixture
        .manage(
            json!({"command":"previewWorker","grantId":grant_id,"input":input}),
            4,
        )
        .unwrap();
    let retry = json!({"command":"runWorker","grantId":grant_id,"id":Uuid::new_v4(),"input":input});
    let mut first = retry.clone();
    first["_workerConfirmation"] =
        json!({"fingerprint":preview["consent"],"expires":preview["until"]});
    let mut changed = first.clone();
    changed["input"]["text"] = json!("Changed");
    assert_eq!(
        fixture.manage(changed, 5).unwrap_err().to_string(),
        "Confirm the current work and destination."
    );
    assert!(fixture.manage(retry.clone(), 5).is_err());
    let submitted = fixture.manage(first, 5).unwrap();
    assert_eq!(submitted["job"]["status"], "running");
    assert_eq!(
        fixture.manage(retry.clone(), 6).unwrap(),
        json!({"job":submitted["job"]})
    );
    let job_id = id(&submitted["job"], "id").unwrap();
    let finished = fixture
        .store
        .preview_connection_worker_finish(
            &fixture.owner,
            grant_id,
            job_id,
            submitted["_generation"].as_i64().unwrap(),
            Some("- [ ] Fixture".to_owned()),
            7,
        )
        .unwrap();
    assert_eq!(finished["output"], "- [ ] Fixture");

    let reopened = Store::open(&fixture.dir.path().join("workspace")).unwrap();
    let replay = reopened
        .preview_connection_owner(&fixture.owner, retry.clone(), 8)
        .unwrap();
    assert_eq!(replay, json!({"job":finished["job"]}));
    assert_eq!(replay["job"]["status"], "succeeded");

    let listed = fixture
        .manage(json!({"command":"requests","grantId":grant_id}), 8)
        .unwrap();
    assert_eq!(listed["entries"], json!([replay["job"]]));
    let grant = fixture
        .manage(json!({"command":"inspect","grantId":grant_id}), 8)
        .unwrap();
    assert_eq!(grant["used"], 1);
    assert_eq!(grant["cents"], 0);

    fixture.manage(json!({"command":"pauseAll"}), 9).unwrap();
    assert!(fixture.manage(retry.clone(), 10).is_err());
    fixture.manage(json!({"command":"resumeAll"}), 10).unwrap();
    assert!(
        fixture
            .manage(retry.clone(), preview["until"].as_i64().unwrap())
            .is_err()
    );
    fixture
        .manage(json!({"command":"revoke","grantId":grant_id}), 60_005)
        .unwrap();
    assert!(fixture.manage(retry, 60_006).is_err());
}
