use std::{
    fs,
    io::Write,
    os::unix::fs::PermissionsExt,
    path::Path,
    process::{Command, Output, Stdio},
};

use serde_json::{Value, json};
use uuid::Uuid;

const INITIAL: &str = "module.exports = (p,q) => p+q;\n";
const CHANGED: &str = "module.exports = (p,q) => p*q;\n";

fn git(directory: &Path, args: &[&str]) -> Vec<u8> {
    let outcome = Command::new("/usr/bin/git")
        .args([
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=fixture@example.invalid",
            "-c",
            "commit.gpgsign=false",
        ])
        .args(args)
        .current_dir(directory)
        .env_clear()
        .envs([
            ("PATH", "/usr/bin:/bin"),
            ("GIT_CONFIG_GLOBAL", "/dev/null"),
            ("GIT_CONFIG_NOSYSTEM", "1"),
        ])
        .output()
        .unwrap();
    assert!(outcome.status.success(), "fixture Git preparation failed");
    outcome.stdout
}

fn vk(root: &Path, args: &[&str], stdin: &[u8]) -> Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_vk"))
        .args(["worker", "coding"])
        .args(args)
        .current_dir(root)
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(stdin).unwrap();
    child.wait_with_output().unwrap()
}

fn success(outcome: Output) -> Value {
    assert!(
        outcome.status.success(),
        "{}",
        String::from_utf8_lossy(&outcome.stderr)
    );
    serde_json::from_slice(&outcome.stdout).unwrap()
}

fn denied(outcome: Output, description: &str) {
    assert!(!outcome.status.success());
    assert!(outcome.stdout.is_empty());
    assert!(String::from_utf8_lossy(&outcome.stderr).contains(description));
}

#[test]
fn explicit_preflight_authorization_and_apply_cross_cli_processes() {
    let fixture = tempfile::tempdir().unwrap();
    let source = fixture.path().join("source");
    let candidate = fixture.path().join("candidate");
    let scratch = fixture.path().join("private-scratch");
    let scratch_arg = scratch.to_str().unwrap();
    fs::create_dir(&source).unwrap();
    git(&source, &["init", "-q"]);
    fs::write(source.join("price.cjs"), INITIAL).unwrap();
    git(&source, &["add", "--", "price.cjs"]);
    git(&source, &["commit", "-qm", "Initial synthetic commit"]);
    let revision = String::from_utf8(git(&source, &["rev-parse", "HEAD"]))
        .unwrap()
        .trim()
        .to_owned();
    git(
        fixture.path(),
        &[
            "clone",
            "--no-local",
            "-q",
            "--",
            source.to_str().unwrap(),
            candidate.to_str().unwrap(),
        ],
    );
    fs::write(candidate.join("price.cjs"), CHANGED).unwrap();
    git(&candidate, &["add", "--", "price.cjs"]);
    let patch = git(
        &candidate,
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
    );
    let attempt = Uuid::new_v4().to_string();
    let request = json!({
        "repository":source,"workspace":Uuid::new_v4(),"actor":Uuid::new_v4(),"task":1,
        "attempt":attempt,"expectedRevision":revision,"profile":"fixture","verification":"fixture-v1",
        "title":"Verify the fixture","description":"Fictional order totals","allowedPaths":["price.cjs"],
    });
    denied(
        vk(fixture.path(), &["run", scratch_arg, &attempt], &patch),
        "private assignment directory",
    );
    assert!(!scratch.exists());
    let preflight = success(vk(
        fixture.path(),
        &["preflight"],
        &serde_json::to_vec(&request).unwrap(),
    ));
    assert_eq!(preflight["revision"], revision);
    assert_eq!(preflight["command"], "git diff --check + native fixture-v1");
    assert!(!scratch.exists(), "preflight must not persist approval");
    let mut edited = preflight.clone();
    edited["instructionDigest"] = json!("not the reviewed task");
    denied(
        vk(
            fixture.path(),
            &["authorize", scratch_arg],
            &serde_json::to_vec(&json!({"assignment":request,"review":edited})).unwrap(),
        ),
        "selected checkout or revision changed",
    );
    assert!(!scratch.exists());
    let approval_request = json!({"assignment":request,"review":preflight});
    let accepted = success(vk(
        fixture.path(),
        &["authorize", scratch_arg],
        &serde_json::to_vec(&approval_request).unwrap(),
    ));
    assert_eq!(accepted["authorized"], true);
    assert_eq!(
        fs::metadata(&scratch).unwrap().permissions().mode() & 0o777,
        0o700
    );
    let private = scratch.join(format!("{attempt}.authorization"));
    assert_eq!(
        fs::metadata(private).unwrap().permissions().mode() & 0o777,
        0o600
    );

    let proof = success(vk(fixture.path(), &["run", scratch_arg, &attempt], &patch));
    assert_eq!(proof["outcome"], "verified");
    assert_eq!(proof["revision"], revision);
    assert_eq!(proof["attempt"], attempt);
    assert_eq!(proof["diff"].as_str().unwrap().as_bytes(), patch);
    assert!(!proof.to_string().contains(source.to_str().unwrap()));
    assert_eq!(
        success(vk(fixture.path(), &["inspect", scratch_arg, &attempt], b"")),
        proof
    );
    let digest = proof["digest"].as_str().unwrap();
    denied(
        vk(
            fixture.path(),
            &["apply", scratch_arg, &attempt, digest],
            b"",
        ),
        "Approve the exact",
    );
    let reviewer = Uuid::new_v4().to_string();
    denied(
        vk(
            fixture.path(),
            &["approve", scratch_arg, &attempt, &"0".repeat(64), &reviewer],
            b"",
        ),
        "missing or changed",
    );
    let approval = success(vk(
        fixture.path(),
        &["approve", scratch_arg, &attempt, digest, &reviewer],
        b"",
    ));
    assert_eq!(approval["reviewer"], reviewer);
    assert_eq!(approval["evidenceDigest"], digest);
    assert_eq!(approval["destination"], proof["destination"]);
    let wrong = "0".repeat(64);
    denied(
        vk(
            fixture.path(),
            &["apply", scratch_arg, &attempt, &wrong],
            b"",
        ),
        "Approve the exact",
    );
    assert!(git(&source, &["status", "--porcelain"]).is_empty());
    assert_eq!(
        fs::read_to_string(source.join("price.cjs")).unwrap(),
        INITIAL
    );

    let action = ["apply", scratch_arg, &attempt, digest];
    let applied = success(vk(fixture.path(), &action, b""));
    assert_eq!(applied["state"], "applied");
    assert_eq!(success(vk(fixture.path(), &action, b"")), applied);
    assert_eq!(
        success(vk(
            fixture.path(),
            &["reconcile", scratch_arg, &attempt, digest],
            b""
        )),
        applied
    );
    assert_eq!(git(&source, &["status", "--porcelain"]), b"M  price.cjs\n");
    assert_eq!(
        String::from_utf8(git(&source, &["rev-parse", "HEAD"]))
            .unwrap()
            .trim(),
        revision
    );
    assert_eq!(
        fs::read_to_string(source.join("price.cjs")).unwrap(),
        CHANGED
    );
    let recovery = success(vk(fixture.path(), &["recover", scratch_arg, &attempt], b""));
    assert_eq!(
        recovery,
        json!({"removedCheckout":false,"hasEvidence":true,"applyNeedsReconciliation":false})
    );
}

#[test]
fn operator_front_door_rejects_unrecognized_input_without_creating_scratch() {
    let fixture = tempfile::tempdir().unwrap();
    let scratch = fixture.path().join("unused");
    denied(
        vk(
            fixture.path(),
            &["authorize", scratch.to_str().unwrap()],
            br#"{"command":"/bin/sh"}"#,
        ),
        "valid coding record",
    );
    denied(
        vk(
            fixture.path(),
            &["run", scratch.to_str().unwrap(), "not-an-attempt"],
            b"unknown",
        ),
        "full nonzero UUID",
    );
    assert!(!scratch.exists());
}
