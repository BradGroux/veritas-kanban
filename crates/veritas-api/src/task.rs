//! The loopback-only task preview used to compare the native and Node services.

mod auth;
mod feed;
mod live;
mod restore;

use std::{
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde_json::{Value, json};
use tokio::sync::{OnceCell, watch};
use uuid::Uuid;
use veritas_storage::{
    Store,
    task::{Actor, Save, Snapshot, TaskError},
};

#[derive(Clone)]
struct Preview {
    store: Store,
    origin: String,
    save_limit: usize,
    workspace: Arc<OnceCell<Uuid>>,
    commits: watch::Sender<()>,
    auth: auth::Security,
}

pub fn router(store: Store, origin: String, save_limit: usize) -> Router {
    let (commits, _) = watch::channel(());
    restore::recover(store.clone(), commits.clone());
    Router::new()
        .route("/api/state", get(state))
        .route("/api/setup", post(auth::setup))
        .route("/api/login", post(auth::login))
        .route("/api/logout", post(auth::logout))
        .route("/api/save", post(save))
        .route("/api/history", post(history))
        .route("/api/changes", get(feed::changes))
        .route("/api/restore-field", post(restore::restore))
        .route("/api/personal", get(personal))
        .route("/live/{workspace}", get(live::connect))
        .layer(DefaultBodyLimit::max(save_limit))
        .with_state(Preview {
            store,
            origin,
            save_limit,
            workspace: Arc::new(OnceCell::new()),
            commits,
            auth: auth::Security::default(),
        })
}

struct ApiError(StatusCode, &'static str);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error":self.1}))).into_response()
    }
}

type Reply = Result<Json<Value>, ApiError>;
type Input = Result<Json<Value>, JsonRejection>;

const INVALID: ApiError = ApiError(StatusCode::BAD_REQUEST, "Invalid request.");
const UNKNOWN: ApiError = ApiError(StatusCode::NOT_FOUND, "Unknown workspace.");
const SIGN_IN: ApiError = ApiError(StatusCode::UNAUTHORIZED, "Sign in again.");
const UNAVAILABLE: ApiError = ApiError(
    StatusCode::SERVICE_UNAVAILABLE,
    "Could not process this request.",
);

impl From<TaskError> for ApiError {
    fn from(error: TaskError) -> Self {
        match error {
            TaskError::Storage(_) => UNAVAILABLE,
            TaskError::AlreadySetup => {
                ApiError(StatusCode::CONFLICT, "This workspace already has an owner.")
            }
            TaskError::Unauthenticated => SIGN_IN,
            TaskError::Conflict => ApiError(
                StatusCode::CONFLICT,
                "A newer version is available. Reload before editing again.",
            ),
            TaskError::MutationUsed => {
                ApiError(StatusCode::CONFLICT, "This request ID has been used.")
            }
            TaskError::InvalidInput(message) => ApiError(StatusCode::BAD_REQUEST, message),
        }
    }
}

async fn database<T: Send + 'static>(
    operation: impl FnOnce() -> Result<T, TaskError> + Send + 'static,
) -> Result<T, ApiError> {
    tokio::task::spawn_blocking(operation)
        .await
        .map_err(|_| UNAVAILABLE)?
        .map_err(Into::into)
}

fn validate_origin(
    preview: &Preview,
    headers: &HeaderMap,
    mandatory: bool,
) -> Result<(), ApiError> {
    let host = preview.origin.strip_prefix("http://").ok_or(UNAVAILABLE)?;
    if headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        != Some(host)
        || headers.keys().any(|key| {
            let key = key.as_str();
            key == "forwarded" || key.starts_with("x-forwarded-") || key.starts_with("tailscale-")
        })
    {
        return Err(ApiError(StatusCode::FORBIDDEN, "Unrecognized origin."));
    }
    match headers.get(header::ORIGIN) {
        Some(origin) if origin == preview.origin.as_str() => Ok(()),
        None if !mandatory => Ok(()),
        None => Err(ApiError(StatusCode::FORBIDDEN, "Local request required.")),
        _ => Err(ApiError(StatusCode::FORBIDDEN, "Unrecognized origin.")),
    }
}

async fn validate_request(
    preview: &Preview,
    headers: &HeaderMap,
    mandatory_origin: bool,
) -> Result<Uuid, ApiError> {
    validate_origin(preview, headers, mandatory_origin)?;
    let workspace = *preview
        .workspace
        .get_or_try_init(|| async {
            let store = preview.store.clone();
            database(move || store.preview_workspace()).await
        })
        .await?;
    if let Some(requested) = headers.get("x-veritas-workspace")
        && requested != workspace.to_string().as_str()
    {
        return Err(UNKNOWN);
    }
    Ok(workspace)
}

fn input(input: Input, workspace: Uuid, save_limit: usize) -> Result<Value, ApiError> {
    let Json(value) = input.map_err(|rejection| {
        if rejection.status() == StatusCode::PAYLOAD_TOO_LARGE {
            ApiError(
                StatusCode::PAYLOAD_TOO_LARGE,
                match save_limit {
                    8388608 => "Workspace exceeds 8 MiB.",
                    _ => "Workspace exceeds the configured limit.",
                },
            )
        } else {
            INVALID
        }
    })?;
    let document = value.as_object().ok_or(INVALID)?;
    let id = workspace.to_string();
    for key in ["workspace", "workspaceId"] {
        if let Some(requested) = document.get(key)
            && requested.as_str() != Some(id.as_str())
        {
            return Err(UNKNOWN);
        }
    }
    Ok(value)
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .try_into()
        .unwrap_or(i64::MAX)
}

async fn actor(preview: &Preview, hash: &str) -> Result<Option<Actor>, ApiError> {
    let store = preview.store.clone();
    let hash = hash.to_owned();
    database(move || store.preview_session(&hash, now())).await
}

async fn authorize(
    preview: &Preview,
    headers: &HeaderMap,
    workspace: Uuid,
) -> Result<(Actor, String), ApiError> {
    let hash = auth::cookie_hash(headers, workspace).ok_or(SIGN_IN)?;
    let actor = actor(preview, &hash).await?.ok_or(SIGN_IN)?;
    if headers
        .get("x-veritas-user")
        .and_then(|value| value.to_str().ok())
        != Some(actor.id.to_string().as_str())
    {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "Account changed. Reload before continuing.",
        ));
    }
    Ok((actor, hash))
}

async fn snapshot(preview: &Preview, actor: Actor) -> Result<Snapshot, ApiError> {
    let store = preview.store.clone();
    database(move || store.preview_state(actor.id)).await
}

async fn state(State(preview): State<Preview>, headers: HeaderMap) -> Reply {
    let workspace = validate_request(&preview, &headers, false).await?;
    let hash = auth::cookie_hash(&headers, workspace);
    if let Some(hash) = hash.as_deref()
        && let Some(actor) = actor(&preview, hash).await?
    {
        let state = snapshot(&preview, actor).await?;
        return Ok(Json(json!({
            "workspace": workspace.to_string(), "team": null, "slot": 0,
            "revision": state.revision, "version": state.version,
            "accounts": [{
                "id": state.actor.id.to_string(), "username": state.actor.username,
                "name": state.actor.name, "role": "owner"
            }],
            "invites": [], "agentTokens": [], "shared": state.shared,
            "roomUnread": {}, "taskUnread": {}, "prefs": state.prefs,
            "saveBytes": preview.save_limit, "local": true, "remoteLogin": false, "engines": [],
            "personalChatConnection": false, "workflowAgentModel": null, "googleChatConnection": false
        })));
    }
    let setup = database(move || preview.store.preview_setup_pending()).await?;
    let mut gate = json!({
        "login": true, "remoteLogin": false, "personalAvailable": false, "teamInvite": false, "setup": setup
    });
    if hash.is_some() {
        gate["expired"] = json!(true);
    }
    Ok(Json(gate))
}

async fn personal(State(preview): State<Preview>, headers: HeaderMap) -> Reply {
    validate_request(&preview, &headers, false).await?;
    Err(ApiError(
        StatusCode::FORBIDDEN,
        "Personal boards are unavailable in the task preview.",
    ))
}

async fn save(State(preview): State<Preview>, headers: HeaderMap, body: Input) -> Reply {
    let workspace = validate_request(&preview, &headers, true).await?;
    let body = input(body, workspace, preview.save_limit)?;
    let (actor, hash) = authorize(&preview, &headers, workspace).await?;
    let save = Save {
        revision: body["revision"].as_i64().ok_or(INVALID)?,
        version: body["version"].as_i64().ok_or(INVALID)?,
        mutation: Uuid::parse_str(body["mutation"].as_str().ok_or(INVALID)?)
            .map_err(|_| INVALID)?,
        name: body["name"].as_str().ok_or(INVALID)?.to_owned(),
        data: body.get("data").ok_or(INVALID)?.clone(),
    };
    let store = preview.store.clone();
    let receipt = database(move || store.preview_save(actor.id, &hash, now(), save)).await?;
    restore::notify(&preview).await;
    Ok(Json(
        json!({"revision":receipt.revision,"version":receipt.version}),
    ))
}

async fn history(State(preview): State<Preview>, headers: HeaderMap, body: Input) -> Reply {
    let workspace = validate_request(&preview, &headers, true).await?;
    let body = input(body, workspace, preview.save_limit)?;
    let (actor, _) = authorize(&preview, &headers, workspace).await?;
    let task = body["task"].as_i64().filter(|id| *id >= 0).ok_or(INVALID)?;
    let before = body
        .get("before")
        .map(|v| v.as_i64().filter(|id| *id >= 0).ok_or(INVALID))
        .transpose()?;
    let result = database(move || preview.store.preview_history(actor.id, task, before)).await?;
    Ok(Json(
        json!({"revision":result.revision,"rows":result.rows,"more":result.more}),
    ))
}

#[cfg(test)]
mod tests;
