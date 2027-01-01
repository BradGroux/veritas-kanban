#![forbid(unsafe_code)]

//! Supervision for the fixed VERITAS worker operations.

pub mod coding;
pub mod providers;

use std::{
    io::{self, Read, Write},
    path::Path,
    process::Stdio,
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, Command},
    sync::{Mutex, Semaphore, SemaphorePermit},
    task::AbortHandle,
    time::Instant,
};
use uuid::Uuid;
use veritas_storage::{
    Error as StoreError, Store,
    task::{
        TaskError,
        jobs::{
            Action, Input, MAX_INPUT_UNITS, MAX_OUTPUT_BYTES, MAX_PARALLEL, Outcome, Packet,
            Receipt, VERSION, WorkerAuth, WorkerKind,
        },
    },
};

const PYTHON: &str = "/usr/bin/python3";
const CHECKLIST_ADAPTER: &str = include_str!("../../../docs/v7/examples/open_items.py");
const INVALID: TaskError = TaskError::InvalidInput("Worker operation unavailable.");
const STORAGE_UNAVAILABLE: TaskError = TaskError::Storage(StoreError::StoreUnavailable);
const PROTOCOL_LIMIT: u64 = 100_000;
static LOCAL_DISPATCH: Semaphore = Semaphore::const_new(MAX_PARALLEL as usize);

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Capabilities {
    pub name: String,
    pub version: u32,
    pub actions: [Action; 1],
    pub cancel: bool,
    pub max_bytes: u32,
    pub cents: u32,
}

pub fn capabilities(kind: WorkerKind) -> Capabilities {
    let name = match kind {
        WorkerKind::Builtin => "Open items",
        WorkerKind::Python => "Checklist reader",
        WorkerKind::Remote => "Remote checklist worker",
    };
    Capabilities {
        name: name.to_owned(),
        version: VERSION,
        actions: [Action::ChecklistOpen],
        cancel: true,
        max_bytes: MAX_OUTPUT_BYTES,
        cents: 0,
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "command", rename_all = "lowercase", deny_unknown_fields)]
enum CommandV1 {
    Discover {},
    Execute { attempt: Uuid, input: Input },
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Answer {
    attempt: Uuid,
    output: String,
}

fn whitespace(character: char) -> bool {
    (character.is_whitespace() && character != '\u{0085}') || character == '\u{feff}'
}

pub fn open_items(text: &str) -> String {
    text.split('\n')
        .filter_map(|line| {
            let check = line.trim_start_matches(' ');
            let tail = check
                .strip_prefix("- [ ] ")
                .or_else(|| check.strip_prefix("* [ ] "))?
                .trim_start_matches(' ');
            tail.chars()
                .next()
                .is_some_and(|character| !whitespace(character))
                .then(|| line.trim_matches(whitespace))
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn run_stdio(mut input: impl Read, mut output: impl Write) -> io::Result<()> {
    let invalid = || io::Error::new(io::ErrorKind::InvalidData, "Unsupported worker request.");
    let mut bytes = Vec::new();
    input
        .by_ref()
        .take(PROTOCOL_LIMIT + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > PROTOCOL_LIMIT {
        return Err(invalid());
    }
    let request = serde_json::from_slice::<CommandV1>(&bytes).map_err(|_| invalid())?;
    let data = match request {
        CommandV1::Discover {} => serde_json::to_vec(&capabilities(WorkerKind::Builtin)),
        CommandV1::Execute { attempt, input }
            if !input.text.is_empty() && input.text.encode_utf16().count() <= MAX_INPUT_UNITS =>
        {
            let output = open_items(&input.text);
            if output.len() > MAX_OUTPUT_BYTES as usize {
                return Err(invalid());
            }
            serde_json::to_vec(&Answer { attempt, output })
        }
        CommandV1::Execute { .. } => return Err(invalid()),
    }
    .map_err(|_| invalid())?;
    output.write_all(&data)?;
    output.write_all(b"\n")
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .try_into()
        .unwrap_or(i64::MAX)
}

/// Process one eligible job in the operator process. Remote workers use the
/// store's authenticated protocol and are never launched by this entry point.
pub async fn run_next(store: &Store, auth: WorkerAuth<'_>) -> Result<Option<Receipt>, TaskError> {
    let WorkerAuth::Local {
        workspace,
        worker,
        kind,
    } = auth
    else {
        return Err(INVALID);
    };
    if kind == WorkerKind::Remote {
        return Err(INVALID);
    }
    let Some(dispatch) = Dispatch::new(
        store,
        WorkerAuth::Local {
            workspace,
            worker,
            kind,
        },
        &LOCAL_DISPATCH,
    ) else {
        return Ok(None);
    };
    let Some(packet) = dispatch
        .db(|store, auth| store.job_claim(auth, now()))
        .await?
    else {
        return Ok(None);
    };
    let lease = packet.lease.clone();
    if kind == WorkerKind::Python && !Path::new(PYTHON).is_file() {
        return dispatch
            .db(move |store, auth| store.job_unavailable(auth, now(), &lease))
            .await
            .map(Some);
    }
    dispatch
        .db(move |store, auth| store.job_begin(auth, now(), &lease))
        .await?;
    let outcome = match kind {
        WorkerKind::Builtin if !remaining(&packet).is_zero() => Outcome::Succeeded {
            output: open_items(&packet.request.input.text),
            cents: 0,
        },
        WorkerKind::Python => process(&dispatch, &packet).await,
        _ => Outcome::Uncertain,
    };
    dispatch
        .db(move |store, auth| store.job_finish(auth, now(), &packet.lease, outcome))
        .await
        .map(Some)
}

struct Dispatch {
    store: Store,
    auth: WorkerAuth<'static>,
    slot: Arc<Mutex<SemaphorePermit<'static>>>,
}

impl Dispatch {
    fn new(store: &Store, auth: WorkerAuth<'static>, slots: &'static Semaphore) -> Option<Self> {
        Some(Self {
            store: store.clone(),
            auth,
            slot: Arc::new(Mutex::new(slots.try_acquire().ok()?)),
        })
    }

    async fn db<T: Send + 'static>(
        &self,
        operation: impl FnOnce(&Store, WorkerAuth<'static>) -> Result<T, TaskError> + Send + 'static,
    ) -> Result<T, TaskError> {
        let slot = self.slot.clone().lock_owned().await;
        let store = self.store.clone();
        let auth = self.auth;
        let task = tokio::task::spawn_blocking(move || {
            // A detached SQLite call still owns its slot until it exits.
            let _slot = slot;
            operation(&store, auth)
        });
        let _abort_if_pending = AbortPending(task.abort_handle());
        task.await.map_err(|_| STORAGE_UNAVAILABLE)?
    }
}

struct AbortPending(AbortHandle);

impl Drop for AbortPending {
    fn drop(&mut self) {
        self.0.abort();
    }
}

fn remaining(packet: &Packet) -> Duration {
    Duration::from_millis(
        packet
            .lease
            .deadline
            .saturating_sub(now())
            .clamp(0, i64::from(packet.request.limits.max_millis)) as u64,
    )
}

async fn process(dispatch: &Dispatch, packet: &Packet) -> Outcome {
    let mut command = Command::new(PYTHON);
    command
        .args(["-I", "-S", "-c", CHECKLIST_ADAPTER])
        .env_clear();
    supervise(command, packet, monitor(dispatch, packet)).await
}

async fn supervise(
    mut command: Command,
    packet: &Packet,
    stop: impl std::future::Future<Output = ()>,
) -> Outcome {
    let time_left = remaining(packet);
    if time_left.is_zero() {
        return Outcome::Uncertain;
    }
    let deadline = Instant::now() + time_left;
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let Ok(mut child) = command.spawn() else {
        return Outcome::Uncertain;
    };
    let outcome = tokio::select! {
        biased;
        _ = tokio::time::sleep_until(deadline) => Outcome::Uncertain,
        _ = stop => Outcome::Uncertain,
        result = exchange(&mut child, packet) => result.unwrap_or(Outcome::Uncertain),
    };
    if !matches!(outcome, Outcome::Succeeded { .. }) {
        let _ = child.kill().await;
    }
    outcome
}

async fn monitor(dispatch: &Dispatch, packet: &Packet) {
    loop {
        tokio::time::sleep(Duration::from_millis(50)).await;
        let lease = packet.lease.clone();
        if !matches!(
            dispatch
                .db(move |store, auth| store.job_active(auth, now(), &lease))
                .await,
            Ok(true)
        ) {
            return;
        }
    }
}

async fn exchange(child: &mut Child, packet: &Packet) -> Option<Outcome> {
    exchange_answer(
        child,
        packet.lease.attempt,
        packet.request.input.clone(),
        packet.request.limits.max_bytes,
    )
    .await
    .map(|output| Outcome::Succeeded { output, cents: 0 })
}

/// Execute only the bundled checklist adapter, with bounded input, output and time.
/// The connection transport owns consent, cancellation and its durable receipt.
pub async fn run_reviewed_checklist(
    attempt: Uuid,
    input: Input,
    deadline: i64,
    cancel: impl std::future::Future<Output = ()>,
) -> Option<String> {
    let mut command = Command::new(PYTHON);
    command
        .args(["-I", "-S", "-c", CHECKLIST_ADAPTER])
        .env_clear();
    run_checklist_command(command, attempt, input, deadline, cancel).await
}

async fn run_checklist_command(
    mut command: Command,
    attempt: Uuid,
    input: Input,
    deadline: i64,
    cancel: impl std::future::Future<Output = ()>,
) -> Option<String> {
    if !(1..=MAX_INPUT_UNITS).contains(&input.text.encode_utf16().count()) {
        return None;
    }
    let time_left = deadline.saturating_sub(now()).clamp(0, 5_000) as u64;
    if time_left == 0 {
        return None;
    }
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let output = tokio::select! {
        result=exchange_answer(&mut child,attempt,input,MAX_OUTPUT_BYTES)=>result,
        _=tokio::time::sleep(Duration::from_millis(time_left))=>None,
        _=cancel=>None,
    };
    if output.is_none() {
        let _ = child.kill().await;
    }
    output
}

async fn exchange_answer(
    child: &mut Child,
    attempt: Uuid,
    input: Input,
    max_bytes: u32,
) -> Option<String> {
    let mut send = child.stdin.take()?;
    let stdout = child.stdout.take()?;
    let json = serde_json::to_vec(&CommandV1::Execute { attempt, input }).ok()?;
    // JSON escapes use up to six encoded bytes for each raw output byte.
    let cap = u64::from(max_bytes) * 6 + 256;
    let receive = async {
        let mut bytes = Vec::new();
        stdout.take(cap + 1).read_to_end(&mut bytes).await?;
        Ok::<_, io::Error>(bytes)
    };
    let write = async move {
        send.write_all(&json).await?;
        send.shutdown().await
    };
    let (_, bytes) = tokio::try_join!(write, receive).ok()?;
    if bytes.len() as u64 > cap || !child.wait().await.ok()?.success() {
        return None;
    }
    let answer: Answer = serde_json::from_slice(&bytes).ok()?;
    if answer.attempt != attempt || answer.output.len() > max_bytes as usize {
        return None;
    }
    Some(answer.output)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use veritas_storage::task::{
        Save,
        jobs::{Lease, Limits, Owner, Status, Work},
    };

    #[test]
    fn stdio_advertises_only_reviewed_input_and_rejects_program_selection() {
        let mut answer = Vec::new();
        run_stdio(br#"{"command":"discover"}"#.as_slice(), &mut answer).unwrap();
        assert_eq!(
            serde_json::from_slice::<Capabilities>(&answer).unwrap(),
            capabilities(WorkerKind::Builtin)
        );
        let bad = br#"{"command":"discover","program":"fixture"}"#;
        assert!(run_stdio(bad.as_slice(), Vec::new()).is_err());
        let attempt = Uuid::new_v4();
        let request = serde_json::to_vec(&CommandV1::Execute {
            attempt,
            input: Input {
                action: Action::ChecklistOpen,
                text: "- [ ] Open\r\n- [x] Closed".into(),
            },
        })
        .unwrap();
        answer.clear();
        run_stdio(request.as_slice(), &mut answer).unwrap();
        let checked: Answer = serde_json::from_slice(&answer).unwrap();
        assert_eq!(checked.attempt, attempt);
        assert_eq!(checked.output, "- [ ] Open");
    }

    #[tokio::test]
    async fn a_running_child_is_stopped_at_deadline_and_on_revocation() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::open(directory.path()).unwrap();
        let workspace = store.preview_workspace().unwrap();
        let at = now();
        let actor = store
            .preview_setup_with_recovery(
                "fixture",
                "Fixture",
                "synthetic-pass",
                "synthetic-recovery",
                "synthetic-session",
                at,
                at + 60_000,
            )
            .unwrap()
            .id;
        let owner = Owner {
            actor,
            session: "synthetic-session",
        };
        store
            .preview_save(
                actor,
                owner.session,
                at,
                Save {
                    revision: 1,
                    version: 0,
                    name: "Fixture".into(),
                    mutation: Uuid::new_v4(),
                    data: json!({"projects":["Fixture"],"types":["Work"],"tasks":[],"templates":[],
                         "messages":[],"dark":false,"notify":true,"views":[],"alerts":[]}),
                },
            )
            .unwrap();
        store.job_set_paused(owner, at, false).unwrap();
        let worker = store
            .job_enroll(owner, at, WorkerKind::Builtin, None)
            .unwrap();
        let auth = WorkerAuth::Local {
            workspace,
            worker,
            kind: WorkerKind::Builtin,
        };
        static TEST_DISPATCH: Semaphore = Semaphore::const_new(1);
        let dispatch = Dispatch::new(&store, auth, &TEST_DISPATCH).unwrap();
        let mut input = Work {
            project: 0,
            task: None,
            edition: 1,
            worker,
            input: Input {
                action: Action::ChecklistOpen,
                text: "- [ ] Fixture".into(),
            },
            limits: Limits {
                max_bytes: 16_000,
                max_millis: 200,
                max_cents: 0,
            },
            coding: None,
        };
        for revoke in [false, true] {
            if revoke {
                input.limits.max_millis = 5_000;
            }
            let preview = store.job_preview(owner, now(), input.clone()).unwrap();
            let receipt = store
                .job_submit(owner, now(), preview.consent, Uuid::new_v4(), input.clone())
                .unwrap();
            let packet = store.job_claim(auth, now()).unwrap().unwrap();
            store.job_begin(auth, now(), &packet.lease).unwrap();
            let mut command = Command::new("/bin/sleep");
            command.env_clear().arg("30");
            let start = tokio::time::Instant::now();
            let stopped = monitor(&dispatch, &packet);
            let outcome = if revoke {
                let cancel = async {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                    store.job_revoke(owner, now(), worker).unwrap();
                };
                tokio::join!(supervise(command, &packet, stopped), cancel).0
            } else {
                supervise(command, &packet, stopped).await
            };
            assert_eq!(outcome, Outcome::Uncertain);
            assert!(start.elapsed() < Duration::from_secs(3));
            if !revoke {
                assert_eq!(
                    store
                        .job_finish(auth, now(), &packet.lease, outcome)
                        .unwrap()
                        .status,
                    Status::Uncertain
                );
            }
            assert_eq!(
                store.job_status(owner, now(), receipt.id).unwrap().status,
                Status::Uncertain
            );
        }
    }

    #[tokio::test]
    async fn deadline_and_dropped_dispatch_do_not_wait_for_busy_storage() {
        static TEST_DISPATCH: Semaphore = Semaphore::const_new(1);
        let directory = tempfile::tempdir().unwrap();
        let store = Store::open(directory.path()).unwrap();
        let workspace = Uuid::new_v4();
        let worker = Uuid::new_v4();
        let auth = WorkerAuth::Local {
            workspace,
            worker,
            kind: WorkerKind::Builtin,
        };
        let dispatch = Dispatch::new(&store, auth, &TEST_DISPATCH).unwrap();
        let (entered, mut started) = tokio::sync::oneshot::channel();
        let (release, blocked) = std::sync::mpsc::channel();
        let contend = async {
            let _ = dispatch
                .db(move |_, _| {
                    entered.send(()).unwrap();
                    blocked.recv_timeout(Duration::from_secs(3)).unwrap();
                    Ok(())
                })
                .await;
        };
        let packet = Packet {
            lease: Lease {
                version: VERSION,
                workspace,
                worker,
                run: Uuid::new_v4(),
                attempt: Uuid::new_v4(),
                generation: 1,
                deadline: now() + 200,
            },
            request: Work {
                project: 0,
                task: None,
                edition: 1,
                worker,
                input: Input {
                    action: Action::ChecklistOpen,
                    text: "- [ ] Fixture".into(),
                },
                limits: Limits {
                    max_millis: 200,
                    max_bytes: MAX_OUTPUT_BYTES,
                    max_cents: 0,
                },
                coding: None,
            },
        };
        let mut command = Command::new("/bin/sleep");
        command.env_clear().arg("30");
        assert_eq!(
            supervise(command, &packet, contend).await,
            Outcome::Uncertain
        );
        assert_eq!(
            started.try_recv(),
            Ok(()),
            "Storage entered before the deadline"
        );
        let (called, mut follow_up) = tokio::sync::oneshot::channel();
        let pending = dispatch.db(move |_, _| {
            called.send(()).unwrap();
            Ok(())
        });
        assert!(
            tokio::time::timeout(Duration::from_millis(25), pending)
                .await
                .is_err()
        );
        drop(dispatch);
        assert!(Dispatch::new(&store, auth, &TEST_DISPATCH).is_none());
        release
            .send(())
            .expect("The blocking call outlived the expired child");
        let _available = tokio::time::timeout(Duration::from_secs(1), TEST_DISPATCH.acquire())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            follow_up.try_recv(),
            Err(tokio::sync::oneshot::error::TryRecvError::Closed)
        );
    }
}

#[cfg(test)]
mod candidate_checklist;
