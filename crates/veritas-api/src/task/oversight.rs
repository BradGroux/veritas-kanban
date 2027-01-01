//! Local controls for a personal owner's provider. The task board never
//! contains the private attempt replies or session transfer records.
use super::*;
use axum::extract::OriginalUri;
use veritas_storage::task::providers::Access;

pub(super) fn routes() -> Router<Preview> {
    Router::new()
        .route("/api/defaultAgent", post(handle))
        .route("/api/squad", post(handle))
        .route("/api/agent/capacity", post(handle))
        .route("/api/agent/attempts", post(handle))
        .route("/api/agent/handoff", post(handle))
        .layer(DefaultBodyLimit::max(131072))
}
async fn query(
    preview: &Preview,
    workspace: Uuid,
    actor: Uuid,
    hash: &str,
    action: &'static str,
    doc: Value,
) -> Result<Value, ApiError> {
    let hash = hash.to_owned();
    let store = preview.store.clone();
    let engines = preview.providers.engines(false);
    let models = if matches!(action, "attempts" | "squad") {
        preview.providers.local_models(&engines)
    } else {
        Vec::new()
    };
    providers::provider_db(move || {
        store.provider_view_with_models(
            &Access {
                workspace,
                actor,
                hash: &hash,
                now: now(),
            },
            action,
            &doc,
            &engines,
            &models,
        )
    })
    .await
}

pub(super) async fn holders(
    preview: &Preview,
    workspace: Uuid,
    actor: Uuid,
    hash: &str,
) -> Result<Value, ApiError> {
    query(preview, workspace, actor, hash, "holders", json!({})).await
}
async fn handle(
    State(preview): State<Preview>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    body: Input,
) -> Result<Json<Value>, ApiError> {
    let workspace = validate_request(&preview, &headers).await?;
    let doc = input(body, workspace, preview.save_limit)?;
    let (actor, hash) = authorize(&preview, &headers, workspace).await?;
    let action = match uri.path() {
        "/api/agent/capacity" => "capacity",
        "/api/agent/attempts" => "attempts",
        "/api/agent/handoff" => "handoff",
        "/api/defaultAgent" => "defaultAgent",
        "/api/squad" => "squad",
        _ => return Err(INVALID),
    };
    let db = preview.store.clone();
    let local = !remote(&preview, &headers)
        && actor.role == "owner"
        && database(move || db.preview_team()).await?.is_none();
    if !local || preview.providers.engines(false).is_empty() {
        if action == "squad" {
            return Ok(Json(json!([])));
        }
        if action == "handoff" {
            return Err(if local {
                ApiError(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "No local agent configured.",
                )
            } else {
                ApiError(
                    StatusCode::FORBIDDEN,
                    "Agent access is unavailable for this account.",
                )
            });
        }
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Local agent access required.",
        ));
    }
    if action == "handoff" {
        preview.auth.agent_limit(actor.id)?;
    }
    let mut result = query(&preview, workspace, actor.id, &hash, action, doc).await?;
    if action == "attempts"
        && preview.providers.rex_available()
        && result["current"].is_object()
        && result["items"][0] == result["current"]
    {
        result["rex"] = json!(true);
    }
    if action == "handoff" {
        live::invalidate(&preview.attempts);
    }
    if matches!(action, "handoff" | "defaultAgent") {
        preview.commits.send_replace(());
    }
    Ok(Json(result))
}
