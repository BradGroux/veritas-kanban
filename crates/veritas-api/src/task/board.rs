use super::*;
use crate::task::stopped;

pub(super) fn routes() -> Router<Preview> {
    Router::new()
        .route("/api/activity", post(activity))
        .route("/api/metrics", post(metrics))
        .route("/api/workspace", post(command))
        .route("/api/tasks", post(command))
        .route("/api/assignments", post(command))
        .route("/api/links", post(command))
}

async fn activity(State(preview): State<Preview>, headers: HeaderMap, body: Input) -> Reply {
    report(preview, headers, body, true).await
}

async fn metrics(State(preview): State<Preview>, headers: HeaderMap, body: Input) -> Reply {
    report(preview, headers, body, false).await
}

async fn report(preview: Preview, headers: HeaderMap, body: Input, activity: bool) -> Reply {
    let workspace = validate_request(&preview, &headers).await?;
    let document = input(body, workspace, preview.save_limit)?;
    let (actor, hash) = authorize_session(&preview, &headers, workspace, false).await?;
    database(move || {
        preview
            .store
            .board_report(actor.id, &hash, now(), activity.then_some(document))
    })
    .await
    .map(Json)
}

async fn command(
    State(preview): State<Preview>,
    headers: HeaderMap,
    uri: axum::http::Uri,
    body: Input,
) -> Result<Response, ApiError> {
    let workspace = validate_request(&preview, &headers).await?;
    let document = input(body, workspace, preview.save_limit)?;
    let reading = matches!(
        document["action"].as_str(),
        Some("list" | "read" | "preview-plan")
    );
    let (actor, hash) = authorize_session(&preview, &headers, workspace, !reading).await?;
    let route = uri.path().strip_prefix("/api/").ok_or(INVALID)?.to_string();
    if route != "workspace" && !reading && matches!(actor.role.as_str(), "viewer" | "reviewer") {
        return Err(ApiError(StatusCode::FORBIDDEN, "Editing access required."));
    }
    if document.get("workspace").is_none() && document["action"] != "preview-plan" {
        return Err(SCHEMA);
    }
    let store = preview.store.clone();
    let result = tokio::task::spawn_blocking(move || {
        store.board_request(actor.id, &hash, now(), &route, document)
    })
    .await
    .map_err(stopped)?;
    match result {
        Ok(value) => {
            if !reading {
                restore::notify(&preview).await;
            }
            Ok(Json(value).into_response())
        }
        Err(TaskError::Board(code, message)) => Ok((
            StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_REQUEST),
            Json(json!({"error":message})),
        )
            .into_response()),
        Err(TaskError::InvalidInput("Invalid request.")) => Err(SCHEMA),
        Err(other) => Err(other.into()),
    }
}
