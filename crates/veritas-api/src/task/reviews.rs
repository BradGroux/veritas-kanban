use super::*;
use crate::task::stopped;
use veritas_storage::task::reviews::Access;

pub(super) async fn human(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Result<Response, ApiError> {
    let workspace = validate_request(&preview, &headers).await?;
    let doc = input(body, workspace, preview.save_limit)?;
    let (actor, hash) = authorize_session(&preview, &headers, workspace, false).await?;
    if doc["workspace"] != workspace.to_string() || doc["apiVersion"].as_f64() != Some(1.0) {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "Choose this workspace and review version 1.",
        ));
    }
    run(preview, Who::Member(actor.id), hash, doc).await
}
pub(super) async fn agent(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Result<Response, ApiError> {
    let workspace = validate_request(&preview, &headers).await?;
    let doc = input(body, workspace, preview.save_limit)?;
    let mut keys = headers.get_all("x-veritas-reviewer").iter();
    let key = keys
        .next()
        .and_then(|k| k.to_str().ok())
        .filter(|k| !k.is_empty() && keys.next().is_none())
        .ok_or(ApiError(StatusCode::FORBIDDEN, "Review unavailable."))?;
    run(
        preview,
        Who::Reviewer { hosted: false },
        auth::digest(key),
        doc,
    )
    .await
}
pub(super) enum Who {
    Member(Uuid),
    Reviewer { hosted: bool },
}
pub(super) async fn run(
    preview: Preview,
    who: Who,
    hash: String,
    doc: Value,
) -> Result<Response, ApiError> {
    let result = tokio::task::spawn_blocking(move || {
        let access = match who {
            Who::Member(actor) => Access::Session { actor, hash: &hash },
            Who::Reviewer { hosted } => Access::Reviewer {
                hash: &hash,
                hosted,
            },
        };
        preview.store.review_request(access, &doc, now())
    })
    .await
    .map_err(stopped)?;
    match result {
        Ok(reply) => Ok(Json(reply).into_response()),
        Err(TaskError::Board(code, message)) => Ok((
            StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_REQUEST),
            Json(json!({"error":message})),
        )
            .into_response()),
        Err(other) => Err(other.into()),
    }
}
