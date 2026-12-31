use super::*;
use veritas_storage::task::Restore;

async fn drain(store: Store, commits: watch::Sender<()>) -> Result<(), ApiError> {
    database(move || {
        store.publish_pending(|| {
            commits.send_replace(());
        })
    })
    .await
}

// Live frames carry a high-water mark. A client that missed a notification
// during restart always gets current state on reconnect.
pub(super) fn recover(store: Store, commits: watch::Sender<()>) {
    tokio::spawn(async move {
        if drain(store, commits).await.is_err() {
            eprintln!("Pending workspace notifications will retry on the next save.");
        }
    });
}

pub(super) async fn notify(preview: &Preview) {
    if drain(preview.store.clone(), preview.commits.clone())
        .await
        .is_err()
    {
        // Already committed. Never turn a notification failure into a failed write.
        preview.commits.send_replace(());
    }
}

pub(super) async fn restore(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let workspace = validate_request(&preview, &headers).await?;
    let input: Restore =
        serde_json::from_value(input(body, workspace, preview.save_limit)?).map_err(|_| INVALID)?;
    let (actor, hash) = authorize(&preview, &headers, workspace).await?;
    let store = preview.store.clone();
    let receipt = database(move || store.preview_restore(actor.id, &hash, now(), input)).await?;
    notify(&preview).await;
    Ok(Json(json!(receipt)))
}

pub(super) async fn receipt(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let workspace = validate_request(&preview, &headers).await?;
    let doc = input(body, workspace, preview.save_limit)?;
    if doc["workspace"] != workspace.to_string() {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "Choose the original workspace.",
        ));
    }
    let (actor, hash) = authorize(&preview, &headers, workspace).await?;
    let mutation = doc["mutation"]
        .as_str()
        .and_then(|v| Uuid::parse_str(v).ok())
        .ok_or(INVALID)?;
    let found = database(move || {
        preview
            .store
            .migration_receipt(actor.id, &hash, now(), mutation)
    })
    .await?;
    Ok(Json(
        json!({"receipt":found.map(|revision|json!({"revision":revision}))}),
    ))
}
