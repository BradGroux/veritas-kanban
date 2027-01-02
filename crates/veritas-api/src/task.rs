//! Workspace routes for the native service.

mod admin;
mod auth;
mod backups;
mod board;
mod collaboration;
mod connections;
mod feed;
pub(crate) mod host;
mod jobs;
mod live;
mod media;
mod oversight;
mod providers;
pub use providers::run_rex_viewer;
pub use providers::supervise_pi_peer;
mod restore;
mod reviews;
mod settings;
mod tokens;
mod workflows;
mod writes;

use std::{
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

use crate::refusal::{Cause, Detail};
use axum::{
    Json, Router,
    body::{Body, HttpBody, to_bytes},
    extract::{DefaultBodyLimit, FromRequest, Request, State, rejection::JsonRejection},
    http::{HeaderMap, Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde_json::{Value, json};
use tokio::sync::{OnceCell, Semaphore, watch};
use uuid::Uuid;
use veritas_core::refusal::Code;
use veritas_storage::{
    Store,
    task::{Actor, Save, Snapshot, TaskError},
};

#[derive(Clone)]
struct Preview {
    connections: connections::Codes,
    providers: providers::Service,
    store: Store,
    origin: String,
    team_origin: Option<String>,
    save_limit: usize,
    workspace: Arc<OnceCell<Uuid>>,
    commits: watch::Sender<()>,
    chat_commits: watch::Sender<()>,
    attempts: watch::Sender<u64>,
    backups: veritas_storage::task::backup::Daily,
    readers: feed::Readers,
    presence: live::Presence,
    room_writes: writes::WriteQueue,
    worker_claims: writes::WriteQueue,
    board_reads: Arc<Semaphore>,
    auth: auth::Security,
}

pub fn router(
    store: Store,
    origin: String,
    save_limit: usize,
    team_origin: Option<String>,
    apps_host: Option<String>,
) -> (Router, Option<Router>) {
    let (commits, _) = watch::channel(());
    restore::recover(store.clone(), commits.clone());
    let preview = Preview {
        connections: connections::Codes::with_apps(apps_host.clone()),
        providers: providers::Service::from_environment(store.data_directory()),
        store,
        origin,
        team_origin,
        save_limit,
        workspace: Arc::new(OnceCell::new()),
        commits,
        chat_commits: watch::channel(()).0,
        attempts: watch::channel(0).0,
        backups: Default::default(),
        readers: feed::Readers::default(),
        presence: live::Presence::default(),
        room_writes: Default::default(),
        worker_claims: Default::default(),
        board_reads: Arc::new(Semaphore::new(4)),
        auth: auth::Security::default(),
    };
    providers::start_rex(&preview);
    providers::start_queue(&preview);
    backups::start(&preview);
    workflows::start(&preview);
    settings::start(preview.clone());
    let apps = apps_host.map(|_| connections::hosted::router(preview.clone()));
    let app = Router::new()
        .merge(settings::routes())
        .merge(providers::routes())
        .merge(oversight::routes())
        .merge(connections::routes())
        .merge(collaboration::routes())
        .merge(board::routes())
        .route("/api/connections/capabilities", get(feed::capabilities))
        .route("/api/connections/reader", post(feed::reader))
        .route("/api/workflow/runs", post(workflows::command))
        .route("/api/recordings", post(media::recordings))
        .route("/api/backups", post(backups::check))
        .route("/api/retention", post(backups::history))
        .route("/api/tailscale", post(host::tailscale))
        .route("/api/git", post(host::git))
        .route("/api/migration-receipt", post(restore::receipt))
        .route("/api/operations", get(operations))
        .route("/api/reviews", post(reviews::human))
        .route("/api/connections/reviewer", post(reviews::agent))
        .route("/api/native/jobs", post(jobs::owner))
        .route("/api/native/worker", post(jobs::worker))
        .route("/api/native/coding", post(jobs::coding))
        .route("/api/state", get(state))
        .route("/api/setup", post(auth::setup))
        .route("/api/join", post(auth::join))
        .route("/api/recover", post(auth::recover))
        .route("/api/password", post(auth::change_password))
        .route("/api/invite", post(admin::invite))
        .route("/api/revoke", post(admin::revoke))
        .route("/api/role", post(admin::role))
        .route("/api/remove", post(admin::remove))
        .route("/api/resetMember", post(admin::reset))
        .route("/api/browsers", post(admin::browsers))
        .route("/api/revoke-browser", post(admin::revoke_browser))
        .route("/api/audit", post(admin::audit))
        .route("/api/issueToken", post(tokens::issue))
        .route("/api/revokeToken", post(tokens::revoke))
        .route("/api/agents", post(tokens::agents))
        .route("/api/agent/summary", get(tokens::summary))
        .route(
            "/api/agent/tasks",
            post(tokens::tasks).layer(DefaultBodyLimit::max(tokens::AGENT_BODY)),
        )
        .route("/api/login", post(auth::login))
        .route("/api/logout", post(auth::logout))
        .route("/api/save", post(save))
        .route("/api/history", post(history))
        .route("/api/changes", get(feed::changes))
        .route("/api/restore-field", post(restore::restore))
        .route("/api/personal", get(personal))
        .route(
            "/live/{workspace}",
            get(live::connect).fallback(live::connect),
        )
        .fallback(unmapped)
        .method_not_allowed_fallback(wrong_method)
        .layer(DefaultBodyLimit::max(save_limit))
        .layer(middleware::from_fn_with_state(
            preview.clone(),
            authorize_request,
        ))
        .with_state(preview);
    (app, apps)
}

#[derive(Debug)]
struct ApiError {
    status: StatusCode,
    message: &'static str,
    detail: Detail,
}

/// Most refusals need only a status and sentence. The status gives the code.
#[allow(non_snake_case)]
const fn ApiError(status: StatusCode, message: &'static str) -> ApiError {
    ApiError {
        status,
        message,
        detail: Detail {
            code: Code::for_status(status.as_u16()),
            cause: None,
            retry_after: 0,
        },
    }
}

impl ApiError {
    const fn code(mut self, code: Code) -> Self {
        self.detail.code = code;
        self
    }

    const fn rate_limited(mut self, seconds: u16) -> Self {
        self.detail.code = Code::RateLimited;
        self.detail.retry_after = seconds;
        self
    }

    const fn cause(mut self, cause: Cause) -> Self {
        self.detail.cause = Some(cause);
        self
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut response = (self.status, Json(json!({"error":self.message}))).into_response();
        response.extensions_mut().insert(self.detail);
        response
    }
}

/// A crashed task may have saved first, so its outcome is unknown. Clients keep
/// the request ID and check, as they do for any other 500.
fn stopped(_: tokio::task::JoinError) -> ApiError {
    ApiError(
        StatusCode::INTERNAL_SERVER_ERROR,
        "The server failed. Check whether the change was saved before trying again.",
    )
    .cause(Cause::Panic)
}

type Reply = Result<Json<Value>, ApiError>;
type Input = Result<Json<Value>, JsonRejection>;

const INVALID: ApiError = ApiError(StatusCode::BAD_REQUEST, "Invalid request.");
const SCHEMA: ApiError = ApiError(StatusCode::BAD_REQUEST, "Could not process this request.");
const LOCAL_REQUEST: ApiError = ApiError(StatusCode::FORBIDDEN, "Local request required.");
const AGENT_TOKEN: ApiError = ApiError(StatusCode::UNAUTHORIZED, "Agent token required.");
const OWNER_ACCESS: ApiError = ApiError(StatusCode::FORBIDDEN, "Owner access required.");
const UNKNOWN: ApiError = ApiError(StatusCode::NOT_FOUND, "Unknown workspace.");
const SIGN_IN: ApiError = ApiError(StatusCode::UNAUTHORIZED, "Sign in again.");
const UNAVAILABLE: ApiError = ApiError(
    StatusCode::SERVICE_UNAVAILABLE,
    "Could not process this request.",
);

/// Refused before any write. The same request can be sent again.
const BUSY: ApiError = ApiError(
    StatusCode::SERVICE_UNAVAILABLE,
    "The workspace is busy. Try again in a moment.",
)
.code(Code::Busy);

impl From<TaskError> for ApiError {
    fn from(error: TaskError) -> Self {
        match error {
            TaskError::Board(429, message) if message == "Notification limit reached." => {
                ApiError(StatusCode::TOO_MANY_REQUESTS, "Notification limit reached.")
            }
            TaskError::Board(status, _) => ApiError(
                StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_REQUEST),
                "Check the board change.",
            ),
            TaskError::Storage(error) => {
                let (code, message) = match error {
                    veritas_storage::Error::Busy => (Code::Busy, BUSY.message),
                    veritas_storage::Error::Full => (Code::StorageFull, error.message()),
                    _ => (Code::StorageFailed, UNAVAILABLE.message),
                };
                ApiError(StatusCode::SERVICE_UNAVAILABLE, message)
                    .code(code)
                    .cause(Cause::Storage(error))
            }
            TaskError::AlreadySetup => {
                ApiError(StatusCode::CONFLICT, "This workspace already has an owner.")
                    .code(Code::AlreadySetUp)
            }
            TaskError::Unauthenticated => SIGN_IN,
            TaskError::Conflict => ApiError(
                StatusCode::CONFLICT,
                "A newer version is available. Reload before editing again.",
            )
            .code(Code::StaleRevision),
            TaskError::MutationUsed => {
                ApiError(StatusCode::CONFLICT, "This request ID has been used.")
                    .code(Code::RequestIdUsed)
            }
            TaskError::InvalidInput(message) => ApiError(StatusCode::BAD_REQUEST, message),
            TaskError::Denied(message) => ApiError(StatusCode::FORBIDDEN, message),
            TaskError::Missing(message) => ApiError(StatusCode::NOT_FOUND, message),
            TaskError::AccountChanged(message) => ApiError(StatusCode::CONFLICT, message),
        }
    }
}

async fn database<T: Send + 'static>(
    operation: impl FnOnce() -> Result<T, TaskError> + Send + 'static,
) -> Result<T, ApiError> {
    tokio::task::spawn_blocking(operation)
        .await
        .map_err(stopped)?
        .map_err(Into::into)
}

fn remote(preview: &Preview, headers: &HeaderMap) -> bool {
    preview
        .team_origin
        .as_deref()
        .and_then(|origin| origin.strip_prefix("https://"))
        .is_some_and(|host| {
            headers
                .get(header::HOST)
                .and_then(|value| value.to_str().ok())
                == Some(host)
        })
}

fn validate_origin(
    preview: &Preview,
    headers: &HeaderMap,
    mandatory: bool,
) -> Result<(), ApiError> {
    if headers.get_all(header::HOST).iter().count() != 1 {
        return Err(ApiError(StatusCode::FORBIDDEN, "Unrecognized origin."));
    }
    let host = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok());
    let is_remote = remote(preview, headers);
    let localhost = preview
        .origin
        .replacen("http://127.0.0.1:", "http://localhost:", 1);
    let origin = if is_remote {
        if headers.get_all("x-forwarded-proto").iter().count() != 1
            || headers
                .get("x-forwarded-proto")
                .is_none_or(|scheme| scheme != "https")
            || headers.contains_key("forwarded")
        {
            return Err(ApiError(StatusCode::FORBIDDEN, "Private HTTPS required."));
        }
        preview.team_origin.as_deref().ok_or(UNAVAILABLE)?
    } else {
        if headers.keys().any(|key| {
            let key = key.as_str();
            key == "forwarded" || key.starts_with("x-forwarded-") || key.starts_with("tailscale-")
        }) {
            return Err(ApiError(
                StatusCode::FORBIDDEN,
                "Configure the team host before connecting through a proxy.",
            ));
        }
        if host == Some(preview.origin.strip_prefix("http://").ok_or(UNAVAILABLE)?) {
            preview.origin.as_str()
        } else if host == Some(localhost.strip_prefix("http://").ok_or(UNAVAILABLE)?) {
            localhost.as_str()
        } else {
            return Err(ApiError(StatusCode::FORBIDDEN, "Unrecognized origin."));
        }
    };
    if headers.get_all(header::ORIGIN).iter().count() > 1 {
        return Err(ApiError(StatusCode::FORBIDDEN, "Unrecognized origin."));
    }
    match headers.get(header::ORIGIN) {
        Some(request_origin) if request_origin == origin => Ok(()),
        None if !mandatory => Ok(()),
        None => Err(LOCAL_REQUEST),
        _ => Err(ApiError(StatusCode::FORBIDDEN, "Unrecognized origin.")),
    }
}

async fn authorize_request(
    State(preview): State<Preview>,
    request: Request,
    next: Next,
) -> Result<Response, ApiError> {
    let upgrade = live::upgrade_requested(request.headers());
    match check_request(preview, request, next, upgrade).await {
        // The live protocol rejects unauthorized upgrades without a JSON diagnostic.
        Err(error) if upgrade && error.status == StatusCode::FORBIDDEN => {
            Ok(StatusCode::FORBIDDEN.into_response())
        }
        result => result,
    }
}

async fn check_request(
    preview: Preview,
    request: Request,
    next: Next,
    upgrade: bool,
) -> Result<Response, ApiError> {
    let headers = request.headers();
    let path = request.uri().path();
    let retired = request.method() == Method::POST
        && path
            .strip_prefix("/api/automation/")
            .and_then(|s| s.strip_suffix("/complete"))
            .is_some_and(|id| !id.is_empty() && !id.contains('/'));
    let origin_required = upgrade
        || (path.starts_with("/api/")
            && !matches!(path, "/api/agent/summary" | "/api/agent/tasks")
            && !retired
            && request.method() == Method::POST);
    validate_origin(&preview, headers, origin_required)?;
    if upgrade
        && !path
            .strip_prefix("/live/")
            .is_some_and(|scope| !scope.is_empty() && !scope.contains('/'))
    {
        return Ok(StatusCode::FORBIDDEN.into_response());
    }
    let remote = remote(&preview, headers);
    if headers.contains_key(header::AUTHORIZATION)
        && !matches!(
            (request.method(), path),
            (&Method::GET, "/api/agent/summary") | (&Method::POST, "/api/agent/tasks")
        )
    {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Agent tokens only open board totals and agent tasks.",
        ));
    }
    for (name, error) in [
        ("x-veritas-worker", "Use the local worker endpoint."),
        ("x-veritas-reviewer", "Use the local review endpoint."),
        (
            "x-veritas-caller",
            "Caller grants require the local caller endpoint.",
        ),
    ] {
        if ((name == "x-veritas-worker"
            && matches!(path, "/api/native/worker" | "/api/connections/worker"))
            || (name == "x-veritas-caller"
                && (path == "/api/connections/caller" || connections::caller_path(path)))
            || (name == "x-veritas-reviewer" && path == "/api/connections/reviewer"))
            && !remote
            && request.method() == Method::POST
            && request.uri().query().is_none()
            && !headers.contains_key(header::COOKIE)
            && !headers.contains_key(header::UPGRADE)
            && !headers.contains_key("x-veritas-user")
        {
            continue;
        }
        if headers.contains_key(name) {
            return Err(ApiError(StatusCode::FORBIDDEN, error));
        }
    }
    if headers.contains_key("x-veritas-reader")
        && (remote
            || headers.contains_key(header::COOKIE)
            || request.method() != Method::GET
            || !matches!(path, "/api/changes" | "/api/connections/capabilities"))
    {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Reader grants allow local change reads only.",
        ));
    }

    if path.starts_with("/api/") && request.uri().query().is_some() && path != "/api/changes" {
        return Err(UNKNOWN);
    }
    let reference_api = path.starts_with("/api/") && !path.starts_with("/api/native/");
    if reference_api && headers.contains_key("x-veritas-workspace") {
        validate_request(&preview, headers).await?;
    }
    if path == "/api/agent/summary" && request.method() != Method::GET {
        return Err(AGENT_TOKEN);
    }
    if reference_api && !matches!(*request.method(), Method::GET | Method::POST) {
        return Err(LOCAL_REQUEST);
    }
    if retired {
        return Err(ApiError(
            StatusCode::GONE,
            "VERITAS 7 retired task-only completion. Do not retry. Check the original attempt with agent/status or finish on the 6.4 host.",
        ));
    }
    if request.method() == Method::POST
        && path.starts_with("/api/")
        && (headers.get_all(header::CONTENT_TYPE).iter().count() != 1
            || headers
                .get(header::CONTENT_TYPE)
                .is_none_or(|v| v != "application/json"))
    {
        return Err(INVALID);
    }
    let personal_asset = super::assets::personal_core_path(path)
        || super::assets::scoped_personal_path(path)
        || path == "/personal-worker.js"
        || (path == "/" && super::legacy::personal(request.uri()));
    if personal_asset {
        let store = preview.store.clone();
        if remote || database(move || store.preview_team()).await?.is_some() {
            return Err(ApiError(
                StatusCode::FORBIDDEN,
                "Personal boards are only available on the local app.",
            ));
        }
    }
    // Capacity settings only enlarge authenticated board writes. Do not let
    // them expand the login, provider, worker or ordinary API request budget.
    // The Caller handler applies its own smaller cap and credential ordering.
    let default_bytes = veritas_core::SaveLimit::DEFAULT.bytes();
    // A large save can still be in flight when we refuse it. Closing on
    // unread bytes can reset the connection and hide the 413 from the client.
    // Discard bounded, known-length uploads without allocating a board or
    // refreshing the session. Streaming requests still use the byte counter.
    if request.method() == Method::POST
        && matches!(path, "/api/save" | "/api/workspace")
        && preview.save_limit == default_bytes
        && let Some(length) = request.body().size_hint().exact()
        && length > preview.save_limit as u64
    {
        if length <= (preview.save_limit + default_bytes) as u64
            && !headers.contains_key(header::EXPECT)
        {
            use http_body_util::BodyExt;
            let mut body = request.into_body();
            let _ = tokio::time::timeout(std::time::Duration::from_secs(2), async {
                while let Some(Ok(_)) = body.frame().await {}
            })
            .await;
        }
        return Err(ApiError(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Workspace exceeds 8 MiB.",
        ));
    }
    if reference_api
        && request.method() == Method::POST
        && !connections::caller_path(path)
        && preview.save_limit > default_bytes
        && request
            .body()
            .size_hint()
            .upper()
            .is_none_or(|n| n > default_bytes as u64)
    {
        let mut maximum = default_bytes;
        if matches!(path, "/api/save" | "/api/workspace") {
            let workspace = validate_request(&preview, headers).await?;
            if let Some(hash) = auth::cookie_hash(headers, workspace)
                && actor(&preview, &hash).await?.is_some()
            {
                maximum = preview.save_limit;
            }
        }
        // Count actual bytes for chunked requests as well. No JSON parsing or
        // cookie refresh occurs before the size check.
        let (parts, body) = request.into_parts();
        return match to_bytes(body, maximum).await {
            Ok(data) => Ok(next.run(Request::from_parts(parts, Body::from(data))).await),
            Err(error) => {
                use std::error::Error;
                if !error
                    .source()
                    .is_some_and(|source| source.is::<http_body_util::LengthLimitError>())
                {
                    return Err(INVALID);
                }
                Ok((
                    StatusCode::PAYLOAD_TOO_LARGE,
                    Json(json!({"error":format!("Workspace exceeds {} MiB.",maximum/1048576)})),
                )
                    .into_response())
            }
        };
    }
    Ok(next.run(request).await)
}

async fn unmapped(request: Request) -> Response {
    let path = request.uri().path();
    if request.method() == Method::GET
        && path.starts_with("/api/")
        && !path.starts_with("/api/native/")
    {
        return LOCAL_REQUEST.into_response();
    }
    super::assets::serve(request).await
}

async fn wrong_method(
    State(preview): State<Preview>,
    request: Request,
) -> Result<Response, ApiError> {
    let path = request.uri().path();
    if path.starts_with("/api/native/") {
        return Ok(StatusCode::METHOD_NOT_ALLOWED.into_response());
    }
    if !path.starts_with("/api/") {
        return Ok(super::assets::serve(request).await);
    }
    if request.method() != Method::POST {
        return Err(LOCAL_REQUEST);
    }
    let headers = request.headers().clone();
    let workspace = validate_request(&preview, &headers).await?;
    input(
        Json::<Value>::from_request(request, &preview).await,
        workspace,
        preview.save_limit,
    )?;
    authorize(&preview, &headers, workspace).await?;
    Err(OWNER_ACCESS)
}

async fn validate_request(preview: &Preview, headers: &HeaderMap) -> Result<Uuid, ApiError> {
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

async fn touch_actor(preview: &Preview, hash: &str) -> Result<Option<Actor>, ApiError> {
    let store = preview.store.clone();
    let hash = hash.to_owned();
    database(move || store.preview_touch_session(&hash, now())).await
}

async fn authorize(
    preview: &Preview,
    headers: &HeaderMap,
    workspace: Uuid,
) -> Result<(Actor, String), ApiError> {
    authorize_session(preview, headers, workspace, true).await
}

async fn authorize_session(
    preview: &Preview,
    headers: &HeaderMap,
    workspace: Uuid,
    touch: bool,
) -> Result<(Actor, String), ApiError> {
    let hash = auth::cookie_hash(headers, workspace).ok_or(SIGN_IN)?;
    let actor = authorize_actor(preview, headers, &hash, touch).await?;
    Ok((actor, hash))
}

async fn authorize_actor(
    preview: &Preview,
    headers: &HeaderMap,
    hash: &str,
    touch: bool,
) -> Result<Actor, ApiError> {
    let actor = if touch {
        touch_actor(preview, hash).await?
    } else {
        actor(preview, hash).await?
    }
    .ok_or(SIGN_IN)?;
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
    Ok(actor)
}

async fn snapshot(preview: &Preview, actor: Uuid, hash: &str) -> Result<Snapshot, ApiError> {
    let store = preview.store.clone();
    let hash = hash.to_owned();
    database(move || store.preview_state_authorized(actor, &hash, now())).await
}

async fn state(State(preview): State<Preview>, headers: HeaderMap) -> Result<Response, ApiError> {
    let workspace = validate_request(&preview, &headers).await?;
    let hash = auth::cookie_hash(&headers, workspace);
    if let Some(hash) = hash.as_deref() {
        // Each snapshot can expand thousands of records. Bound the number
        // materialized through serialization, and check access after waiting.
        let _read = preview
            .board_reads
            .acquire()
            .await
            .map_err(|_| UNAVAILABLE)?;
        let active = if headers
            .get("x-veritas-activity")
            .is_some_and(|activity| activity == "1")
        {
            touch_actor(&preview, hash).await?
        } else {
            actor(&preview, hash).await?
        };
        if let Some(actor) = active {
            let store = preview.store.clone();
            let session = hash.to_owned();
            let state =
                database(move || store.preview_browser_state(actor.id, &session, now())).await?;
            let photos = state.photos;
            let shared = state.shared.unwrap_or(Value::Null);
            let accounts: Vec<_> = state
                .accounts
                .iter()
                .map(|account| {
                    json!({
                        "id": account.id.to_string(), "username": account.username,
                        "name": account.name, "role": account.role
                    })
                })
                .collect();
            let can_manage = matches!(state.actor.role.as_str(), "owner" | "admin");
            let mut state = json!({
                "workspace": workspace.to_string(), "team": state.team,
                "slot": state.actor.slot,
                "revision": state.revision, "version": state.version,
                "accounts": accounts, "invites": state.invites,
                "roomUnread": state.room_unread, "taskUnread": state.task_unread, "prefs": state.prefs,
                "saveBytes": preview.save_limit,
                "local": state.team.is_none() && !remote(&preview, &headers),
                "codingWorkers": true,
                "remoteLogin": state.team.is_some() && preview.team_origin.is_some(),
                "engines": [], "personalChatConnection": false,
                "workflowAgentModel": null, "googleChatConnection": false
            });
            state["shared"] = shared;
            if !photos.is_empty() {
                state["photos"] = Value::Object(photos);
            }
            let extra = providers::provider_state(
                &preview,
                &actor,
                workspace,
                hash,
                !state["team"].is_null(),
                remote(&preview, &headers),
            )
            .await?;
            if let (Some(fields), Some(extra)) = (state.as_object_mut(), extra.as_object()) {
                fields.extend(extra.clone());
            }
            if actor.role == "owner" && state["local"] == true {
                let store = preview.store.clone();
                let session = hash.to_owned();
                state["checklistHolds"] = database(move || {
                    store.job_task_holds(
                        veritas_storage::task::jobs::Owner {
                            actor: actor.id,
                            session: &session,
                        },
                        now(),
                    )
                })
                .await?;
            }
            if actor.role == "owner"
                && state["local"] == true
                && !preview.providers.engines(false).is_empty()
            {
                state["holders"] = oversight::holders(&preview, workspace, actor.id, hash).await?;
            }
            let store = preview.store.clone();
            let agents = database(move || store.agents(now())).await?;
            if !agents.is_empty() {
                state["agents"] = json!(agents);
            }
            if can_manage {
                if let Some(endpoint) =
                    workflows::endpoint(&preview.providers, !state["team"].is_null()).filter(|p| {
                        state["team"].is_null() || state["workspaceChatModel"] == p.model()
                    })
                {
                    state["workflowAgentModel"] = json!(endpoint.model());
                }
                state["agentTokens"] = json!(tokens::list(&preview, actor.id, hash).await?);
            }
            return Ok(Json(state).into_response());
        }
    }
    let team = database({
        let store = preview.store.clone();
        move || store.preview_team()
    })
    .await?
    .is_some();
    let setup = if team {
        false
    } else {
        database({
            let store = preview.store.clone();
            move || store.preview_setup_pending()
        })
        .await?
    };
    let mut gate = json!({
        "login": true, "remoteLogin": team && preview.team_origin.is_some(),
        "personalAvailable": !team && !remote(&preview,&headers), "teamInvite": team, "setup": setup
    });
    if hash.is_some() {
        gate["expired"] = json!(true);
    }
    Ok(Json(gate).into_response())
}

async fn personal(State(preview): State<Preview>, headers: HeaderMap) -> Reply {
    validate_request(&preview, &headers).await?;
    let team = database({
        let store = preview.store.clone();
        move || store.preview_team()
    })
    .await?
    .is_some();
    if team || remote(&preview, &headers) {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Personal boards are only available on the local app.",
        ));
    }
    Ok(Json(json!({"available":true})))
}

// Previews retain receipt-less browser submissions while using an internal
// request identity to share the transactional write path.
fn mutation(body: &Value) -> Result<Uuid, ApiError> {
    body.get("mutation").map_or_else(
        || Ok(Uuid::new_v4()),
        |value| Uuid::parse_str(value.as_str().ok_or(SCHEMA)?).map_err(|_| SCHEMA),
    )
}

fn edit_counters(body: &Value) -> Result<(i64, i64), ApiError> {
    body["revision"]
        .as_i64()
        .zip(body["version"].as_i64())
        .ok_or_else(|| TaskError::Conflict.into())
}

async fn save(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Result<Response, ApiError> {
    let workspace = validate_request(&preview, &headers).await?;
    let body = input(body, workspace, preview.save_limit)?;
    let (actor, hash) = authorize(&preview, &headers, workspace).await?;
    let mutation = mutation(&body)?;
    let (revision, version) = edit_counters(&body)?;
    let save = Save {
        revision,
        version,
        mutation,
        name: body["name"].as_str().ok_or(SCHEMA)?.to_owned(),
        data: body.get("data").ok_or(SCHEMA)?.clone(),
    };
    let store = preview.store.clone();
    let local = !remote(&preview, &headers);
    let configured_agents = if local && actor.role == "owner" {
        preview.providers.engines(false)
    } else {
        Vec::new()
    };
    let receipt = match tokio::task::spawn_blocking(move || {
        if local {
            store.preview_local_save(actor.id, &hash, now(), save, configured_agents)
        } else {
            store.preview_save(actor.id, &hash, now(), save)
        }
    })
    .await
    .map_err(stopped)?
    {
        Ok(receipt) => receipt,
        Err(TaskError::Board(code, message)) => {
            return Ok((
                StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_REQUEST),
                Json(json!({"error":message})),
            )
                .into_response());
        }
        Err(other) => return Err(other.into()),
    };
    restore::notify(&preview).await;
    Ok(Json(json!({"revision":receipt.revision,"version":receipt.version})).into_response())
}

async fn history(State(preview): State<Preview>, headers: HeaderMap, body: Input) -> Reply {
    let workspace = validate_request(&preview, &headers).await?;
    let body = input(body, workspace, preview.save_limit)?;
    let (actor, hash) = authorize(&preview, &headers, workspace).await?;
    let index = |value: &Value| {
        value
            .as_i64()
            .filter(|id| (0..=9007199254740991).contains(id))
            .ok_or(SCHEMA)
    };
    let task = index(&body["task"])?;
    let before = body.get("before").map(index).transpose()?;
    let result = database(move || {
        preview
            .store
            .preview_history_authorized(actor.id, &hash, now(), task, before)
    })
    .await?;
    Ok(Json(
        json!({"revision":result.revision,"rows":result.rows,"more":result.more}),
    ))
}

async fn operations(
    State(preview): State<Preview>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let workspace = validate_request(&preview, &headers).await?;
    let hash = auth::cookie_hash(&headers, workspace).ok_or(SIGN_IN)?;
    let member = actor(&preview, &hash).await?.ok_or(SIGN_IN)?;
    if headers
        .get("x-veritas-user")
        .is_none_or(|v| v != member.id.to_string().as_str())
    {
        return Err(SIGN_IN);
    }
    Ok((
        [(header::CONTENT_TYPE, "application/json")],
        include_str!("task/operations.json"),
    )
        .into_response())
}

#[cfg(test)]
mod refusal_tests;
#[cfg(test)]
mod tests;
