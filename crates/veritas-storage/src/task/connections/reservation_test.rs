use super::*;
use crate::task::{Admin, Join, Save};
use std::{sync::Barrier, thread};

const CALLER: &str = "External reference";

pub(super) fn fixture() -> (tempfile::TempDir, Store, Uuid, Owner, Owner) {
    let directory = tempfile::tempdir().unwrap();
    let store = Store::open(directory.path()).unwrap();
    let workspace = store.preview_workspace().unwrap();
    let owner = Owner {
        id: store
            .preview_setup("owner", "Owner", "fixture-password", "owner-session", 5000)
            .unwrap()
            .id,
        session: "owner-session".into(),
    };
    store.preview_save(owner.id, &owner.session, 1, Save {
        revision: 1, version: 0, mutation: Uuid::new_v4(), name: "Owner".into(),
        data: json!({"projects":["launch"],"types":["Work"],"tasks":[],"templates":[],"messages":[]}),
    }).unwrap();
    store
        .preview_admin(
            owner.id,
            &owner.session,
            2,
            Admin::Invite {
                label: "Reference member".into(),
                username: None,
                role: None,
                verified: false,
                replace: None,
                digest: "fixture-invitation".into(),
            },
        )
        .unwrap();
    let member = store
        .preview_join(Join {
            username: "member".into(),
            name: "Member".into(),
            password_hash: "member-password".into(),
            recovery_hash: "member-recovery".into(),
            invitation_hash: "fixture-invitation".into(),
            existing_password_hash: None,
            session_hash: Some("member-session".into()),
            now: 3,
            hard_expires: 5000,
        })
        .unwrap()
        .actor;
    (
        directory,
        store,
        workspace,
        owner,
        Owner {
            id: member.id,
            session: "member-session".into(),
        },
    )
}

fn policy() -> Policy {
    Policy {
        caller: CALLER.into(),
        project: 0,
        fields: vec!["title".into()],
        expires: 1000,
        max_requests: 2,
        max_concurrent: 1,
        max_millis: 100,
        max_cents: 5,
        approval: false,
    }
}

fn request(key: &str, title: &str) -> Request {
    Request {
        key: key.into(),
        project: 0,
        edition: "1".into(),
        fields: BTreeMap::from([("title".into(), title.into())]),
    }
}

fn project_event(events: &mut Vec<Value>, operation: &str, receipt: &Value, extra: Value) {
    let mut event = json!({"operation":operation,"status":receipt["status"],
        "sequence":receipt["seq"],"result":receipt["result"]});
    event
        .as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    events.push(event);
}

fn denied(events: &mut Vec<Value>, operation: &str, result: Result<Value, TaskError>) {
    let error = result.unwrap_err();
    assert!(
        matches!(error, TaskError::AccountChanged(_)),
        "{operation}: {error:?}"
    );
    events.push(json!({"operation":operation,"status":"Error","error":error.to_string()}));
}

#[test]
fn durable_internal_reservation_matches_frozen_connection_trace() {
    let (directory, store, workspace, owner, member) = fixture();
    let mut time = 100;
    let setup = store
        .create_review_reservation(workspace, &owner, policy(), time)
        .unwrap();
    let grant = id(&setup, "grantId").unwrap();
    let scope = Scope {
        workspace,
        grant,
        generation: setup["generation"].as_i64().unwrap(),
        caller: CALLER,
        owner: &owner,
    };
    let input = |key| request(key, "Inventory");
    let mut events = Vec::new();
    denied(
        &mut events,
        "deny member resume",
        store.control_review_reservation(
            &Scope {
                owner: &member,
                ..scope
            },
            Control::Resume,
            time,
        ),
    );
    denied(
        &mut events,
        "deny paused request",
        store.reserve_review(&scope, input("one"), 4, time),
    );
    store
        .control_review_reservation(&scope, Control::Resume, time)
        .unwrap();
    let first = store.reserve_review(&scope, input("one"), 4, time).unwrap();
    project_event(&mut events, "reserve first request", &first, json!({}));
    denied(
        &mut events,
        "deny over budget",
        store.reserve_review(&scope, input("two"), 2, time),
    );
    let pending = store.reserve_review(&scope, input("two"), 1, time).unwrap();
    let inspect = store
        .control_review_reservation(&scope, Control::Inspect, time)
        .unwrap();
    project_event(
        &mut events,
        "reserve exact budget",
        &pending,
        json!({"reservedCents":inspect["cents"]}),
    );
    let first_id = id(&first, "id").unwrap();
    let pending_id = id(&pending, "id").unwrap();
    let running = store
        .advance_review_reservation(&scope, first_id, Transition::Start, time)
        .unwrap();
    assert_eq!(running["deadline"], time + 100);
    assert_eq!(running["fields"], json!({"title":"Inventory"}));
    assert!(id(&running, "attempt").is_ok());
    project_event(&mut events, "start first request", &running, json!({}));
    denied(
        &mut events,
        "deny concurrent start",
        store.advance_review_reservation(&scope, pending_id, Transition::Start, time),
    );
    drop(store);
    time += 101;
    let store = Store::open(directory.path()).unwrap();
    let replay = store.reserve_review(&scope, input("one"), 4, time).unwrap();
    project_event(
        &mut events,
        "retry after deadline and reopen",
        &replay,
        json!({"sameReceipt":replay["id"]==first["id"]}),
    );
    denied(
        &mut events,
        "deny repeat execution",
        store.advance_review_reservation(&scope, first_id, Transition::Start, time),
    );
    denied(
        &mut events,
        "deny reconciliation without evidence",
        store.advance_review_reservation(
            &scope,
            first_id,
            Transition::Reconcile(Outcome::Succeeded("")),
            time,
        ),
    );
    let reconciled = store
        .advance_review_reservation(
            &scope,
            first_id,
            Transition::Reconcile(Outcome::Succeeded("task-7")),
            time,
        )
        .unwrap();
    project_event(
        &mut events,
        "reconcile existing effect",
        &reconciled,
        json!({}),
    );
    let replay = store.reserve_review(&scope, input("one"), 4, time).unwrap();
    project_event(
        &mut events,
        "retry reconciled request",
        &replay,
        json!({"sameReceipt":replay["id"]==first["id"]}),
    );
    denied(
        &mut events,
        "deny changed request under existing key",
        store.reserve_review(&scope, request("one", "Different"), 4, time),
    );
    denied(
        &mut events,
        "deny exhausted request limit",
        store.reserve_review(&scope, input("three"), 0, time),
    );

    let expected: Vec<Value> = serde_json::from_str(include_str!(
        "../../../../../docs/v7/rust/reference/traces.json"
    ))
    .unwrap();
    let expected = expected
        .into_iter()
        .find(|row| row["scenario"] == "durable-request-reconciliation")
        .unwrap();
    let observed = json!({"source":"issue:2467","surface":"connection","scenario":"durable-request-reconciliation","events":events});
    assert_eq!(expected, observed);
    println!("CANDIDATE_CONNECTION_TRACE {observed}");
}

#[test]
fn trusted_review_authority_keeps_costs_and_approval_out_of_public_connections() {
    let (directory, store, workspace, owner, _) = fixture();
    let now = 100;
    let owner_call = |input| store.preview_connection_owner(&owner, input, now);
    let created = store
        .create_review_reservation(
            workspace,
            &owner,
            Policy {
                approval: true,
                ..policy()
            },
            now,
        )
        .unwrap();
    let grant_id = id(&created, "grantId").unwrap();
    let mut scope = Scope {
        workspace,
        grant: grant_id,
        generation: 1,
        caller: CALLER,
        owner: &owner,
    };
    assert_eq!(
        owner_call(json!({"command":"list"})).unwrap()["entries"],
        json!([])
    );
    assert!(
        !owner_call(json!({"command":"capabilities"})).unwrap()["caller"]
            .as_array()
            .unwrap()
            .contains(&json!("review"))
    );
    for command in [
        "resume",
        "pause",
        "revoke",
        "rotate",
        "requests",
        "inspect",
        "cancel",
        "accept",
        "reconcile",
    ] {
        assert!(
            owner_call(json!({"command":command,"grantId":grant_id, "job":Uuid::new_v4()}))
                .is_err()
        );
    }
    let identity = Caller {
        owner: owner.clone(),
        grant: grant_id,
        generation: 1,
        pairing: None,
        test_receipt: None,
        confirmed: true,
        key: None,
    };
    assert!(
        store
            .preview_connection_call(&identity, json!({"command":"discover"}), "fixture", now)
            .is_err()
    );
    assert!(
        store
            .reserve_review(
                &Scope {
                    caller: "Different caller",
                    ..scope
                },
                request("one", "Inventory"),
                4,
                now
            )
            .is_err()
    );
    assert!(
        store
            .reserve_review(
                &Scope {
                    workspace: Uuid::new_v4(),
                    ..scope
                },
                request("one", "Inventory"),
                4,
                now
            )
            .is_err()
    );
    store
        .control_review_reservation(&scope, Control::Resume, now)
        .unwrap();
    let pending = store
        .reserve_review(&scope, request("one", "Inventory"), 4, now)
        .unwrap();
    let job = id(&pending, "id").unwrap();
    assert_eq!(pending["status"], "pending approval");
    assert_eq!(
        owner_call(json!({"command":"approvals"})).unwrap()["entries"],
        json!([])
    );
    assert!(
        store
            .advance_review_reservation(&scope, job, Transition::Start, now)
            .is_err()
    );
    assert_eq!(
        store
            .advance_review_reservation(
                &scope,
                job,
                Transition::Approve {
                    reason: "Reviewed request"
                },
                now
            )
            .unwrap()["status"],
        "queued"
    );
    let running = store
        .advance_review_reservation(&scope, job, Transition::Start, now)
        .unwrap();
    let attempt = id(&running, "attempt").unwrap();
    assert!(
        store
            .advance_review_reservation(
                &scope,
                job,
                Transition::Finish {
                    attempt: Uuid::new_v4(),
                    outcome: Outcome::Succeeded("fake-attempt"),
                },
                now
            )
            .is_err()
    );
    let rotated = store
        .control_review_reservation(&scope, Control::Rotate, now)
        .unwrap();
    assert!(
        store
            .advance_review_reservation(
                &scope,
                job,
                Transition::Finish {
                    attempt,
                    outcome: Outcome::Succeeded("late-output")
                },
                now
            )
            .is_err()
    );
    scope.generation = rotated["generation"].as_i64().unwrap();
    store
        .control_review_reservation(&scope, Control::Resume, now)
        .unwrap();
    assert!(
        store
            .advance_review_reservation(
                &scope,
                job,
                Transition::Finish {
                    attempt,
                    outcome: Outcome::Succeeded("late-output")
                },
                now
            )
            .is_err()
    );
    let prior = store
        .reserve_review(&scope, request("one", "Inventory"), 4, now)
        .unwrap();
    assert_eq!(prior["status"], "uncertain");
    assert_eq!(prior["id"], pending["id"]);

    let mut public = json!({"caller":"Read totals","project":"0","action":"project.summary","edition":"1",
        "fields":["revision"],"expires":1000,"maxRequests":2,"maxConcurrent":1,"maxMillis":100,"maxCents":5,"approval":false});
    assert!(owner_call(json!({"command":"create","policy":public})).is_err());
    public["maxCents"] = json!(0);
    let public_grant = owner_call(json!({"command":"create","policy":public})).unwrap();
    let public_id = id(&public_grant, "grantId").unwrap();
    owner_call(json!({"command":"resume","grantId":public_id})).unwrap();
    let caller = Caller {
        grant: public_id,
        ..identity
    };
    let revision = store.preview_state(owner.id).unwrap().revision.to_string();
    let response = store.preview_connection_call(&caller, json!({"command":"submit","request":{
        "key":"read","project":"0","action":"project.summary","edition":"1","fields":{"revision":revision}
    }}), "fixture", now).unwrap();
    assert_eq!(response["cents"], 0);
    assert_eq!(
        owner_call(json!({"command":"inspect","grantId":public_id})).unwrap()["cents"],
        0
    );

    let archive = directory.path().join("rehearsal.vk");
    store.backup(&archive).unwrap();
    let destination = directory.path().join("restored");
    super::super::super::backup::restore(&archive, &destination, now + 1).unwrap();
    let restored = Store::open(&destination).unwrap();
    let db = restored
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap();
    let retained = grant(&db, grant_id).unwrap();
    assert_eq!(
        (retained.cents, retained.used, retained.generation),
        (4, 1, scope.generation + 1)
    );
    assert_eq!(retained.state, "paused");
    assert!(paused(&db).unwrap());
    assert_eq!(runs::job(&db, grant_id, job).unwrap().status(), "uncertain");
    assert!(
        restored
            .advance_review_reservation(&scope, job, Transition::Start, now + 1)
            .is_err()
    );
}

#[test]
fn scoped_history_remains_available_without_authorizing_more_work() {
    let (_directory, store, workspace, owner, member) = fixture();
    let now = 100;
    let created = store
        .create_review_reservation(workspace, &owner, policy(), now)
        .unwrap();
    let scope = Scope {
        workspace,
        grant: id(&created, "grantId").unwrap(),
        generation: created["generation"].as_i64().unwrap(),
        caller: CALLER,
        owner: &owner,
    };
    store
        .control_review_reservation(&scope, Control::Resume, now)
        .unwrap();
    let first = store
        .reserve_review(&scope, request("one", "Inventory"), 4, now)
        .unwrap();
    let first_id = id(&first, "id").unwrap();
    let second = store
        .reserve_review(&scope, request("two", "Shipped"), 1, now)
        .unwrap();
    let started = store
        .advance_review_reservation(&scope, first_id, Transition::Start, now)
        .unwrap();
    let other_grant = store
        .create_review_reservation(workspace, &owner, policy(), now)
        .unwrap();
    let other = Scope {
        grant: id(&other_grant, "grantId").unwrap(),
        ..scope
    };
    store
        .control_review_reservation(&other, Control::Resume, now)
        .unwrap();
    let unrelated = store
        .reserve_review(&other, request("private", "Unrelated"), 0, now)
        .unwrap();
    assert!(
        store
            .review_reservation_status(&scope, id(&unrelated, "id").unwrap(), now)
            .is_err()
    );
    assert_eq!(
        store
            .review_reservation_status(&scope, first_id, now)
            .unwrap()["status"],
        "running"
    );
    let expired_at = started["deadline"].as_i64().unwrap();
    let first_page = store
        .review_reservation_history(&scope, None, 1, expired_at)
        .unwrap();
    assert_eq!(first_page["entries"], json!([second]));
    let next = first_page["next"].as_i64().unwrap();
    let second_page = store
        .review_reservation_history(&scope, Some(next), 1, expired_at)
        .unwrap();
    let expired = store
        .review_reservation_status(&scope, first_id, expired_at)
        .unwrap();
    assert_eq!(expired["status"], "uncertain");
    assert!(
        store
            .advance_review_reservation(
                &scope,
                first_id,
                Transition::ReconcileWorkspaceTask,
                expired_at
            )
            .is_err()
    );
    assert_eq!(second_page, json!({"entries":[expired],"next":null}));
    assert!(expired.get("fields").is_none() && expired.get("attempt").is_none());
    assert!(
        store
            .review_reservation_history(&scope, None, 101, expired_at)
            .is_err()
    );
    for outsider in [
        Scope {
            owner: &member,
            ..scope
        },
        Scope {
            caller: "Different caller",
            ..scope
        },
        Scope {
            generation: scope.generation + 1,
            ..scope
        },
    ] {
        assert!(
            store
                .review_reservation_history(&outsider, None, 25, expired_at)
                .is_err()
        );
    }
    store
        .control_review_reservation(&scope, Control::Revoke, expired_at)
        .unwrap();
    let policy_expiry = created["expires"].as_i64().unwrap();
    let revoked = store
        .review_reservation_history(&scope, None, 25, policy_expiry)
        .unwrap();
    assert_eq!(revoked["entries"][0]["status"], "cancelled");
    assert_eq!(revoked["entries"][1]["status"], "uncertain");
    assert!(
        store
            .reserve_review(&scope, request("three", "Forbidden"), 0, policy_expiry)
            .is_err()
    );
}

#[test]
fn concurrent_reservations_and_lost_reply_preserve_one_workspace_effect() {
    let (directory, store, workspace, owner, _) = fixture();
    let now = 100;
    let created = store
        .create_review_reservation(workspace, &owner, policy(), now)
        .unwrap();
    let scope = Scope {
        workspace,
        grant: id(&created, "grantId").unwrap(),
        generation: created["generation"].as_i64().unwrap(),
        caller: CALLER,
        owner: &owner,
    };
    store
        .control_review_reservation(&scope, Control::Resume, now)
        .unwrap();
    let barrier = Barrier::new(2);
    let submit = || {
        barrier.wait();
        // A slow disk can outlast the writer's short wait. Nothing was saved,
        // so a caller repeats the same request.
        (0..20)
            .find_map(
                |_| match store.reserve_review(&scope, request("one", "Inventory"), 4, now) {
                    Err(TaskError::Storage(crate::Error::Busy)) => None,
                    reply => Some(reply.unwrap()),
                },
            )
            .expect("the database stayed busy")
    };
    let (first, replay) = thread::scope(|threads| {
        let a = threads.spawn(submit);
        let b = threads.spawn(submit);
        (a.join().unwrap(), b.join().unwrap())
    });
    assert_eq!(first, replay);
    let meter = store
        .control_review_reservation(&scope, Control::Inspect, now)
        .unwrap();
    assert_eq!(
        (meter["used"].as_i64(), meter["cents"].as_i64()),
        (Some(1), Some(4))
    );
    let second = store
        .reserve_review(&scope, request("two", "Shipped"), 1, now)
        .unwrap();
    let first_id = id(&first, "id").unwrap();
    let second_id = id(&second, "id").unwrap();
    let start = |job| {
        barrier.wait();
        (0..20)
            .map(|_| store.advance_review_reservation(&scope, job, Transition::Start, now))
            .find(|reply| !matches!(reply, Err(TaskError::Storage(crate::Error::Busy))))
            .expect("the database stayed busy")
    };
    let (a, b) = thread::scope(|threads| {
        let a = threads.spawn(|| start(first_id));
        let b = threads.spawn(|| start(second_id));
        (a.join().unwrap(), b.join().unwrap())
    });
    let (running, waiting) = match (a, b) {
        (Ok(running), Err(error)) | (Err(error), Ok(running)) => (running, error),
        _ => panic!("exactly one attempt should get the slot"),
    };
    assert_eq!(waiting.to_string(), "Concurrent run limit reached.");
    let job = id(&running, "id").unwrap();
    let (key, title, cents) = if job == first_id {
        ("one", "Inventory", 4)
    } else {
        ("two", "Shipped", 1)
    };
    let state = store.preview_state(owner.id).unwrap();
    assert_eq!(state.shared.unwrap()["tasks"], json!([]));
    let write = json!({"workspace":workspace,"action":"create","project":0,"title":title,
        "mutation":job,"revision":state.revision,"version":state.version});
    store
        .board_request(
            owner.id,
            &owner.session,
            now + 1,
            "workspace",
            write.clone(),
        )
        .unwrap();
    // Drop the host after the domain write, before it can record a connection reply.
    drop(store);
    let reopened = Store::open(directory.path()).unwrap();
    let after = running["deadline"].as_i64().unwrap() + 1;
    let receipt = reopened
        .review_reservation_status(&scope, job, after)
        .unwrap();
    assert_eq!(receipt["status"], "uncertain");
    assert!(
        reopened
            .advance_review_reservation(&scope, job, Transition::Start, after)
            .is_err()
    );
    assert_eq!(
        reopened
            .reserve_review(&scope, request(key, title), cents, after)
            .unwrap(),
        receipt
    );
    let settled = reopened
        .advance_review_reservation(&scope, job, Transition::ReconcileWorkspaceTask, after)
        .unwrap();
    let board = reopened.preview_state(owner.id).unwrap();
    let shared = board.shared.unwrap();
    let tasks = shared["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 1);
    assert_eq!(tasks[0]["title"], title);
    assert_eq!(settled["status"], "succeeded");
    assert_eq!(
        settled["result"],
        format!("VK-{}@{}", tasks[0]["id"], board.revision)
    );
    assert_eq!(
        reopened
            .reserve_review(&scope, request(key, title), cents, after)
            .unwrap(),
        settled
    );
    reopened
        .board_request(owner.id, &owner.session, after, "workspace", write)
        .unwrap();
    let final_board = reopened.preview_state(owner.id).unwrap();
    assert_eq!(final_board.revision, board.revision);
    assert_eq!(final_board.shared.unwrap(), shared);
    let meter = reopened
        .control_review_reservation(&scope, Control::Inspect, after)
        .unwrap();
    assert_eq!(
        (meter["used"].as_i64(), meter["cents"].as_i64()),
        (Some(2), Some(5))
    );
}

#[test]
fn workspace_reconciliation_rejects_creation_in_the_wrong_project() {
    let (_directory, store, workspace, owner, _) = fixture();
    let save = |now, field: &str, value: Value| {
        let state = store.preview_state(owner.id).unwrap();
        let mut data = state.shared.unwrap();
        data[field] = value;
        store
            .preview_save(
                owner.id,
                &owner.session,
                now,
                Save {
                    revision: state.revision,
                    version: state.version,
                    mutation: Uuid::new_v4(),
                    name: "Owner".into(),
                    data,
                },
            )
            .unwrap();
    };
    save(99, "projects", json!(["launch", "Other project"]));
    let now = 100;
    let created = store
        .create_review_reservation(workspace, &owner, policy(), now)
        .unwrap();
    let scope = Scope {
        workspace,
        grant: id(&created, "grantId").unwrap(),
        generation: created["generation"].as_i64().unwrap(),
        caller: CALLER,
        owner: &owner,
    };
    store
        .control_review_reservation(&scope, Control::Resume, now)
        .unwrap();
    let pending = store
        .reserve_review(&scope, request("one", "Inventory"), 4, now)
        .unwrap();
    let job = id(&pending, "id").unwrap();
    let running = store
        .advance_review_reservation(&scope, job, Transition::Start, now)
        .unwrap();
    let state = store.preview_state(owner.id).unwrap();
    store
        .board_request(
            owner.id,
            &owner.session,
            now + 1,
            "workspace",
            json!({"workspace":workspace,"action":"create","project":1,"title":"Inventory",
                "mutation":job,"revision":state.revision,"version":state.version}),
        )
        .unwrap();
    let board = store.preview_state(owner.id).unwrap().shared.unwrap();
    let mut tasks = board["tasks"].clone();
    assert_eq!(tasks[0]["p"], 1);

    let after = running["deadline"].as_i64().unwrap() + 1;
    let uncertain = store.review_reservation_status(&scope, job, after).unwrap();
    assert_eq!(uncertain["status"], "uncertain");
    let reconcile = |now| {
        let error = store
            .advance_review_reservation(&scope, job, Transition::ReconcileWorkspaceTask, now)
            .unwrap_err();
        assert_eq!(error.to_string(), "Check the original task project.");
        assert_eq!(
            store.review_reservation_status(&scope, job, now).unwrap(),
            uncertain
        );
    };
    reconcile(after);
    tasks[0]["p"] = json!(0);
    save(after + 1, "tasks", tasks);
    let moved = store.preview_state(owner.id).unwrap().shared.unwrap();
    assert_eq!(moved["tasks"][0]["p"], 0);
    reconcile(after + 1);
}

#[test]
fn approve_and_start_never_records_a_decision_without_a_slot() {
    let (_directory, store, workspace, owner, member) = fixture();
    let now = 100;
    let created = store
        .create_review_reservation(
            workspace,
            &owner,
            Policy {
                approval: true,
                max_requests: 4,
                ..policy()
            },
            now,
        )
        .unwrap();
    let scope = Scope {
        workspace,
        grant: id(&created, "grantId").unwrap(),
        generation: created["generation"].as_i64().unwrap(),
        caller: CALLER,
        owner: &owner,
    };
    store
        .control_review_reservation(&scope, Control::Resume, now)
        .unwrap();
    let first = store
        .reserve_review(&scope, request("first", "Inventory"), 2, now)
        .unwrap();
    let waiting = store
        .reserve_review(&scope, request("waiting", "Review price"), 2, now)
        .unwrap();
    let first_id = id(&first, "id").unwrap();
    let waiting_id = id(&waiting, "id").unwrap();
    let begin = |job, reason| {
        store.advance_review_reservation(&scope, job, Transition::ApproveAndStart { reason }, now)
    };
    let decision = |job: Uuid| -> Option<Value> {
        let db = store
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
            .unwrap();
        db.query_row(
            "SELECT decision FROM connection_jobs WHERE id=?1",
            [job.to_string()],
            |row| row.get::<_, Option<String>>(0),
        )
        .unwrap()
        .map(|value| serde_json::from_str(&value).unwrap())
    };
    let running = begin(first_id, "Open the first review").unwrap();
    assert_eq!(running["status"], "running");
    assert_eq!(
        decision(first_id).unwrap()["reason"],
        "Open the first review"
    );
    let denied = begin(waiting_id, "Try an occupied slot").unwrap_err();
    assert_eq!(denied.to_string(), "Concurrent run limit reached.");
    assert_eq!(
        store
            .review_reservation_status(&scope, waiting_id, now)
            .unwrap(),
        waiting
    );
    assert!(decision(waiting_id).is_none());

    let first_attempt = id(&running, "attempt").unwrap();
    let failed = store
        .advance_review_reservation(
            &scope,
            first_id,
            Transition::Finish {
                attempt: first_attempt,
                outcome: Outcome::Failed(""),
            },
            now + 1,
        )
        .unwrap();
    assert_eq!(failed["status"], "failed");
    assert!(failed["result"].is_null());
    assert_eq!(
        store
            .reserve_review(&scope, request("first", "Inventory"), 3, now + 1)
            .unwrap(),
        failed
    );
    assert_eq!(
        failed["cents"], 2,
        "a retry preserves the originally reserved ceiling"
    );

    let barrier = Barrier::new(2);
    let attempt = |reason| {
        barrier.wait();
        store.advance_review_reservation(
            &scope,
            waiting_id,
            Transition::ApproveAndStart { reason },
            now + 2,
        )
    };
    let (a, b) = thread::scope(|threads| {
        let a = threads.spawn(|| attempt("Decision A"));
        let b = threads.spawn(|| attempt("Decision B"));
        (a.join().unwrap(), b.join().unwrap())
    });
    let (accepted, decision_reason, rejected) = match (a, b) {
        (Ok(accepted), Err(rejected)) => (accepted, "Decision A", rejected),
        (Err(rejected), Ok(accepted)) => (accepted, "Decision B", rejected),
        _ => panic!("exactly one approval and execution lease must commit"),
    };
    assert_eq!(rejected.to_string(), "Owner decision required.");
    assert_eq!(accepted["status"], "running");
    assert_eq!(decision(waiting_id).unwrap()["reason"], decision_reason);
    assert_eq!(accepted["fields"], json!({"title":"Review price"}));
    assert!(
        store
            .advance_review_reservation(&scope, waiting_id, Transition::Cancel, now + 3)
            .is_err()
    );

    let cancelled = store
        .reserve_review(&scope, request("last", "Skip"), 1, now + 3)
        .unwrap();
    let last_id = id(&cancelled, "id").unwrap();
    assert!(
        store
            .advance_review_reservation(
                &Scope {
                    owner: &member,
                    ..scope
                },
                last_id,
                Transition::Cancel,
                now + 3,
            )
            .is_err()
    );
    let final_receipt = store
        .advance_review_reservation(&scope, last_id, Transition::Cancel, now + 3)
        .unwrap();
    assert_eq!(final_receipt["status"], "cancelled");
    assert_eq!(
        store
            .reserve_review(&scope, request("last", "Skip"), 1, now + 4)
            .unwrap(),
        final_receipt
    );
    let deliberately_new = store
        .reserve_review(&scope, request("new-key", "Skip"), 0, now + 4)
        .unwrap();
    assert_eq!(deliberately_new["status"], "pending approval");
    assert_ne!(deliberately_new["id"], final_receipt["id"]);
}

#[test]
fn completion_is_bound_to_the_dispatch_browser_after_sign_out() {
    let (_directory, store, workspace, owner, _) = fixture();
    let now = 100;
    let created = store
        .create_review_reservation(workspace, &owner, policy(), now)
        .unwrap();
    let scope = Scope {
        workspace,
        grant: id(&created, "grantId").unwrap(),
        generation: created["generation"].as_i64().unwrap(),
        caller: CALLER,
        owner: &owner,
    };
    store
        .control_review_reservation(&scope, Control::Resume, now)
        .unwrap();
    let other = Owner {
        id: owner.id,
        session: "another-owner-browser".into(),
    };
    store
        .preview_sign_in(other.id, &other.session, 5000)
        .unwrap();
    let peer = Scope {
        owner: &other,
        ..scope
    };
    let first = store
        .reserve_review(&scope, request("first", "Inventory"), 2, now)
        .unwrap();
    let job = id(&first, "id").unwrap();
    let started = store
        .advance_review_reservation(&scope, job, Transition::Start, now)
        .unwrap();
    let finish = || Transition::Finish {
        attempt: id(&started, "attempt").unwrap(),
        outcome: Outcome::Succeeded("unverified-result"),
    };
    let denied = store
        .advance_review_reservation(&peer, job, finish(), now + 1)
        .unwrap_err();
    assert_eq!(denied.to_string(), "Use the assigned attempt.");
    let live = store
        .review_reservation_status(&peer, job, now + 1)
        .unwrap();
    assert_eq!(live["status"], "running");
    assert!(live.get("attempt").is_none() && live.get("leaseBrowser").is_none());

    store.preview_logout(&owner.session).unwrap();
    assert!(
        store
            .advance_review_reservation(&scope, job, finish(), now + 2)
            .is_err()
    );
    assert!(
        store
            .advance_review_reservation(&peer, job, finish(), now + 2)
            .is_err()
    );
    let deadline = started["deadline"].as_i64().unwrap();
    let uncertain = store
        .review_reservation_status(&peer, job, deadline)
        .unwrap();
    assert_eq!(uncertain["status"], "uncertain");
    assert!(uncertain["result"].is_null());
    let reconcile = |outcome| {
        store.advance_review_reservation(&peer, job, Transition::Reconcile(outcome), deadline)
    };
    assert!(reconcile(Outcome::Failed("")).is_err());
    let settled = reconcile(Outcome::Failed("review-no-effect")).unwrap();
    assert_eq!(settled["status"], "failed");
    assert_eq!(settled["result"], "review-no-effect");
    assert_eq!(
        store
            .reserve_review(&peer, request("first", "Inventory"), 2, deadline)
            .unwrap(),
        settled
    );
}

#[test]
fn policy_changes_preserve_running_evidence_and_cancel_only_waiting_work_on_revoke() {
    let (directory, store, workspace, owner, _) = fixture();
    let now = 100;
    let policy = || Policy {
        approval: true,
        max_requests: 3,
        ..policy()
    };
    let create = || {
        store
            .create_review_reservation(workspace, &owner, policy(), now)
            .unwrap()
    };
    let main = create();
    let sibling = create();
    let scope = Scope {
        workspace,
        grant: id(&main, "grantId").unwrap(),
        generation: main["generation"].as_i64().unwrap(),
        caller: CALLER,
        owner: &owner,
    };
    let other = Scope {
        grant: id(&sibling, "grantId").unwrap(),
        ..scope
    };
    store
        .control_review_reservation(&scope, Control::Resume, now)
        .unwrap();
    store
        .control_review_reservation(&other, Control::Resume, now)
        .unwrap();
    let unrelated = store
        .reserve_review(&other, request("same-key", "Sibling"), 0, now)
        .unwrap();
    let first = store
        .reserve_review(&scope, request("same-key", "Inventory"), 2, now)
        .unwrap();
    let next = store
        .reserve_review(&scope, request("next", "Next"), 2, now)
        .unwrap();
    let third = store
        .reserve_review(&scope, request("third", "Third"), 1, now)
        .unwrap();
    let running = |receipt| id(receipt, "id").unwrap();
    let first_id = running(&first);
    let next_id = running(&next);
    let third_id = running(&third);
    let input = request("different", "Inventory");
    let denied_requests = [
        Request {
            project: 1,
            ..request("different", "Inventory")
        },
        Request {
            edition: "2".into(),
            ..request("different", "Inventory")
        },
        Request {
            fields: BTreeMap::from([("private".into(), "Fixture".into())]),
            ..input
        },
    ];
    for rejected in denied_requests {
        assert_eq!(
            store
                .reserve_review(&scope, rejected, 0, now)
                .unwrap_err()
                .to_string(),
            "Review the project, edition, action and fields."
        );
    }

    for job in [first_id, next_id] {
        store
            .advance_review_reservation(
                &scope,
                job,
                Transition::Approve { reason: "Reviewed" },
                now,
            )
            .unwrap();
    }
    store
        .advance_review_reservation(&scope, first_id, Transition::Start, now)
        .unwrap();
    let all = |command| {
        store
            .preview_connection_owner(&owner, json!({"command":command}), now)
            .unwrap()
    };
    assert_eq!(all("pauseAll")["active"], 1);
    store
        .control_review_reservation(&scope, Control::Pause, now)
        .unwrap();
    all("resumeAll");
    assert!(
        store
            .advance_review_reservation(&scope, next_id, Transition::Start, now)
            .is_err()
    );
    let phases = |store: &Store, scope| {
        let read =
            |job| store.review_reservation_status(scope, job, now).unwrap()["status"].clone();
        [read(first_id), read(next_id), read(third_id)]
    };
    assert_eq!(
        phases(&store, &scope),
        ["uncertain", "queued", "pending approval"].map(Value::from)
    );

    store
        .control_review_reservation(&scope, Control::Revoke, now)
        .unwrap();
    let reopened = Store::open(directory.path()).unwrap();
    assert_eq!(
        phases(&reopened, &scope),
        ["uncertain", "cancelled", "cancelled"].map(Value::from)
    );
    assert_eq!(
        reopened
            .review_reservation_status(&other, id(&unrelated, "id").unwrap(), now)
            .unwrap(),
        unrelated
    );
    assert!(
        reopened
            .reserve_review(&scope, request("same-key", "Inventory"), 2, now)
            .is_err()
    );
    assert!(
        reopened
            .advance_review_reservation(
                &scope,
                third_id,
                Transition::ApproveAndStart { reason: "Too late" },
                now,
            )
            .is_err()
    );
    let revoked = reopened
        .control_review_reservation(&scope, Control::Resume, now)
        .unwrap_err();
    assert_eq!(revoked.to_string(), "Access was revoked.");
    let expired = reopened
        .reserve_review(&other, request("expired", "Sibling"), 0, 1000)
        .unwrap_err();
    assert_eq!(expired.to_string(), "Connection expired.");
}
