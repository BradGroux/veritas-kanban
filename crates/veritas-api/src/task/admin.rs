use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
};
use serde_json::{Value, json};
use uuid::Uuid;
use veritas_storage::task::Admin;

use super::{
    Actor, ApiError, Input, OWNER_ACCESS, Preview, Reply, SCHEMA, auth, authorize, database, input,
    now, validate_request,
};

async fn request(
    preview: &Preview,
    headers: &HeaderMap,
    body: Input,
) -> Result<(Actor, String, Value), ApiError> {
    let workspace = validate_request(preview, headers).await?;
    let document = input(body, workspace, preview.save_limit)?;
    let (actor, session) = authorize(preview, headers, workspace).await?;
    Ok((actor, session, document))
}

fn require_action(actor: &Actor, action: &str) -> Result<(), ApiError> {
    veritas_core::access::allowed(&actor.role, action)
        .then_some(())
        .ok_or(OWNER_ACCESS)
}

fn uuid(value: &Value) -> Result<Uuid, ApiError> {
    Uuid::parse_str(value.as_str().ok_or(SCHEMA)?).map_err(|_| SCHEMA)
}

fn previous(body: &Value) -> Result<Option<String>, ApiError> {
    body.get("previous")
        .map(|value| value.as_str().map(str::to_owned).ok_or(SCHEMA))
        .transpose()
}

async fn apply(
    preview: &Preview,
    actor: Actor,
    session: String,
    command: Admin,
) -> Result<(), ApiError> {
    let store = preview.store.clone();
    let evict = match &command {
        Admin::RevokeSession { id } => Some((None, Some(*id))),
        Admin::Remove { id, .. } | Admin::ResetMember { id, .. } | Admin::SetRole { id, .. } => {
            Some((Some(*id), None))
        }
        _ => None,
    };
    database(move || store.preview_admin(actor.id, &session, now(), command)).await?;
    if let Some((actor, session)) = evict {
        preview.providers.forget_personal(actor, session)
    }
    preview.commits.send_replace(());
    Ok(())
}

pub(super) async fn invite(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let (actor, session, body) = request(&preview, &headers, body).await?;
    require_action(&actor, "invite")?;
    let (code, digest) = auth::new_token()?;
    let command = Admin::Invite {
        label: auth::display_name(&body["label"]).map_err(|_| SCHEMA)?,
        username: body.get("username").map(auth::username).transpose()?,
        role: body
            .get("role")
            .map(|value| value.as_str().map(str::to_owned).ok_or(SCHEMA))
            .transpose()?,
        verified: body["verified"].as_bool().unwrap_or_default(),
        replace: body.get("resend").map(uuid).transpose()?,
        digest,
    };
    apply(&preview, actor, session, command).await?;
    Ok(Json(json!({"code":code})))
}

pub(super) async fn revoke(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let (actor, session, body) = request(&preview, &headers, body).await?;
    require_action(&actor, "revoke")?;
    apply(
        &preview,
        actor,
        session,
        Admin::RevokeInvite {
            id: uuid(&body["id"])?,
        },
    )
    .await?;
    Ok(Json(json!({})))
}

pub(super) async fn role(State(preview): State<Preview>, headers: HeaderMap, body: Input) -> Reply {
    let (actor, session, body) = request(&preview, &headers, body).await?;
    require_action(&actor, "role")?;
    let command = Admin::SetRole {
        id: uuid(&body["id"])?,
        role: body["role"].as_str().ok_or(SCHEMA)?.to_owned(),
        previous: previous(&body)?,
    };
    apply(&preview, actor, session, command).await?;
    Ok(Json(json!({})))
}

pub(super) async fn remove(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let (actor, session, body) = request(&preview, &headers, body).await?;
    require_action(&actor, "remove")?;
    let command = Admin::Remove {
        id: uuid(&body["id"])?,
        previous: previous(&body)?,
    };
    apply(&preview, actor, session, command).await?;
    Ok(Json(json!({})))
}

pub(super) async fn reset(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let (actor, session, body) = request(&preview, &headers, body).await?;
    require_action(&actor, "resetMember")?;
    let (code, recovery_hash) = auth::new_token()?;
    let command = Admin::ResetMember {
        id: uuid(&body["id"])?,
        recovery_hash,
    };
    apply(&preview, actor, session, command).await?;
    Ok(Json(json!({"code":code})))
}

pub(super) async fn browsers(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let (actor, session, _) = request(&preview, &headers, body).await?;
    let rows = database(move || {
        preview
            .store
            .preview_browser_sessions(actor.id, &session, now())
    })
    .await?;
    Ok(Json(json!(rows)))
}

pub(super) async fn revoke_browser(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let (actor, session, body) = request(&preview, &headers, body).await?;
    if !body["id"].is_string() {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "Choose a browser session.",
        ));
    }
    apply(
        &preview,
        actor,
        session,
        Admin::RevokeSession {
            id: uuid(&body["id"])?,
        },
    )
    .await?;
    Ok(Json(json!({})))
}

pub(super) async fn audit(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let workspace = validate_request(&preview, &headers).await?;
    let document = input(body, workspace, preview.save_limit)?;
    let (actor, session) = super::authorize_session(&preview, &headers, workspace, false).await?;
    require_action(&actor, "invite")
        .map_err(|_| ApiError(StatusCode::FORBIDDEN, "Owner or admin access required."))?;
    let query: veritas_storage::task::AuditQuery =
        serde_json::from_value(document).map_err(|_| SCHEMA)?;
    let page = database(move || {
        preview
            .store
            .preview_audit(actor.id, &session, now(), query)
    })
    .await?;
    Ok(Json(json!(page)))
}
