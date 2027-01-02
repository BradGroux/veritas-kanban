//! Board Chat and inbox request adapters.

use crate::task::stopped;
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde_json::json;
use veritas_storage::task::collaboration::{InboxSave, RoomRequest};

use super::{
    ApiError, Input, Preview, Reply, SCHEMA, SIGN_IN, auth, authorize_actor, authorize_session,
    database, input, now, touch_actor, validate_request,
};

pub(super) fn routes() -> Router<Preview> {
    Router::new()
        .route("/api/room", post(room))
        .route("/api/save-inbox", post(save_inbox))
}

async fn room(State(preview): State<Preview>, headers: HeaderMap, body: Input) -> Reply {
    let workspace = validate_request(&preview, &headers).await?;
    let document = input(body, workspace, preview.save_limit)?;
    let hash = auth::cookie_hash(&headers, workspace).ok_or(SIGN_IN)?;
    let touch = document["action"] == "send";
    let command = serde_json::from_value(document).map_err(|_| SCHEMA);
    if !touch && !matches!(command, Ok(RoomRequest::Read { .. })) {
        return apply_room(preview, headers, hash, command, touch).await;
    }

    let admitted = preview.room_writes.admit().await?;
    // Once started, hold both guards through commit and live notification
    // even if the client goes away while SQLite is running on another thread.
    tokio::spawn(async move {
        let _admitted = admitted;
        apply_room(preview, headers, hash, command, touch).await
    })
    .await
    .map_err(stopped)?
}

async fn apply_room(
    preview: Preview,
    headers: HeaderMap,
    hash: String,
    command: Result<RoomRequest, ApiError>,
    touch: bool,
) -> Reply {
    let authorized = authorize_actor(&preview, &headers, &hash, false)
        .await
        .and_then(|actor| command.map(|command| (actor, command)));
    let result = match authorized {
        Ok((actor, command)) => {
            let store = preview.store.clone();
            let session = hash.clone();
            database(move || store.preview_room(actor.id, &session, now(), command)).await
        }
        Err(error) => Err(error),
    };
    if touch
        && result.as_ref().is_err_and(|error| {
            !matches!(
                error.status,
                StatusCode::UNAUTHORIZED | StatusCode::SERVICE_UNAVAILABLE
            )
        })
    {
        // An accepted send already records activity in its own transaction.
        // Invalid sends with an active session still count as activity.
        touch_actor(&preview, &hash).await?;
    }
    let result = result?;
    if result.posted {
        preview.chat_commits.send_replace(());
    }
    Ok(Json(result.payload))
}

async fn save_inbox(State(preview): State<Preview>, headers: HeaderMap, body: Input) -> Reply {
    let workspace = validate_request(&preview, &headers).await?;
    let document = input(body, workspace, preview.save_limit)?;
    let (actor, hash) = authorize_session(&preview, &headers, workspace, true).await?;
    if document["workspace"] != workspace.to_string() {
        return Err(ApiError(StatusCode::FORBIDDEN, "Access changed."));
    }
    let preferences: InboxSave = serde_json::from_value(document).map_err(|_| SCHEMA)?;
    let store = preview.store.clone();
    let version =
        database(move || store.preview_save_inbox(actor.id, &hash, now(), preferences)).await?;
    preview.commits.send_replace(());
    Ok(Json(json!({"version":version})))
}
