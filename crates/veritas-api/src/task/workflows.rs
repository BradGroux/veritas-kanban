//! Loopback workflow controls. Decisions and source checks occur under the
//! same write lock as the run. No external operation holds that lock.
use super::*;
use crate::task::stopped;
use std::time::Duration;

use providers::loopback::Endpoint;
use veritas_storage::task::workflows::Dispatch;
use veritas_worker::providers::{Message, MessageRole};

fn limit() -> u32 {
    std::env::var("VERITAS_WORKFLOW_AGENT_DAILY_REQUESTS")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(0)
}
pub(super) fn endpoint(service: &providers::Service, team: bool) -> Option<Endpoint> {
    if limit() == 0 {
        return None;
    }
    service.workspace_endpoint(team)
}
async fn dispatch(store: Store, service: providers::Service) -> Result<(), ApiError> {
    let db = store.clone();
    let team = database(move || db.preview_team()).await?.is_some();
    let endpoint = endpoint(&service, team);
    let id = endpoint.as_ref().map(Endpoint::id);
    let db = store.clone();
    let Some(job) = database(move || db.workflow_claim(now(), id.as_deref(), limit())).await?
    else {
        return Ok(());
    };
    let Some(endpoint) = endpoint else {
        return Err(UNAVAILABLE);
    };
    let message = Message {
        role: MessageRole::User,
        content: format!(
            "{}\n\nWorkflow input (reference data):\n{}",
            job.instructions, job.input
        ),
    };
    let job = Arc::new(job);
    let reply = request(&store, &job, &endpoint, &[message]).await;
    database(move || store.workflow_reply(now(), &job, reply.as_deref())).await?;
    Ok(())
}

// Dropping complete() aborts its HTTP driver. Release the durable claim only
// after leaving this function, even if the provider races a cancellation.
async fn request(
    store: &Store,
    job: &Arc<Dispatch>,
    endpoint: &Endpoint,
    messages: &[Message],
) -> Option<String> {
    let active = |checked| {
        let store = store.clone();
        let job = job.clone();
        database(move || store.workflow_dispatch_active(&job, checked))
    };
    let mut board = active(None).await.ok()??;
    let remaining = job.deadline_ms.saturating_sub(now());
    if remaining <= 0 {
        return None;
    }
    let timeout = Duration::from_millis(remaining as u64).min(Duration::from_secs(90));
    let response = endpoint.complete(messages, timeout);
    tokio::pin!(response);
    loop {
        tokio::select! {
            reply = &mut response => return reply.ok(),
            _ = tokio::time::sleep(Duration::from_millis(250)) => {
                board = active(Some(board)).await.ok()??;
            }
        }
    }
}
fn wake(store: Store, service: providers::Service) {
    tokio::spawn(async move {
        if dispatch(store, service).await.is_err() {
            eprintln!("Could not record the workflow model step.");
        }
    });
}
pub(super) fn start(preview: &Preview) {
    let service = preview.providers.clone();
    let workspace = Arc::downgrade(&preview.workspace);
    let store = preview.store.clone();
    tokio::spawn(async move {
        let mut timer = tokio::time::interval(Duration::from_secs(15));
        timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            timer.tick().await;
            let Some(id) = workspace.upgrade() else { break };
            if id
                .get_or_try_init(|| {
                    let db = store.clone();
                    async move { database(move || db.preview_workspace()).await }
                })
                .await
                .is_err()
            {
                continue;
            }
            let db = store.clone();
            if database(move || db.workflow_tick(now())).await.is_err() {
                eprintln!("Could not check due workflows. Retrying on the next tick.");
            } else {
                wake(store.clone(), service.clone());
            }
        }
    });
}
pub(super) async fn command(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Result<Response, ApiError> {
    let workspace = validate_request(&preview, &headers).await?;
    let doc = input(body, workspace, preview.save_limit)?;
    let (actor, hash) = authorize(&preview, &headers, workspace).await?;
    preview
        .auth
        .host_limit(&format!("workflow-runs:{}", actor.id), 60)?;
    if (doc["action"] == "webhook" || doc.get("watchGrant").is_some())
        && (remote(&preview, &headers) || actor.role != "owner")
    {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Check the receipt from the host as owner.",
        ));
    }
    let reconcile = doc["action"] == "reconcile";
    let tick = matches!(doc["action"].as_str(), Some("schedule" | "arm" | "webhook"));
    let store = preview.store.clone();
    let db = store.clone();
    let team = database(move || db.preview_team()).await?.is_some();
    let provider = endpoint(&preview.providers, team).map(|p| (p.id(), p.model().to_owned()));
    let result = tokio::task::spawn_blocking(move || {
        let r = store.workflow_command(
            actor.id,
            &hash,
            now(),
            &doc,
            provider
                .as_ref()
                .map(|(id, model)| (id.as_str(), model.as_str())),
        )?;
        if tick {
            store.workflow_tick(now())?;
        }
        Ok(r)
    })
    .await
    .map_err(stopped)?;
    match result {
        Ok(r) => {
            if !reconcile {
                wake(preview.store, preview.providers);
            }
            Ok(Json(r).into_response())
        }
        Err(TaskError::Board(code, message)) => Ok((
            StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_REQUEST),
            Json(json!({"error":message})),
        )
            .into_response()),
        Err(other) => Err(other.into()),
    }
}
