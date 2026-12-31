use super::*;
use veritas_storage::task::team::tokens::TokenChange;

pub(super) async fn list(preview: &Preview, id: Uuid, hash: &str) -> Result<Vec<Value>, ApiError> {
    let store = preview.store.clone();
    let hash = hash.to_owned();
    database(move || store.agent_tokens(id, &hash, now())).await
}

pub(super) async fn issue(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let workspace = validate_request(&preview, &headers).await?;
    let (actor, hash) = authorize(&preview, &headers, workspace).await?;
    let data = input(body, workspace, preview.save_limit)?;
    if data.as_object().ok_or(INVALID)?.keys().any(|k| {
        !matches!(
            k.as_str(),
            "label" | "revision" | "version" | "workspace" | "workspaceId"
        )
    }) {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "Agent tokens only read board totals. Send a label and the current revision.",
        ));
    }
    let revision = data["revision"].as_i64().ok_or(INVALID)?;
    let label = data["label"].as_str().ok_or(INVALID)?.to_owned();
    let (code, digest) = auth::new_token()?;
    database(move || {
        preview.store.change_agent_token(
            actor.id,
            &hash,
            now(),
            revision,
            TokenChange::Issue {
                label: &label,
                digest: &digest,
            },
        )
    })
    .await?;
    preview.commits.send_replace(());
    Ok(Json(json!({"code":code})))
}

pub(super) async fn revoke(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let workspace = validate_request(&preview, &headers).await?;
    let (actor, hash) = authorize(&preview, &headers, workspace).await?;
    let data = input(body, workspace, preview.save_limit)?;
    let revision = data["revision"].as_i64().ok_or(INVALID)?;
    let id = Uuid::parse_str(data["id"].as_str().ok_or(INVALID)?).map_err(|_| INVALID)?;
    database(move || {
        preview
            .store
            .change_agent_token(actor.id, &hash, now(), revision, TokenChange::Revoke(id))
    })
    .await?;
    preview.commits.send_replace(());
    Ok(Json(json!({})))
}

pub(super) async fn summary(State(preview): State<Preview>, headers: HeaderMap) -> Reply {
    validate_request(&preview, &headers).await?;
    let code = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .filter(|s| {
            s.len() == 43
                && s.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
        })
        .ok_or(ApiError(StatusCode::UNAUTHORIZED, "Agent token required."))?;
    let digest = auth::digest(code);
    database(move || preview.store.agent_summary(&digest, now()))
        .await
        .map(Json)
        .map_err(|e| {
            if e.0 == StatusCode::UNAUTHORIZED {
                ApiError(e.0, "Agent access expired or revoked.")
            } else {
                e
            }
        })
}
