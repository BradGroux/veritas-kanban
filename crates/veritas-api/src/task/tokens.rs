use super::*;
use veritas_storage::task::team::{agents::Scope, tokens::TokenChange};

pub(super) async fn list(preview: &Preview, id: Uuid, hash: &str) -> Result<Vec<Value>, ApiError> {
    let store = preview.store.clone();
    let hash = hash.to_owned();
    database(move || store.agent_tokens(id, &hash, now())).await
}

/// Requests one token can make in each limit window.
const AGENT_REQUESTS: usize = 600;
pub(super) const AGENT_BODY: usize = 256 * 1024;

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

const SCOPE: ApiError = ApiError(
    StatusCode::BAD_REQUEST,
    "Send a label and the current revision. To allow more than board totals, add a project, permissions and 7, 30 or 90 days.",
);

/// Leave out all three fields for a token that only reads board totals.
fn scope(data: &Value) -> Result<Option<Scope>, ApiError> {
    if ["project", "permissions", "days"]
        .iter()
        .all(|key| data.get(key).is_none())
    {
        return Ok(None);
    }
    let permissions = data["permissions"].as_array().ok_or(SCOPE)?;
    let has = |name: &str| permissions.iter().any(|value| value == name);
    if permissions.iter().any(|value| {
        !["read", "create", "comment"]
            .iter()
            .any(|name| value == name)
    }) {
        return Err(SCOPE);
    }
    Ok(Some(Scope {
        project: data["project"].as_i64().ok_or(SCOPE)?,
        read: has("read"),
        create: has("create"),
        comment: has("comment"),
        days: data
            .get("days")
            .map_or(Some(30), Value::as_i64)
            .ok_or(SCOPE)?,
    }))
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
            "label"
                | "revision"
                | "version"
                | "workspace"
                | "workspaceId"
                | "project"
                | "permissions"
                | "days"
        )
    }) {
        return Err(SCOPE);
    }
    let scope = scope(&data)?;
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
                scope,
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

/// Manage the agents people are responsible for.
pub(super) async fn agents(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let workspace = validate_request(&preview, &headers).await?;
    let data = input(body, workspace, preview.save_limit)?;
    let (actor, hash) = authorize(&preview, &headers, workspace).await?;
    let store = preview.store.clone();
    database(move || store.manage_agents(actor.id, &hash, now(), &data)).await?;
    preview.commits.send_replace(());
    Ok(Json(json!({})))
}

/// The digest of a well-formed bearer token.
fn bearer(headers: &HeaderMap) -> Option<String> {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .filter(|s| {
            s.len() == 43
                && s.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
        })
        .map(auth::digest)
}

fn withdrawn(error: ApiError) -> ApiError {
    if error.status == StatusCode::UNAUTHORIZED {
        ApiError(error.status, "Agent access expired or revoked.")
    } else {
        error
    }
}

pub(super) async fn summary(State(preview): State<Preview>, headers: HeaderMap) -> Reply {
    validate_request(&preview, &headers).await?;
    let digest = bearer(&headers).ok_or(AGENT_TOKEN)?;
    database(move || preview.store.agent_summary(&digest, now()))
        .await
        .map(Json)
        .map_err(withdrawn)
}

/// Find, create and comment on tasks with an agent's own token.
pub(super) async fn tasks(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Result<Response, ApiError> {
    let workspace = validate_request(&preview, &headers).await?;
    let digest = bearer(&headers).ok_or(AGENT_TOKEN)?;
    preview
        .auth
        .host_limit(&format!("agent-tasks:{digest}"), AGENT_REQUESTS)?;
    let data = match body {
        Err(rejection) if rejection.status() == StatusCode::PAYLOAD_TOO_LARGE => {
            return Err(ApiError(
                StatusCode::PAYLOAD_TOO_LARGE,
                "Agent requests are limited to 256 KiB.",
            ));
        }
        body => input(body, workspace, AGENT_BODY)?,
    };
    let store = preview.store.clone();
    let (reply, saved) = database(move || store.agent_request(&digest, now(), &data))
        .await
        .map_err(withdrawn)?;
    if saved {
        preview.commits.send_replace(());
    }
    if reply["moved"] == true {
        let refusal = ApiError(
            StatusCode::CONFLICT,
            "There are newer comments. Read them, then send your comment again if it still fits.",
        )
        .code(Code::NewerComments);
        let mut response = (
            refusal.status,
            Json(json!({"error":refusal.message,"comments":reply["comments"],
                "commentsBefore":reply["commentsBefore"]})),
        )
            .into_response();
        response.extensions_mut().insert(refusal.detail);
        return Ok(response);
    }
    Ok(Json(reply).into_response())
}
