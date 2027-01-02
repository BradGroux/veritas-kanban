use std::{
    fs,
    net::{Ipv4Addr, TcpListener},
    path::Path,
    process::{Command, Output},
};

use serde_json::{Value, json};
use uuid::Uuid;

const COMPARISONS: &str = include_str!("../../../docs/v7/examples/agent-comparison.json");
const REHEARSAL: &str = include_str!("../../../docs/v7/examples/browser-rehearsal.json");

fn run(root: &Path, args: &[&str]) -> Output {
    let mut command = Command::new(env!("CARGO_BIN_EXE_vk"));
    command
        .args(args)
        .current_dir(root)
        .env_clear()
        .env("HOME", root)
        .env("PATH", "");
    if let Some(path) = std::env::var_os("VERITAS_CHROME") {
        command.env("VERITAS_CHROME", path);
    }
    command.output().unwrap()
}

fn result(root: &Path, args: &[&str]) -> Value {
    let outcome = run(root, args);
    assert!(
        outcome.status.success(),
        "{}",
        String::from_utf8_lossy(&outcome.stderr)
    );
    serde_json::from_slice(&outcome.stdout).unwrap()
}

#[test]
fn comparison_checks_exact_profiles_attempts_and_unknown_cost_without_writes() {
    let workspace = tempfile::tempdir().unwrap();
    let root = workspace.path();
    fs::write(root.join("cases.json"), COMPARISONS).unwrap();
    let report = result(root, &["compare-agents", "cases.json"]);
    assert_eq!(report[0]["complete"], true);
    assert_eq!(report[1]["complete"], false);
    assert_eq!(report[1]["checks"][1]["actualCents"], Value::Null);
    assert_eq!(report[1]["checks"][1]["passed"], false);
    assert_eq!(report[0]["checks"][2]["expected"], "price * count");
    assert!(!root.join(".veritas-browser-work").exists());
    let mut altered: Value = serde_json::from_str(COMPARISONS).unwrap();
    altered[0]["results"][1]["input"] = json!("Synthetic unrelated prompt");
    fs::write(root.join("cases.json"), altered.to_string()).unwrap();
    let rejected = run(root, &["compare-agents", "cases.json"]);
    assert!(!rejected.status.success());
    assert!(rejected.stdout.is_empty());
    assert!(
        String::from_utf8_lossy(&rejected.stderr).contains("configuration and attempt for writing")
    );
    assert!(
        fs::read_to_string(root.join("cases.json"))
            .unwrap()
            .contains("Synthetic unrelated prompt")
    );
}

fn have_chrome() -> bool {
    std::env::var_os("VERITAS_CHROME").is_some()
        || [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/usr/bin/google-chrome",
            "/usr/bin/google-chrome-stable",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
        ]
        .iter()
        .any(|path| Path::new(path).is_file())
}

#[test]
fn rehearsal_confirms_each_origin_and_recovers_pending_without_replaying() {
    if !have_chrome() {
        eprintln!("Chrome unavailable; browser fixture requires a local Chrome executable.");
        return;
    }
    let workspace = tempfile::tempdir().unwrap();
    let root = workspace.path();
    let mut bundle: Value = serde_json::from_str(REHEARSAL).unwrap();
    bundle["pages"]["http://127.0.0.1:9012"] = json!("<button>Send to review</button>");
    fs::write(root.join("fixture.json"), bundle.to_string()).unwrap();
    let first = result(root, &["rehearse", "fixture.json"]);
    let key = first["key"].as_str().unwrap();
    assert_eq!(first["step"]["control"], "Save brief");
    assert!(!first.to_string().contains("onclick"));
    assert_eq!(
        result(root, &["rehearse", "fixture.json", "--confirm", key]),
        json!({"status":"verified","completed":1})
    );
    let second = result(root, &["rehearse", "fixture.json", "--confirm", key]);
    assert_eq!(second["status"], "confirm");
    assert_eq!(second["step"]["control"], "Send to review");
    let key = second["key"].as_str().unwrap();
    let pending = result(root, &["rehearse", "fixture.json", "--confirm", key]);
    assert_eq!(pending["status"], "uncertain");
    assert_eq!(
        result(root, &["rehearse", "fixture.json", "--confirm", key]),
        pending
    );
    bundle["pages"]["http://127.0.0.1:9012"] = json!("<p>Review requested</p>");
    fs::write(root.join("fixture.json"), bundle.to_string()).unwrap();
    let recovered = json!({"status":"complete","completed":2});
    assert_eq!(result(root, &["rehearse", "fixture.json"]), recovered);
    assert_eq!(
        result(root, &["rehearse", "fixture.json", "--confirm", key]),
        recovered
    );
    bundle["plan"]["steps"][1]["expected"] = json!("Changed");
    fs::write(root.join("fixture.json"), bundle.to_string()).unwrap();
    let denied = run(root, &["rehearse", "fixture.json"]);
    assert!(!denied.status.success());
    assert!(String::from_utf8_lossy(&denied.stderr).contains("plan changed"));
    let receipt = fs::read(root.join(".veritas-browser-work/receipts.sqlite")).unwrap();
    assert!(!String::from_utf8_lossy(&receipt).contains("onclick"));
}

#[test]
fn rehearsal_stops_at_private_fields_or_attempted_network_navigation() {
    if !have_chrome() {
        eprintln!("Chrome unavailable; browser fixture requires a local Chrome executable.");
        return;
    }
    let workspace = tempfile::tempdir().unwrap();
    let root = workspace.path();
    let gate = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    gate.set_nonblocking(true).unwrap();
    let mut bundle: Value = serde_json::from_str(REHEARSAL).unwrap();
    bundle["plan"]["id"] = json!(Uuid::new_v4());
    bundle["pages"]["http://127.0.0.1:9011"] =
        json!("<input type=password value='fixture-private'><button>Save brief</button>");
    fs::write(root.join("fixture.json"), bundle.to_string()).unwrap();
    let denied = run(root, &["rehearse", "fixture.json"]);
    assert!(!denied.status.success());
    assert!(denied.stdout.is_empty());
    let err = String::from_utf8_lossy(&denied.stderr);
    assert!(err.contains("sign-in"), "{err}");
    assert!(!err.contains("fixture-private"));
    let destination = gate.local_addr().unwrap();
    bundle["pages"]["http://127.0.0.1:9011"] = json!(format!(
        "<img src='http://{destination}/blocked'><button>Save brief</button>"
    ));
    fs::write(root.join("fixture.json"), bundle.to_string()).unwrap();
    let blocked = run(root, &["rehearse", "fixture.json"]);
    assert!(!blocked.status.success());
    assert!(blocked.stdout.is_empty());
    let err = String::from_utf8_lossy(&blocked.stderr);
    assert!(err.contains("Unexpected destination"), "{err}");
    assert!(matches!(gate.accept(),Err(error) if error.kind()==std::io::ErrorKind::WouldBlock));
}

#[test]
fn audit_compare_reports_a_row_changed_in_the_file() {
    let workspace = tempfile::tempdir().unwrap();
    let root = workspace.path();
    let data = root.join("data");
    let store = veritas_storage::Store::open(&data).unwrap();
    store.preview_workspace().unwrap();
    store
        .preview_setup_with_recovery("owner", "Owner", "hash", "recovery", "session", 1, 100)
        .unwrap();
    let vk = |args: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_vk"))
            .args(args)
            .current_dir(root)
            .env_clear()
            .env("VERITAS_DATA", &data)
            .output()
            .unwrap()
    };
    assert!(
        vk(&["operator", "audit", "digest", "digest.json"])
            .status
            .success()
    );
    assert!(vk(&["audit", "compare", "digest.json"]).status.success());
    rusqlite::Connection::open(data.join("veritas-rust.sqlite"))
        .unwrap()
        .execute_batch(
            "DROP TRIGGER identity_audit_update; UPDATE identity_audit SET at=at+1 WHERE action='setup';",
        )
        .unwrap();
    let found = vk(&["audit", "compare", "digest.json"]);
    assert_eq!(found.status.code(), Some(2));
    let report: Value = serde_json::from_slice(&found.stdout).unwrap();
    assert_eq!(report["matches"], false);
    assert_eq!(report["history"]["access"]["changed"]["count"], 1);
}
