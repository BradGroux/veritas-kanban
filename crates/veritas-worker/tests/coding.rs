use std::{
    fs,
    io::{BufRead, BufReader, Write},
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::mpsc,
    thread,
    time::Duration,
};

use uuid::Uuid;
use veritas_worker::coding::{
    ApplyState, Approval, Assignment, Authorization, Cancellation, Error, Outcome, Profile,
    Scratch, Tooling, Verification, apply_approved, approve, authorize, preflight, reconcile_apply,
    resolve_commit, run,
};

const ORIGINAL: &str = "module.exports = (p,q) => p+q;\n";
const CORRECT: &str = "module.exports = (p,q) => p*q;\n";

fn git(dir: &Path, args: &[&str]) -> String {
    let result = Command::new("/usr/bin/git")
        .args([
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
        ])
        .args(args)
        .current_dir(dir)
        .env_clear()
        .envs([
            ("PATH", "/usr/bin:/bin"),
            ("GIT_CONFIG_NOSYSTEM", "1"),
            ("GIT_CONFIG_GLOBAL", "/dev/null"),
            ("GIT_AUTHOR_DATE", "2026-01-01T12:00:00+02:00"),
            ("GIT_COMMITTER_DATE", "2026-01-01T12:00:00+02:00"),
        ])
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "fixture Git command failed: {}",
        String::from_utf8_lossy(&result.stderr)
    );
    String::from_utf8(result.stdout).unwrap()
}

struct Fixture {
    parent: tempfile::TempDir,
    source: PathBuf,
    repository_revision: String,
    scratch: Scratch,
}
impl Fixture {
    fn new() -> Self {
        let parent = tempfile::tempdir().unwrap();
        let source = parent.path().join("source");
        fs::create_dir(&source).unwrap();
        git(&source, &["init", "-q"]);
        fs::write(source.join("price.cjs"), ORIGINAL).unwrap();
        fs::write(source.join("notes.txt"), "Fixture notes\n").unwrap();
        git(&source, &["add", "."]);
        git(&source, &["commit", "-qm", "Initial fixture"]);
        let repository_revision = git(&source, &["rev-parse", "HEAD"]).trim().to_owned();
        let scratch = Scratch::open(&parent.path().join("scratch")).unwrap();
        Self {
            parent,
            source,
            repository_revision,
            scratch,
        }
    }
    fn assignment(&self) -> Assignment {
        Assignment {
            repository: self.source.clone(),
            workspace: Uuid::new_v4(),
            actor: Uuid::new_v4(),
            task: 7,
            attempt: Uuid::new_v4(),
            expected_revision: Some(self.repository_revision.clone()),
            profile: Profile::Fixture,
            verification: Verification::FixtureV1,
            title: "Verify the order total".into(),
            description: "Use the disposable fixture.".into(),
            allowed_paths: vec![PathBuf::from("price.cjs")],
        }
    }
    fn candidate(&self, file: &str, value: &str) -> Vec<u8> {
        let branch = self.parent.path().join(Uuid::new_v4().to_string());
        git(
            self.parent.path(),
            &[
                "clone",
                "-q",
                "--no-local",
                "--",
                self.source.to_str().unwrap(),
                branch.to_str().unwrap(),
            ],
        );
        fs::write(branch.join(file), value).unwrap();
        git(&branch, &["add", "--", file]);
        git(
            &branch,
            &[
                "diff",
                "--cached",
                "--binary",
                "--no-ext-diff",
                "--no-textconv",
                "--no-renames",
                "HEAD",
                "--",
            ],
        )
        .into_bytes()
    }
}

async fn approved_attempt(
    fixture: &Fixture,
    request: &Assignment,
    scratch: &Scratch,
) -> (Authorization, Approval) {
    let tooling = Tooling::system();
    let preview = preflight(request, &tooling).await.unwrap();
    let authorization = authorize(request, &preview, &tooling).await.unwrap();
    let patch = fixture.candidate("price.cjs", CORRECT);
    let evidence = run(
        scratch,
        &authorization,
        &tooling,
        &patch,
        &Cancellation::default(),
    )
    .await
    .unwrap();
    let approval = approve(
        scratch,
        &authorization,
        &tooling,
        evidence.attempt,
        &evidence.digest,
        Uuid::new_v4(),
    )
    .await
    .unwrap();
    (authorization, approval)
}

#[tokio::test]
async fn repository_lock_covers_distinct_scratch_roots_and_linked_worktrees() {
    let fixture = Fixture::new();
    let tooling = Tooling::system();
    let linked = fixture.parent.path().join("linked");
    git(
        &fixture.source,
        &[
            "worktree",
            "add",
            "-qb",
            "linked-branch",
            linked.to_str().unwrap(),
        ],
    );
    let one = fixture.assignment();
    let two = Assignment {
        repository: linked.clone(),
        ..fixture.assignment()
    };
    let alternative = Scratch::open(&fixture.parent.path().join("alternative-scratch")).unwrap();
    let first = approved_attempt(&fixture, &one, &fixture.scratch).await;
    let second = approved_attempt(&fixture, &two, &alternative).await;

    let common = fs::File::open(fixture.source.join(".git")).unwrap();
    common.try_lock().unwrap();
    let cancel = Cancellation::default();
    for (scratch, (authorization, approval)) in
        [(&fixture.scratch, &first), (&alternative, &second)]
    {
        assert_eq!(
            apply_approved(scratch, authorization, &tooling, approval, &cancel).await,
            Err(Error::Busy)
        );
        assert_eq!(
            reconcile_apply(scratch, authorization, &tooling, approval).await,
            Err(Error::Busy)
        );
        assert!(
            !scratch
                .recover(approval.attempt)
                .unwrap()
                .apply_needs_reconciliation
        );
    }
    assert!(git(&fixture.source, &["status", "--porcelain"]).is_empty());
    assert!(git(&linked, &["status", "--porcelain"]).is_empty());
    drop(common);
    assert_eq!(
        apply_approved(&alternative, &second.0, &tooling, &second.1, &cancel).await,
        Ok(ApplyState::Applied)
    );
    assert!(git(&fixture.source, &["status", "--porcelain"]).is_empty());
    assert_eq!(
        fs::read_to_string(linked.join("price.cjs")).unwrap(),
        CORRECT
    );
}

#[tokio::test]
async fn change_after_apply_intent_preserves_the_checkout_and_requires_reconciliation() {
    let fixture = Fixture::new();
    let request = fixture.assignment();
    let (authorization, approval) = approved_attempt(&fixture, &request, &fixture.scratch).await;
    let marker = fixture
        .parent
        .path()
        .join("scratch")
        .join(format!("{}.apply-intent", request.attempt));
    let tooling = Tooling::system();
    let cancel = Cancellation::default();
    let other_writer = async {
        tokio::time::timeout(Duration::from_secs(5), async {
            while !marker.exists() {
                tokio::task::yield_now().await;
            }
            fs::write(
                fixture.source.join("notes.txt"),
                "Independent checkout edit\n",
            )
            .unwrap();
        })
        .await
        .unwrap();
    };
    let ((), result) = tokio::join!(biased;
        other_writer,
        apply_approved(&fixture.scratch, &authorization, &tooling, &approval, &cancel),
    );
    assert_eq!(result, Err(Error::Uncertain));
    assert_eq!(
        fs::read_to_string(fixture.source.join("price.cjs")).unwrap(),
        ORIGINAL
    );
    assert_eq!(
        git(&fixture.source, &["status", "--porcelain"]),
        " M notes.txt\n"
    );
    assert!(
        fixture
            .scratch
            .recover(approval.attempt)
            .unwrap()
            .apply_needs_reconciliation
    );
    fs::write(fixture.source.join("notes.txt"), "Fixture notes\n").unwrap();
    assert_eq!(
        reconcile_apply(&fixture.scratch, &authorization, &tooling, &approval).await,
        Ok(ApplyState::Unapplied)
    );
    assert_eq!(
        apply_approved(
            &fixture.scratch,
            &authorization,
            &tooling,
            &approval,
            &cancel
        )
        .await,
        Err(Error::Uncertain)
    );
}

#[tokio::test]
async fn verified_evidence_keeps_source_clean_and_explicit_approval_applies_once() {
    let fixture = Fixture::new();
    let tooling = Tooling::system();
    let request = fixture.assignment();
    let preview = preflight(&request, &tooling).await.unwrap();
    assert_eq!(preview.revision, fixture.repository_revision);
    assert!(!preview.linked);
    let mut changed = request.clone();
    changed.description.push('!');
    assert!(matches!(
        authorize(&changed, &preview, &tooling).await,
        Err(Error::Changed)
    ));

    let authorization = authorize(&request, &preview, &tooling).await.unwrap();
    let patch = fixture.candidate("price.cjs", CORRECT);
    let cancel = Cancellation::default();
    let evidence = run(&fixture.scratch, &authorization, &tooling, &patch, &cancel)
        .await
        .unwrap();
    assert_eq!(evidence.outcome, Outcome::Verified);
    assert_eq!(evidence.exit, Some(0));
    assert_eq!(evidence.diff.as_bytes(), patch);
    assert_eq!(evidence.attempt, request.attempt);
    assert!(evidence.log.ends_with("Native fixture passed."));
    assert!(git(&fixture.source, &["status", "--porcelain"]).is_empty());
    assert_eq!(
        fs::read_to_string(fixture.source.join("price.cjs")).unwrap(),
        ORIGINAL
    );
    assert_eq!(
        fixture.scratch.read_evidence(evidence.attempt).unwrap(),
        evidence
    );
    assert!(
        !fixture
            .scratch
            .recover(evidence.attempt)
            .unwrap()
            .removed_checkout
    );
    assert!(
        run(&fixture.scratch, &authorization, &tooling, &patch, &cancel)
            .await
            .is_err()
    );

    let fabricated = Approval {
        attempt: request.attempt,
        reviewer: Uuid::new_v4(),
        destination: evidence.destination.clone(),
        evidence_digest: evidence.digest.clone(),
        revision: evidence.revision.clone(),
    };
    assert_eq!(
        apply_approved(
            &fixture.scratch,
            &authorization,
            &tooling,
            &fabricated,
            &cancel
        )
        .await,
        Err(Error::Approval)
    );
    let reviewer = Uuid::new_v4();
    assert_eq!(
        approve(
            &fixture.scratch,
            &authorization,
            &tooling,
            evidence.attempt,
            "changed",
            reviewer
        )
        .await,
        Err(Error::Evidence)
    );
    let approved = approve(
        &fixture.scratch,
        &authorization,
        &tooling,
        evidence.attempt,
        &evidence.digest,
        reviewer,
    )
    .await
    .unwrap();
    assert!(git(&fixture.source, &["status", "--porcelain"]).is_empty());
    assert_eq!(
        apply_approved(
            &fixture.scratch,
            &authorization,
            &tooling,
            &approved,
            &cancel
        )
        .await,
        Ok(ApplyState::Applied)
    );
    assert_eq!(
        apply_approved(
            &fixture.scratch,
            &authorization,
            &tooling,
            &approved,
            &cancel
        )
        .await,
        Ok(ApplyState::Applied)
    );
    assert_eq!(
        git(&fixture.source, &["rev-parse", "HEAD"]).trim(),
        fixture.repository_revision
    );
    assert_eq!(
        fs::read_to_string(fixture.source.join("price.cjs")).unwrap(),
        CORRECT
    );
    assert_eq!(
        git(&fixture.source, &["status", "--porcelain"]),
        "M  price.cjs\n"
    );
    assert!(
        !fixture
            .scratch
            .recover(evidence.attempt)
            .unwrap()
            .apply_needs_reconciliation
    );
}

#[tokio::test]
async fn canonical_linked_worktree_accepts_exact_commit_and_rejects_copies_or_moved_revision() {
    let fixture = Fixture::new();
    let linked = fixture.parent.path().join("linked");
    git(
        &fixture.source,
        &[
            "worktree",
            "add",
            "--quiet",
            "--detach",
            linked.to_str().unwrap(),
            &fixture.repository_revision,
        ],
    );
    let tooling = Tooling::system();
    let mut request = fixture.assignment();
    request.repository = linked.clone();
    let preview = preflight(&request, &tooling).await.unwrap();
    assert!(preview.linked && preview.detached);
    let authorization = authorize(&request, &preview, &tooling).await.unwrap();
    let commit = resolve_commit(&linked, &tooling, &fixture.repository_revision[..12])
        .await
        .unwrap();
    assert_eq!(commit.revision, fixture.repository_revision);
    assert_eq!(commit.committed, "2026-01-01T12:00:00+02:00");
    let alias = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    git(&linked, &["branch", alias, "HEAD"]);
    assert_eq!(
        resolve_commit(&linked, &tooling, alias).await,
        Err(Error::NoMatchingObject)
    );
    assert_eq!(
        resolve_commit(&linked, &tooling, "HEAD").await,
        Err(Error::InvalidCommitId)
    );
    assert_eq!(
        resolve_commit(
            &linked,
            &tooling,
            &fixture.repository_revision[..12].to_ascii_uppercase()
        )
        .await
        .unwrap(),
        commit,
    );
    let blob = git(&linked, &["rev-parse", "HEAD:price.cjs"]);
    assert_eq!(
        resolve_commit(&linked, &tooling, blob.trim()).await,
        Err(Error::NotCommit)
    );

    let copied = fixture.parent.path().join("copied");
    fs::create_dir(&copied).unwrap();
    fs::copy(linked.join(".git"), copied.join(".git")).unwrap();
    request.repository = copied;
    assert_eq!(preflight(&request, &tooling).await, Err(Error::Repository));

    request.repository = linked.clone();
    let patch = fixture.candidate("price.cjs", CORRECT);
    let cancel = Cancellation::default();
    let evidence = run(&fixture.scratch, &authorization, &tooling, &patch, &cancel)
        .await
        .unwrap();
    let approval = approve(
        &fixture.scratch,
        &authorization,
        &tooling,
        evidence.attempt,
        &evidence.digest,
        Uuid::new_v4(),
    )
    .await
    .unwrap();
    git(
        &linked,
        &[
            "commit",
            "--allow-empty",
            "-qm",
            "Move the reviewed checkout",
        ],
    );
    assert_eq!(
        apply_approved(
            &fixture.scratch,
            &authorization,
            &tooling,
            &approval,
            &cancel
        )
        .await,
        Err(Error::Changed)
    );
    assert_eq!(
        fs::read_to_string(linked.join("price.cjs")).unwrap(),
        ORIGINAL
    );
    assert!(git(&fixture.source, &["status", "--porcelain"]).is_empty());
    assert_eq!(
        git(&fixture.source, &["rev-parse", "HEAD"]).trim(),
        fixture.repository_revision
    );
}

#[tokio::test]
async fn rejects_dirty_or_missing_tool_and_does_not_approve_failed_checks() {
    let fixture = Fixture::new();
    let tooling = Tooling::system();
    let request = fixture.assignment();
    assert_eq!(
        preflight(&request, &Tooling::unavailable()).await,
        Err(Error::MissingGit)
    );
    let clean = preflight(&request, &tooling).await.unwrap();
    fs::write(fixture.source.join("price.cjs"), "Uncommitted").unwrap();
    assert_eq!(preflight(&request, &tooling).await, Err(Error::Uncommitted));
    assert!(authorize(&request, &clean, &tooling).await.is_err());
    fs::write(fixture.source.join("price.cjs"), ORIGINAL).unwrap();
    let authorization = authorize(&request, &clean, &tooling).await.unwrap();
    let failed = fixture.candidate("price.cjs", "module.exports = (p,q) => 0;\n");
    let record = run(
        &fixture.scratch,
        &authorization,
        &tooling,
        &failed,
        &Cancellation::default(),
    )
    .await
    .unwrap();
    assert_eq!(record.outcome, Outcome::Failed);
    assert_eq!(record.exit, Some(1));
    assert_eq!(
        approve(
            &fixture.scratch,
            &authorization,
            &tooling,
            record.attempt,
            &record.digest,
            Uuid::new_v4()
        )
        .await,
        Err(Error::Evidence)
    );
    assert_eq!(
        fs::read_to_string(fixture.source.join("price.cjs")).unwrap(),
        ORIGINAL
    );
    assert!(git(&fixture.source, &["status", "--porcelain"]).is_empty());
}

#[tokio::test]
async fn denies_unreviewed_files_and_cancelled_attempts_without_modifying_source() {
    let fixture = Fixture::new();
    let tooling = Tooling::system();
    let request = fixture.assignment();
    let prepared = preflight(&request, &tooling).await.unwrap();
    let authorized = authorize(&request, &prepared, &tooling).await.unwrap();
    let cancel = Cancellation::default();
    let patch = fixture.candidate("notes.txt", "Changed outside scope\n");
    assert_eq!(
        run(&fixture.scratch, &authorized, &tooling, &patch, &cancel).await,
        Err(Error::OutsideScope)
    );
    let another = fixture.assignment();
    let review = preflight(&another, &tooling).await.unwrap();
    let authorized = authorize(&another, &review, &tooling).await.unwrap();
    cancel.cancel();
    let reviewed = fixture.candidate("price.cjs", CORRECT);
    assert_eq!(
        run(&fixture.scratch, &authorized, &tooling, &reviewed, &cancel).await,
        Err(Error::Cancelled)
    );
    assert_eq!(
        fs::read_to_string(fixture.source.join("notes.txt")).unwrap(),
        "Fixture notes\n"
    );
    assert!(git(&fixture.source, &["status", "--porcelain"]).is_empty());
}

#[tokio::test]
async fn cancelling_after_dispatch_preserves_cancelled_evidence_and_cleans_up() {
    let fixture = Fixture::new();
    let tooling = Tooling::system();
    let request = fixture.assignment();
    let review = preflight(&request, &tooling).await.unwrap();
    let authorized = authorize(&request, &review, &tooling).await.unwrap();
    let patch = fixture.candidate("price.cjs", CORRECT);
    let cancel = Cancellation::default();
    let marker = fixture
        .parent
        .path()
        .join("scratch")
        .join(format!("{}.started", request.attempt));
    let after_dispatch = async {
        tokio::time::timeout(Duration::from_secs(5), async {
            while !marker.exists() {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        })
        .await
        .unwrap();
        cancel.cancel();
    };
    let (result, ()) = tokio::join!(
        run(&fixture.scratch, &authorized, &tooling, &patch, &cancel),
        after_dispatch,
    );
    let stopped = result.unwrap();
    assert_eq!(stopped.outcome, Outcome::Cancelled);
    assert!(stopped.diff.is_empty());
    assert_eq!(
        fixture.scratch.read_evidence(request.attempt).unwrap(),
        stopped
    );
    assert!(
        !fixture
            .scratch
            .recover(request.attempt)
            .unwrap()
            .removed_checkout
    );
    assert_eq!(
        fs::read_to_string(fixture.source.join("price.cjs")).unwrap(),
        ORIGINAL
    );
    assert!(git(&fixture.source, &["status", "--porcelain"]).is_empty());
}

#[tokio::test]
async fn older_apply_intent_requires_reconciliation_and_never_silently_runs() {
    let fixture = Fixture::new();
    let tooling = Tooling::system();
    let request = fixture.assignment();
    let preview = preflight(&request, &tooling).await.unwrap();
    let approved = authorize(&request, &preview, &tooling).await.unwrap();
    let cancel = Cancellation::default();
    let patch = fixture.candidate("price.cjs", CORRECT);
    let evidence = run(&fixture.scratch, &approved, &tooling, &patch, &cancel)
        .await
        .unwrap();
    let decision = approve(
        &fixture.scratch,
        &approved,
        &tooling,
        evidence.attempt,
        &evidence.digest,
        Uuid::new_v4(),
    )
    .await
    .unwrap();
    let marker = fixture
        .parent
        .path()
        .join("scratch")
        .join(format!("{}.apply-intent", request.attempt));
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(marker)
        .unwrap();
    file.write_all(&serde_json::to_vec(&decision).unwrap())
        .unwrap();
    file.sync_all().unwrap();
    assert!(
        fixture
            .scratch
            .recover(request.attempt)
            .unwrap()
            .apply_needs_reconciliation
    );
    assert_eq!(
        reconcile_apply(&fixture.scratch, &approved, &tooling, &decision).await,
        Ok(ApplyState::Unapplied)
    );
    assert_eq!(
        apply_approved(&fixture.scratch, &approved, &tooling, &decision, &cancel).await,
        Err(Error::Uncertain)
    );
    assert!(git(&fixture.source, &["status", "--porcelain"]).is_empty());
}

struct Process(Child);
impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[tokio::test]
async fn killed_fixture_leaves_only_an_owned_checkout_for_recovery() {
    let fixture = Fixture::new();
    let assignment = fixture.assignment();
    let attempt = assignment.attempt;
    let temporary = fixture
        .parent
        .path()
        .join("scratch")
        .join(format!("{attempt}.work"));
    let mut child = Process(
        Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "coding_crash_fixture",
                "--ignored",
                "--nocapture",
            ])
            .env_clear()
            .env("RS11_CRASH_DIR", &temporary)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let stdout = child.0.stdout.take().unwrap();
    let (send, receive) = mpsc::channel();
    let watcher = thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if line == "fixture ready" {
                let _ = send.send(());
                break;
            }
        }
    });
    receive.recv_timeout(Duration::from_secs(8)).unwrap();
    child.0.kill().unwrap();
    assert!(!child.0.wait().unwrap().success());
    watcher.join().unwrap();
    assert!(temporary.join("isolated.txt").exists());
    assert_eq!(fixture.scratch.recover(attempt), Err(Error::Scratch));
    assert!(temporary.join("isolated.txt").exists());
    let started = preflight(&assignment, &Tooling::system()).await.unwrap();
    let start_file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(temporary.with_extension("started"))
        .unwrap();
    serde_json::to_writer(start_file, &started).unwrap();
    let recovered = fixture.scratch.recover(attempt).unwrap();
    assert!(recovered.removed_checkout);
    assert!(!recovered.has_evidence);
    assert!(!temporary.exists());
    assert_eq!(
        fs::read_to_string(fixture.source.join("price.cjs")).unwrap(),
        ORIGINAL
    );
}

#[test]
#[ignore = "disposable child for interrupted checkout recovery"]
fn coding_crash_fixture() {
    let directory = PathBuf::from(std::env::var_os("RS11_CRASH_DIR").unwrap());
    fs::DirBuilder::new()
        .mode(0o700)
        .create(&directory)
        .unwrap();
    fs::write(
        directory.join("isolated.txt"),
        "Interrupted synthetic checkout",
    )
    .unwrap();
    println!("fixture ready");
    std::io::stdout().flush().unwrap();
    loop {
        thread::park();
    }
}
