use std::{
    fs,
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Child, Command, Stdio},
    sync::{Barrier, mpsc},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde_json::json;
use uuid::Uuid;
use veritas_storage::{
    Store,
    task::{
        Save, TaskError,
        jobs::{
            Action, HandoffState, Input, Limits, MAX_PENDING, Outcome, Owner, Reconcile, Status,
            Work, WorkerAuth, WorkerKind,
        },
    },
};

const SESSION: &str = "synthetic-session";
const TEXT: &str = "- [ ] Open check\r\n- [x] Closed check\n* [ ] Another check";
const OUTPUT: &str = "- [ ] Open check\n* [ ] Another check";
const REMOTE_DIGEST: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

struct Fixture {
    dir: tempfile::TempDir,
    store: Store,
    actor: Uuid,
    workspace: Uuid,
    now: i64,
}

impl Fixture {
    fn new(timestamp: i64) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();
        let workspace = store.preview_workspace().unwrap();
        let actor = store
            .preview_setup_with_recovery(
                "fixture",
                "Fixture",
                "opaque-hash",
                "opaque-recovery",
                SESSION,
                timestamp,
                timestamp + 3_600_000,
            )
            .unwrap()
            .id;
        store.preview_save(actor, SESSION, timestamp, Save {
            revision: 1,
            version: 0,
            mutation: Uuid::new_v4(),
            name: "Fixture".into(),
            data: json!({
                "projects":["Fixture project"],"types":["Writing"],"messages":[],"templates":[],
                "tasks":[{"id":1,"title":"Write checklist","desc":"","output":"","date":"","p":0,"type":0,
                    "s":0,"priority":2,"bin":"","owner":-1,"reviewer":-1,"checks":[],"events":[],"minutes":0}],
                "dark":false,"notify":true,"views":[],"alerts":[]
            }),
        }).unwrap();
        store
            .job_set_paused(
                Owner {
                    actor,
                    session: SESSION,
                },
                timestamp,
                false,
            )
            .unwrap();
        Self {
            dir,
            store,
            actor,
            workspace,
            now: timestamp,
        }
    }

    fn owner(&self) -> Owner<'static> {
        Owner {
            actor: self.actor,
            session: SESSION,
        }
    }

    fn local(&self, kind: WorkerKind) -> (Uuid, WorkerAuth<'static>) {
        let worker = self
            .store
            .job_enroll(self.owner(), self.now, kind, None)
            .unwrap();
        (
            worker,
            WorkerAuth::Local {
                workspace: self.workspace,
                worker,
                kind,
            },
        )
    }

    fn work(&self, worker: Uuid) -> Work {
        Work {
            project: 0,
            task: Some(1),
            edition: 1,
            worker,
            input: Input {
                action: Action::ChecklistOpen,
                text: TEXT.to_owned(),
            },
            limits: Limits {
                max_bytes: 16_000,
                max_millis: 5000,
                max_cents: 0,
            },
            coding: None,
        }
    }

    fn submit(&self, worker: Uuid) -> Uuid {
        let request = self.work(worker);
        let consent = self
            .store
            .job_preview(self.owner(), self.now, request.clone())
            .unwrap()
            .consent;
        self.store
            .job_submit(self.owner(), self.now, consent, Uuid::new_v4(), request)
            .unwrap()
            .id
    }
}

#[test]
fn committed_board_changes_retire_worker_authority_before_the_destination_returns() {
    for change in ["task archive", "project move", "project archive"] {
        let f = Fixture::new(1000);
        let update = |now, mutate: &dyn Fn(&mut serde_json::Value)| {
            let snapshot = f.store.preview_state(f.actor).unwrap();
            let mut data = snapshot.shared.unwrap();
            mutate(&mut data);
            let input = Save {
                revision: snapshot.revision,
                version: snapshot.version,
                mutation: Uuid::new_v4(),
                name: "Fixture".into(),
                data,
            };
            f.store
                .preview_save(f.actor, SESSION, now, input.clone())
                .unwrap();
            input
        };
        update(1001, &|board| {
            board["projects"] = json!(["Fixture project", "Other project"]);
        });
        let (worker, auth) = f.local(WorkerKind::Builtin);
        let (recipient, _) = f.local(WorkerKind::Python);
        let run = f.submit(worker);
        let queued = f.submit(worker);
        let handoff = f
            .store
            .job_request_handoff(f.owner(), 1002, queued, recipient)
            .unwrap();
        let packet = f.store.job_claim(auth, 1003).unwrap().unwrap();
        assert_eq!(packet.lease.run, run);
        let running = change != "project move";
        if running {
            f.store.job_begin(auth, 1004, &packet.lease).unwrap();
        }
        let original_status = if running {
            Status::Running
        } else {
            Status::Leased
        };
        update(1005, &|board| {
            board["tasks"][0]["title"] = json!("Retitled checklist")
        });
        assert_eq!(
            f.store.job_status(f.owner(), 1005, run).unwrap().status,
            original_status
        );
        let invalidation = update(1006, &|board| match change {
            "task archive" => board["tasks"][0]["bin"] = json!("archive"),
            "project move" => board["tasks"][0]["p"] = json!(1),
            "project archive" => board["archived"] = json!([0]),
            _ => unreachable!(),
        });
        // Restore the original destination without touching any worker route.
        // Polling while unavailable would mask a missing save-time transition.
        update(1007, &|board| match change {
            "task archive" => board["tasks"][0]["bin"] = json!(""),
            "project move" => board["tasks"][0]["p"] = json!(0),
            "project archive" => board["archived"] = json!([]),
            _ => unreachable!(),
        });
        f.store
            .preview_save(f.actor, SESSION, 1008, invalidation)
            .unwrap();
        assert!(
            f.store.job_begin(auth, 1009, &packet.lease).is_err(),
            "{change}"
        );
        assert!(
            f.store
                .job_finish(
                    auth,
                    1009,
                    &packet.lease,
                    Outcome::Succeeded {
                        output: OUTPUT.into(),
                        cents: 0
                    }
                )
                .is_err(),
            "{change}"
        );
        assert!(f.store.job_claim(auth, 1009).unwrap().is_none(), "{change}");
        let receipt = f.store.job_status(f.owner(), 1009, run).unwrap();
        assert_eq!(
            receipt.status,
            if running {
                Status::Uncertain
            } else {
                Status::Cancelled
            },
            "{change}"
        );
        assert_eq!(receipt.attempt, Some(packet.lease.attempt));
        assert!(receipt.result.is_none());
        assert_eq!(
            f.store.job_status(f.owner(), 1009, queued).unwrap().status,
            Status::Cancelled
        );
        let attempts = f.store.job_attempts(f.owner(), 1009, run).unwrap();
        assert_eq!(attempts.len(), 1);
        assert_eq!(attempts[0].finished, Some(1006));
        let handoffs = f.store.job_handoffs(f.owner(), 1009, queued).unwrap();
        assert_eq!(handoffs[0].id, handoff.id);
        assert_eq!(handoffs[0].state, HandoffState::Superseded);
    }
}

fn current_time() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_millis()
        .try_into()
        .unwrap()
}

#[tokio::test]
async fn builtin_and_fixed_python_emit_the_same_receipt() {
    let fixture = Fixture::new(current_time());
    for kind in [WorkerKind::Builtin, WorkerKind::Python] {
        if kind == WorkerKind::Python && !Path::new("/usr/bin/python3").is_file() {
            continue;
        }
        let (worker, auth) = fixture.local(kind);
        let run = fixture.submit(worker);
        let receipt = veritas_worker::run_next(&fixture.store, auth)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(receipt.status, Status::Succeeded);
        assert_eq!(receipt.id, run);
        assert_eq!(receipt.result.as_deref(), Some(OUTPUT));
        assert!(receipt.attempt.is_some());
        assert!(
            veritas_worker::run_next(&fixture.store, auth)
                .await
                .unwrap()
                .is_none()
        );
    }
}

#[test]
fn remote_enrollment_consent_scope_and_duplicate_messages() {
    let fixture = Fixture::new(1000);
    let store = &fixture.store;
    let owner = fixture.owner();
    let worker = store
        .job_enroll(owner, 1000, WorkerKind::Remote, Some(REMOTE_DIGEST))
        .unwrap();
    let auth = WorkerAuth::Remote {
        workspace: fixture.workspace,
        worker,
        digest: REMOTE_DIGEST,
    };
    assert!(
        store
            .job_claim(
                WorkerAuth::Remote {
                    workspace: Uuid::new_v4(),
                    worker,
                    digest: REMOTE_DIGEST
                },
                1000
            )
            .is_err()
    );
    assert!(
        store
            .job_claim(
                WorkerAuth::Remote {
                    workspace: fixture.workspace,
                    worker,
                    digest: "forged"
                },
                1000
            )
            .is_err()
    );
    assert!(
        store
            .job_claim(
                WorkerAuth::Local {
                    workspace: fixture.workspace,
                    worker,
                    kind: WorkerKind::Builtin
                },
                1000
            )
            .is_err()
    );

    let request = fixture.work(worker);
    let mut changed = request.clone();
    changed.limits.max_cents = 1;
    assert!(store.job_preview(owner, 1000, changed).is_err());
    let consent = store
        .job_preview(owner, 1000, request.clone())
        .unwrap()
        .consent;
    let mut changed = request.clone();
    changed.input.text.push('!');
    let key = Uuid::new_v4();
    assert!(
        store
            .job_submit(owner, 1000, consent, key, changed.clone())
            .is_err()
    );
    let barrier = Barrier::new(2);
    let receipts = thread::scope(|scope| {
        let submit = || {
            barrier.wait();
            store
                .job_submit(owner, 1000, consent, key, request.clone())
                .unwrap()
        };
        let first = scope.spawn(submit);
        let second = submit();
        [first.join().unwrap(), second]
    });
    assert_eq!(receipts[0], receipts[1]);
    assert_eq!(
        store.job_submit(owner, 1000, consent, key, changed),
        Err(TaskError::MutationUsed)
    );
    let packet = store.job_claim(auth, 1001).unwrap().unwrap();
    assert_eq!(packet.request, request);
    assert_eq!(packet.lease.run, receipts[0].id);
    assert!(store.job_claim(auth, 1001).unwrap().is_none());
    let mut forged = packet.lease.clone();
    forged.version = 2;
    assert!(store.job_begin(auth, 1002, &forged).is_err());
    store.job_begin(auth, 1002, &packet.lease).unwrap();
    assert!(store.job_begin(auth, 1002, &packet.lease).is_err());

    let result = Outcome::Succeeded {
        output: OUTPUT.into(),
        cents: 0,
    };
    let first = store
        .job_finish(auth, 1003, &packet.lease, result.clone())
        .unwrap();
    assert_eq!(first.status, Status::Succeeded);
    assert_eq!(
        first,
        store
            .job_finish(auth, 1004, &packet.lease, result.clone())
            .unwrap()
    );
    assert!(
        store
            .job_finish(auth, 1004, &packet.lease, Outcome::Uncertain)
            .is_err()
    );
    let second = fixture.submit(worker);
    let packet = store.job_claim(auth, 1004).unwrap().unwrap();
    store.job_begin(auth, 1005, &packet.lease).unwrap();
    store.job_revoke(owner, 1006, worker).unwrap();
    assert!(!store.job_active(auth, 1007, &packet.lease).unwrap());
    assert!(store.job_finish(auth, 1007, &packet.lease, result).is_err());
    assert_eq!(
        store.job_status(owner, 1007, second).unwrap().status,
        Status::Uncertain
    );
    assert_eq!(
        store.job_history(owner, 1007, None, 1).unwrap()[0].id,
        second
    );
    assert_eq!(
        store.job_history(owner, 1007, Some(2), 1).unwrap()[0].id,
        first.id
    );
}

#[test]
fn bounded_queue_parallelism_backoff_and_invalid_output() {
    let fixture = Fixture::new(1000);
    let store = &fixture.store;
    let owner = fixture.owner();
    let (first, worker) = fixture.local(WorkerKind::Builtin);
    let (second, other) = fixture.local(WorkerKind::Python);
    let remote = store
        .job_enroll(owner, 1000, WorkerKind::Remote, Some(REMOTE_DIGEST))
        .unwrap();
    let remote_auth = WorkerAuth::Remote {
        workspace: fixture.workspace,
        worker: remote,
        digest: REMOTE_DIGEST,
    };
    let run = fixture.submit(first);
    let one = store.job_claim(worker, 1000).unwrap().unwrap();
    let queued = fixture.submit(second);
    assert!(
        store.job_claim(other, 1000).unwrap().is_none(),
        "same task cannot acquire another lease"
    );
    let mut other_work = fixture.work(second);
    other_work.task = None;
    let approval = store
        .job_preview(owner, 1000, other_work.clone())
        .unwrap()
        .consent;
    let independent = store
        .job_submit(owner, 1000, approval, Uuid::new_v4(), other_work)
        .unwrap()
        .id;
    let two = store.job_claim(other, 1000).unwrap().unwrap();
    assert_eq!(two.lease.run, independent);
    let mut third = fixture.work(remote);
    third.task = None;
    let approval = store
        .job_preview(owner, 1000, third.clone())
        .unwrap()
        .consent;
    store
        .job_submit(owner, 1000, approval, Uuid::new_v4(), third)
        .unwrap();
    assert!(
        store.job_claim(remote_auth, 1000).unwrap().is_none(),
        "installation parallelism is bounded"
    );
    assert_eq!(
        store
            .job_unavailable(worker, 1001, &one.lease)
            .unwrap()
            .status,
        Status::Queued
    );
    assert!(store.job_claim(worker, 1100).unwrap().is_none());
    let retry = store.job_claim(worker, 1101).unwrap().unwrap();
    assert_eq!(retry.lease.run, run);
    assert_ne!(retry.lease.attempt, one.lease.attempt);
    assert_eq!(retry.lease.generation, 2);
    assert!(store.job_begin(worker, 1102, &one.lease).is_err());
    assert_eq!(
        store
            .job_unavailable(worker, 1102, &retry.lease)
            .unwrap()
            .status,
        Status::Queued
    );
    assert!(store.job_claim(worker, 1301).unwrap().is_none());
    let final_try = store.job_claim(worker, 1302).unwrap().unwrap();
    assert_eq!(
        store
            .job_unavailable(worker, 1303, &final_try.lease)
            .unwrap()
            .status,
        Status::Failed
    );

    store.job_begin(other, 1304, &two.lease).unwrap();
    let oversized = Outcome::Succeeded {
        output: "é".repeat(8001),
        cents: 0,
    };
    let receipt = store
        .job_finish(other, 1305, &two.lease, oversized)
        .unwrap();
    assert_eq!(receipt.status, Status::Uncertain);
    assert_eq!(receipt.result, None);
    assert_eq!(
        store.job_status(owner, 1305, queued).unwrap().status,
        Status::Queued
    );
    for _ in 3..MAX_PENDING {
        fixture.submit(first);
    }
    let request = fixture.work(first);
    let consent = store
        .job_preview(owner, 1306, request.clone())
        .unwrap()
        .consent;
    assert!(
        store
            .job_submit(owner, 1306, consent, Uuid::new_v4(), request)
            .is_err()
    );
}

struct Process(Child);

impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn interrupted_host_before_launch_during_work_and_after_known_effect() {
    for phase in ["before", "during", "after"] {
        let fixture = Fixture::new(1000);
        let (worker, auth) = fixture.local(WorkerKind::Builtin);
        let run = fixture.submit(worker);
        let mut process = Process(
            Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "worker_crash_fixture",
                    "--ignored",
                    "--nocapture",
                ])
                .env_clear()
                .env("RS10_FIXTURE", fixture.dir.path())
                .env("RS10_PHASE", phase)
                .env("RS10_WORKER", worker.to_string())
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .unwrap(),
        );
        let reader = BufReader::new(process.0.stdout.take().unwrap());
        let (send, receive) = mpsc::channel();
        let watcher = thread::spawn(move || {
            for line in reader.lines().map_while(Result::ok) {
                if line == "fixture ready" {
                    let _ = send.send(());
                    break;
                }
            }
        });
        receive.recv_timeout(Duration::from_secs(8)).unwrap();
        process.0.kill().unwrap();
        assert!(!process.0.wait().unwrap().success());
        watcher.join().unwrap();
        let reopened = Store::open(fixture.dir.path()).unwrap();
        let receipt = reopened.job_status(fixture.owner(), 6001, run).unwrap();
        if phase == "before" {
            assert_eq!(receipt.status, Status::Queued);
            assert!(reopened.job_claim(auth, 6100).unwrap().is_none());
            let retry = reopened.job_claim(auth, 6101).unwrap().unwrap();
            assert_eq!(retry.lease.generation, 2);
        } else {
            assert_eq!(receipt.status, Status::Uncertain);
            assert!(reopened.job_claim(auth, 6001).unwrap().is_none());
            let action = if phase == "after" {
                assert_eq!(
                    fs::read_to_string(fixture.dir.path().join("effect.txt")).unwrap(),
                    "fixture effect"
                );
                Reconcile::Confirmed {
                    evidence: "Read back the saved fixture effect".into(),
                }
            } else {
                assert!(!fixture.dir.path().join("effect.txt").exists());
                Reconcile::NoEffect {
                    evidence: "Checked the isolated fixture for a saved effect".into(),
                }
            };
            let resolved = reopened
                .job_reconcile(fixture.owner(), 6002, run, action)
                .unwrap();
            if phase == "during" {
                assert_eq!(resolved.status, Status::Queued);
                assert_eq!(
                    reopened
                        .job_claim(auth, 6102)
                        .unwrap()
                        .unwrap()
                        .lease
                        .generation,
                    2
                );
            } else {
                assert_eq!(resolved.status, Status::Succeeded);
                assert!(reopened.job_claim(auth, 6102).unwrap().is_none());
            }
        }
    }
}

#[test]
#[ignore = "child process for the killed-host fixture"]
fn worker_crash_fixture() {
    let dir = std::env::var_os("RS10_FIXTURE").unwrap();
    let action = std::env::var("RS10_PHASE").unwrap();
    let worker = Uuid::parse_str(&std::env::var("RS10_WORKER").unwrap()).unwrap();
    let store = Store::open(Path::new(&dir)).unwrap();
    let workspace = store.preview_workspace().unwrap();
    let auth = WorkerAuth::Local {
        workspace,
        worker,
        kind: WorkerKind::Builtin,
    };
    let packet = store.job_claim(auth, 1000).unwrap().unwrap();
    if action != "before" {
        store.job_begin(auth, 1001, &packet.lease).unwrap();
    }
    if action == "after" {
        let mut file = fs::File::create(Path::new(&dir).join("effect.txt")).unwrap();
        file.write_all(b"fixture effect").unwrap();
        file.sync_all().unwrap();
    }
    println!("fixture ready");
    std::io::stdout().flush().unwrap();
    loop {
        thread::park();
    }
}

#[test]
fn restore_pauses_dispatch_and_rejects_prior_remote_authority() {
    let fixture = Fixture::new(1000);
    let store = &fixture.store;
    let owner = fixture.owner();
    let (builtin, local) = fixture.local(WorkerKind::Builtin);
    let worker = store
        .job_enroll(owner, 1000, WorkerKind::Remote, Some(REMOTE_DIGEST))
        .unwrap();
    let remote = WorkerAuth::Remote {
        workspace: fixture.workspace,
        worker,
        digest: REMOTE_DIGEST,
    };
    let run = fixture.submit(worker);
    let receipt = store.job_claim(remote, 1000).unwrap().unwrap();
    store.job_begin(remote, 1001, &receipt.lease).unwrap();
    fixture.submit(builtin);
    store.job_pause_after_restore(1002).unwrap();
    assert_eq!(
        store.job_status(owner, 1003, run).unwrap().status,
        Status::Uncertain
    );
    assert!(store.job_claim(remote, 1003).is_err());
    assert!(store.job_claim(local, 1003).unwrap().is_none());
    assert!(
        store
            .job_finish(
                remote,
                1003,
                &receipt.lease,
                Outcome::Succeeded {
                    output: "late".into(),
                    cents: 0
                }
            )
            .is_err()
    );
    store
        .job_reconcile(
            owner,
            1004,
            run,
            Reconcile::Cancelled {
                evidence: "Discarded old fixture result".into(),
            },
        )
        .unwrap();
    store.job_set_paused(owner, 1005, false).unwrap();
    assert!(store.job_claim(local, 1005).unwrap().is_some());
    assert!(store.job_claim(remote, 1005).is_err());
}

#[test]
fn handoff_preserves_holder_until_one_recipient_accepts() {
    use veritas_storage::task::jobs::HandoffState;
    let fixture = Fixture::new(1000);
    let store = &fixture.store;
    let owner = fixture.owner();
    let (source, old) = fixture.local(WorkerKind::Builtin);
    let (first, local) = fixture.local(WorkerKind::Python);
    let second = store
        .job_enroll(owner, 1000, WorkerKind::Remote, Some(REMOTE_DIGEST))
        .unwrap();
    let remote = WorkerAuth::Remote {
        workspace: fixture.workspace,
        worker: second,
        digest: REMOTE_DIGEST,
    };
    let run = fixture.submit(source);
    let packet = store.job_claim(old, 1000).unwrap().unwrap();
    let cancelled = store.job_request_handoff(owner, 1001, run, first).unwrap();
    assert_eq!(
        store
            .job_cancel_handoff(owner, 1002, cancelled.id)
            .unwrap()
            .state,
        HandoffState::Cancelled
    );
    let denied = store.job_request_handoff(owner, 1003, run, first).unwrap();
    assert_eq!(
        store
            .job_answer_handoff(local, 1004, denied.id, false)
            .unwrap()
            .state,
        HandoffState::Denied
    );
    let left = store.job_request_handoff(owner, 1005, run, first).unwrap();
    let right = store.job_request_handoff(owner, 1005, run, second).unwrap();
    assert_eq!(left.requested_by, owner.actor);
    assert_eq!(
        store.job_pending_handoffs(local, 1006).unwrap(),
        std::slice::from_ref(&left)
    );
    assert_eq!(
        store.job_pending_handoffs(remote, 1006).unwrap(),
        std::slice::from_ref(&right)
    );
    assert!(store.job_pending_handoffs(old, 1006).unwrap().is_empty());
    let in_flight = store.job_status(owner, 1006, run).unwrap();
    assert_eq!(in_flight.status, Status::Leased);
    assert_eq!(in_flight.attempt, Some(packet.lease.attempt));
    assert!(store.job_answer_handoff(old, 1006, right.id, true).is_err());

    let barrier = Barrier::new(2);
    let (left_result, right_result) = thread::scope(|scope| {
        let answer = |worker, id| {
            barrier.wait();
            store.job_answer_handoff(worker, 1007, id, true)
        };
        let first_id = left.id;
        let accepted_left = scope.spawn(move || answer(local, first_id));
        let accepted_right = answer(remote, right.id);
        (accepted_left.join().unwrap(), accepted_right)
    });
    let (winner, loser) = match (left_result, right_result) {
        (Ok(accept), Err(_)) => {
            assert_eq!(accept.state, HandoffState::Accepted);
            (local, remote)
        }
        (Err(_), Ok(accept)) => {
            assert_eq!(accept.state, HandoffState::Accepted);
            (remote, local)
        }
        outcomes => panic!("one accepted handoff required, got {outcomes:?}"),
    };
    assert!(store.job_begin(old, 1008, &packet.lease).is_err());
    assert!(
        store
            .job_finish(old, 1008, &packet.lease, Outcome::Uncertain)
            .is_err()
    );
    assert!(store.job_claim(loser, 1009).unwrap().is_none());
    let assigned = store.job_claim(winner, 1009).unwrap().unwrap();
    assert_eq!(assigned.lease.run, run);
    assert_eq!(assigned.lease.generation, 2);
    assert_ne!(assigned.lease.attempt, packet.lease.attempt);
    let attempts = store.job_attempts(owner, 1009, run).unwrap();
    assert_eq!(attempts[1].id, packet.lease.attempt);
    assert_eq!(attempts[1].status, "released");
    let handoffs = store.job_handoffs(owner, 1009, run).unwrap();
    assert_eq!(
        handoffs
            .iter()
            .filter(|row| row.state == HandoffState::Accepted)
            .count(),
        1
    );
    assert_eq!(
        handoffs
            .iter()
            .filter(|row| row.state == HandoffState::Superseded)
            .count(),
        1
    );
    store.job_begin(winner, 1010, &assigned.lease).unwrap();
    assert!(
        store.job_request_handoff(owner, 1011, run, source).is_err(),
        "started work cannot abandon its lease"
    );
}

#[test]
fn a_handoff_expires_without_releasing_the_original_worker() {
    use veritas_storage::task::jobs::HandoffState;
    let fixture = Fixture::new(1000);
    let store = &fixture.store;
    let owner = fixture.owner();
    let (source, old) = fixture.local(WorkerKind::Builtin);
    let (target, next) = fixture.local(WorkerKind::Python);
    let run = fixture.submit(source);
    let lease = store.job_claim(old, 1000).unwrap().unwrap().lease;
    let request = store.job_request_handoff(owner, 1028, run, target).unwrap();
    assert_eq!(request.expires, lease.deadline);
    assert!(
        store
            .job_answer_handoff(next, request.expires, request.id, true)
            .is_err()
    );
    assert_eq!(
        store.job_handoffs(owner, request.expires, run).unwrap()[0].state,
        HandoffState::Expired
    );
    assert!(
        store
            .job_claim(next, request.expires + 100)
            .unwrap()
            .is_none()
    );
    let reclaimed = store
        .job_claim(old, request.expires + 100)
        .unwrap()
        .unwrap();
    assert_eq!(reclaimed.lease.run, run);
    assert_ne!(reclaimed.lease.attempt, lease.attempt);
}
