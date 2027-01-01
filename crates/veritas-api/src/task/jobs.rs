//! Versioned loopback transports. A worker never receives a browser session.
use super::*;
use serde::Deserialize;
use veritas_storage::task::jobs::{
    CodingOffer, CodingPlan, CodingReport, Lease, Outcome, Owner, Reconcile, Status, TaskHold,
    VERSION, Work, WorkerAuth, WorkerKind,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RequestBody<C> {
    workspace: Uuid,
    version: u32,
    command: C,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "kebab-case", deny_unknown_fields)]
enum Command {
    Capabilities {
        kind: WorkerKind,
    },
    Enroll {
        kind: WorkerKind,
    },
    Revoke {
        worker: Uuid,
    },
    Pause {
        paused: bool,
    },
    Preview {
        request: Work,
    },
    Submit {
        consent: Uuid,
        key: Uuid,
        request: Work,
    },
    Attempts {
        run: Uuid,
    },
    RequestHandoff {
        run: Uuid,
        recipient: Uuid,
    },
    AnswerLocalHandoff {
        worker: Uuid,
        kind: WorkerKind,
        handoff: Uuid,
        accept: bool,
    },
    CancelHandoff {
        handoff: Uuid,
    },
    Handoffs {
        run: Uuid,
    },
    Status {
        run: Uuid,
    },
    History {
        before: Option<i64>,
        limit: u32,
    },
    Cancel {
        run: Uuid,
    },
    Reconcile {
        run: Uuid,
        resolution: Reconcile,
    },
    ResolveTaskHold {
        task: i64,
        run: Uuid,
        attempt: Uuid,
        status: Status,
        resolution: Option<Reconcile>,
    },
    Pump {
        worker: Uuid,
        kind: WorkerKind,
    },
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "kebab-case", deny_unknown_fields)]
enum Operation {
    PendingHandoffs {
        worker: Uuid,
    },
    AnswerHandoff {
        worker: Uuid,
        handoff: Uuid,
        accept: bool,
    },
    Claim {
        worker: Uuid,
    },
    Begin {
        lease: Lease,
    },
    Active {
        lease: Lease,
    },
    Finish {
        lease: Lease,
        outcome: Outcome,
    },
    Unavailable {
        lease: Lease,
    },
    OfferCoding {
        worker: Uuid,
        offer: Option<CodingOffer>,
    },
    FinishCoding {
        lease: Lease,
        report: CodingReport,
    },
}

/// Coding work from shared Chat. Members use this from any signed-in browser,
/// including over the team address. Workers stay on the local endpoint.
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "kebab-case", deny_unknown_fields)]
enum Coding {
    Connect {
        name: String,
    },
    Disconnect {},
    View {
        task: i64,
    },
    Approve {
        key: Uuid,
        task: i64,
        plan: CodingPlan,
    },
    Cancel {
        run: Uuid,
    },
    Pause {
        paused: bool,
    },
}

async fn parse<C: serde::de::DeserializeOwned>(
    preview: &Preview,
    headers: &HeaderMap,
    body: Input,
) -> Result<RequestBody<C>, ApiError> {
    if remote(preview, headers) {
        return Err(ApiError(StatusCode::FORBIDDEN, "Use the local app."));
    }
    parse_any(preview, headers, body).await
}

async fn parse_any<C: serde::de::DeserializeOwned>(
    preview: &Preview,
    headers: &HeaderMap,
    body: Input,
) -> Result<RequestBody<C>, ApiError> {
    let workspace = validate_request(preview, headers).await?;
    let request: RequestBody<C> =
        serde_json::from_value(input(body, workspace, preview.save_limit)?).map_err(|_| INVALID)?;
    if request.version != VERSION || request.workspace != workspace {
        return Err(INVALID);
    }
    Ok(request)
}

fn reply(data: Value) -> Reply {
    Ok(Json(json!({"version":VERSION,"data":data})))
}

pub(super) async fn owner(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let RequestBody {
        workspace, command, ..
    } = parse::<Command>(&preview, &headers, body).await?;
    let (actor, hash) = authorize(&preview, &headers, workspace).await?;
    if actor.role != "owner" {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Only the owner can manage workers.",
        ));
    }
    let store = preview.store;
    if let Command::Pump { worker, kind } = command {
        if kind == WorkerKind::Remote {
            return Err(INVALID);
        }
        let auth = WorkerAuth::Local {
            workspace,
            worker,
            kind,
        };
        return reply(json!(veritas_worker::run_next(&store, auth).await?));
    }
    let grant = matches!(
        command,
        Command::Enroll {
            kind: WorkerKind::Remote
        }
    )
    .then(auth::new_token)
    .transpose()?;
    reply(
        database(move || {
            let owner = Owner {
                actor: actor.id,
                session: &hash,
            };
            let at = now();
            Ok(match command {
                Command::Capabilities { kind } => json!(veritas_worker::capabilities(kind)),
                Command::Enroll { kind } => {
                    let id = store.job_enroll(
                        owner,
                        at,
                        kind,
                        grant.as_ref().map(|(_, hash)| hash.as_str()),
                    )?;
                    json!({"worker":id,"token":grant.map(|(token,_)|token)})
                }
                Command::Revoke { worker } => json!(store.job_revoke(owner, at, worker)?),
                Command::Pause { paused } => json!(store.job_set_paused(owner, at, paused)?),
                Command::Preview { request } => json!(store.job_preview(owner, at, request)?),
                Command::Submit {
                    consent,
                    key,
                    request,
                } => json!(store.job_submit(owner, at, consent, key, request)?),
                Command::Attempts { run } => json!(store.job_attempts(owner, at, run)?),
                Command::RequestHandoff { run, recipient } => {
                    json!(store.job_request_handoff(owner, at, run, recipient)?)
                }
                Command::AnswerLocalHandoff {
                    worker,
                    kind,
                    handoff,
                    accept,
                } => {
                    if kind == WorkerKind::Remote {
                        return Err(TaskError::InvalidInput("Use the enrolled worker key."));
                    }
                    let auth = WorkerAuth::Local {
                        workspace,
                        worker,
                        kind,
                    };
                    json!(store.job_answer_local_handoff(owner, auth, at, handoff, accept)?)
                }
                Command::CancelHandoff { handoff } => {
                    json!(store.job_cancel_handoff(owner, at, handoff)?)
                }
                Command::Handoffs { run } => json!(store.job_handoffs(owner, at, run)?),
                Command::Status { run } => json!(store.job_status(owner, at, run)?),
                Command::History { before, limit } => {
                    json!(store.job_history(owner, at, before, limit)?)
                }
                Command::Cancel { run } => json!(store.job_cancel(owner, at, run)?),
                Command::Reconcile { run, resolution } => {
                    json!(store.job_reconcile(owner, at, run, resolution)?)
                }
                Command::ResolveTaskHold {
                    task,
                    run,
                    attempt,
                    status,
                    resolution,
                } => {
                    json!(store.job_resolve_task_hold(
                        owner,
                        at,
                        TaskHold {
                            task,
                            run,
                            attempt,
                            status
                        },
                        resolution
                    )?)
                }
                Command::Pump { .. } => return Err(TaskError::InvalidInput("Unsupported worker.")),
            })
        })
        .await?,
    )
}

pub(super) async fn coding(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let RequestBody {
        workspace, command, ..
    } = parse_any::<Coding>(&preview, &headers, body).await?;
    // Checking progress is automatic. It must not keep a session signed in.
    let touch = !matches!(command, Coding::View { .. });
    let (actor, hash) = authorize_session(&preview, &headers, workspace, touch).await?;
    let grant = matches!(command, Coding::Connect { .. })
        .then(auth::new_token)
        .transpose()?;
    let store = preview.store;
    reply(
        database(move || {
            let who = Owner {
                actor: actor.id,
                session: &hash,
            };
            let at = now();
            Ok(match command {
                Coding::Connect { name } => {
                    let (token, digest) = grant.ok_or(TaskError::InvalidInput("Try again."))?;
                    let worker = store.coding_connect(who, at, &name, &digest)?;
                    json!({"workspace":workspace,"worker":worker,"actor":actor.id,"token":token})
                }
                Coding::Disconnect {} => json!(store.coding_disconnect(who, at)?),
                Coding::View { task } => store.coding_view(who, at, task)?,
                Coding::Approve { key, task, plan } => {
                    json!(store.coding_approve(who, at, key, task, plan)?)
                }
                Coding::Pause { paused } => json!(store.job_set_paused(who, at, paused)?),
                Coding::Cancel { run } => json!(store.coding_cancel(who, at, run)?),
            })
        })
        .await?,
    )
}

pub(super) async fn worker(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let mut keys = headers.get_all("x-veritas-worker").iter();
    let key = keys
        .next()
        .and_then(|value| value.to_str().ok())
        .filter(|key| key.len() == 43 && keys.next().is_none())
        .ok_or(ApiError(StatusCode::UNAUTHORIZED, "Worker grant required."))?;
    let digest = auth::digest(key);
    let RequestBody {
        workspace, command, ..
    } = parse::<Operation>(&preview, &headers, body).await?;
    let worker = match &command {
        Operation::Claim { worker }
        | Operation::PendingHandoffs { worker }
        | Operation::OfferCoding { worker, .. }
        | Operation::AnswerHandoff { worker, .. } => *worker,
        Operation::Begin { lease }
        | Operation::Active { lease }
        | Operation::Finish { lease, .. }
        | Operation::FinishCoding { lease, .. }
        | Operation::Unavailable { lease } => lease.worker,
    };
    // Even an empty claim refreshes leases in an immediate transaction.
    // Keep worker polling separate from chat and never queue completion or
    // cancellation behind a burst of claims.
    let saves = matches!(command, Operation::FinishCoding { .. });
    let claim = if matches!(
        command,
        Operation::Claim { .. } | Operation::OfferCoding { .. }
    ) {
        Some(preview.worker_claims.admit().await?)
    } else {
        None
    };
    reply(
        database(move || {
            let _claim = claim;
            let auth = WorkerAuth::Remote {
                workspace,
                worker,
                digest: &digest,
            };
            let store = preview.store;
            let at = now();
            let data = match command {
                Operation::OfferCoding { offer, .. } => {
                    json!(store.coding_offer(auth, at, offer)?)
                }
                Operation::FinishCoding { lease, report } => {
                    json!(store.coding_finish(auth, at, &lease, report)?)
                }
                Operation::Claim { .. } => json!(store.job_claim(auth, at)?),
                Operation::PendingHandoffs { .. } => json!(store.job_pending_handoffs(auth, at)?),
                Operation::AnswerHandoff {
                    handoff, accept, ..
                } => json!(store.job_answer_handoff(auth, at, handoff, accept)?),
                Operation::Begin { lease } => json!(store.job_begin(auth, at, &lease)?),
                Operation::Active { lease } => json!(store.job_active(auth, at, &lease)?),
                Operation::Finish { lease, outcome } => {
                    json!(store.job_finish(auth, at, &lease, outcome)?)
                }
                Operation::Unavailable { lease } => json!(store.job_unavailable(auth, at, &lease)?),
            };
            if saves {
                store.publish_pending(|| {
                    preview.commits.send_replace(());
                })?;
            }
            Ok(data)
        })
        .await?,
    )
}
