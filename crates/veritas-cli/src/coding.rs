//! Local operator entry points. All stored authorizations stay in private scratch.
use serde_json::{Value, json};
use std::{
    ffi::OsString,
    io::{self, IsTerminal, Read, Write},
    path::Path,
};
use tokio::{
    runtime::Builder,
    signal::unix::{SignalKind, signal},
};
use uuid::Uuid;
use veritas_worker::coding::{
    self, ApplyState, Assignment, Cancellation, MacAction, MacActionReply, Preflight, Scratch,
    Tooling,
};

pub const HELP: &str = "Usage: vk worker coding preflight < ASSIGNMENT.json
       vk worker coding authorize SCRATCH < REVIEW.json
       vk worker coding run SCRATCH ATTEMPT < PATCH
       vk worker coding run-mac SCRATCH ATTEMPT < RESULT.json
       vk worker coding plan-mac
       vk worker coding launch-mac SCRATCH ATTEMPT ACTION_SHA256 < ASSIGNMENT.json
       vk worker coding inspect SCRATCH ATTEMPT
       vk worker coding approve SCRATCH ATTEMPT EVIDENCE_SHA256 REVIEWER
       vk worker coding apply SCRATCH ATTEMPT EVIDENCE_SHA256
       vk worker coding recover SCRATCH ATTEMPT
       vk worker coding reconcile SCRATCH ATTEMPT EVIDENCE_SHA256";

const MAX_JSON: usize = 262_144;
const INPUT_ERROR: &str = "Provide one valid coding record on standard input.";
const BAD_ID: &str = "Use a full nonzero UUID for the attempt and reviewer.";
const BAD_DIGEST: &str = "Use the exact lowercase SHA-256 shown in the evidence.";
const OUTPUT_ERROR: &str = "Cannot write the coding result.";

enum Command {
    Preflight(Assignment),
    Authorize {
        scratch: OsString,
        assignment: Assignment,
        review: Box<Preflight>,
    },
    Run {
        scratch: OsString,
        attempt: Uuid,
        patch: Vec<u8>,
    },
    RunMac {
        scratch: OsString,
        attempt: Uuid,
        reply: MacActionReply,
    },
    PlanMac,
    LaunchMac {
        scratch: OsString,
        attempt: Uuid,
        pin: String,
        assignment: Assignment,
    },
    Inspect {
        scratch: OsString,
        attempt: Uuid,
    },
    Approve {
        scratch: OsString,
        attempt: Uuid,
        digest: String,
        reviewer: Uuid,
    },
    Apply {
        scratch: OsString,
        attempt: Uuid,
        digest: String,
    },
    Recover {
        scratch: OsString,
        attempt: Uuid,
    },
    Reconcile {
        scratch: OsString,
        attempt: Uuid,
        digest: String,
    },
}

pub fn run(args: &[OsString]) -> Result<(), String> {
    if args.is_empty() || matches!(args,[flag] if flag=="--help" || flag=="help") {
        writeln!(io::stdout().lock(), "{HELP}").map_err(|_| OUTPUT_ERROR.to_owned())?;
        return Ok(());
    }
    let command = parse(args)?;
    let runtime = Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| "Cannot start the local coding runtime.".to_owned())?;
    let outcome = runtime.block_on(execute(command));
    let result = outcome?;
    let mut out = io::stdout().lock();
    serde_json::to_writer(&mut out, &result).map_err(|_| OUTPUT_ERROR.to_owned())?;
    out.write_all(b"\n").map_err(|_| OUTPUT_ERROR.to_owned())
}

fn parse(args: &[OsString]) -> Result<Command, String> {
    Ok(match args {
        [command] if command == "preflight" => Command::Preflight(
            serde_json::from_value(decode(input(MAX_JSON)?)?).map_err(|_| INPUT_ERROR)?,
        ),
        [command, scratch] if command == "authorize" => {
            let mut body = decode(input(MAX_JSON)?)?;
            let object = body
                .as_object_mut()
                .filter(|object| object.len() == 2)
                .ok_or(INPUT_ERROR)?;
            let assignment =
                serde_json::from_value(object.remove("assignment").ok_or(INPUT_ERROR)?)
                    .map_err(|_| INPUT_ERROR)?;
            let review = serde_json::from_value(object.remove("review").ok_or(INPUT_ERROR)?)
                .map_err(|_| INPUT_ERROR)?;
            Command::Authorize {
                scratch: scratch.clone(),
                assignment,
                review: Box::new(review),
            }
        }
        [command, scratch, attempt] if command == "run" => Command::Run {
            scratch: scratch.clone(),
            attempt: identifier(attempt)?,
            patch: input(coding::PATCH_LIMIT_BYTES)?,
        },
        [command, scratch, attempt] if command == "run-mac" => Command::RunMac {
            scratch: scratch.clone(),
            attempt: identifier(attempt)?,
            reply: serde_json::from_slice(&input(coding::MAC_REPLY_LIMIT_BYTES)?)
                .map_err(|_| INPUT_ERROR)?,
        },
        [command] if command == "plan-mac" => Command::PlanMac,
        [command, scratch, attempt, pin] if command == "launch-mac" => Command::LaunchMac {
            scratch: scratch.clone(),
            attempt: identifier(attempt)?,
            pin: evidence_digest(pin)?,
            assignment: serde_json::from_slice(&input(MAX_JSON)?).map_err(|_| INPUT_ERROR)?,
        },
        [command, scratch, attempt] if command == "inspect" => Command::Inspect {
            scratch: scratch.clone(),
            attempt: identifier(attempt)?,
        },
        [command, scratch, attempt, digest, reviewer] if command == "approve" => Command::Approve {
            scratch: scratch.clone(),
            attempt: identifier(attempt)?,
            digest: evidence_digest(digest)?,
            reviewer: identifier(reviewer)?,
        },
        [command, scratch, attempt, digest] if command == "apply" => Command::Apply {
            scratch: scratch.clone(),
            attempt: identifier(attempt)?,
            digest: evidence_digest(digest)?,
        },
        [command, scratch, attempt] if command == "recover" => Command::Recover {
            scratch: scratch.clone(),
            attempt: identifier(attempt)?,
        },
        [command, scratch, attempt, digest] if command == "reconcile" => Command::Reconcile {
            scratch: scratch.clone(),
            attempt: identifier(attempt)?,
            digest: evidence_digest(digest)?,
        },
        _ => return Err(HELP.to_owned()),
    })
}

fn input(limit: usize) -> Result<Vec<u8>, String> {
    let stdin = io::stdin();
    if stdin.is_terminal() {
        return Err(INPUT_ERROR.to_owned());
    }
    let mut bytes = Vec::new();
    stdin
        .lock()
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| INPUT_ERROR.to_owned())?;
    if bytes.is_empty() || bytes.len() > limit {
        return Err(INPUT_ERROR.to_owned());
    }
    Ok(bytes)
}

fn decode(bytes: Vec<u8>) -> Result<Value, String> {
    serde_json::from_slice(&bytes).map_err(|_| INPUT_ERROR.to_owned())
}

fn identifier(argument: &OsString) -> Result<Uuid, String> {
    argument
        .to_str()
        .filter(|text| text.len() == 36)
        .and_then(|text| Uuid::parse_str(text).ok())
        .filter(|id| !id.is_nil())
        .ok_or_else(|| BAD_ID.to_owned())
}

fn evidence_digest(argument: &OsString) -> Result<String, String> {
    argument
        .to_str()
        .filter(|value| {
            value.len() == 64
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        })
        .map(str::to_owned)
        .ok_or_else(|| BAD_DIGEST.to_owned())
}

async fn execute(command: Command) -> Result<Value, String> {
    let tooling = Tooling::system();
    match command {
        Command::Preflight(assignment) => {
            let review = coding::preflight(&assignment, &tooling)
                .await
                .map_err(failure)?;
            Ok(json!(review))
        }
        Command::Authorize {
            scratch,
            assignment,
            review,
        } => {
            let authorized = coding::authorize(&assignment, &review, &tooling)
                .await
                .map_err(failure)?;
            let scratch = Scratch::open(Path::new(&scratch)).map_err(failure)?;
            scratch.save_authorization(&authorized).map_err(failure)?;
            Ok(json!({"authorized":true,"review":authorized.review()}))
        }
        Command::Run {
            scratch,
            attempt,
            patch,
        } => {
            let scratch = open(&scratch)?;
            let authorization = scratch.read_authorization(attempt).map_err(failure)?;
            let cancellation = Cancellation::default();
            let evidence = watch_signals(
                &cancellation,
                coding::run(&scratch, &authorization, &tooling, &patch, &cancellation),
            )
            .await?;
            Ok(json!(evidence))
        }
        Command::RunMac {
            scratch,
            attempt,
            reply,
        } => {
            let scratch = open(&scratch)?;
            let authorization = scratch.read_authorization(attempt).map_err(failure)?;
            let cancellation = Cancellation::default();
            let evidence = watch_signals(
                &cancellation,
                coding::run_mac(&scratch, &authorization, &tooling, reply, &cancellation),
            )
            .await?;
            Ok(json!(evidence))
        }
        Command::PlanMac => Ok(json!({
            "actionDigest":installed_action()?.digest(),
            "profile":"codex-sdk","command":"node --test",
        })),
        Command::LaunchMac {
            scratch,
            attempt,
            pin,
            assignment,
        } => {
            let scratch = open(&scratch)?;
            let authorization = scratch.read_authorization(attempt).map_err(failure)?;
            let action = installed_action()?;
            if action.digest() != pin {
                return Err("The local Mac action changed. Review it again.".into());
            }
            let cancellation = Cancellation::default();
            let evidence = watch_signals(
                &cancellation,
                coding::launch_mac(
                    &scratch,
                    &authorization,
                    &tooling,
                    &assignment,
                    action,
                    &cancellation,
                ),
            )
            .await?;
            Ok(json!(evidence))
        }
        Command::Inspect { scratch, attempt } => {
            let scratch = open(&scratch)?;
            Ok(json!(scratch.read_evidence(attempt).map_err(failure)?))
        }
        Command::Approve {
            scratch,
            attempt,
            digest,
            reviewer,
        } => {
            let scratch = open(&scratch)?;
            let authorization = scratch.read_authorization(attempt).map_err(failure)?;
            let approval = coding::approve(
                &scratch,
                &authorization,
                &tooling,
                attempt,
                &digest,
                reviewer,
            )
            .await
            .map_err(failure)?;
            Ok(json!(approval))
        }
        Command::Apply {
            scratch,
            attempt,
            digest,
        } => {
            let scratch = open(&scratch)?;
            let authorization = scratch.read_authorization(attempt).map_err(failure)?;
            let approval = matching_approval(&scratch, attempt, &digest)?;
            let cancellation = Cancellation::default();
            let state = watch_signals(
                &cancellation,
                coding::apply_approved(
                    &scratch,
                    &authorization,
                    &tooling,
                    &approval,
                    &cancellation,
                ),
            )
            .await?;
            Ok(application(attempt, &digest, state))
        }
        Command::Recover { scratch, attempt } => {
            let scratch = open(&scratch)?;
            Ok(json!(scratch.recover(attempt).map_err(failure)?))
        }
        Command::Reconcile {
            scratch,
            attempt,
            digest,
        } => {
            let scratch = open(&scratch)?;
            let authorization = scratch.read_authorization(attempt).map_err(failure)?;
            let approval = matching_approval(&scratch, attempt, &digest)?;
            let state = coding::reconcile_apply(&scratch, &authorization, &tooling, &approval)
                .await
                .map_err(failure)?;
            Ok(application(attempt, &digest, state))
        }
    }
}

fn installed_action() -> Result<MacAction, String> {
    if !cfg!(target_os = "macos") {
        return Err("The user-installed action requires macOS.".into());
    }
    let home = std::env::var_os("HOME").ok_or_else(|| failure(coding::Error::MacAction))?;
    MacAction::load(Path::new(&home), rustix::process::geteuid().as_raw()).map_err(failure)
}

fn open(path: &OsString) -> Result<Scratch, String> {
    Scratch::open_existing(Path::new(path)).map_err(failure)
}
fn application(attempt: Uuid, digest: &str, state: ApplyState) -> Value {
    json!({"attempt":attempt,"evidenceDigest":digest,"state":state})
}
fn matching_approval(
    scratch: &Scratch,
    attempt: Uuid,
    digest: &str,
) -> Result<coding::Approval, String> {
    let approval = scratch.read_approval(attempt).map_err(failure)?;
    if approval.evidence_digest != digest {
        return Err(failure(coding::Error::Approval));
    }
    Ok(approval)
}
fn failure(error: coding::Error) -> String {
    error.to_string()
}

async fn watch_signals<T>(
    cancellation: &Cancellation,
    operation: impl Future<Output = Result<T, coding::Error>>,
) -> Result<T, String> {
    let mut interrupt =
        signal(SignalKind::interrupt()).map_err(|_| "Cannot watch SIGINT.".to_owned())?;
    let mut terminate =
        signal(SignalKind::terminate()).map_err(|_| "Cannot watch SIGTERM.".to_owned())?;
    let mut operation = std::pin::pin!(operation);
    tokio::select! {
        result = &mut operation => return result.map_err(failure),
        _=interrupt.recv()=>{},
        _=terminate.recv()=>{},
    }
    cancellation.cancel();
    operation.await.map_err(failure)
}
