use super::*;
use crate::task::Save;

#[test]
fn task_hold_projection_and_resolution_bind_the_visible_attempt() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let workspace = store.preview_workspace().unwrap();
    let owner = Owner {
        actor: store
            .preview_setup("owner", "Owner", "password", "session", 10_000)
            .unwrap()
            .id,
        session: "session",
    };
    let save = |archived: bool, now| {
        let current = store.preview_state(owner.actor).unwrap();
        store.preview_save(owner.actor, owner.session, now, Save {
            revision: current.revision,
            version: current.version,
            mutation: Uuid::new_v4(),
            name: "Owner".into(),
            data: json!({"projects":["Fixture"],"types":["Work"],"tasks":[{
                "id":1,"title":"Review checklist","p":0,"s":0,"type":0,"owner":-1,"reviewer":-1,
                "bin":if archived {"archive"} else {""},"minutes":0,"date":"","checks":[],"events":[]
            }],"templates":[],"messages":[]}),
        }).unwrap();
    };
    save(false, 100);
    store.job_set_paused(owner, 101, false).unwrap();
    let worker = store
        .job_enroll(owner, 101, WorkerKind::Builtin, None)
        .unwrap();
    let auth = WorkerAuth::Local {
        workspace,
        worker,
        kind: WorkerKind::Builtin,
    };
    let submit = |task, now| {
        let work = Work {
            project: 0,
            task,
            edition: 1,
            worker,
            input: Input {
                action: Action::ChecklistOpen,
                text: "Fixture only".into(),
            },
            limits: Limits {
                max_millis: MAX_RUN_MILLIS,
                max_bytes: MAX_OUTPUT_BYTES,
                max_cents: 0,
            },
            coding: None,
        };
        let preview = store.job_preview(owner, now, work.clone()).unwrap();
        let key = Uuid::new_v4();
        let receipt = store
            .job_submit(owner, now, preview.consent, key, work)
            .unwrap();
        receipt.id
    };
    // Even an active unlinked job must not make a normal board read take a
    // write lock or include any job details.
    let unlinked = submit(None, 103);
    let packet = store.job_claim(auth, 105).unwrap().unwrap();
    assert_eq!(packet.lease.run, unlinked);
    store.job_begin(auth, 106, &packet.lease).unwrap();
    let mut lock = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    let held = lock
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    assert_eq!(store.job_task_holds(owner, 107).unwrap(), json!({}));
    drop(held);
    store
        .job_finish(
            auth,
            107,
            &packet.lease,
            Outcome::Succeeded {
                output: "fixture".into(),
                cents: 0,
            },
        )
        .unwrap();

    let run = submit(Some(1), 108);
    assert_eq!(store.job_task_holds(owner, 108).unwrap(), json!({}));
    let packet = store.job_claim(auth, 109).unwrap().unwrap();
    let attempt = packet.lease.attempt;
    let expected = |status| TaskHold {
        task: 1,
        run,
        attempt,
        status,
    };
    let listing =
        |status| json!({"1":{"run":run,"attempt":attempt,"status":status,"kind":"builtin"}});
    assert_eq!(store.job_task_holds(owner, 110).unwrap(), listing("leased"));
    assert!(
        store
            .job_task_holds(
                Owner {
                    actor: Uuid::new_v4(),
                    ..owner
                },
                110
            )
            .is_err()
    );
    assert!(
        store
            .job_resolve_task_hold(
                owner,
                110,
                TaskHold {
                    attempt: Uuid::new_v4(),
                    ..expected(Status::Leased)
                },
                None
            )
            .is_err()
    );
    assert!(
        store
            .job_resolve_task_hold(
                owner,
                110,
                TaskHold {
                    task: 2,
                    ..expected(Status::Leased)
                },
                None
            )
            .is_err()
    );
    assert_eq!(store.job_task_holds(owner, 110).unwrap(), listing("leased"));
    store.job_begin(auth, 111, &packet.lease).unwrap();
    assert!(
        store
            .job_resolve_task_hold(owner, 112, expected(Status::Leased), None)
            .is_err()
    );
    assert_eq!(
        store.job_task_holds(owner, 112).unwrap(),
        listing("running")
    );
    let receipt = store
        .job_resolve_task_hold(owner, 113, expected(Status::Running), None)
        .unwrap();
    assert_eq!(receipt.status, Status::Uncertain);
    assert!(receipt.result.is_none());
    assert!(
        store
            .job_finish(
                auth,
                114,
                &packet.lease,
                Outcome::Succeeded {
                    output: "late".into(),
                    cents: 0
                }
            )
            .is_err()
    );
    assert!(
        store
            .job_resolve_task_hold(owner, 114, expected(Status::Uncertain), None)
            .is_err()
    );
    save(true, 115);
    let resolution = || {
        Some(Reconcile::Cancelled {
            evidence: "Stopped on the fixture host".into(),
        })
    };
    assert_eq!(store.job_task_holds(owner, 115).unwrap(), json!({}));
    assert!(
        store
            .job_resolve_task_hold(owner, 115, expected(Status::Uncertain), resolution())
            .is_err()
    );
    save(false, 116);
    let held = lock
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    assert_eq!(
        store.job_task_holds(owner, 116).unwrap(),
        listing("uncertain")
    );
    drop(held);
    assert_eq!(
        store
            .job_resolve_task_hold(owner, 117, expected(Status::Uncertain), resolution())
            .unwrap()
            .status,
        Status::Cancelled
    );
    assert!(
        store
            .job_resolve_task_hold(owner, 117, expected(Status::Uncertain), resolution())
            .is_err()
    );

    let next = submit(Some(1), 118);
    let packet = store.job_claim(auth, 118).unwrap().unwrap();
    assert_eq!(packet.lease.run, next);
    store.job_begin(auth, 119, &packet.lease).unwrap();
    let mut expired = TaskHold {
        task: 1,
        run: next,
        attempt: packet.lease.attempt,
        status: Status::Running,
    };
    let deadline = packet.lease.deadline;
    assert_eq!(
        store.job_resolve_task_hold(owner, deadline, expired, None),
        Err(STALE_HOLD)
    );
    let unchanged: String = lock
        .query_row(
            "SELECT status FROM worker_jobs WHERE id=?1",
            [next.to_string()],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        unchanged, "running",
        "A stale action rolls back its refresh"
    );
    assert_eq!(
        store.job_task_holds(owner, deadline).unwrap(),
        json!({"1":{"run":next,"attempt":packet.lease.attempt,"status":"uncertain","kind":"builtin"}})
    );
    expired.status = Status::Uncertain;
    let queued = store
        .job_resolve_task_hold(
            owner,
            deadline,
            expired,
            Some(Reconcile::NoEffect {
                evidence: "No checklist effect was observed on the fixture host".into(),
            }),
        )
        .unwrap();
    assert_eq!(queued.status, Status::Queued);
    let packet = store.job_claim(auth, deadline + 100).unwrap().unwrap();
    let result = store
        .job_resolve_task_hold(
            owner,
            deadline + 100,
            TaskHold {
                task: 1,
                run: next,
                attempt: packet.lease.attempt,
                status: Status::Leased,
            },
            None,
        )
        .unwrap();
    assert_eq!(result.status, Status::Cancelled);

    let team = dir.path().join("team");
    let team_store = Store::open(&team).unwrap();
    team_store.preview_workspace().unwrap();
    let plan = team_store
        .plan_team("team.example.ts.net", "Fixture team", "owner")
        .unwrap();
    team_store
        .preview_enroll_team(
            plan.workspace,
            &plan.host,
            &plan.name,
            &plan.username,
            "team-recovery",
            100,
        )
        .unwrap();
    let team_owner = Owner {
        actor: team_store
            .preview_recover(
                "owner",
                "team-recovery",
                "password",
                "updated-recovery",
                "team-session",
                101,
                10_000,
            )
            .unwrap()
            .id,
        session: "team-session",
    };
    assert_eq!(team_store.job_task_holds(team_owner, 120), Err(LOCAL_OWNER));
    assert_eq!(
        team_store.job_resolve_task_hold(team_owner, 120, expected(Status::Leased), None),
        Err(LOCAL_OWNER)
    );
}
