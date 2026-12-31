//! Compatibility endpoints for private Chat attempts. Model adapters are opt-in.
pub(crate) mod loopback;
mod models;
use super::*;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::time::Duration;
use veritas_storage::task::providers as storage;
use veritas_worker::providers::{
    self as worker, Attempt, Authorized, Catalog, Fixture, Kind, MemberRole, Message, Principal,
    Readiness, Registration, Surface, Use,
};

const UNAVAILABLE_AGENT: ApiError = ApiError(
    StatusCode::SERVICE_UNAVAILABLE,
    "No local agent configured.",
);
const AGENT_ACCESS: ApiError = ApiError(
    StatusCode::FORBIDDEN,
    "Agent access is unavailable for this account.",
);
const UPDATE_REVIEW: ApiError = ApiError(
    StatusCode::CONFLICT,
    "Provider settings changed. Review the message again.",
);
const BODY_LIMIT: usize = 131_072;
const MODEL: &str = "fixture-chat";
const INSTRUCTIONS: &str = "Local synthetic fixture. Does not contact a provider.";

#[derive(Clone)]
pub(super) struct Service {
    generation: Uuid,
    fixture: Option<Fixture>,
    fixture_timeout: Duration,
    monthly_limit: u32,
    personal: Option<loopback::Endpoint>,
    harness: Option<loopback::Endpoint>,
    workspace: Option<loopback::Endpoint>,
    workspace_extras: Vec<loopback::Endpoint>,
    workspace_monthly_limit: Option<u32>,
}

#[derive(Clone)]
enum Backend {
    Fixture(Fixture, Duration),
    Loopback(loopback::Endpoint),
}

impl Backend {
    fn model(&self) -> &str {
        match self {
            Self::Fixture(..) => MODEL,
            Self::Loopback(endpoint) => endpoint.model(),
        }
    }

    fn synthetic(&self) -> bool {
        matches!(self, Self::Fixture(..))
    }
}

impl Service {
    pub(super) fn from_environment() -> Self {
        let fixture_enabled = std::env::var("VERITAS_SYNTHETIC_CHAT").as_deref() == Ok("1");
        let mode = std::env::var("VERITAS_SYNTHETIC_CHAT_MODE").unwrap_or_default();
        let fixture_limit = match std::env::var("VERITAS_SYNTHETIC_CHAT_MONTHLY_REQUESTS") {
            Ok(limit) => limit
                .parse()
                .ok()
                .filter(|limit| (1..=1000).contains(limit)),
            Err(std::env::VarError::NotPresent) => Some(20),
            Err(std::env::VarError::NotUnicode(_)) => None,
        };
        let mut service = Self::configured(
            fixture_enabled && fixture_limit.is_some(),
            &mode,
            fixture_limit.unwrap_or(20),
        );
        if !fixture_enabled && std::env::var("VERITAS_NATIVE_LOOPBACK_CHAT").as_deref() == Ok("1") {
            service.personal = configured_endpoint("MODEL");
            service.harness = configured_endpoint("HARNESS");
            service.workspace_monthly_limit = std::env::var("VERITAS_TEAM_MODEL_MONTHLY_REQUESTS")
                .ok()
                .and_then(|limit| limit.parse().ok())
                .filter(|limit| (1..=1_000_000).contains(limit));
            if service.workspace_monthly_limit.is_some() {
                service.workspace = configured_endpoint("TEAM_MODEL");
                if let Some(primary) = service.workspace.as_ref() {
                    let names =
                        std::env::var("VERITAS_TEAM_MODEL_EXTRA_MODELS").unwrap_or_default();
                    match models::extra_endpoints(primary, &names) {
                        Ok(extras) => service.workspace_extras = extras,
                        Err(_) => service.workspace = None,
                    }
                }
            }
        }
        service
    }

    fn configured(enabled: bool, mode: &str, monthly_limit: u32) -> Self {
        let fixture = if enabled {
            match mode {
                "" | "reply" => Some(Fixture::Reply),
                "slow" | "timeout" => Some(Fixture::Slow),
                "failure" => Some(Fixture::Failure),
                "unavailable" => Some(Fixture::Unavailable),
                _ => None,
            }
        } else {
            None
        };
        let fixture_timeout = if mode == "timeout" {
            Duration::from_millis(15)
        } else {
            Duration::from_secs(15)
        };
        Self {
            generation: Uuid::new_v4(),
            fixture,
            fixture_timeout,
            monthly_limit,
            personal: None,
            harness: None,
            workspace: None,
            workspace_extras: Vec::new(),
            workspace_monthly_limit: None,
        }
    }

    pub(super) fn workspace_endpoint(&self, team: bool) -> Option<loopback::Endpoint> {
        if team {
            self.workspace.clone()
        } else {
            self.personal.clone()
        }
    }

    fn backend(&self, team: bool, engine: &str) -> Option<Backend> {
        if let Some(fixture) = self.fixture
            && ((team && engine == "Workspace model") || (!team && engine == "Veritas"))
        {
            return Some(Backend::Fixture(fixture, self.fixture_timeout));
        }
        let endpoint = match (team, engine) {
            (false, "My harness") => self.harness.clone(),
            (false, "Veritas") | (true, "Workspace model") => self.workspace_endpoint(team),
            (true, selected) => selected.strip_prefix("Workspace model:").and_then(|name| {
                self.workspace_extras
                    .iter()
                    .find(|endpoint| endpoint.model() == name)
                    .cloned()
            }),
            _ => None,
        };
        endpoint.map(Backend::Loopback)
    }

    pub(super) fn engines(&self, team: bool) -> Vec<String> {
        if team {
            return self
                .backend(true, "Workspace model")
                .into_iter()
                .map(|_| "Workspace model".to_owned())
                .chain(
                    self.workspace_extras
                        .iter()
                        .map(|endpoint| format!("Workspace model:{}", endpoint.model())),
                )
                .collect();
        }
        ["Veritas", "My harness"]
            .into_iter()
            .filter(|engine| self.backend(false, engine).is_some())
            .map(str::to_owned)
            .collect()
    }

    fn limit(&self, team: bool) -> u32 {
        if team {
            self.workspace_monthly_limit.unwrap_or(self.monthly_limit)
        } else {
            self.monthly_limit
        }
    }

    fn catalog(
        &self,
        principal: Principal,
        policy: &storage::ApprovedModels,
    ) -> Result<Catalog, ApiError> {
        let mut catalog = Catalog::default();
        let team = principal.surface == Surface::TeamWeb;
        for engine in self.engines(team) {
            let backend = self.backend(team, &engine).ok_or(UNAVAILABLE_AGENT)?;
            if team && !models::approved(policy, &engine, backend.model()) {
                continue;
            }
            let kind = match engine.as_str() {
                _ if team => Kind::WorkspaceModel,
                "My harness" => Kind::Harness,
                _ => Kind::Veritas,
            };
            catalog
                .register(Registration {
                    kind,
                    model: backend.model().to_owned(),
                    generation: self.generation,
                    readiness: Readiness::Ready,
                    uses: vec![Use::Chat],
                    primary: !team || engine == "Workspace model",
                    workspace: principal.workspace,
                    owner: None,
                    monthly_limit: Some(self.limit(team).into()),
                })
                .map_err(map_worker)?;
        }
        Ok(catalog)
    }

    fn revision(&self, identity: Principal, engine: &str, model_revision: i64) -> String {
        let team = identity.surface == Surface::TeamWeb;
        let target = self.backend(team, engine).map(|backend| match backend {
            Backend::Loopback(endpoint) => endpoint.id(),
            Backend::Fixture(..) => MODEL.to_owned(),
        });
        let values = (
            self.generation,
            identity.workspace,
            identity.actor,
            identity.session,
            engine,
            target,
            self.limit(team),
            model_revision,
        );
        digest(serde_json::to_vec(&values).expect("provider selection is bounded JSON"))
    }
}

fn configured_endpoint(prefix: &str) -> Option<loopback::Endpoint> {
    let url = std::env::var(format!("VERITAS_{prefix}_URL")).ok()?;
    let model =
        std::env::var(format!("VERITAS_{prefix}_NAME")).unwrap_or_else(|_| "local".to_owned());
    loopback::Endpoint::parse(&url, &model).ok()
}

pub(super) fn routes() -> Router<Preview> {
    Router::new()
        .route("/api/agent", post(legacy))
        .route("/api/agent/controls", post(controls))
        .route("/api/agent/launch", post(launch))
        .route("/api/agent/status", post(status))
        .route("/api/agent/cancel", post(cancel))
        .route("/api/chat/workspace-models", post(models::update))
}

pub(super) async fn provider_state(
    preview: &Preview,
    actor: &Actor,
    workspace: Uuid,
    hash: &str,
    team: bool,
) -> Result<Value, ApiError> {
    let service = &preview.providers;
    let engines = service.engines(team);
    if engines.is_empty() || !allows(actor, team) {
        return Ok(json!({}));
    }
    let mut view = json!({"engines":engines});
    if service.fixture.is_some() {
        view["syntheticChat"] = json!(true);
    }
    if team {
        let policy = models::read(&preview.store, workspace, actor.id, hash).await?;
        let visible = models::visible(service, &policy);
        view["engines"] = json!(visible.iter().map(|(engine, _)| engine).collect::<Vec<_>>());
        view["workspaceChatModels"] = json!(
            visible
                .iter()
                .map(|(engine, model)| json!({
                    "engine":engine, "model":model
                }))
                .collect::<Vec<_>>()
        );
        view["workspaceChatLimit"] = json!(service.limit(true));
        if let Some((_, model)) = visible
            .iter()
            .find(|(engine, _)| engine == "Workspace model")
        {
            view["workspaceChatModel"] = json!(model);
        }
        if matches!(actor.role.as_str(), "owner" | "admin") {
            view["workspaceChatSettings"] = models::settings(service, &policy);
        }
    }
    Ok(view)
}

#[derive(Clone)]
struct Caller {
    principal: Principal,
    hash: String,
}

impl Caller {
    fn claim(&self) -> storage::Access<'_> {
        storage::Access {
            workspace: self.principal.workspace,
            actor: self.principal.actor,
            hash: &self.hash,
            now: now(),
        }
    }
}

fn allows(actor: &Actor, team: bool) -> bool {
    if team {
        matches!(actor.role.as_str(), "owner" | "admin" | "member")
    } else {
        actor.role == "owner"
    }
}

async fn caller(
    preview: &Preview,
    headers: &HeaderMap,
    body: Input,
) -> Result<(Caller, Value), ApiError> {
    let workspace = validate_request(preview, headers).await?;
    let data = input(body, workspace, preview.save_limit)?;
    if serde_json::to_vec(&data).map_err(|_| INVALID)?.len() > BODY_LIMIT {
        return Err(ApiError(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Agent request is too large.",
        ));
    }
    let (actor, hash) = authorize(preview, headers, workspace).await?;
    let store = preview.store.clone();
    let team = database(move || store.preview_team()).await?.is_some();
    if !allows(&actor, team) || (!team && remote(preview, headers)) {
        return Err(AGENT_ACCESS);
    }
    let role = match actor.role.as_str() {
        "owner" => MemberRole::Owner,
        "admin" => MemberRole::Admin,
        "member" => MemberRole::Member,
        _ => return Err(AGENT_ACCESS),
    };
    let store = preview.store.clone();
    let claim_hash = hash.clone();
    let session = provider_db(move || {
        store.provider_session(&storage::Access {
            workspace,
            actor: actor.id,
            hash: &claim_hash,
            now: now(),
        })
    })
    .await?;
    Ok((
        Caller {
            principal: Principal {
                workspace,
                actor: actor.id,
                session,
                role,
                surface: if team {
                    Surface::TeamWeb
                } else {
                    Surface::PersonalWeb
                },
            },
            hash,
        },
        data,
    ))
}

fn team(who: &Caller) -> bool {
    who.principal.surface == Surface::TeamWeb
}

async fn controls(State(preview): State<Preview>, headers: HeaderMap, body: Input) -> Reply {
    let (who, input) = caller(&preview, &headers, body).await?;
    if input["action"] != "preview" {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Agent controls unavailable.",
        ));
    }
    let engine = input["engine"].as_str().ok_or(INVALID)?;
    let policy = models::current(&preview.store, &who).await?;
    let backend = preview
        .providers
        .backend(team(&who), engine)
        .ok_or(ApiError(StatusCode::CONFLICT, "Provider unavailable."))?;
    if team(&who) && !models::approved(&policy, engine, backend.model()) {
        return Err(ApiError(StatusCode::CONFLICT, "Provider unavailable."));
    }
    let instructions = if backend.synthetic() {
        INSTRUCTIONS
    } else {
        "This request sends the reviewed context to a model on this host."
    };
    Ok(Json(json!({
        "revision": 0,
        "instructions": instructions,
        "providerRevision": preview.providers.revision(who.principal, engine, policy.revision),
        "synthetic": backend.synthetic()
    })))
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum Mode {
    Start,
    #[serde(rename = "follow-up")]
    FollowUp,
    Fork,
    Resume,
    Acp,
}

impl Mode {
    fn label(&self) -> &'static str {
        match self {
            Self::Start => "start",
            Self::FollowUp => "follow-up",
            Self::Fork => "fork",
            Self::Resume => "resume",
            Self::Acp => "acp",
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Launch {
    request_id: Uuid,
    thread_id: Uuid,
    task: Option<u64>,
    engine: String,
    #[serde(default = "start_mode")]
    mode: Mode,
    messages: Vec<Message>,
    preview_revision: Option<u32>,
    provider_revision: Option<String>,
}

fn start_mode() -> Mode {
    Mode::Start
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Signature<'a> {
    thread: Uuid,
    task: Option<u64>,
    engine: &'a str,
    mode: &'a Mode,
    payload: &'a Value,
    preview_revision: Option<u32>,
    provider_revision: &'a Option<String>,
}

fn digest(data: Vec<u8>) -> String {
    format!("{:x}", Sha256::digest(data))
}

async fn launch(State(preview): State<Preview>, headers: HeaderMap, body: Input) -> Reply {
    let (who, input) = caller(&preview, &headers, body).await?;
    Ok(Json(json!(start(&preview, who, input).await?.1)))
}

async fn legacy(State(preview): State<Preview>, headers: HeaderMap, body: Input) -> Reply {
    let (who, mut input) = caller(&preview, &headers, body).await?;
    if team(&who) {
        return Err(AGENT_ACCESS);
    }
    if input["requestId"].is_null() {
        input["requestId"] = json!(Uuid::new_v4());
    }
    if input["threadId"].is_null() {
        input["threadId"] = json!(Uuid::new_v4());
    }
    let (key, mut receipt) = start(&preview, who.clone(), input).await?;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(31);
    while receipt.status == "running" && tokio::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(40)).await;
        let store = preview.store.clone();
        let who = who.clone();
        receipt = provider_db(move || store.provider_status(&who.claim(), key, false)).await?;
    }
    receipt
        .reply
        .map(|reply| Json(json!({"reply":reply})))
        .ok_or(ApiError(
            StatusCode::BAD_GATEWAY,
            "Agent unavailable. Check the connection and retry.",
        ))
}

async fn start(
    preview: &Preview,
    who: Caller,
    input: Value,
) -> Result<(storage::Lookup, storage::Receipt), ApiError> {
    let is_team = team(&who);
    if preview.providers.engines(is_team).is_empty() {
        return Err(if is_team {
            AGENT_ACCESS
        } else {
            UNAVAILABLE_AGENT
        });
    }
    let launch: Launch = serde_json::from_value(input.clone()).map_err(|_| INVALID)?;
    if launch.request_id.is_nil()
        || launch.thread_id.is_nil()
        || launch.task.is_some_and(|id| id > 9_007_199_254_740_991)
    {
        return Err(INVALID);
    }
    let signature = digest(
        serde_json::to_vec(&Signature {
            thread: launch.thread_id,
            task: launch.task,
            engine: &launch.engine,
            mode: &launch.mode,
            payload: &input["messages"],
            preview_revision: launch.preview_revision,
            provider_revision: &launch.provider_revision,
        })
        .map_err(|_| INVALID)?,
    );
    let key = storage::Lookup {
        request_id: launch.request_id,
        thread_id: launch.thread_id,
        queue_id: None,
        attempt_id: None,
    };
    let store = preview.store.clone();
    let previous = provider_db({
        let who = who.clone();
        let signature = signature.clone();
        move || store.provider_replay(&who.claim(), key, &signature)
    })
    .await?;
    if let Some(receipt) = previous {
        return Ok((receipt.lookup(launch.request_id), receipt));
    }
    if matches!(launch.mode, Mode::Resume | Mode::Acp) {
        return Err(ApiError(StatusCode::CONFLICT, "Choose an available agent."));
    }
    let backend = preview
        .providers
        .backend(is_team, &launch.engine)
        .ok_or(ApiError(StatusCode::CONFLICT, "Choose an available agent."))?;
    let policy = models::current(&preview.store, &who).await?;
    if is_team && !models::approved(&policy, &launch.engine, backend.model()) {
        return Err(ApiError(StatusCode::CONFLICT, "Choose an available agent."));
    }
    let revision = preview
        .providers
        .revision(who.principal, &launch.engine, policy.revision);
    if launch.preview_revision != Some(0) || launch.provider_revision.as_deref() != Some(&revision)
    {
        return Err(UPDATE_REVIEW);
    }
    let task = provider_db({
        let store = preview.store.clone();
        let who = who.clone();
        move || store.provider_thread_task(&who.claim(), launch.thread_id)
    })
    .await?;
    if launch
        .task
        .is_some_and(|expected| task != Some(expected as i64))
    {
        return Err(ApiError(StatusCode::CONFLICT, "Task chat unavailable."));
    }
    let request = worker::Request {
        binding: Attempt {
            workspace: who.principal.workspace,
            task: task.and_then(|id| id.try_into().ok()).unwrap_or(0),
            session: who.principal.session,
            attempt: Uuid::new_v4(),
        },
        thread: launch.thread_id,
        engine: launch.engine,
        purpose: Use::Chat,
        messages: launch.messages,
        context: String::new(),
    };
    let catalog = preview.providers.catalog(who.principal, &policy)?;
    let reviewed = catalog
        .preview(who.principal, &request)
        .map_err(map_worker)?;
    let store = preview.store.clone();
    let (receipt, authorized) = provider_db({
        let who = who.clone();
        let monthly_limit = preview.providers.limit(is_team);
        let synthetic = backend.synthetic();
        move || {
            let authorized = catalog
                .authorize(who.principal, &request, &reviewed, true, |_| Ok(()))
                .map_err(|_| storage::Error::Conflict("Review and approve what will be sent."))?;
            let (receipt, created) = store.provider_start(
                &who.claim(),
                storage::Launch {
                    request: launch.request_id,
                    thread: reviewed.thread,
                    attempt: reviewed.binding.attempt,
                    task,
                    engine: request.engine,
                    mode: launch.mode.label().to_owned(),
                    signature,
                    monthly_limit,
                    synthetic,
                    model_revision: is_team.then_some(policy.revision),
                    billing: if is_team {
                        storage::Billing::Workspace
                    } else {
                        storage::Billing::Actor
                    },
                },
            )?;
            Ok((receipt, created.then_some(authorized)))
        }
    })
    .await?;
    let key = receipt.lookup(key.request_id);
    if let Some(authorized) = authorized {
        let store = preview.store.clone();
        tokio::spawn(async move { run(store, who, key, authorized, backend).await });
    }
    Ok((key, receipt))
}

async fn status(State(preview): State<Preview>, headers: HeaderMap, body: Input) -> Reply {
    inspect(preview, headers, body, false).await
}

async fn cancel(State(preview): State<Preview>, headers: HeaderMap, body: Input) -> Reply {
    inspect(preview, headers, body, true).await
}

async fn inspect(preview: Preview, headers: HeaderMap, body: Input, cancel: bool) -> Reply {
    let (who, input) = caller(&preview, &headers, body).await?;
    let key = serde_json::from_value(input).map_err(|_| INVALID)?;
    let store = preview.store;
    let receipt = provider_db(move || store.provider_status(&who.claim(), key, cancel)).await?;
    Ok(Json(json!(receipt)))
}

async fn run(
    store: Store,
    who: Caller,
    key: storage::Lookup,
    authorized: Authorized,
    backend: Backend,
) {
    if !is_running(&store, &who, key).await {
        let _ = provider_db(move || {
            store.provider_finish(&who.claim(), key, storage::Outcome::Cancelled, None)
        })
        .await;
        return;
    }
    let job = complete(authorized, backend);
    tokio::pin!(job);
    let (outcome, reply) = loop {
        tokio::select! {
            done = &mut job => break done,
            _ = tokio::time::sleep(Duration::from_millis(70)) => {
                if !is_running(&store, &who, key).await {
                    break (storage::Outcome::Cancelled, None);
                }
            }
        }
    };
    let _ =
        provider_db(move || store.provider_finish(&who.claim(), key, outcome, reply.as_deref()))
            .await;
}

async fn is_running(store: &Store, who: &Caller, key: storage::Lookup) -> bool {
    let store = store.clone();
    let who = who.clone();
    provider_db(move || store.provider_status(&who.claim(), key, false))
        .await
        .is_ok_and(|receipt| receipt.status == "running")
}

async fn complete(authorized: Authorized, backend: Backend) -> (storage::Outcome, Option<String>) {
    use storage::Outcome;
    match backend {
        Backend::Fixture(fixture, timeout) => {
            let (_signal, cancel) = watch::channel(false);
            let result = worker::run_fixture(authorized, fixture, timeout, cancel).await;
            let outcome = match result.evidence.outcome {
                worker::Outcome::Review => Outcome::Completed,
                worker::Outcome::Cancelled => Outcome::Cancelled,
                worker::Outcome::Interrupted => Outcome::Interrupted,
                worker::Outcome::Timeout => Outcome::Timeout,
                worker::Outcome::Unavailable => Outcome::Unavailable,
                worker::Outcome::Failed => Outcome::Failed,
            };
            (outcome, result.reply)
        }
        Backend::Loopback(endpoint) => {
            match complete_loopback(&endpoint, authorized.payload()).await {
                Ok(reply) => (Outcome::Completed, Some(reply)),
                Err(error) => (
                    match error {
                        loopback::Failure::Unavailable => Outcome::Unavailable,
                        loopback::Failure::Timeout => Outcome::Timeout,
                        loopback::Failure::Quota => Outcome::Quota,
                        _ => Outcome::Failed,
                    },
                    None,
                ),
            }
        }
    }
}

async fn complete_loopback(
    endpoint: &loopback::Endpoint,
    payload: &[u8],
) -> Result<String, loopback::Failure> {
    let (context, turns): (String, Vec<(worker::MessageRole, String)>) =
        serde_json::from_slice(payload).map_err(|_| loopback::Failure::InvalidInput)?;
    let mut messages: Vec<_> = turns
        .into_iter()
        .map(|(role, content)| Message { role, content })
        .collect();
    if !context.is_empty() {
        messages.insert(
            0,
            Message {
                role: worker::MessageRole::User,
                content: context,
            },
        );
    }
    endpoint.complete(&messages, Duration::from_secs(30)).await
}

fn map_worker(error: worker::Error) -> ApiError {
    match error {
        worker::Error::Denied => AGENT_ACCESS,
        worker::Error::Invalid => INVALID,
        worker::Error::Changed | worker::Error::ConsentRequired | worker::Error::Duplicate => {
            UPDATE_REVIEW
        }
        worker::Error::Unavailable => UNAVAILABLE_AGENT,
        worker::Error::Quota => {
            ApiError(StatusCode::TOO_MANY_REQUESTS, "Monthly run limit reached.")
        }
    }
}

async fn provider_db<T: Send + 'static>(
    operation: impl FnOnce() -> storage::Result<T> + Send + 'static,
) -> Result<T, ApiError> {
    tokio::task::spawn_blocking(operation)
        .await
        .map_err(|_| UNAVAILABLE)?
        .map_err(|error| match error {
            storage::Error::Task(error) => error.into(),
            storage::Error::Conflict(reason) => ApiError(StatusCode::CONFLICT, reason),
            storage::Error::Quota(reason) => ApiError(StatusCode::TOO_MANY_REQUESTS, reason),
        })
}
