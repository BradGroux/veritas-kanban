use super::*;
use crate::task::jobs::{self, Action, Input, Limits, Status, Work, WorkerAuth, WorkerKind};
use std::sync::Barrier;

fn prepare(f: &Fixture) -> (Uuid, Value) {
    let grant = f
        .manage(
            json!({"command":"addWorker","project":0,"label":"Fixture","worker":"Open items"}),
            2,
        )
        .unwrap();
    let grant = id(&grant, "grantId").unwrap();
    f.manage(json!({"command":"resume","grantId":grant}), 3)
        .unwrap();
    let input = json!({"action":"checklist.open","text":"- [ ] Fixture"});
    let preview = f
        .manage(
            json!({"command":"previewWorker","grantId":grant,"input":input}),
            4,
        )
        .unwrap();
    (
        grant,
        json!({"command":"runWorker","grantId":grant,"id":Uuid::new_v4(),"input":input,
            "_workerConfirmation":{"fingerprint":preview["consent"],"expires":preview["until"]}}),
    )
}

fn assert_limit(result: Result<Value, TaskError>) {
    assert_eq!(
        result.unwrap_err().to_string(),
        "Check the worker limit and earlier requests."
    );
}

#[test]
fn local_worker_admission_limits_concurrent_grants_and_preserves_exact_replay() {
    let fixture = Fixture::new();
    let requests = [prepare(&fixture), prepare(&fixture), prepare(&fixture)];
    let barrier = Barrier::new(requests.len());
    let results = std::thread::scope(|scope| {
        let fixture = &fixture;
        let barrier = &barrier;
        let children: Vec<_> = requests
            .iter()
            .map(|(_, request)| {
                scope.spawn(move || {
                    barrier.wait();
                    fixture.manage(request.clone(), 6)
                })
            })
            .collect();
        children
            .into_iter()
            .map(|child| child.join().unwrap())
            .collect::<Vec<_>>()
    });
    assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 2);
    let (mut admitted, mut denied) = (Vec::new(), None);
    for ((grant, request), result) in requests.iter().zip(results) {
        let without_slot = || {
            fixture.store.preview_connection_owner_with_worker_slot(
                &fixture.owner,
                request.clone(),
                7,
                &[],
                false,
            )
        };
        match result {
            Ok(result) => {
                assert_eq!(result["job"]["status"], "running");
                assert_eq!(without_slot().unwrap(), json!({"job":result["job"]}));
                admitted.push((*grant, result));
            }
            Err(error) => {
                assert_limit(Err(error));
                assert_limit(without_slot());
                denied = Some((*grant, request));
            }
        }
    }
    let (grant, denied) = denied.unwrap();
    let inspect = |now| {
        fixture
            .manage(json!({"command":"inspect","grantId":grant}), now)
            .unwrap()
    };
    assert_eq!(inspect(8)["used"], 0);
    let (older_grant, older) = &admitted[0];
    fixture
        .manage(json!({"command":"revoke","grantId":older_grant}), 9)
        .unwrap();
    // Durable capacity is free, but the transport can hold it until a child
    // is reaped. The same confirmation works once a slot is available.
    assert_limit(fixture.store.preview_connection_owner_with_worker_slot(
        &fixture.owner,
        denied.clone(),
        10,
        &[],
        false,
    ));
    let admitted = fixture.manage(denied.clone(), 11).unwrap();
    assert_eq!(admitted["job"]["status"], "running");
    assert_eq!(inspect(12)["used"], 1);
    let older_job = id(&older["job"], "id").unwrap();
    assert!(
        !fixture
            .store
            .preview_connection_worker_active(&fixture.owner, *older_grant, older_job, 1, 12)
            .unwrap()
    );
    let late = fixture
        .store
        .preview_connection_worker_finish(
            &fixture.owner,
            *older_grant,
            older_job,
            1,
            Some("stale result".into()),
            12,
        )
        .unwrap();
    assert_eq!(late["job"]["status"], "uncertain");
    assert!(late.get("output").is_none());
}

#[test]
fn local_worker_admission_shares_native_slots_and_releases_expired_leases() {
    let f = Fixture::new();
    let (legacy, first) = prepare(&f);
    let (_, second) = prepare(&f);
    let owner = jobs::Owner {
        actor: f.owner.id,
        session: &f.owner.session,
    };
    f.store.job_set_paused(owner, 5, false).unwrap();
    let submit = |kind| {
        let worker = f.store.job_enroll(owner, 5, kind, None).unwrap();
        let work = Work {
            project: 0,
            task: None,
            edition: 1,
            worker,
            input: Input {
                action: Action::ChecklistOpen,
                text: "- [ ] Fixture".into(),
            },
            limits: Limits {
                max_millis: 50,
                max_bytes: 100,
                max_cents: 0,
            },
            coding: None,
        };
        let consent = f.store.job_preview(owner, 5, work.clone()).unwrap().consent;
        let receipt = f
            .store
            .job_submit(owner, 5, consent, Uuid::new_v4(), work)
            .unwrap();
        (
            WorkerAuth::Local {
                workspace: f.workspace,
                worker,
                kind,
            },
            receipt.id,
        )
    };
    let (native_first, first_id) = submit(WorkerKind::Builtin);
    let (native_second, second_id) = submit(WorkerKind::Python);
    assert_eq!(f.manage(first, 6).unwrap()["job"]["status"], "running");
    let leased = f.store.job_claim(native_first, 7).unwrap().unwrap();
    assert_eq!(leased.lease.run, first_id);
    assert!(f.store.job_claim(native_second, 8).unwrap().is_none());
    assert_limit(f.manage(second.clone(), 56));

    // A claim with no begin expires at its lease deadline. The admission
    // query releases it even before a native claim refreshes its receipt.
    assert_eq!(f.manage(second, 57).unwrap()["job"]["status"], "running");
    assert!(f.store.job_begin(native_first, 57, &leased.lease).is_err());
    assert!(f.store.job_claim(native_second, 58).unwrap().is_none());
    f.manage(json!({"command":"revoke","grantId":legacy}), 59)
        .unwrap();
    let leased = f.store.job_claim(native_second, 60).unwrap().unwrap();
    assert_eq!(leased.lease.run, second_id);
    assert_eq!(
        f.store.job_status(owner, 61, second_id).unwrap().status,
        Status::Leased
    );
}
