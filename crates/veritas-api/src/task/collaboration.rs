//! Board Chat and inbox request adapters.

use std::{sync::Arc, time::Duration};

use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::post,
};
use serde_json::json;
use tokio::{
    sync::{Mutex, OwnedMutexGuard, OwnedSemaphorePermit, Semaphore},
    time::timeout,
};
use veritas_storage::task::collaboration::{InboxSave, RoomRequest};

use super::{
    ApiError, Input, Preview, Reply, SCHEMA, SIGN_IN, UNAVAILABLE, auth, authorize_actor,
    authorize_session, database, input, now, touch_actor, validate_request,
};

const ROOM_WRITES: usize = 64;
const ROOM_WAIT: Duration = Duration::from_secs(2);

#[derive(Clone)]
pub(super) struct RoomWrites {
    slots: Arc<Semaphore>,
    writer: Arc<Mutex<()>>,
}

impl Default for RoomWrites {
    fn default() -> Self {
        Self {
            slots: Arc::new(Semaphore::new(ROOM_WRITES)),
            writer: Arc::new(Mutex::new(())),
        }
    }
}

impl RoomWrites {
    async fn admit(&self) -> Result<(OwnedSemaphorePermit, OwnedMutexGuard<()>), ApiError> {
        // SQLite has one writer. Admit bursts fairly before opening write
        // transactions and bound both the pending count and the time in line.
        let slot = self
            .slots
            .clone()
            .try_acquire_owned()
            .map_err(|_| UNAVAILABLE)?;
        let writer = timeout(ROOM_WAIT, self.writer.clone().lock_owned())
            .await
            .map_err(|_| UNAVAILABLE)?;
        Ok((slot, writer))
    }
}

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
    .map_err(|_| UNAVAILABLE)?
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
                error.0,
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

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn room_writer_caps_admission_and_releases_cancelled_slots() {
        let room = RoomWrites {
            slots: Arc::new(Semaphore::new(2)),
            writer: Arc::new(Mutex::new(())),
        };
        let active = room.admit().await.unwrap();
        let mut waiting = Box::pin(room.admit());
        tokio::select! {
            biased;
            _ = &mut waiting => panic!("The second writer should wait."),
            _ = std::future::ready(()) => {}
        }
        assert_eq!(
            room.admit().await.unwrap_err().0,
            StatusCode::SERVICE_UNAVAILABLE
        );
        drop(waiting);
        assert_eq!(room.slots.available_permits(), 1);
        drop(active);
        assert!(room.admit().await.is_ok());
    }
}
