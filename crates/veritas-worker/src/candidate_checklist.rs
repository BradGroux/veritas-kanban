use std::{
    fs,
    io::Write,
    path::Path,
    process::{Command, Stdio},
    time::Duration,
};

use super::{Capabilities, PYTHON, now, run_checklist_command, run_reviewed_checklist, run_stdio};
use serde_json::{Value, json};
use uuid::Uuid;
use veritas_storage::{
    Store,
    task::{
        Save, TaskError,
        connections::{CHECKLIST_READER, Owner, approved_checklist_adapter},
        jobs::Input,
    },
};

const SESSION: &str = "synthetic-checklist-owner-session";
const TEXT: &str = "- [ ] Check the terms\n- [x] Set prices\n* [ ] Check stock";
const FROZEN: &str = include_str!("../../../docs/v7/rust/reference/traces.json");

// A separate inert peer receives the real worker packet over stdin. It emits
// either a late result after the fixture releases it or an over-limit answer.
const PEER: &str = r#"
import json, pathlib, sys, time
root = pathlib.Path(sys.argv[1])
ticket = json.load(sys.stdin)
with (root / "dispatch").open("x") as marker:
    json.dump(ticket, marker)
if sys.argv[2] == "late":
    until = time.monotonic() + 30
    while not (root / "release").is_file():
        assert time.monotonic() < until
        time.sleep(0.01)
    output = "Late result"
else:
    output = "é" * 8001
print(json.dumps({"attempt": ticket["attempt"], "output": output}), flush=True)
(root / "output-bytes").write_text(str(len(output.encode("utf-8"))))
"#;

fn controlled_peer(root: &Path, mode: &str) -> tokio::process::Command {
    let mut command = tokio::process::Command::new(PYTHON);
    command
        .args(["-I", "-S", "-c", PEER])
        .arg(root)
        .arg(mode)
        .current_dir(root)
        .env_clear();
    command
}

async fn wait_for_dispatch(root: &Path) {
    // A busy computer can take seconds to start Python.
    for _ in 0..2000 {
        if fs::read(root.join("dispatch"))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            .is_some()
        {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("The inert checklist peer did not receive its packet");
}

fn observed_dispatch(root: &Path, job: Uuid, input: &Value) -> u32 {
    let ticket: Value = serde_json::from_slice(&fs::read(root.join("dispatch")).unwrap()).unwrap();
    assert_eq!(
        ticket,
        json!({"command":"execute","attempt":job,"input":input})
    );
    // The peer opens this marker with exclusive creation. A second invocation
    // cannot silently overwrite the first packet.
    1
}

fn builtin(packet: Value) -> Value {
    let mut output = Vec::new();
    run_stdio(packet.to_string().as_bytes(), &mut output).unwrap();
    serde_json::from_slice(&output).unwrap()
}

fn installed_profile() -> Value {
    let adapter =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/v7/examples/open_items.py");
    assert!(approved_checklist_adapter(&adapter));
    let mut child = Command::new(PYTHON)
        .args(["-I", "-S"])
        .arg(adapter)
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("installed checklist adapter requires /usr/bin/python3");
    child
        .stdin
        .take()
        .unwrap()
        .write_all(br#"{"command":"discover"}"#)
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    serde_json::from_slice(&output.stdout).unwrap()
}

#[derive(Clone, Copy)]
enum Mode {
    Builtin,
    Independent,
    Cancel,
    Oversize,
}

impl Mode {
    fn scenario(self) -> &'static str {
        match self {
            Self::Builtin => "worker-builtin",
            Self::Independent => "worker-independent-stdio",
            Self::Cancel => "worker-cancel",
            Self::Oversize => "worker-oversize",
        }
    }
}

async fn capture(mode: Mode, pause_all: bool) -> Value {
    let directory = tempfile::tempdir().unwrap();
    let store = Store::open(directory.path()).unwrap();
    store.preview_workspace().unwrap();
    let start = now();
    let owner = store
        .preview_setup_with_recovery(
            "fixture",
            "Fixture",
            "fixture passphrase",
            "fixture recovery",
            SESSION,
            start,
            start + 600_000,
        )
        .unwrap();
    store.preview_save(owner.id, SESSION, now(), Save {
        revision: 1, version: 0, name: owner.name, mutation: Uuid::new_v4(),
        data: json!({"projects":["Launch"],"types":["Writing"],"tasks":[],"messages":[],"templates":[]}),
    }).unwrap();
    let identity = Owner {
        id: owner.id,
        session: SESSION.into(),
    };
    let mut events = Vec::new();
    let (profile, routes) = if matches!(mode, Mode::Independent) {
        (installed_profile(), vec![CHECKLIST_READER.to_owned()])
    } else {
        (builtin(json!({"command":"discover"})), vec![])
    };
    let capabilities: Capabilities = serde_json::from_value(profile.clone()).unwrap();
    events.push(json!({"operation":"discover","status":capabilities.version,"profile":profile}));

    let call = |input| store.preview_connection_owner_with_routes(&identity, input, now(), &routes);
    let grant = call(
        json!({"command":"addWorker","worker":capabilities.name,"project":0,"label":"Launch"}),
    )
    .unwrap();
    let grant_id: Uuid = serde_json::from_value(grant["grantId"].clone()).unwrap();
    let manage = |command| call(json!({"command":command,"grantId":grant_id})).unwrap();
    assert_eq!(manage("resume")["state"], "active");
    let input = json!({"action":"checklist.open","text":TEXT});
    let preview =
        call(json!({"command":"previewWorker","grantId":grant_id,"input":input})).unwrap();
    assert_eq!(preview["profile"], profile);
    // The HTTP boundary normally passes its stored confirmation to this layer.
    // Bind the actual preview's one-use fingerprint and expiry directly here.
    let run = json!({"command":"runWorker","grantId":grant_id,"id":Uuid::new_v4(),"input":input,
        "_workerConfirmation":{"fingerprint":preview["consent"],"expires":preview["until"]}});
    let mut changed = run.clone();
    changed["input"]["text"] = json!("Changed");
    let error = call(changed).expect_err("changed input cannot reuse approval");
    assert!(matches!(error, TaskError::AccountChanged(_)));
    events.push(json!({"operation":"deny changed input after consent","status":"Error","error":error.to_string()}));
    assert_eq!(manage("inspect")["used"], 0);
    assert_eq!(manage("requests")["entries"], json!([]));

    let admission = call(run.clone()).unwrap();
    let job: Uuid = serde_json::from_value(admission["job"]["id"].clone()).unwrap();
    let generation = admission["_generation"].as_i64().unwrap();
    let deadline = admission["job"]["deadline"].as_i64().unwrap();
    let read = || {
        let history = manage("requests");
        let entries = history["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 1);
        entries[0].clone()
    };
    let running = read();
    assert_eq!(running, admission["job"]);
    events.push(json!({"operation":"progress","status":running["status"]}));
    let active = || {
        store
            .preview_connection_worker_active(&identity, grant_id, job, generation, now())
            .unwrap()
    };
    assert!(active());
    let packet = admission.get("_workerPayload").unwrap();
    assert_eq!(packet, &input);
    let (output, dispatches) = match mode {
        Mode::Builtin => {
            let answer = builtin(json!({"command":"execute","input":packet,"attempt":job}));
            assert_eq!(answer["attempt"], job.to_string());
            (Some(answer["output"].as_str().unwrap().to_owned()), 1)
        }
        Mode::Independent => {
            let work: Input = serde_json::from_value(packet.clone()).unwrap();
            let monitor = async {
                while active() {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            };
            let output = run_reviewed_checklist(job, work, deadline, monitor)
                .await
                .unwrap();
            (Some(output), 1)
        }
        Mode::Cancel => {
            let work: Input = serde_json::from_value(packet.clone()).unwrap();
            let root = tempfile::tempdir().unwrap();
            let task = run_checklist_command(
                controlled_peer(root.path(), "late"),
                job,
                work,
                deadline,
                std::future::pending(),
            );
            let pause_and_resume = async {
                wait_for_dispatch(root.path()).await;
                if pause_all {
                    assert_eq!(manage("pauseAll")["paused"], true);
                    assert_eq!(manage("resumeAll")["paused"], false);
                } else {
                    assert_eq!(manage("pause")["state"], "paused");
                    assert_eq!(manage("resume")["state"], "active");
                }
                assert!(!active(), "resume cannot revive the stopped worker attempt");
                assert_eq!(read()["status"], "uncertain");
                fs::write(root.path().join("release"), "").unwrap();
            };
            let (late, ()) = tokio::join!(task, pause_and_resume);
            // Let the already running peer return a late result. Admission
            // and finish must remain fenced even if supervision missed pause.
            assert_eq!(late.as_deref(), Some("Late result"));
            (late, observed_dispatch(root.path(), job, packet))
        }
        Mode::Oversize => {
            let work: Input = serde_json::from_value(packet.clone()).unwrap();
            let root = tempfile::tempdir().unwrap();
            let output = run_checklist_command(
                controlled_peer(root.path(), "oversize"),
                job,
                work,
                deadline,
                std::future::pending(),
            )
            .await;
            let bytes: u32 = fs::read_to_string(root.path().join("output-bytes"))
                .unwrap()
                .parse()
                .unwrap();
            assert_eq!(bytes, capabilities.max_bytes + 2);
            assert!(
                output.is_none(),
                "the worker supervisor must reject the wire response"
            );
            (output, observed_dispatch(root.path(), job, packet))
        }
    };
    let finished = store
        .preview_connection_worker_finish(&identity, grant_id, job, generation, output, now())
        .unwrap();
    assert!(!active());
    if matches!(mode, Mode::Cancel) {
        assert!(
            finished.get("output").is_none(),
            "discard late output after pause"
        );
    }
    let terminal = read();
    assert_eq!(terminal, finished["job"]);
    events.push(json!({"operation":"progress","status":terminal["status"]}));
    let bound = [&running, &terminal]
        .into_iter()
        .all(|receipt| receipt["id"] == job.to_string());
    events.push(
        json!({"operation":"read terminal receipt","status":terminal["status"],
        "progressBoundToAttempt":bound,"output":finished["output"],"dispatches":dispatches}),
    );

    // Replay the exact request, including its original consent and ID.
    let replay = call(run).unwrap();
    assert!(
        replay.get("_workerPayload").is_none(),
        "replay cannot make another dispatch"
    );
    let same_receipt = replay["job"]["id"] == terminal["id"];
    assert_eq!(replay["job"], terminal);
    assert_eq!(read(), terminal);
    events.push(json!({"operation":"retry terminal receipt","status":replay["job"]["status"],
        "sameReceipt":same_receipt,"output":replay["output"],"dispatches":dispatches,"used":manage("inspect")["used"]}));
    json!({"source":"issue:2482","surface":"worker","scenario":mode.scenario(),"events":events})
}

#[tokio::test]
async fn candidate_checklist_matches_four_frozen_worker_traces() {
    let frozen: Vec<Value> = serde_json::from_str(FROZEN).unwrap();
    let mut observed = Vec::new();
    for mode in [
        Mode::Builtin,
        Mode::Independent,
        Mode::Cancel,
        Mode::Oversize,
    ] {
        let actual = capture(mode, false).await;
        let expected = frozen
            .iter()
            .find(|row| {
                row["source"] == "issue:2482"
                    && row["surface"] == "worker"
                    && row["scenario"] == mode.scenario()
            })
            .unwrap();
        assert_eq!(&actual, expected, "{}", mode.scenario());
        observed.push(actual);
    }
    println!("CANDIDATE_WORKER_TRACES {}", json!(observed));
}

#[tokio::test]
async fn candidate_checklist_global_pause_keeps_the_late_result_uncertain_after_resume() {
    let actual = capture(Mode::Cancel, true).await;
    assert_eq!(actual["events"][4]["status"], "uncertain");
    assert!(actual["events"][4]["output"].is_null());
    assert_eq!(actual["events"][5]["dispatches"], 1);
}
