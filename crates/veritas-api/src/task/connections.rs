//! Local version-one Caller and brief worker adapters.

mod connector;
mod demo;
mod files;
pub(super) mod hosted;
mod local_worker;
mod tools;
mod wire;

use crate::task::stopped;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

use axum::body::to_bytes;
use tokio::sync::Semaphore;
use veritas_storage::task::connections::{
    AppKey, CHECKLIST_READER, Caller, HostedCaller, Owner, approved_checklist_adapter,
};

use super::*;

const CALLER_CODE: &str = "x-veritas-caller";
const WORKER_CODE: &str = "x-veritas-worker";
const CALLER_LIMIT: usize = 131_072;
const MAX_CODES: usize = 32;
const RECONNECT: ApiError = ApiError(StatusCode::UNAUTHORIZED, "Reconnect the caller.");
const APPS_OFF: ApiError = ApiError(
    StatusCode::CONFLICT,
    "Set VERITAS_APPS_HOST and restart VERITAS before you connect a hosted app.",
);
const WORKER_ENDED: ApiError = ApiError(StatusCode::FORBIDDEN, "Worker access ended.");

#[derive(Clone)]
pub(super) struct Codes {
    registry: Arc<Mutex<Registry>>,
    checklist_installed: bool,
    demo_enabled: bool,
    local_worker_slots: Arc<Semaphore>,
    apps: hosted::Apps,
}

impl Codes {
    pub(super) fn with_apps(host: Option<String>) -> Self {
        Self {
            apps: hosted::Apps::new(host),
            ..Self::default()
        }
    }
}

impl Default for Codes {
    fn default() -> Self {
        let installed = std::env::var_os("VERITAS_CHECKLIST_PY")
            .is_some_and(|path| approved_checklist_adapter(std::path::Path::new(&path)));
        Self {
            registry: Arc::new(Mutex::new(Registry::default())),
            checklist_installed: installed,
            demo_enabled: std::env::var("VERITAS_DEMO_RUNNER").as_deref() == Ok("1"),
            local_worker_slots: Arc::new(Semaphore::new(
                veritas_storage::task::jobs::MAX_PARALLEL as usize,
            )),
            apps: hosted::Apps::default(),
        }
    }
}

#[derive(Default)]
struct Registry {
    callers: HashMap<String, Code>,
    /// Files shared with each lasting connection since the server started.
    hosted: HashMap<Uuid, Code>,
    workers: HashMap<String, Ticket>,
    local: HashMap<Uuid, LocalConsent>,
}

struct LocalConsent {
    id: Uuid,
    session: String,
    fingerprint: Value,
    expires: i64,
}

#[derive(Clone)]
struct Code {
    identity: Caller,
    expires: i64,
    shares: HashMap<Uuid, files::Share>,
}

#[derive(Clone)]
struct Ticket {
    code: Code,
    job: Uuid,
}

pub(super) use wire::caller_path;

pub(super) fn routes() -> Router<Preview> {
    Router::new()
        .route("/api/connections/owner", post(owner))
        .route("/api/connections/worker", post(worker))
        .route("/api/connections/caller", post(caller))
        .route("/api/connections/caller/v1/testReceipt", post(caller))
        .route("/api/connections/caller/v1/discover", post(caller))
        .route("/api/connections/caller/v1/project.summary", post(caller))
        .route("/api/connections/caller/v1/task.create", post(caller))
        .route("/api/connections/caller/v1/task.update", post(caller))
        .route("/api/connections/caller/v1/prd.generate", post(caller))
        .route("/api/connections/caller/v1/brief.review", post(caller))
        .route("/api/connections/caller/v1/demo.record", post(caller))
        .route("/api/connections/caller/v1/quorum.request", post(caller))
        .route("/api/connections/caller/v1/guide.generate", post(caller))
        .route("/api/connections/caller/v1/workflow.start", post(caller))
        .route("/api/connections/caller/v1/status", post(caller))
        .route("/api/connections/caller/v1/decision", post(caller))
        .route("/api/connections/caller/v1/attachment", post(caller))
        .route("/api/connections/caller/v1/attachment.link", post(caller))
        .route(
            "/api/connections/caller/v1/attachment.download/{linkId}",
            post(caller),
        )
        .route("/api/connections/caller/v1/cancel", post(caller))
        .route("/api/connections/caller/v1/history", post(caller))
        .route("/api/connections/caller/v1/next", post(caller))
        .route("/api/connections/caller/v1/ack", post(caller))
}

fn connection_id(doc: &Value, key: &str) -> Result<Uuid, ApiError> {
    doc[key]
        .as_str()
        .and_then(|value| Uuid::parse_str(value).ok())
        .ok_or(SCHEMA)
}

fn credential<'a>(headers: &'a HeaderMap, header: &'static str) -> Option<&'a str> {
    let mut all = headers.get_all(header).iter();
    let code = all.next()?.to_str().ok()?;
    if code.is_empty() || all.next().is_some() {
        return None;
    }
    Some(code)
}

fn scope(doc: &Value, workspace: Uuid) -> Result<(), ApiError> {
    if !doc.is_object() {
        return Err(INVALID);
    }
    for key in ["workspace", "workspaceId"] {
        if doc
            .get(key)
            .is_some_and(|value| value != &workspace.to_string())
        {
            return Err(UNKNOWN);
        }
    }
    Ok(())
}

async fn owner(State(preview): State<Preview>, headers: HeaderMap, body: Input) -> Reply {
    let workspace = validate_request(&preview, &headers).await?;
    let doc = input(body, workspace, preview.save_limit)?;
    let (actor, hash) = authorize(&preview, &headers, workspace).await?;
    if remote(&preview, &headers)
        || actor.role != "owner"
        || doc["workspace"] != workspace.to_string()
        || doc["version"].as_f64() != Some(1.0)
    {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Local owner and version 1 required.",
        ));
    }
    let member = Owner {
        id: actor.id,
        session: hash,
    };
    let result = if doc["command"] == "runWorker" {
        // Once admitted, finish even if the owner loses the HTTP response.
        // The browser can replay the same request to retrieve the receipt.
        tokio::spawn(local_worker::run(preview, member, doc)).await
    } else {
        tokio::task::spawn_blocking(move || owner_request(&preview, &member, doc, false)).await
    }
    .map_err(|_| UNAVAILABLE)??;
    Ok(Json(result))
}

fn owner_request(
    preview: &Preview,
    owner: &Owner,
    mut input: Value,
    worker_slot: bool,
) -> Result<Value, ApiError> {
    let command = input["command"].as_str().ok_or(SCHEMA)?.to_owned();
    let command = command.as_str();
    let mut codes = preview
        .connections
        .registry
        .lock()
        .map_err(|_| UNAVAILABLE)?;
    let at = now();
    codes.local.retain(|_, consent| consent.expires > at);
    if command == "runWorker" {
        let grant = connection_id(&input, "grantId")?;
        let id = connection_id(&input, "id")?;
        let confirmation = codes
            .local
            .get(&grant)
            .filter(|entry| entry.id == id && entry.session == owner.session)
            .map(|entry| json!({"fingerprint":entry.fingerprint,"expires":entry.expires}));
        // This field is only ever set from the server's current preview.
        input["_workerConfirmation"] = confirmation.unwrap_or(Value::Null);
    }
    codes.callers.retain(|_, code| code.expires > at);
    codes.workers.retain(|_, ticket| ticket.code.expires > at);
    if matches!(command, "files" | "shareFile" | "withdrawFile") {
        return files::owner(preview, &mut codes, owner, &input, at);
    }
    if command == "connector" {
        let host = preview.connections.apps.host.as_deref().ok_or(APPS_OFF)?;
        let grant = preview.store.preview_connection_owner(
            owner,
            json!({"command":"inspect","grantId":connection_id(&input, "grantId")?}),
            at,
        )?;
        if grant["hosted"] != true || grant["state"] == "revoked" {
            return Err(ApiError(
                StatusCode::CONFLICT,
                "Choose a hosted connection that hasn't been revoked.",
            ));
        }
        let workspace = connection_id(&input, "workspace")?;
        return connector::definition(host, workspace, &grant);
    }
    if command == "confirmSubscriber" {
        let grant = connection_id(&input, "grantId")?;
        let status = preview.store.preview_connection_owner(
            owner,
            json!({"command":"inspect","grantId":grant}),
            at,
        )?;
        let code = codes
            .callers
            .values_mut()
            .find(|code| {
                code.identity.grant == grant
                    && code.identity.owner.id == owner.id
                    && code.identity.owner.session == owner.session
                    && status["generation"] == code.identity.generation
                    && status["state"] == "active"
                    && status["pausedAll"] == false
                    && status["action"] == "events.read"
            })
            .ok_or(ApiError(
                StatusCode::FORBIDDEN,
                "Use the session that issued the active code.",
            ))?;
        if code
            .identity
            .pairing
            .as_deref()
            .is_none_or(|pairing| input["pairing"] != pairing)
        {
            return Err(ApiError(
                StatusCode::CONFLICT,
                "Enter the current number shown by the receiving app.",
            ));
        }
        code.identity.confirmed = true;
        code.identity.pairing = None;
        return Ok(json!({"confirmed":true}));
    }
    let lasting = match command {
        "create" => input["policy"]["hosted"] == true,
        "rotate" => {
            let grant = connection_id(&input, "grantId")?;
            preview.store.preview_connection_owner(
                owner,
                json!({"command":"inspect","grantId":grant}),
                at,
            )?["hosted"]
                == true
        }
        _ => false,
    };
    if lasting && preview.connections.apps.host.is_none() {
        return Err(APPS_OFF);
    }
    let replacement = if matches!(command, "create" | "rotate") {
        let replaces = command == "rotate"
            && codes
                .callers
                .values()
                .any(|entry| input["grantId"] == entry.identity.grant.to_string());
        if !lasting && codes.callers.len() >= MAX_CODES && !replaces {
            return Err(ApiError(
                StatusCode::TOO_MANY_REQUESTS,
                "Disconnect an unused caller.",
            ));
        }
        Some(auth::new_token()?)
    } else {
        None
    };
    let receipt = Uuid::new_v4().simple().to_string()[..10].to_owned();
    // Only the server sets this field. A lasting key is saved with its grant.
    input["_key"] = match &replacement {
        Some((_, digest)) if lasting => json!({"digest":digest,"receipt":receipt}),
        _ => Value::Null,
    };
    let mut worker_info = None;
    if command == "accept" {
        let grant = connection_id(&input, "grantId")?;
        let policy = preview.store.preview_connection_owner(
            owner,
            json!({"command":"inspect","grantId":grant}),
            at,
        )?;
        if policy["action"] == "brief.review" {
            worker_info = Some((
                grant,
                connection_id(&input, "job")?,
                policy["generation"].as_i64().ok_or(UNAVAILABLE)?,
                auth::new_token()?,
            ));
        }
    }
    let mut routes = if matches!(command, "create" | "accept") {
        preview
            .providers
            .engines(preview.store.preview_team()?.is_some())
    } else {
        Vec::new()
    };
    if preview.connections.demo_enabled {
        routes.push("demo.record".into());
    }
    if preview.connections.checklist_installed {
        routes.push(CHECKLIST_READER.to_owned());
    }
    let mut result = preview.store.preview_connection_owner_with_worker_slot(
        owner,
        input.clone(),
        at,
        &routes,
        worker_slot,
    )?;
    if command == "accept"
        && preview.connections.demo_enabled
        && let Some(capture) = result.as_object_mut().and_then(|v| v.remove("_capture"))
    {
        let grant = connection_id(&input, "grantId")?;
        let job = connection_id(&result, "id")?;
        let generation = capture["generation"].as_i64().ok_or(UNAVAILABLE)?;
        let deadline = result["deadline"].as_i64().ok_or(UNAVAILABLE)?;
        let run = demo::Run {
            store: preview.store.clone(),
            owner: owner.clone(),
            grant,
            job,
            generation,
            deadline,
        };
        tokio::spawn(run.execute(capture));
        return Ok(result);
    }
    if command == "previewWorker" {
        let grant = connection_id(&input, "grantId")?;
        let id = Uuid::new_v4();
        let expires = result["until"].as_i64().ok_or(UNAVAILABLE)?;
        codes.local.insert(
            grant,
            LocalConsent {
                id,
                session: owner.session.clone(),
                fingerprint: result["consent"].clone(),
                expires,
            },
        );
        result["id"] = json!(id);
    }
    if command == "runWorker" && result.get("_workerPayload").is_some() {
        // Only a new durable admission consumes consent. Drop the registry
        // lock before running the adapter so pause and revoke can proceed.
        codes.local.remove(&connection_id(&input, "grantId")?);
    }
    if matches!(command, "revoke" | "rotate" | "pause" | "pauseAll") {
        for code in codes.callers.values_mut().filter(|code| {
            command == "pauseAll" || input["grantId"] == code.identity.grant.to_string()
        }) {
            for share in code.shares.values_mut() {
                share.clear_link();
            }
        }
        for share in codes
            .hosted
            .values_mut()
            .filter(|code| {
                command == "pauseAll" || input["grantId"] == code.identity.grant.to_string()
            })
            .flat_map(|code| code.shares.values_mut())
        {
            share.clear_link();
        }
        if command == "pauseAll" {
            codes.local.clear();
        } else if let Ok(grant) = connection_id(&input, "grantId") {
            codes.local.remove(&grant);
        }
        codes.workers.retain(|_, ticket| {
            command != "pauseAll" && input["grantId"] != ticket.code.identity.grant.to_string()
        });
    }
    if matches!(command, "revoke" | "rotate") {
        codes
            .callers
            .retain(|_, code| input["grantId"] != code.identity.grant.to_string());
        codes.hosted.remove(&connection_id(&input, "grantId")?);
    }
    if command == "resume" {
        for code in codes.callers.values_mut() {
            if input["grantId"] == code.identity.grant.to_string() {
                code.identity.test_receipt = None;
            }
        }
    }
    if command == "list" {
        // Null means this host could serve hosted apps but the owner hasn't
        // turned their address on.
        result["appsHost"] = json!(preview.connections.apps.host.as_deref());
        for entry in result["entries"].as_array_mut().into_iter().flatten() {
            if entry["hosted"] == true {
                // A password change ends the key and leaves its history.
                let key = preview
                    .store
                    .app_key(AppKey::Grant(connection_id(entry, "grantId")?), at)?;
                entry["keyEnded"] = json!(key.is_none());
                entry["confirmed"] = json!(true);
                continue;
            }
            if entry.get("subscription").is_some() {
                entry["confirmed"] = json!(
                    codes
                        .callers
                        .values()
                        .any(|code| entry["grantId"] == code.identity.grant.to_string()
                            && code.identity.confirmed)
                );
            }
        }
    }
    if let Some((token, digest)) = replacement {
        let test_receipt =
            if result["action"] == "project.summary" || result.get("workflow").is_some() {
                result["testReceipt"] = json!(receipt);
                Some(receipt)
            } else {
                None
            };
        result["code"] = json!(token);
        if lasting {
            result["appsHost"] = json!(preview.connections.apps.host.as_deref());
            return Ok(result);
        }
        let identity = Caller {
            owner: owner.clone(),
            grant: connection_id(&result, "grantId")?,
            generation: result["generation"].as_i64().ok_or(UNAVAILABLE)?,
            test_receipt,
            pairing: (result["action"] == "events.read")
                .then(|| Uuid::new_v4().simple().to_string()[..10].to_owned()),
            confirmed: false,
            key: None,
        };
        let expires = result["expires"].as_i64().ok_or(UNAVAILABLE)?;
        codes.callers.insert(
            digest,
            Code {
                identity,
                expires,
                shares: HashMap::new(),
            },
        );
    }
    let started = result
        .as_object_mut()
        .and_then(|result| result.remove("_workerStarted"))
        == Some(json!(true));
    if let Some((grant, job, generation, (token, digest))) = worker_info
        && started
        && result["status"] == "running"
        && !codes.workers.values().any(|ticket| ticket.job == job)
    {
        let identity = Caller {
            owner: owner.clone(),
            grant,
            generation,
            test_receipt: None,
            pairing: None,
            confirmed: false,
            key: None,
        };
        let expires = result["deadline"].as_i64().ok_or(UNAVAILABLE)?;
        codes.workers.insert(
            digest,
            Ticket {
                code: Code {
                    identity,
                    expires,
                    shares: HashMap::new(),
                },
                job,
            },
        );
        result["workerCode"] = json!(token);
    }
    Ok(result)
}

async fn caller(State(preview): State<Preview>, request: Request) -> Result<Response, ApiError> {
    let (parts, body) = request.into_parts();
    let path = parts.uri.path();
    let headers = &parts.headers;
    let workspace = validate_request(&preview, headers).await?;
    if remote(&preview, headers)
        || (headers.contains_key(header::COOKIE) && headers.contains_key(CALLER_CODE))
    {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Caller grants require the local caller endpoint.",
        ));
    }
    let doc = read(path, &bytes(body).await?, workspace)?;
    let key = credential(headers, CALLER_CODE)
        .ok_or(RECONNECT)?
        .to_owned();
    respond(preview, None, doc, key).await
}

async fn bytes(body: Body) -> Result<axum::body::Bytes, ApiError> {
    to_bytes(body, CALLER_LIMIT).await.map_err(|_| {
        ApiError(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Workspace exceeds 0.125 MiB.",
        )
    })
}

fn read(path: &str, bytes: &[u8], workspace: Uuid) -> Result<Value, ApiError> {
    let doc: Value = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    if !doc.is_object() {
        return Err(INVALID);
    }
    let doc = wire::envelope(path, doc)?;
    scope(&doc, workspace)?;
    if doc["workspace"] != workspace.to_string() || doc["version"].as_f64() != Some(1.0) {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Use the local workspace and version 1.",
        ));
    }
    Ok(doc)
}

/// Answer one request, from a local code unless a lasting key was found.
async fn respond(
    preview: Preview,
    lasting: Option<HostedCaller>,
    doc: Value,
    key: String,
) -> Result<Response, ApiError> {
    let digest = auth::digest(&key);
    let monitor = matches!(doc["command"].as_str(), Some("submit" | "event"));
    let mut response = tokio::task::spawn_blocking(move || {
        let mut codes = preview
            .connections
            .registry
            .lock()
            .map_err(|_| UNAVAILABLE)?;
        let at = now();
        let code = match lasting {
            Some(found) => hosted::code(&mut codes.hosted, found),
            None => codes
                .callers
                .get_mut(&digest)
                .filter(|value| value.expires > at)
                .ok_or(RECONNECT)?,
        };
        if let Some(command @ ("attachment" | "attachment.link" | "attachment.download")) =
            doc["command"].as_str()
        {
            return files::caller(&preview, code, &doc, command, at)
                .map(|value| Json(value).into_response());
        }
        let identity = code.identity.clone();
        drop(codes);
        let event = doc["command"] == "event";
        match preview
            .store
            .preview_connection_call(&identity, doc, &key, at)
        {
            Ok(value) => Ok(Json(value).into_response()),
            // Registered event senders need the field names to correct a rejected
            // mapping. Never relay submitted values or unrelated board errors.
            Err(TaskError::Board(400, message))
                if event && message.ends_with(" Correct the fields and resend.") =>
            {
                Ok((StatusCode::BAD_REQUEST, Json(json!({"error":message}))).into_response())
            }
            Err(TaskError::Board(413, _)) if event => Err(ApiError(
                StatusCode::PAYLOAD_TOO_LARGE,
                "Reduce the event to 64 KiB.",
            )),
            Err(other) => Err(other.into()),
        }
    })
    .await
    .map_err(stopped)??;
    if monitor && response.status().is_success() {
        response.headers_mut().insert(
            header::LINK,
            axum::http::HeaderValue::from_static(
                "</api/connections/caller/v1/status>; rel=\"monitor\"",
            ),
        );
    }
    Ok(response)
}

async fn worker(State(preview): State<Preview>, headers: HeaderMap, body: Input) -> Reply {
    let workspace = validate_request(&preview, &headers).await?;
    let doc = input(body, workspace, preview.save_limit)?;
    let code = credential(&headers, WORKER_CODE)
        .ok_or(ApiError(StatusCode::FORBIDDEN, "Worker unavailable."))?;
    if remote(&preview, &headers) || headers.contains_key(header::COOKIE) {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Use the local worker endpoint.",
        ));
    }
    let digest = auth::digest(code);
    let value = tokio::task::spawn_blocking(move || {
        let ticket = preview
            .connections
            .registry
            .lock()
            .map_err(|_| UNAVAILABLE)?
            .workers
            .get(&digest)
            .filter(|v| v.code.expires > now())
            .cloned()
            .ok_or(WORKER_ENDED)?;
        preview
            .store
            .preview_connection_worker(&ticket.code.identity, ticket.job, doc, now())
            .map_err(ApiError::from)
    })
    .await
    .map_err(stopped)??;
    Ok(Json(value))
}
