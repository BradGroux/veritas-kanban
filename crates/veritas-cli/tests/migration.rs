use std::{
    fs,
    os::unix::fs::{PermissionsExt, symlink},
    path::Path,
    process::{Command, Output},
};

use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use veritas_core::migration::legacy::TABLES;

fn run(dir: &Path, args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_vk"))
        .arg("migration")
        .args(args)
        .current_dir(dir)
        .env_clear()
        .output()
        .unwrap()
}

fn save(dir: &Path, file: &str, contents: &Value) {
    fs::write(dir.join(file), contents.to_string()).unwrap();
}

fn report(dir: &Path, file: &str) -> Value {
    let path = dir.join(file);
    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

fn success(dir: &Path, args: &[&str]) {
    let outcome = run(dir, args);
    assert!(
        outcome.status.success(),
        "{}",
        String::from_utf8_lossy(&outcome.stderr)
    );
    assert_eq!(outcome.stdout, b"Private migration report saved.\n");
}

fn rejected(dir: &Path, args: &[&str], reason: &str) {
    let outcome = run(dir, args);
    assert!(!outcome.status.success());
    assert!(outcome.stdout.is_empty());
    assert!(
        String::from_utf8_lossy(&outcome.stderr).contains(reason),
        "{}",
        String::from_utf8_lossy(&outcome.stderr)
    );
}

fn snapshot(dir: &Path) {
    save(
        dir,
        "target.json",
        &json!({"workspace":"target","revision":4,"version":2,"name":"Operator","saveMiB":8,
        "shared":{"projects":["Current"],"types":["Task"],"tasks":[],"templates":[],"messages":[]}}),
    );
}

#[test]
fn legacy_reads_all_tables_and_reconciles_selected_files_without_writing_source() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path();
    let bundle = root.join("backup/data/sqlite");
    fs::create_dir_all(&bundle).unwrap();
    let task = json!({"id":"task_first","title":"Private synthetic title","project":"Verification","type":"bug","status":"todo",
        "priority":"normal","description":"Private text","attachments":[{"filename":"selected.bin","originalName":"display.bin",
            "validationStatus":"valid","size":3,"sha256":format!("{:x}",Sha256::digest(b"abc"))}]});
    let mut task = task;
    task["priority"] = json!("medium");
    let mut row = task.clone();
    row["workspace_id"] = json!("scope");
    row["storage_state"] = json!("active");
    row["task_json"] = json!(task.to_string());
    let raw = json!([row]).to_string();
    for table in TABLES {
        let body = if table == "tasks" { raw.as_str() } else { "[]" };
        fs::write(bundle.join(format!("{table}.json")), body).unwrap();
    }
    let tables = TABLES
        .into_iter()
        .map(|table| (table.to_string(), json!(usize::from(table == "tasks"))))
        .collect::<serde_json::Map<_, _>>();
    save(
        root,
        "backup/manifest.json",
        &json!({"formatVersion":3,"scope":{"type":"workspace","workspaceId":"scope"},"tables":tables}),
    );
    fs::write(root.join("selected.bin"), b"abc").unwrap();
    snapshot(root);
    success(root, &["inventory", "backup", "inventory.json"]);
    let inventory = report(root, "inventory.json");
    assert_eq!(inventory["inventory"].as_object().unwrap().len(), 40);
    assert_eq!(
        inventory["inventory"]["tasks"]["records"][0]["source"],
        "task_first"
    );
    success(
        root,
        &[
            "legacy",
            "backup",
            "target.json",
            "migration.json",
            "selected.bin",
        ],
    );
    let report = report(root, "migration.json");
    assert_eq!(report["rows"][0]["target"], "VK-1");
    assert_eq!(
        report["rows"][0]["attachments"][0]["disposition"],
        "selected"
    );
    assert!(!report.to_string().contains("Private text"));
    rejected(
        root,
        &["inventory", "backup", "backup/blocked.json"],
        "outside the source backup",
    );
    assert!(!root.join("backup/blocked.json").exists());
    assert_eq!(fs::read_to_string(bundle.join("tasks.json")).unwrap(), raw);
    fs::write(root.join("selected.bin"), b"bad").unwrap();
    rejected(
        root,
        &[
            "legacy",
            "backup",
            "target.json",
            "invalid.json",
            "selected.bin",
        ],
        "checksum mismatch",
    );
    assert!(!root.join("invalid.json").exists());
    fs::remove_file(bundle.join("notifications.json")).unwrap();
    rejected(
        root,
        &["inventory", "backup", "invalid.json"],
        "all 40 table files",
    );
}

#[test]
fn personal_verifies_a_reference_js_checksum_and_refuses_corruption() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path();
    // SHA-256 calculated by the standalone JS format over JSON.stringify.
    let exact = br#"{"format":"veritas-personal-backup","version":1,"created":"2026-01-01T00:00:00.000Z","state":{"workspace":"fixture-personal","personal":true,"slot":0,"accounts":[{"id":"owner","name":"Owner","role":"owner"}],"revision":1,"version":0,"invites":[],"engines":[],"shared":{"projects":["Synthetic"],"types":["Task"],"tasks":[],"messages":[],"templates":[],"views":[],"alerts":[],"prefs":{"10":1e-7,"2":1e21}},"journal":[]},"sha256":"3a50d7c93d33f94398b436ce15df30176831586abc3a1c9df33ad843ada2b32e"}"#;
    fs::write(root.join("valid.json"), exact).unwrap();
    success(root, &["personal", "valid.json", "report.json"]);
    let checked = report(root, "report.json");
    assert_eq!(checked["sourceWorkspace"], "fixture-personal");
    assert_eq!(checked["restored"], false);
    let changed = std::str::from_utf8(exact)
        .unwrap()
        .replace("Synthetic", "Tampered");
    fs::write(root.join("corrupt.json"), changed).unwrap();
    rejected(
        root,
        &["personal", "corrupt.json", "failed.json"],
        "Invalid personal backup",
    );
    assert!(!root.join("failed.json").exists());
    assert_eq!(fs::read(root.join("valid.json")).unwrap(), exact);
}

#[test]
fn transfer_and_all_issue_previews_have_private_no_clobber_output() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path();
    snapshot(root);
    save(
        root,
        "transfer.json",
        &json!({"format":"veritas-work-transfer","version":1,"source":"another",
        "projects":["Incoming"],"tasks":[{"id":25,"project":0,"title":"Work","type":"Task","date":"","area":"",
            "stage":2,"description":"should stay private","checks":[],"links":[],"approved":"private old approval"}]}),
    );
    success(
        root,
        &["transfer", "transfer.json", "target.json", "map.json"],
    );
    let checked = report(root, "map.json");
    assert_eq!(checked["rows"][0]["source"], 25);
    assert_eq!(checked["rows"][0]["target"], 1);
    assert_eq!(checked["rows"][0]["stage"], 0);
    assert!(!checked.to_string().contains("should stay private"));
    let unchanged = fs::read(root.join("map.json")).unwrap();
    let jira = b"Label,Key\nTest,X-1\nTest again,X-1\n";
    fs::write(root.join("jira.csv"), jira).unwrap();
    success(
        root,
        &[
            "issues",
            "jira",
            "jira.csv",
            "target.json",
            "0",
            "jira.json",
            "--columns",
            "1",
            "0",
        ],
    );
    assert_eq!(report(root, "jira.json")["duplicates"], 1);
    fs::write(root.join("linear.csv"), b"ID,Title\nX-1,Linear title").unwrap();
    success(
        root,
        &[
            "issues",
            "linear",
            "linear.csv",
            "target.json",
            "0",
            "linear.json",
        ],
    );
    assert_eq!(report(root, "linear.json")["new"], 1);
    fs::write(
        root.join("github.json"),
        br#"[{"number":1,"title":"Issue"},{"number":2,"title":"PR","pull_request":{}}]"#,
    )
    .unwrap();
    success(
        root,
        &[
            "issues",
            "github",
            "github.json",
            "target.json",
            "0",
            "github-report.json",
            "--repository",
            "sample/repo",
        ],
    );
    assert_eq!(report(root, "github-report.json")["errors"], 1);
    rejected(
        root,
        &["transfer", "transfer.json", "target.json", "map.json"],
        "Existing files were preserved",
    );
    symlink("uncreated-original", root.join("linked-report.json")).unwrap();
    rejected(
        root,
        &[
            "transfer",
            "transfer.json",
            "target.json",
            "linked-report.json",
        ],
        "Existing files were preserved",
    );
    symlink("jira.csv", root.join("linked-source.csv")).unwrap();
    rejected(
        root,
        &[
            "issues",
            "jira",
            "linked-source.csv",
            "target.json",
            "0",
            "blocked.json",
        ],
        "readable regular file",
    );
    assert!(!root.join("blocked.json").exists());
    assert!(!root.join("uncreated-original").exists());
    assert_eq!(fs::read(root.join("map.json")).unwrap(), unchanged);
    assert_eq!(fs::read(root.join("jira.csv")).unwrap(), jira);
}

#[test]
fn a_short_write_discards_staging_and_concurrent_report_writers_cannot_clobber() {
    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path();
    snapshot(root);
    let issues = (1..=30).fold(String::from("ID,Title\n"), |mut csv, id| {
        csv.push_str(&format!("LK-{id},{}\n", "Synthetic task label ".repeat(10)));
        csv
    });
    fs::write(root.join("issues.csv"), issues).unwrap();
    let call = [
        "migration",
        "issues",
        "linear",
        "issues.csv",
        "target.json",
        "0",
        "report.json",
    ];
    let limited = Command::new("/bin/sh")
        .args(["-c", "trap '' XFSZ; ulimit -f 1; exec \"$@\"", "fixture"])
        .arg(env!("CARGO_BIN_EXE_vk"))
        .args(call)
        .env_clear()
        .current_dir(root)
        .output()
        .unwrap();
    assert!(!limited.status.success());
    assert!(
        String::from_utf8_lossy(&limited.stderr).contains("Could not write the private report")
    );
    assert!(!root.join("report.json").exists());
    assert_eq!(fs::read_dir(root).unwrap().count(), 2);
    let winners = std::thread::scope(|scope| {
        let first = scope.spawn(|| run(root, &call[1..]));
        let second = scope.spawn(|| run(root, &call[1..]));
        [first.join().unwrap(), second.join().unwrap()]
            .into_iter()
            .filter(|output| output.status.success())
            .count()
    });
    assert_eq!(winners, 1);
    assert_eq!(report(root, "report.json")["new"], 30);
    assert_eq!(fs::read_dir(root).unwrap().count(), 3);
}
