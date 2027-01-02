use super::*;
use std::{
    sync::{
        Barrier,
        atomic::{AtomicBool, Ordering},
    },
    thread,
};

const NOW: i64 = 1_767_225_600_000;
const HASH: &str = "fixture-provider-session-hash";

struct Fixture {
    directory: tempfile::TempDir,
    store: Store,
    workspace: Uuid,
    actor: Uuid,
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
            workspace,
            actor,
        }
    }

    fn access(&self) -> Access<'_> {
        Access {
            workspace: self.workspace,
            actor: self.actor,
            hash: HASH,
            now: NOW,
        }
    }
}

fn sample_launch() -> Launch {
    Launch {
        request: Uuid::new_v4(),
        thread: Uuid::new_v4(),
        attempt: Uuid::new_v4(),
        task: None,
        engine: "Veritas".to_owned(),
        mode: "start".to_owned(),
        signature: "1".repeat(64),
        billing: Billing::Actor,
        monthly_limit: 2,
        synthetic: true,
        model_revision: None,
    }
}

#[test]
fn connection_lost_between_preflight_and_write_cannot_commit() {
    let fixture = Fixture::new();
    let claim = fixture.access();
    let valid = AtomicBool::new(true);
    let checked = Barrier::new(2);
    let connection = || valid.load(Ordering::Acquire).then_some(());

    let mut first = sample_launch();
    first.engine = "My Gemini".to_owned();
    let request = first.request;
    let signature = first.signature.clone();
    let (receipt, _) = fixture
        .store
        .provider_start_guarded(&claim, first, connection)
        .unwrap();
    let key = receipt.lookup(request);

    // Hold the write lock while the executor passes its preflight. Releasing
    // the lock after invalidation makes the ordering independent of scheduling.
    let mut db = fixture
        .store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    let mut stale_launch = sample_launch();
    stale_launch.engine = "My Gemini".to_owned();
    let stale_key = Lookup {
        request_id: stale_launch.request,
        thread_id: stale_launch.thread,
        queue_id: None,
        attempt_id: None,
    };
    thread::scope(|scope| {
        let writer = scope.spawn(|| {
            assert!(connection().is_some());
            checked.wait();
            fixture
                .store
                .provider_complete(
                    &claim,
                    key,
                    Outcome::Completed,
                    Some("Stale reply"),
                    connection,
                )
                .unwrap();
            assert_eq!(
                fixture
                    .store
                    .provider_start_guarded(&claim, stale_launch, connection),
                Err(Error::Conflict(
                    "Provider settings changed. Review the message again."
                ))
            );
        });
        checked.wait();
        valid.store(false, Ordering::Release);
        tx.commit().unwrap();
        writer.join().unwrap();
    });
    let cancelled = fixture.store.provider_status(&claim, key, false).unwrap();
    assert_eq!(cancelled.status, "cancelled");
    assert_eq!(cancelled.reply, None);
    assert_eq!(
        fixture
            .store
            .provider_replay(&claim, key, &signature)
            .unwrap(),
        Some(cancelled)
    );
    assert_eq!(
        fixture
            .store
            .provider_replay(&claim, stale_key, &signature)
            .unwrap(),
        None
    );

    // A refused launch rolled back its reservation. An unrelated provider can
    // still start and complete while the private credential is invalid.
    let next = sample_launch();
    let request = next.request;
    let (receipt, created) = fixture.store.provider_start(&claim, next).unwrap();
    assert!(created);
    let key = receipt.lookup(request);
    fixture
        .store
        .provider_complete(
            &claim,
            key,
            Outcome::Completed,
            Some("Unrelated reply"),
            || Some(()),
        )
        .unwrap();
    assert_eq!(
        fixture
            .store
            .provider_status(&claim, key, false)
            .unwrap()
            .reply
            .as_deref(),
        Some("Unrelated reply")
    );
}

#[test]
fn exact_replay_survives_restart_without_reexecution_or_refunding_quota() {
    let fixture = Fixture::new();
    let claim = fixture.access();
    let launch = sample_launch();
    let request = launch.request;
    let signature = launch.signature.clone();
    let (receipt, created) = fixture.store.provider_start(&claim, launch).unwrap();
    assert!(created);
    assert_eq!(receipt.status, "running");
    let key = receipt.lookup(request);
    let reopened = Store::open(fixture.directory.path()).unwrap();
    reopened
        .provider_interrupt_pending(fixture.workspace, NOW + 20)
        .unwrap();
    let interrupted = reopened
        .provider_replay(&claim, key, &signature)
        .unwrap()
        .unwrap();
    assert_eq!(interrupted.status, "interrupted");
    assert_eq!(interrupted.revision, receipt.revision + 1);
    assert_eq!(interrupted.attempt_id, receipt.attempt_id);
    assert!(interrupted.synthetic);
    assert_eq!(
        reopened.provider_replay(&claim, key, &"0".repeat(64)),
        Err(Error::Conflict(SIGNATURE_CONFLICT))
    );
    reopened
        .provider_finish(
            &claim,
            key,
            Outcome::Completed,
            Some("Fixture reply for review."),
        )
        .unwrap();
    assert_eq!(
        reopened.provider_status(&claim, key, false).unwrap(),
        interrupted
    );
    let second = sample_launch();
    let second_key = second.request;
    let (second, created) = reopened.provider_start(&claim, second).unwrap();
    assert!(created);
    reopened
        .provider_finish(
            &claim,
            second.lookup(second_key),
            Outcome::Completed,
            Some("Fixture reply for review."),
        )
        .unwrap();
    assert_eq!(
        reopened
            .provider_status(&claim, second.lookup(second_key), false)
            .unwrap()
            .reply
            .as_deref(),
        Some("Fixture reply for review.")
    );
    assert_eq!(
        reopened.provider_start(&claim, sample_launch()),
        Err(Error::Quota(LIMIT))
    );
}

#[test]
fn cancellation_is_fenced_to_the_same_session_queue_and_attempt() {
    let fixture = Fixture::new();
    let claim = fixture.access();
    let launch = sample_launch();
    let request = launch.request;
    let (receipt, _) = fixture.store.provider_start(&claim, launch).unwrap();
    let key = receipt.lookup(request);
    assert_eq!(
        fixture.store.provider_status(
            &claim,
            Lookup {
                queue_id: None,
                ..key
            },
            true
        ),
        Err(Error::Conflict(CANCEL_IDS))
    );
    assert_eq!(
        fixture.store.provider_status(
            &claim,
            Lookup {
                attempt_id: Some(Uuid::new_v4()),
                ..key
            },
            true
        ),
        Err(Error::Task(TaskError::Missing(REQUEST_UNAVAILABLE)))
    );
    let db = fixture
        .store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    db.execute(
        "INSERT INTO sessions SELECT 'fictional-other-hash',?1,actor,credential,idle,expires,client
         FROM sessions WHERE digest=?2",
        params![Uuid::new_v4().to_string(), HASH],
    )
    .unwrap();
    let other = Access {
        hash: "fictional-other-hash",
        ..fixture.access()
    };
    assert_eq!(
        fixture.store.provider_status(&other, key, false),
        Err(Error::Task(TaskError::Missing(REQUEST_UNAVAILABLE)))
    );
    let cancelled = fixture.store.provider_status(&claim, key, true).unwrap();
    fixture
        .store
        .provider_finish(
            &claim,
            key,
            Outcome::Completed,
            Some("Fixture reply for review."),
        )
        .unwrap();
    assert_eq!(
        fixture.store.provider_status(&claim, key, false).unwrap(),
        cancelled
    );
    assert_eq!(cancelled.status, "cancelled");
    assert!(cancelled.reply.is_none());
}

#[test]
fn concurrent_linked_attempts_hold_the_task_once_and_recheck_its_identity() {
    let fixture = Fixture::new();
    let claim = fixture.access();
    let thread_a = Uuid::new_v4();
    let thread_b = Uuid::new_v4();
    let storage = fixture.store.preview_state(fixture.actor).unwrap();
    let data = json!({
        "projects":["Project"],"types":["Work"],"templates":[],"messages":[],
        "tasks":[{"id":7,"p":0,"s":0,"type":0,"title":"Synthetic task","desc":"","date":"",
            "priority":2,"bin":"","owner":-1,"reviewer":-1,"events":[],"checks":[],"minutes":0,"output":""}],
        "chats":[
            {"id":thread_a,"title":"Review A","project":0,"task":7,"messages":[]},
            {"id":thread_b,"title":"Review B","project":0,"task":7,"messages":[]}
        ],
        "dark":false,"notify":true,"views":[],"alerts":[]
    });
    fixture
        .store
        .preview_save(
            fixture.actor,
            HASH,
            NOW,
            Save {
                revision: storage.revision,
                version: storage.version,
                mutation: Uuid::new_v4(),
                name: "Operator".to_owned(),
                data,
            },
        )
        .unwrap();
    let start = Barrier::new(2);
    let results = thread::scope(|scope| {
        [thread_a, thread_b]
            .into_iter()
            .map(|thread| {
                let start = &start;
                let store = &fixture.store;
                let claim = &claim;
                scope.spawn(move || {
                    let request = sample_launch().request;
                    let launch = || Launch {
                        request,
                        thread,
                        task: Some(7),
                        ..sample_launch()
                    };
                    start.wait();
                    // A slow disk can outlast the wait for the write lock. Callers try again.
                    let mut result = store.provider_start(claim, launch());
                    for _ in 0..20 {
                        if !matches!(
                            result,
                            Err(Error::Task(TaskError::Storage(crate::Error::Busy)))
                        ) {
                            break;
                        }
                        result = store.provider_start(claim, launch());
                    }
                    (request, result)
                })
            })
            .collect::<Vec<_>>()
            .into_iter()
            .map(|job| job.join().unwrap())
            .collect::<Vec<_>>()
    });
    let mut winner = None;
    for (request, result) in results {
        match result {
            Ok((receipt, true)) => winner = Some(receipt.lookup(request)),
            Err(Error::Conflict(reason)) => assert_eq!(reason, TASK_BUSY),
            other => panic!("unexpected result {other:?}"),
        }
    }
    let key = winner.unwrap();
    let db = fixture
        .store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    db.execute(
        "UPDATE accounts SET prefs=json_remove(prefs,'$.chats') WHERE id=?1",
        [fixture.actor.to_string()],
    )
    .unwrap();
    fixture
        .store
        .provider_finish(
            &claim,
            key,
            Outcome::Completed,
            Some("Fixture reply for review."),
        )
        .unwrap();
    let stopped = fixture.store.provider_status(&claim, key, false).unwrap();
    assert_eq!(stopped.status, "cancelled");
    assert!(stopped.reply.is_none());
}

#[test]
fn rex_launch_outcome_survives_temporary_task_inaccessibility() {
    let fixture = Fixture::new();
    let store = &fixture.store;
    let claim = fixture.access();
    let state = store.preview_state(fixture.actor).unwrap();
    let launch = Launch {
        task: Some(7),
        ..sample_launch()
    };
    let attempt = launch.attempt;
    store
        .preview_save(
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
                    "chats":[{"id":launch.thread,"title":"Review","project":0,"task":7,"messages":[]}],
                    "dark":false,"notify":true,"views":[],"alerts":[]
                }),
            },
        )
        .unwrap();
    store.provider_start(&claim, launch).unwrap();
    let reference = format!("{:x}", Sha256::digest(attempt.to_string().as_bytes()));
    let terminal = Uuid::new_v4();
    let browser = |operation| {
        store.provider_rex_browser(
            &claim,
            7,
            &reference,
            terminal,
            "fixture checkout",
            operation,
        )
    };
    let db = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    // Move the bound chat out of view while the launcher is outside SQLite.
    let set_chat_archived = |archived: bool| {
        db.execute(
            "UPDATE accounts SET prefs=json_set(prefs,'$.chats[0].archived',json(?1)) WHERE id=?2",
            params![archived.to_string(), fixture.actor.to_string()],
        )
        .unwrap();
    };

    let first = browser(RexOperation::Reserve).unwrap().reservation.unwrap();
    assert!(browser(RexOperation::Reserve).is_err());
    set_chat_archived(true);
    assert!(browser(RexOperation::Read).is_err());
    store
        .provider_rex_launch_outcome(&first, RexLaunchOutcome::NotStarted)
        .unwrap();

    set_chat_archived(false);
    let retry = browser(RexOperation::Reserve).unwrap().reservation.unwrap();
    let (window, block) = (Uuid::new_v4(), Uuid::new_v4());
    assert!(
        store
            .provider_rex_launch_outcome(&first, RexLaunchOutcome::NotStarted)
            .is_err()
    );
    assert!(
        store
            .provider_rex_launch_outcome(&first, RexLaunchOutcome::Opened(window, block))
            .is_err()
    );
    set_chat_archived(true);
    store
        .provider_rex_launch_outcome(&retry, RexLaunchOutcome::Opened(window, block))
        .unwrap();
    assert!(browser(RexOperation::Confirm(window, block)).is_err());
    assert!(store.provider_rex_peer(attempt, NOW).is_err());

    set_chat_archived(false);
    let recovered = browser(RexOperation::Reserve).unwrap();
    assert!(recovered.reservation.is_none());
    assert!(recovered.pane.is_none());
    assert_eq!(recovered.opened, Some((window, block)));
    assert!(
        store
            .provider_rex_peer(attempt, NOW)
            .unwrap()
            .pane
            .is_none()
    );
    assert!(browser(RexOperation::Confirm(window, Uuid::new_v4())).is_err());
    let confirmed = browser(RexOperation::Confirm(window, block)).unwrap();
    assert_eq!(confirmed.pane, Some((window, block)));
    assert!(confirmed.opened.is_none());
}

#[test]
fn managed_budget_is_shared_by_members_and_demotion_fences_completion() {
    let fixture = Fixture::new();
    let owner = fixture.access();
    let member = Uuid::new_v4();
    let db = fixture
        .store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    db.execute(
        "INSERT INTO team(singleton,host,name,username,owner) VALUES (1,'fixture.test.ts.net','Team','operator',?1)",
        [owner.actor.to_string()],
    ).unwrap();
    db.execute(
        "INSERT INTO accounts(slot,id,username,name,role,prefs) VALUES (1,?1,'member','Fixture Member','member',?2)",
        params![member.to_string(), DEFAULT_PREFS],
    ).unwrap();
    db.execute(
        "INSERT INTO sessions SELECT 'fictional-member-hash',?1,?2,1,idle,expires,client
         FROM sessions WHERE digest=?3",
        params![Uuid::new_v4().to_string(), member.to_string(), HASH],
    )
    .unwrap();
    let member = Access {
        actor: member,
        hash: "fictional-member-hash",
        ..fixture.access()
    };
    let managed = || Launch {
        engine: "Workspace model".to_owned(),
        billing: Billing::Workspace,
        model_revision: Some(0),
        monthly_limit: 1,
        ..sample_launch()
    };
    let request = managed();
    let request_id = request.request;
    let (receipt, _) = fixture.store.provider_start(&member, request).unwrap();
    let managed_key = receipt.lookup(request_id);
    assert_eq!(
        fixture.store.provider_start(&owner, managed()),
        Err(Error::Quota(LIMIT))
    );
    assert!(
        fixture
            .store
            .provider_start(&owner, sample_launch())
            .unwrap()
            .1
    );
    db.execute(
        "UPDATE accounts SET role='viewer' WHERE id=?1",
        [member.actor.to_string()],
    )
    .unwrap();
    assert_eq!(
        fixture.store.provider_finish(
            &member,
            managed_key,
            Outcome::Completed,
            Some("Fixture reply for review.")
        ),
        Err(Error::Task(TaskError::Denied(AGENT_ACCESS)))
    );
    assert_eq!(
        fixture.store.provider_status(&member, managed_key, false),
        Err(Error::Task(TaskError::Denied(AGENT_ACCESS)))
    );
    assert_eq!(
        fixture.store.provider_start(&owner, managed()),
        Err(Error::Quota(LIMIT))
    );
    assert_eq!(
        lookup(&db, fixture.workspace, request_id)
            .unwrap()
            .unwrap()
            .status,
        "interrupted"
    );
    fixture
        .store
        .provider_interrupt_pending(fixture.workspace, NOW + 50)
        .unwrap();
    let interrupted = lookup(&db, fixture.workspace, request_id)
        .unwrap()
        .unwrap()
        .receipt()
        .unwrap();
    assert_eq!(interrupted.status, "interrupted");
    assert!(interrupted.reply.is_none());
}

#[path = "pi_journal_test.rs"]
mod pi_journal_test;
