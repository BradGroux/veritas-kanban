use super::*;
use crate::task::stopped;

pub(super) async fn recordings(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Result<Response, ApiError> {
    let workspace = validate_request(&preview, &headers).await?;
    let doc = input(body, workspace, preview.save_limit)?;
    let (actor, hash) = authorize(&preview, &headers, workspace).await?;
    if doc.get("workspace").is_none() {
        return Err(UNKNOWN);
    }
    let result =
        tokio::task::spawn_blocking(move || preview.store.recording(actor.id, &hash, now(), &doc))
            .await
            .map_err(stopped)?;
    match result {
        Ok(value) => Ok(Json(value).into_response()),
        Err(TaskError::Board(status, message)) => Ok((
            StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_REQUEST),
            Json(json!({"error":message})),
        )
            .into_response()),
        Err(other) => Err(other.into()),
    }
}
