//! Board Chat and inbox request adapters.

use axum::{Json, Router, extract::State, http::HeaderMap, routing::post};
use serde_json::json;
use veritas_storage::task::collaboration::{InboxSave, RoomRequest};

use super::{
    INVALID, Input, Preview, Reply, authorize_session, database, input, now, validate_request,
};

pub(super) fn routes() -> Router<Preview> {
    Router::new()
        .route("/api/room", post(room))
        .route("/api/save-inbox", post(save_inbox))
}

async fn room(State(preview): State<Preview>, headers: HeaderMap, body: Input) -> Reply {
    let workspace = validate_request(&preview, &headers).await?;
    let command: RoomRequest =
        serde_json::from_value(input(body, workspace, preview.save_limit)?).map_err(|_| INVALID)?;
    let (actor, hash) = authorize_session(&preview, &headers, workspace, false).await?;
    let store = preview.store.clone();
    let result = database(move || store.preview_room(actor.id, &hash, now(), command)).await?;
    if result.posted {
        preview.commits.send_replace(());
    }
    Ok(Json(result.payload))
}

async fn save_inbox(State(preview): State<Preview>, headers: HeaderMap, body: Input) -> Reply {
    let workspace = validate_request(&preview, &headers).await?;
    let preferences: InboxSave =
        serde_json::from_value(input(body, workspace, preview.save_limit)?).map_err(|_| INVALID)?;
    let (actor, hash) = authorize_session(&preview, &headers, workspace, false).await?;
    let store = preview.store.clone();
    let version =
        database(move || store.preview_save_inbox(actor.id, &hash, now(), preferences)).await?;
    preview.commits.send_replace(());
    Ok(Json(json!({"version":version})))
}
