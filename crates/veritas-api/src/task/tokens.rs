use super::*;
use veritas_storage::task::team::tokens::TokenChange;

pub(super) async fn list(preview: &Preview, id: Uuid, hash: &str) -> Result<Vec<Value>, ApiError> {
    let store = preview.store.clone();
    let hash = hash.to_owned();
    database(move || store.agent_tokens(id, &hash, now())).await
}

const TOKEN_CHANGED: ApiError = ApiError(
    StatusCode::CONFLICT,
    "Access or workspace changed. Refresh Settings.",
);

async fn token_request(
    preview: &Preview,
    headers: &HeaderMap,
    body: Input,
) -> Result<(Actor, String, Value, i64), ApiError> {
    let workspace = validate_request(preview, headers).await?;
    let data = input(body, workspace, preview.save_limit)?;
    let (actor, hash) = authorize(preview, headers, workspace).await?;
    if !veritas_core::access::allowed(&actor.role, "issueToken") {
        return Err(OWNER_ACCESS);
    }
    let revision = data["revision"].as_i64().ok_or(TOKEN_CHANGED)?;
    if snapshot(preview, actor.id, &hash).await?.revision != revision {
        return Err(TOKEN_CHANGED);
    }
    Ok((actor, hash, data, revision))
}

pub(super) async fn issue(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let (actor, hash, data, revision) = token_request(&preview, &headers, body).await?;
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
    let label = data["label"]
        .as_str()
        .map(str::trim)
        .filter(|label| (1..=60).contains(&label.encode_utf16().count()))
        .ok_or(SCHEMA)?
        .to_owned();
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
    let (actor, hash, data, revision) = token_request(&preview, &headers, body).await?;
    let id = Uuid::parse_str(data["id"].as_str().ok_or(SCHEMA)?).map_err(|_| SCHEMA)?;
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
        .ok_or(AGENT_TOKEN)?;
    let digest = auth::digest(code);
    database(move || preview.store.agent_summary(&digest, now()))
        .await
        .map(Json)
        .map_err(|e| {
            if e.status == StatusCode::UNAUTHORIZED {
                ApiError(e.status, "Agent access expired or revoked.")
            } else {
                e
            }
        })
}
