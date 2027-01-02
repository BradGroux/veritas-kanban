use super::*;
use crate::task::Save;

const OWNER: &str = "owner-session";
const MEMBER: &str = "member-session";
const LATER: i64 = 50_000_000;

struct Team {
    dir: tempfile::TempDir,
    store: Store,
    workspace: Uuid,
    owner: Uuid,
    member: Uuid,
}

fn key(name: &str) -> String {
    format!("{:x}", Sha256::digest(name))
}

fn offer() -> CodingOffer {
    CodingOffer {
        repository: "Price list".into(),
        revision: "a".repeat(40),
        agent: "Codex SDK".into(),
        command: "node --test".into(),
        max_millis: MAX_CODING_MILLIS,
        max_patch_bytes: 200_000,
        action: "b".repeat(64),
    }
}

fn plan() -> CodingPlan {
    CodingPlan {
        offer: offer(),
        title: "Fix the total".into(),
        description: "Multiply price by quantity.".into(),
        files: vec!["price.cjs".into()],
    }
}

fn patch(exit: i32) -> CodingReport {
    CodingReport {
        outcome: CodingOutcome::Patch,
        diff: "diff --git a/price.cjs b/price.cjs\n-old\n+new\n".into(),
        log: "1 test ran".into(),
        exit: Some(exit),
    }
}

fn ended(outcome: CodingOutcome) -> CodingReport {
    CodingReport {
        outcome,
        diff: String::new(),
        log: String::new(),
        exit: None,
    }
}

impl Team {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();
        let workspace = store.preview_workspace().unwrap();
        let owner = store
            .preview_setup("owner", "Owner", "password", OWNER, LATER)
            .unwrap()
            .id;
        let member = Uuid::new_v4();
        let team = Self {
            dir,
            store,
            workspace,
            owner,
            member,
        };
        team.sql(&format!(
            "INSERT INTO accounts(slot,id,username,name,role,prefs) VALUES(1,'{member}','sam','Sam','member','{{}}');
             INSERT INTO sessions(digest,id,actor,credential,idle,expires)
             VALUES('{MEMBER}','{}','{member}',1,{LATER},{LATER});",
            Uuid::new_v4()
        ));
        team.edit(json!({}), 10);
        team.store.job_set_paused(team.owner(), 11, false).unwrap();
        team
    }
    fn sql(&self, sql: &str) {
        self.store
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
            .unwrap()
            .execute_batch(sql)
            .unwrap();
    }
    fn owner(&self) -> Owner<'_> {
        Owner {
            actor: self.owner,
            session: OWNER,
        }
    }
    fn member(&self) -> Owner<'_> {
        Owner {
            actor: self.member,
            session: MEMBER,
        }
    }
    fn edit(&self, change: Value, now: i64) {
        let current = self.store.preview_state(self.owner).unwrap();
        let mut board = current.shared.unwrap_or_else(|| {
            json!({"projects":["Fixture"],"types":["Work"],"templates":[],"messages":[],"tasks":[{
                "id":1,"title":"Fix the total","desc":"Multiply price by quantity.","p":0,"s":1,
                "type":0,"owner":-1,"reviewer":-1,"bin":"","minutes":0,"date":"","checks":[],
                "events":[],"output":"First draft"
            }]})
        });
        for (field, value) in change.as_object().unwrap() {
            board["tasks"][0][field] = value.clone();
        }
        self.store
            .preview_save(
                self.owner,
                OWNER,
                now,
                Save {
                    revision: current.revision,
                    version: current.version,
                    mutation: Uuid::new_v4(),
                    name: "Owner".into(),
                    data: board,
                },
            )
            .unwrap();
    }
    fn task(&self) -> Value {
        self.store
            .preview_state(self.owner)
            .unwrap()
            .shared
            .unwrap()["tasks"][0]
            .clone()
    }
    fn connect(&self, who: Owner<'_>, name: &str, now: i64) -> Uuid {
        let worker = self
            .store
            .coding_connect(who, now, name, &key(name))
            .unwrap();
        self.store
            .coding_offer(self.auth(worker, &key(name)), now, Some(offer()))
            .unwrap();
        worker
    }
    fn auth<'a>(&self, worker: Uuid, digest: &'a str) -> WorkerAuth<'a> {
        WorkerAuth::Remote {
            workspace: self.workspace,
            worker,
            digest,
        }
    }
    fn approve(&self, who: Owner<'_>, now: i64) -> Result<Receipt, TaskError> {
        self.store
            .coding_approve(who, now, Uuid::new_v4(), 1, plan())
    }
    /// The newest run as shared Chat shows it.
    fn latest(&self, now: i64) -> (String, String) {
        let view = self.store.coding_view(self.owner(), now, 1).unwrap();
        let run = &view["runs"][0];
        (
            run["status"].as_str().unwrap().into(),
            run["message"].as_str().unwrap_or_default().into(),
        )
    }
}

#[test]
fn a_member_approves_reviewed_work_and_the_patch_lands_in_results_once() {
    let team = Team::new();
    let digest = key("Studio");
    let worker = team.connect(team.member(), "Studio", 100);
    let auth = team.auth(worker, &digest);
    let request = Uuid::new_v4();
    let approve = || {
        team.store
            .coding_approve(team.member(), 110, request, 1, plan())
            .unwrap()
    };
    let run = approve();
    assert_eq!(approve().id, run.id);
    assert_eq!(team.approve(team.member(), 111).unwrap_err(), ACTIVE);

    let packet = team.store.job_claim(auth, 120).unwrap().unwrap();
    assert_eq!(packet.request.coding, Some(plan()));
    assert!(team.store.job_claim(auth, 121).unwrap().is_none());
    team.store.job_begin(auth, 122, &packet.lease).unwrap();
    assert!(team.store.job_active(auth, 123, &packet.lease).unwrap());
    let before = team.task();
    let done = team
        .store
        .coding_finish(auth, 130, &packet.lease, patch(0))
        .unwrap();
    assert_eq!(done.status, Status::Succeeded);
    let after = team.task();
    assert_eq!(before["output"], "First draft");
    assert_eq!(after["versions"], json!(["First draft"]));
    assert!(after["output"].as_str().unwrap().contains("exit 0"));
    assert_eq!(after["sources"].as_array().unwrap().len(), 2);
    assert_eq!(after["s"], 1);
    assert_eq!(after["events"].as_array().unwrap().last().unwrap()[0], 1);

    // A lost reply, a different late report and a second finish change nothing.
    for report in [patch(0), patch(1), ended(CodingOutcome::Stopped)] {
        let again = team
            .store
            .coding_finish(auth, 140, &packet.lease, report)
            .unwrap();
        assert_eq!(again, done);
    }
    assert_eq!(team.task(), after);
    assert_eq!(
        team.latest(150),
        (
            "succeeded".into(),
            "The patch and test output are in Results.".into()
        )
    );
}

#[test]
fn nobody_can_use_or_see_another_members_worker() {
    let team = Team::new();
    let digest = key("Studio");
    let worker = team.connect(team.member(), "Studio", 100);
    assert_eq!(team.approve(team.owner(), 101).unwrap_err(), NO_WORKER);
    let view = team.store.coding_view(team.owner(), 102, 1).unwrap();
    assert!(view["worker"].is_null());
    assert!(!view.to_string().contains("Studio"));

    let run = team.approve(team.member(), 103).unwrap();
    // The ordinary queue commands can't redirect or reuse it either.
    let own = team
        .store
        .job_enroll(team.owner(), 104, WorkerKind::Builtin, None)
        .unwrap();
    assert!(
        team.store
            .job_request_handoff(team.owner(), 105, run.id, own)
            .is_err()
    );
    let checklist = Work {
        project: 0,
        task: Some(1),
        edition: 1,
        worker,
        input: Input {
            action: Action::ChecklistOpen,
            text: "- [ ] Check".into(),
        },
        limits: Limits {
            max_millis: 10,
            max_bytes: 10,
            max_cents: 0,
        },
        coding: None,
    };
    assert_eq!(
        team.store
            .job_preview(team.owner(), 106, checklist)
            .unwrap_err(),
        INVALID_WORKER
    );
    let packet = team
        .store
        .job_claim(team.auth(worker, &digest), 107)
        .unwrap()
        .unwrap();
    team.store
        .job_begin(team.auth(worker, &digest), 108, &packet.lease)
        .unwrap();
    let outcome = Outcome::Succeeded {
        output: "Forged".into(),
        cents: 0,
    };
    assert!(
        team.store
            .job_finish(team.auth(worker, &digest), 109, &packet.lease, outcome)
            .is_err()
    );
    // The owner sees the run and can stop it, without seeing the computer.
    assert_eq!(team.latest(110).0, "running");
    team.store.coding_cancel(team.owner(), 111, run.id).unwrap();
    assert!(
        !team
            .store
            .job_active(team.auth(worker, &digest), 112, &packet.lease)
            .unwrap()
    );
    let late = team
        .store
        .coding_finish(team.auth(worker, &digest), 113, &packet.lease, patch(0))
        .unwrap();
    assert_eq!(late.status, Status::Cancelled);
    assert!(team.task()["sources"].is_null());
}

#[test]
fn permission_and_the_approved_work_are_checked_again_at_the_start() {
    type Change = fn(&Team);
    let cases: &[(Change, &str)] = &[
        (
            |team| {
                team.sql(&format!(
                    "UPDATE accounts SET role='viewer' WHERE id='{}'",
                    team.member
                ));
            },
            LOST_ACCESS,
        ),
        (
            |team| team.sql(&format!("DELETE FROM sessions WHERE digest='{MEMBER}'")),
            LOST_ACCESS,
        ),
        (
            |team| team.store.coding_disconnect(team.member(), 125).unwrap(),
            LOST_ACCESS,
        ),
        (
            |team| team.edit(json!({"desc":"Delete everything."}), 125),
            TASK_CHANGED,
        ),
        (
            |team| team.edit(json!({"block":"Waiting on legal"}), 125),
            TASK_CHANGED,
        ),
        (
            |team| team.store.job_set_paused(team.owner(), 125, true).unwrap(),
            PAUSED_RUN,
        ),
    ];
    for (change, reason) in cases {
        let team = Team::new();
        let digest = key("Studio");
        let worker = team.connect(team.member(), "Studio", 100);
        team.approve(team.member(), 110).unwrap();
        let auth = team.auth(worker, &digest);
        let packet = team.store.job_claim(auth, 120).unwrap().unwrap();
        change(&team);
        assert!(team.store.job_begin(auth, 130, &packet.lease).is_err());
        assert_eq!(
            team.latest(131),
            ("cancelled".into(), (*reason).into()),
            "{reason}"
        );
        assert!(team.task()["sources"].is_null());
    }
}

#[test]
fn approval_covers_only_what_was_shown() {
    let team = Team::new();
    let digest = key("Studio");
    let worker = team.connect(team.member(), "Studio", 100);
    let attempt = |plan: CodingPlan| {
        team.store
            .coding_approve(team.member(), 110, Uuid::new_v4(), 1, plan)
            .unwrap_err()
    };
    let mut moved = plan();
    moved.offer.revision = "c".repeat(40);
    assert_eq!(attempt(moved), REVIEW_AGAIN);
    let mut reworded = plan();
    reworded.description = "Something else".into();
    assert_eq!(attempt(reworded), REVIEW_AGAIN);
    for file in [
        "",
        "/etc/passwd",
        "../price.cjs",
        ".git/config",
        "a//b",
        "a\\b",
    ] {
        let mut outside = plan();
        outside.files = vec![file.into()];
        assert!(
            matches!(attempt(outside), TaskError::InvalidInput(_)),
            "{file}"
        );
    }
    let mut located = offer();
    located.repository = "/Users/sam/price-list".into();
    assert!(
        team.store
            .coding_offer(team.auth(worker, &digest), 111, Some(located))
            .is_err()
    );
    // Work waits for the owner, and for a worker that is checking in.
    team.store.job_set_paused(team.owner(), 112, true).unwrap();
    assert_eq!(team.approve(team.member(), 113).unwrap_err(), PAUSED);
    team.store.job_set_paused(team.owner(), 114, false).unwrap();
    assert_eq!(
        team.approve(team.member(), 101 + SILENT).unwrap_err(),
        OFFLINE
    );
    team.sql("UPDATE accounts SET role='viewer' WHERE slot=1");
    assert_eq!(team.approve(team.member(), 115).unwrap_err(), EDITOR);
    assert_eq!(
        team.store
            .coding_offer(team.auth(worker, &digest), 116, Some(offer()))
            .unwrap_err(),
        INVALID_WORKER
    );
}

#[test]
fn every_interrupted_run_ends_in_one_clear_result_and_can_be_retried() {
    let team = Team::new();
    let digest = key("Studio");
    let worker = team.connect(team.member(), "Studio", 100);
    let auth = team.auth(worker, &digest);
    let mut now = 1_000;
    let start = |now: i64| {
        team.store.coding_offer(auth, now, Some(offer())).unwrap();
        team.approve(team.member(), now).unwrap();
        let packet = team.store.job_claim(auth, now).unwrap().unwrap();
        team.store.job_begin(auth, now, &packet.lease).unwrap();
        packet.lease
    };

    // Nobody picks it up.
    team.store.coding_offer(auth, now, Some(offer())).unwrap();
    team.approve(team.member(), now).unwrap();
    now += JOB_MAX_AGE;
    assert_eq!(team.latest(now), ("failed".into(), NOT_STARTED.into()));

    // The worker disappears while it runs.
    let lease = start(now);
    assert_eq!(team.latest(now + SILENT).0, "running");
    now += SILENT + 1;
    assert_eq!(team.latest(now), ("failed".into(), SILENT_WORKER.into()));
    assert!(!team.store.job_active(auth, now, &lease).unwrap());

    // It keeps checking in past the time limit.
    let lease = start(now);
    let limit = now + i64::from(MAX_CODING_MILLIS);
    while now < limit - SEEN_EVERY {
        now += SEEN_EVERY;
        assert!(team.store.job_active(auth, now, &lease).unwrap());
    }
    now = limit;
    assert!(!team.store.job_active(auth, now, &lease).unwrap());
    assert_eq!(team.latest(now), ("failed".into(), TIMED_OUT.into()));

    // The agent reports each way it can stop.
    for (outcome, words) in [
        (CodingOutcome::AgentFailed, "sign-in"),
        (CodingOutcome::NoChanges, "no changes"),
        (CodingOutcome::OutsideFiles, "didn't approve"),
        (CodingOutcome::RepositoryChanged, "repository or Mac action"),
        (CodingOutcome::TimedOut, "time limit"),
        (CodingOutcome::Stopped, "stopped"),
    ] {
        now += 10;
        let lease = start(now);
        let receipt = team
            .store
            .coding_finish(auth, now, &lease, ended(outcome))
            .unwrap();
        assert_eq!(receipt.status, Status::Failed);
        assert!(receipt.result.unwrap().contains(words), "{words}");
    }
    assert!(team.task()["sources"].is_null());

    // A failed test run still keeps its patch for review.
    now += 10;
    let lease = start(now);
    team.store
        .coding_finish(auth, now, &lease, patch(1))
        .unwrap();
    assert_eq!(
        team.latest(now),
        (
            "failed".into(),
            "Tests failed. The patch is in Results.".into()
        )
    );
    assert_eq!(team.task()["sources"].as_array().unwrap().len(), 2);

    // The task moved on, so the result is not written over newer work.
    now += 10;
    let lease = start(now);
    team.edit(json!({"desc":"A newer request"}), now);
    team.store
        .coding_finish(auth, now, &lease, patch(0))
        .unwrap();
    assert!(team.latest(now).1.contains("task changed while"));
    assert_eq!(team.task()["sources"].as_array().unwrap().len(), 2);
}

#[test]
fn a_restore_never_brings_back_a_coding_worker() {
    let team = Team::new();
    let digest = key("Studio");
    let worker = team.connect(team.member(), "Studio", 100);
    team.approve(team.member(), 110).unwrap();
    team.store
        .job_claim(team.auth(worker, &digest), 120)
        .unwrap()
        .unwrap();
    let archive = team.dir.path().join("team.vk");
    team.store.backup(&archive).unwrap();
    let restored = team.dir.path().join("restored");
    crate::task::backup::restore(&archive, &restored, 200).unwrap();
    let store = Store::open(&restored).unwrap();
    assert!(
        store
            .coding_offer(team.auth(worker, &digest), 210, Some(offer()))
            .is_err()
    );
    let active: i64 = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap()
        .query_row(
            "SELECT count(*) FROM worker_jobs WHERE status IN ('queued','leased','running','uncertain')",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(active, 0);
}
