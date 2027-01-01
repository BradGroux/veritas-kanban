use crate::task::stopped;
use std::time::Duration;

use super::*;

const SETTINGS_BYTES: usize = 8 * 1024 * 1024;

pub(super) fn routes() -> Router<Preview> {
    Router::new()
        .route("/api/transfer-settings", post(transfer))
        .route("/api/recurring", post(recurring))
        .layer(DefaultBodyLimit::max(SETTINGS_BYTES))
}

pub(super) fn start(preview: Preview) {
    let workspace = Arc::downgrade(&preview.workspace);
    let providers = preview.providers;
    let store = preview.store;
    let commits = preview.commits;
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(15));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            let Some(id) = workspace.upgrade() else { break };
            let result = id
                .get_or_try_init(|| {
                    let store = store.clone();
                    async move { database(move || store.preview_workspace()).await }
                })
                .await;
            let result = match result {
                Ok(_) => {
                    let store = store.clone();
                    let routes = providers.engines(false);
                    database(move || store.run_recurring(now(), &routes)).await
                }
                Err(error) => Err(error),
            };
            match result {
                Ok(true) => {
                    commits.send_replace(());
                }
                Ok(false) => {}
                Err(_) => {
                    eprintln!("Recurring work could not be saved. Retrying on the next check.")
                }
            }
        }
    });
}

async fn transfer(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Result<Response, ApiError> {
    write(preview, headers, body, false).await
}

async fn recurring(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Result<Response, ApiError> {
    write(preview, headers, body, true).await
}

async fn write(
    preview: Preview,
    headers: HeaderMap,
    body: Input,
    recurring: bool,
) -> Result<Response, ApiError> {
    let workspace = validate_request(&preview, &headers).await?;
    let request = input(body, workspace, SETTINGS_BYTES)?;
    let (actor, hash) = authorize_session(&preview, &headers, workspace, false).await?;
    let routes = if recurring && !remote(&preview, &headers) {
        preview.providers.engines(false)
    } else {
        Vec::new()
    };
    let store = preview.store.clone();
    let result = tokio::task::spawn_blocking(move || {
        if recurring {
            store.configure_recurring(actor.id, &hash, now(), &request, &routes)?;
            Ok(json!({"changed":true}))
        } else {
            store.transfer_settings(actor.id, &hash, now(), &request)
        }
    })
    .await
    .map_err(stopped)?;
    match result {
        Ok(value) => {
            preview.commits.send_replace(());
            Ok(Json(value).into_response())
        }
        Err(TaskError::Board(code, message)) => Ok((
            StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_REQUEST),
            Json(json!({"error":message})),
        )
            .into_response()),
        Err(error) => Err(error.into()),
    }
}
