//! Compatibility endpoints for private Chat attempts. Model adapters are opt-in.
mod cloud;
mod connections;
mod google;
pub(crate) mod loopback;
mod models;
mod pi_adapter;
mod queue;
pub(super) use queue::start as start_queue;
mod rex_adapter;
use super::*;
use crate::task::stopped;
pub use pi_adapter::native::supervise_pi_peer;
pub use rex_adapter::native::run_viewer as run_rex_viewer;
pub(super) use rex_adapter::native::start as start_rex;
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
const LOCAL_OWNER: ApiError = ApiError(StatusCode::FORBIDDEN, "Local owner required.");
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
    ready: Arc<tokio::sync::Notify>,
    fixture: Option<Fixture>,
    fixture_timeout: Duration,
    monthly_limit: u32,
    personal: Option<loopback::Endpoint>,
    harness: Option<loopback::Endpoint>,
    workspace: Option<loopback::Endpoint>,
    workspace_extras: Vec<loopback::Endpoint>,
    workspace_monthly_limit: Option<u32>,
    personal_fixtures: bool,
    cloud: cloud::Options,
    connections: connections::Connections,
    pi_mode: pi_adapter::ProbeMode,
    native_pi_configured: bool,
    native_pi: Option<Arc<pi_adapter::native::Native>>,
    rex_fixture: bool,
    native_rex: Option<Arc<rex_adapter::native::Host>>,
    monitors: rex_adapter::Monitors,
}

#[derive(Clone)]
enum Backend {
    Fixture(Fixture, Duration),
    Loopback(loopback::Endpoint),
    Personal(connections::Provider, Uuid, Fixture, Duration),
    Cloud(Arc<cloud::Account>, Uuid),
    Pi(pi_adapter::ProbeMode, Fixture, Duration),
    NativePi(
        Arc<pi_adapter::native::Native>,
        pi_adapter::native::Qualification,
    ),
}

impl Backend {
    fn model(&self) -> &str {
        match self {
            Self::Fixture(..) => MODEL,
            Self::Loopback(endpoint) => endpoint.model(),
            Self::Personal(provider, ..) => provider.model(),
            Self::Cloud(account, ..) => &account.model,
            Self::Pi(..) => pi_adapter::MODEL,
            Self::NativePi(_, qualified) => &qualified.model.id,
        }
    }

    fn synthetic(&self) -> bool {
        matches!(self, Self::Fixture(..) | Self::Personal(..) | Self::Pi(..))
    }

    fn still_connected(&self, service: &Service, who: &Caller) -> bool {
        if let Some((provider, generation)) = self.connection() {
            return service
                .connections
                .generation(who.principal, provider, now())
                == Some(generation);
        }
        match self {
            Self::NativePi(adapter, qualified) => adapter.current().as_ref() == Some(qualified),
            _ => true,
        }
    }

    fn connection(&self) -> Option<(connections::Provider, Uuid)> {
        match self {
            Self::Personal(provider, generation, ..) => Some((*provider, *generation)),
            Self::Cloud(account, generation) => Some((account.provider, *generation)),
            _ => None,
        }
    }

    fn is_pi(&self) -> bool {
        matches!(self, Self::Pi(..) | Self::NativePi(..))
    }
}

impl Service {
    pub(super) fn forget_personal(&self, actor: Option<Uuid>, session: Option<Uuid>) {
        self.connections.forget(actor, session);
    }

    pub(super) fn from_environment(data: &std::path::Path) -> Self {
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
            if fixture_enabled {
                fixture_limit.unwrap_or(20)
            } else {
                20
            },
        );
        service.personal_fixtures = service.fixture.is_some()
            && std::env::var("VERITAS_SYNTHETIC_CHAT_CONNECTIONS").as_deref() == Ok("1");
        if !fixture_enabled {
            service.cloud = cloud::Options::from_environment();
        }
        service.pi_mode = pi_adapter::ProbeMode::from_environment(service.fixture.is_some());
        service.native_pi_configured = std::env::var("VERITAS_NATIVE_PI").as_deref() == Ok("1");
        if service.native_pi_configured {
            service.native_pi = pi_adapter::native::Native::from_environment(data);
        }
        service.native_rex = rex_adapter::native::Host::configured().map(Arc::new);
        service.rex_fixture = std::env::var("VERITAS_SYNTHETIC_REX").as_deref() == Ok("1");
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
            ready: Default::default(),
            fixture,
            fixture_timeout,
            monthly_limit,
            personal: None,
            harness: None,
            workspace: None,
            workspace_extras: Vec::new(),
            workspace_monthly_limit: None,
            personal_fixtures: false,
            cloud: cloud::Options::default(),
            connections: connections::Connections::default(),
            pi_mode: pi_adapter::ProbeMode::Disabled,
            native_pi_configured: false,
            native_pi: None,
            rex_fixture: false,
            native_rex: None,
            monitors: rex_adapter::Monitors::default(),
        }
    }

    pub(super) fn workspace_endpoint(&self, team: bool) -> Option<loopback::Endpoint> {
        if team {
            self.workspace.clone()
        } else {
            self.personal.clone()
        }
    }

    pub(super) fn rex_available(&self) -> bool {
        self.rex_fixture
            || self
                .native_rex
                .as_ref()
                .is_some_and(|host| host.available())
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
            .chain(self.pi_backend().map(|_| "Pi".to_owned()))
            .collect()
    }

    pub(super) fn local_models(&self, engines: &[String]) -> Vec<(String, String, String)> {
        engines
            .iter()
            .filter_map(|engine| {
                let Backend::Loopback(endpoint) = self.backend(false, engine)? else {
                    return None;
                };
                Some((engine.clone(), endpoint.id(), endpoint.model().to_owned()))
            })
            .collect()
    }

    fn pi_backend(&self) -> Option<Backend> {
        if self.native_pi_configured {
            let adapter = self.native_pi.as_ref()?;
            return Some(Backend::NativePi(adapter.clone(), adapter.current()?));
        }
        self.pi_mode.available().then_some(Backend::Pi(
            self.pi_mode,
            self.fixture?,
            self.fixture_timeout,
        ))
    }

    fn selected(&self, who: &Caller, engine: &str) -> Option<Backend> {
        let team = team(who);
        if team
            && who.remote
            && (self.personal_fixtures || self.cloud.enabled())
            && let Some(provider) = connections::Provider::ALL
                .into_iter()
                .find(|provider| provider.name() == engine)
        {
            let (generation, account) = self.connections.active(who.principal, provider, now())?;
            if let Some(account) = account {
                return Some(Backend::Cloud(account, generation));
            }
            if !self.personal_fixtures {
                return None;
            }
            return Some(Backend::Personal(
                provider,
                generation,
                self.fixture?,
                self.fixture_timeout,
            ));
        }
        if !team && !who.remote && engine == "Pi" {
            return self.pi_backend();
        }
        self.backend(team, engine)
    }

    fn private_engines(&self, who: &Caller) -> Vec<&'static str> {
        connections::Provider::ALL
            .into_iter()
            .filter_map(|provider| self.selected(who, provider.name()).map(|_| provider.name()))
            .collect()
    }

    fn limit(&self, team: bool) -> u32 {
        if team {
            self.workspace_monthly_limit.unwrap_or(self.monthly_limit)
        } else {
            self.monthly_limit
        }
    }

    fn catalog(&self, who: &Caller, policy: &storage::ApprovedModels) -> Result<Catalog, ApiError> {
        let mut catalog = Catalog::default();
        let principal = who.principal;
        let team = team(who);
        for engine in self.engines(team) {
            if engine == "Pi" {
                continue;
            }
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
        for engine in self.private_engines(who) {
            let (provider, generation, model) = match self.selected(who, engine) {
                Some(Backend::Personal(provider, id, ..)) => {
                    (provider, id, provider.model().to_owned())
                }
                Some(Backend::Cloud(account, id)) => (account.provider, id, account.model.clone()),
                _ => continue,
            };
            catalog
                .register(Registration {
                    kind: provider.kind(),
                    model,
                    generation,
                    readiness: Readiness::Ready,
                    uses: vec![Use::Chat],
                    primary: true,
                    workspace: principal.workspace,
                    owner: Some((principal.actor, principal.session)),
                    monthly_limit: Some(self.limit(false).into()),
                })
                .map_err(map_worker)?;
        }
        if let Some(backend) = self.selected(who, "Pi") {
            let generation = match &backend {
                Backend::NativePi(_, qualified) => qualified.generation,
                _ => self.generation,
            };
            catalog
                .register(Registration {
                    kind: Kind::Pi,
                    model: backend.model().to_owned(),
                    generation,
                    readiness: Readiness::Ready,
                    uses: vec![Use::Review],
                    primary: true,
                    workspace: principal.workspace,
                    owner: None,
                    monthly_limit: Some(self.limit(false).into()),
                })
                .map_err(map_worker)?;
        }
        Ok(catalog)
    }

    fn revision(
        &self,
        identity: Principal,
        engine: &str,
        backend: &Backend,
        model_revision: i64,
    ) -> String {
        let team = identity.surface == Surface::TeamWeb;
        let target = match backend {
            Backend::Loopback(endpoint) => endpoint.id(),
            Backend::Fixture(..) => MODEL.to_owned(),
            Backend::Personal(_, generation, ..) | Backend::Cloud(_, generation) => {
                generation.to_string()
            }
            Backend::Pi(..) => pi_adapter::MODEL.to_owned(),
            Backend::NativePi(_, qualified) => qualified.generation.to_string(),
        };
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
    let endpoint = loopback::Endpoint::configured(&url, &model).ok()?;
    match std::env::var(format!("VERITAS_{prefix}_TOKEN")) {
        Ok(token) if prefix == "TEAM_MODEL" => endpoint.with_bearer(token).ok(),
        Ok(token) => endpoint.with_local_bearer(token).ok(),
        Err(std::env::VarError::NotUnicode(_)) => None,
        Err(std::env::VarError::NotPresent) => Some(endpoint),
    }
}

pub(super) fn routes() -> Router<Preview> {
    Router::new()
        .route("/api/agent", post(legacy))
        .route("/api/agent/controls", post(controls))
        .route("/api/agent/launch", post(launch))
        .route("/api/agent/status", post(status))
        .route("/api/agent/cancel", post(cancel))
        .route("/api/chat/workspace-models", post(models::update))
        .route("/api/chat/connection", post(connections::connection))
        .route("/api/chat/oauth", post(connections::oauth))
        .route(
            "/chat/oauth/google",
            get(connections::callback).head(wrong_method),
        )
        .route("/api/pi/check", post(pi_adapter::check))
        .route("/api/agent/monitor", post(rex_adapter::monitor))
}

pub(super) async fn provider_state(
    preview: &Preview,
    actor: &Actor,
    workspace: Uuid,
    hash: &str,
    team: bool,
    private_proxy: bool,
) -> Result<Value, ApiError> {
    let service = &preview.providers;
    let available = service.engines(team);
    if (available.is_empty() && !(team && private_proxy && service.cloud.enabled()))
        || !allows(actor, team)
    {
        return Ok(json!({}));
    }
    let engines: Vec<_> = available
        .into_iter()
        .filter(|engine| engine != "Pi")
        .collect();
    let mut view = json!({"engines":engines});
    if service.fixture.is_some() {
        view["syntheticChat"] = json!(true);
    }
    if !team
        && !private_proxy
        && let Some(backend) = service.pi_backend()
    {
        view["piReview"] = json!(backend.model());
        if backend.synthetic() {
            view["syntheticPi"] = json!(true);
        }
        if actor.role == "owner"
            && let Backend::NativePi(adapter, qualified) = backend
            && qualified.uses_worktree()
        {
            let session = browser_id(&preview.store, workspace, actor.id, hash).await?;
            let owner = Principal {
                workspace,
                actor: actor.id,
                session,
                role: MemberRole::Owner,
                surface: Surface::PersonalWeb,
            };
            view["piReviewExport"] = json!(true);
            view["piReviewExports"] = json!(adapter.available_exports(owner));
        }
    }
    if team {
        let policy = models::read(&preview.store, workspace, actor.id, hash).await?;
        let visible = models::visible(service, &policy);
        let mut engines: Vec<_> = visible.iter().map(|(engine, _)| engine.clone()).collect();
        if (service.personal_fixtures || service.cloud.enabled()) && private_proxy {
            let session = browser_id(&preview.store, workspace, actor.id, hash).await?;
            let who = Caller {
                principal: Principal {
                    workspace,
                    actor: actor.id,
                    session,
                    role: member_role(actor)?,
                    surface: Surface::TeamWeb,
                },
                hash: hash.to_owned(),
                remote: true,
            };
            engines.extend(service.private_engines(&who).into_iter().map(str::to_owned));
            if service.personal_fixtures {
                view["personalChatConnection"] = json!(true);
                view["googleChatConnection"] = json!(true);
                view["geminiKeyConnection"] = json!({"model":"fixture-gemini-api","cloud":false});
                view["googleChatProject"] = json!("fixture-quota-project");
                view["syntheticChatConnections"] = json!(true);
            } else {
                view["personalChatConnection"] = json!(service.cloud.openai);
                if let Some(google) = &service.cloud.google {
                    view["googleChatConnection"] = json!(true);
                    view["googleChatProject"] = json!(google.project);
                }
                if let Some(model) = &service.cloud.gemini {
                    view["geminiKeyConnection"] =
                        json!({"model":model,"cloud":service.cloud.project.is_some()});
                }
            }
        }
        view["engines"] = json!(engines);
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
        if !service.engines(true).is_empty() && matches!(actor.role.as_str(), "owner" | "admin") {
            view["workspaceChatSettings"] = models::settings(service, &policy);
        }
    }
    Ok(view)
}

#[derive(Clone)]
struct Caller {
    principal: Principal,
    hash: String,
    remote: bool,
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
    caller_with_denial(preview, headers, body, AGENT_ACCESS).await
}

async fn caller_with_denial(
    preview: &Preview,
    headers: &HeaderMap,
    body: Input,
    denial: ApiError,
) -> Result<(Caller, Value), ApiError> {
    provider_caller(preview, headers, body, denial, true).await
}

// The Home view polls controls. Only successful control changes should renew
// the idle deadline, in the same transaction that saves the owner's action.
async fn provider_caller(
    preview: &Preview,
    headers: &HeaderMap,
    body: Input,
    denial: ApiError,
    touch: bool,
) -> Result<(Caller, Value), ApiError> {
    let workspace = validate_request(preview, headers).await?;
    let data = input(body, workspace, preview.save_limit)?;
    if serde_json::to_vec(&data).map_err(|_| INVALID)?.len() > BODY_LIMIT {
        return Err(ApiError(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Agent request is too large.",
        ));
    }
    let (actor, hash) = authorize_session(preview, headers, workspace, touch).await?;
    let store = preview.store.clone();
    let team = database(move || store.preview_team()).await?.is_some();
    if !allows(&actor, team) || (!team && remote(preview, headers)) {
        return Err(denial);
    }
    let role = member_role(&actor)?;
    let session = browser_id(&preview.store, workspace, actor.id, &hash).await?;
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
            remote: remote(preview, headers),
        },
        data,
    ))
}

fn member_role(actor: &Actor) -> Result<MemberRole, ApiError> {
    Ok(match actor.role.as_str() {
        "owner" => MemberRole::Owner,
        "admin" => MemberRole::Admin,
        "member" => MemberRole::Member,
        _ => return Err(AGENT_ACCESS),
    })
}

async fn browser_id(
    store: &Store,
    workspace: Uuid,
    actor: Uuid,
    hash: &str,
) -> Result<Uuid, ApiError> {
    let store = store.clone();
    let claim_hash = hash.to_owned();
    provider_db(move || {
        store.provider_session(&storage::Access {
            workspace,
            actor,
            hash: &claim_hash,
            now: now(),
        })
    })
    .await
}

fn team(who: &Caller) -> bool {
    who.principal.surface == Surface::TeamWeb
}

fn managed(engine: &str) -> bool {
    engine == "Workspace model" || engine.starts_with("Workspace model:")
}

fn model_revision(engine: &str, policy: &storage::ApprovedModels) -> i64 {
    if managed(engine) { policy.revision } else { 0 }
}

async fn local_profile(
    preview: &Preview,
    who: &Caller,
    engine: &str,
) -> Result<(u64, String), ApiError> {
    if team(who) {
        return Ok((0, String::new()));
    }
    let store = preview.store.clone();
    let who = who.clone();
    let engine = engine.to_owned();
    provider_db(move || store.provider_profile(&who.claim(), &engine)).await
}

async fn controls(State(preview): State<Preview>, headers: HeaderMap, body: Input) -> Reply {
    let (who, input) = provider_caller(&preview, &headers, body, LOCAL_OWNER, false).await?;
    if matches!(
        input["action"].as_str(),
        Some("previewPiReview" | "savePiReview")
    ) {
        return pi_adapter::native::export::control(&preview, who, input).await;
    }
    if !team(&who) && preview.providers.engines(false).is_empty() {
        return Err(LOCAL_OWNER);
    }
    if input["action"] != "preview" {
        if team(&who) {
            return Err(ApiError(
                StatusCode::FORBIDDEN,
                "Agent controls unavailable.",
            ));
        }
        let changed = input["action"] != "read";
        let engines = preview.providers.engines(false);
        let store = preview.store.clone();
        let result =
            provider_db(move || store.provider_controls(&who.claim(), &input, &engines)).await?;
        if changed {
            preview.providers.ready.notify_one();
            live::invalidate(&preview.attempts);
        }
        return Ok(Json(result));
    }
    let engine = input["engine"]
        .as_str()
        .ok_or(if team(&who) { LOCAL_OWNER } else { INVALID })?;
    let policy = models::current(&preview.store, &who).await?;
    let backend = preview.providers.selected(&who, engine).ok_or_else(|| {
        if team(&who) {
            LOCAL_OWNER
        } else if connections::Provider::ALL
            .iter()
            .any(|p| p.name() == engine)
        {
            AGENT_ACCESS
        } else {
            ApiError(StatusCode::CONFLICT, "Provider unavailable.")
        }
    })?;
    if managed(engine) && !models::approved(&policy, engine, backend.model()) {
        return Err(LOCAL_OWNER);
    }
    let instructions = if let Backend::Cloud(account, _) = &backend {
        account.instructions(preview.providers.limit(false))
    } else if matches!(&backend, Backend::NativePi(_, qualified) if qualified.uses_worktree()) {
        "This request sends the reviewed context to a model on this host. Pi can read the host-approved worktree. Checkout writes and tools are disabled.".to_owned()
    } else if backend.synthetic() {
        INSTRUCTIONS.to_owned()
    } else {
        "This request sends the reviewed context to a model on this host.".to_owned()
    };
    let (revision, profile) = local_profile(&preview, &who, engine).await?;
    let instructions = if profile.is_empty() {
        instructions
    } else {
        format!("{instructions}\n\n{profile}")
    };
    Ok(Json(json!({
        "revision": revision,
        "instructions": instructions,
        "providerRevision": preview.providers.revision(who.principal, engine, &backend, model_revision(engine, &policy)),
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
    preview_revision: Option<u64>,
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
    preview_revision: Option<u64>,
    provider_revision: &'a Option<String>,
}

fn digest(data: Vec<u8>) -> String {
    format!("{:x}", Sha256::digest(data))
}

async fn launch(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let (who, input) = caller(&preview, &headers, body).await?;
    let owner = who.principal;
    let (_, receipt) = start(&preview, who, input, false).await?;
    let code = if receipt.status == "queued" {
        StatusCode::CREATED
    } else {
        StatusCode::OK
    };
    Ok((
        code,
        Json(receipt_with_exports(&preview.providers, owner, receipt)),
    ))
}

// Original local ticket clients have no preview fields. Recognize only
// the exact five-field form, before any owner settings have been changed.
fn original_harness_ticket(input: &Value) -> bool {
    input.as_object().is_some_and(|fields| {
        fields.len() == 5
            && ["requestId", "threadId", "engine", "mode", "messages"]
                .iter()
                .all(|key| fields.contains_key(*key))
            && input["engine"] == "My harness"
    })
}

fn reply_only_engine(input: &Value) -> Option<&str> {
    let fields = input.as_object()?;
    let engine = fields.get("engine")?.as_str()?;
    (fields.len() == 2
        && fields.get("messages")?.is_array()
        && matches!(engine, "Veritas" | "My harness"))
    .then_some(engine)
}

async fn legacy(State(preview): State<Preview>, headers: HeaderMap, body: Input) -> Reply {
    let (who, mut input) = caller(&preview, &headers, body).await?;
    if team(&who) {
        return Err(AGENT_ACCESS);
    }
    // Original reply-only clients send just an engine and messages. Resolve
    // that explicit local choice against the process-bound loopback adapter.
    // Never supply a missing review for task, team, private or Pi requests.
    if let Some(engine) = reply_only_engine(&input)
        && let Some(backend @ Backend::Loopback(_)) = preview.providers.selected(&who, engine)
    {
        let revision = preview
            .providers
            .revision(who.principal, engine, &backend, 0);
        let (settings, _) = local_profile(&preview, &who, engine).await?;
        input["providerRevision"] = json!(revision);
        input["previewRevision"] = json!(settings);
    }
    if input["requestId"].is_null() {
        input["requestId"] = json!(Uuid::new_v4());
    }
    if input["threadId"].is_null() {
        input["threadId"] = json!(Uuid::new_v4());
    }
    let (key, mut receipt) = start(&preview, who.clone(), input, true).await?;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(31);
    while matches!(receipt.status, "running" | "queued") && tokio::time::Instant::now() < deadline {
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
    legacy: bool,
) -> Result<(storage::Lookup, storage::Receipt), ApiError> {
    let is_team = team(&who);
    let configured = !preview.providers.engines(is_team).is_empty()
        || !preview.providers.private_engines(&who).is_empty();
    if configured {
        preview.auth.agent_limit(who.principal.actor)?;
    }
    let unavailable = || {
        if is_team {
            AGENT_ACCESS
        } else {
            UNAVAILABLE_AGENT
        }
    };
    let mut launch: Launch = serde_json::from_value(input.clone())
        .map_err(|_| if configured { INVALID } else { unavailable() })?;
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
    if !configured {
        return Err(unavailable());
    }
    let backend = preview
        .providers
        .selected(&who, &launch.engine)
        .ok_or(ApiError(StatusCode::CONFLICT, "Choose an available agent."))?;
    let policy = models::current(&preview.store, &who).await?;
    if matches!(launch.mode, Mode::Resume | Mode::Acp)
        && (is_team || !matches!(backend, Backend::Loopback(_)))
    {
        return Err(ApiError(StatusCode::CONFLICT, "Choose an available agent."));
    }
    let managed = managed(&launch.engine);
    if managed && !models::approved(&policy, &launch.engine, backend.model()) {
        return Err(ApiError(StatusCode::CONFLICT, "Choose an available agent."));
    }
    let revision = preview.providers.revision(
        who.principal,
        &launch.engine,
        &backend,
        model_revision(&launch.engine, &policy),
    );
    let (control_revision, profile) = local_profile(preview, &who, &launch.engine).await?;
    let original = !is_team
        && matches!(backend, Backend::Loopback(_))
        && control_revision == 0
        && original_harness_ticket(&input);
    if !original && launch.provider_revision.as_deref() != Some(&revision) {
        return Err(UPDATE_REVIEW);
    }
    if !original && launch.preview_revision != Some(control_revision) {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "Agent settings changed. Review the message again.",
        ));
    }
    if !profile.is_empty() && !launch.messages.is_empty() {
        launch.messages.insert(
            0,
            Message {
                role: worker::MessageRole::User,
                content: profile,
            },
        );
    }
    let task = provider_db({
        let store = preview.store.clone();
        let who = who.clone();
        move || store.provider_thread_task(&who.claim(), launch.thread_id)
    })
    .await?;
    if original && task.is_some() {
        return Err(UPDATE_REVIEW);
    }
    if launch
        .task
        .is_some_and(|expected| task != Some(expected as i64))
    {
        return Err(ApiError(StatusCode::CONFLICT, "Task chat unavailable."));
    }
    let pi = backend.is_pi();
    if pi && task.is_none() {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "Open a task and keep the Pi review under 16,000 characters.",
        ));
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
        purpose: if pi { Use::Review } else { Use::Chat },
        messages: launch.messages,
        context: String::new(),
    };
    let catalog = preview.providers.catalog(&who, &policy)?;
    let reviewed = catalog
        .preview(who.principal, &request)
        .map_err(map_worker)?;
    let fence = backend.connection();
    if let Some((_, generation)) = fence
        && generation != reviewed.generation
    {
        return Err(UPDATE_REVIEW);
    }
    let store = preview.store.clone();
    let pending = queue::pending(&backend, is_team, &request, legacy)?;
    let (receipt, authorized) = provider_db({
        let who = who.clone();
        let monthly_limit = preview.providers.limit(managed);
        let synthetic = backend.synthetic();
        let connections = preview.providers.connections.clone();
        move || {
            let authorized = catalog
                .authorize(who.principal, &request, &reviewed, true, |_| Ok(()))
                .map_err(|_| storage::Error::Conflict("Review and approve what will be sent."))?;
            let (receipt, created) = store.provider_start_reviewed(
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
                    model_revision: managed.then_some(policy.revision),
                    billing: if managed {
                        storage::Billing::Workspace
                    } else {
                        storage::Billing::Actor
                    },
                },
                control_revision,
                pending,
                || connections.guard_if_private(who.principal, fence),
            )?;
            Ok((receipt, created.then_some(authorized)))
        }
    })
    .await?;
    let key = receipt.lookup(key.request_id);
    if let Some(authorized) = authorized {
        let store = preview.store.clone();
        let service = preview.providers.clone();
        let attempts = task.is_some().then(|| preview.attempts.clone());
        if let Some(attempts) = &attempts {
            live::invalidate(attempts);
        }
        let ready = service.ready.clone();
        tokio::spawn(async move {
            run(store, who, key, authorized, backend, service, attempts).await;
            ready.notify_one();
        });
    } else if receipt.status == "queued" {
        if task.is_some() {
            live::invalidate(&preview.attempts);
        }
        preview.providers.ready.notify_one();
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
    // Keep the legacy empty probe without making durable tickets depend on
    // the continued availability of their provider.
    if input.as_object().is_some_and(|object| object.is_empty())
        && !team(&who)
        && preview.providers.engines(false).is_empty()
    {
        return Err(UNAVAILABLE_AGENT);
    }
    let key = serde_json::from_value(input).map_err(|_| INVALID)?;
    let store = preview.store;
    let owner = who.principal;
    let (receipt, progress) =
        provider_db(move || store.provider_inspect(&who.claim(), key, cancel, !who.remote)).await?;
    if cancel {
        preview.providers.ready.notify_one();
        live::invalidate(&preview.attempts);
    }
    let mut response = receipt_with_exports(&preview.providers, owner, receipt);
    if let Some(progress) = progress {
        response["progress"] = progress;
    }
    Ok(Json(response))
}

fn receipt_with_exports(service: &Service, owner: Principal, receipt: storage::Receipt) -> Value {
    let mut response = json!(receipt);
    if receipt.status == "completed"
        && receipt.agent == "Pi"
        && !receipt.synthetic
        && let (Some(adapter), Some(task)) = (&service.native_pi, receipt.task)
        && adapter
            .available_exports(owner)
            .contains(&pi_adapter::native::export::Target {
                task,
                thread_id: receipt.thread_id,
                attempt_id: receipt.attempt_id,
            })
    {
        response["piReviewExport"] = json!(true);
    }
    response
}

struct PiReviewCompletion {
    adapter: Arc<pi_adapter::native::Native>,
    qualified: pi_adapter::native::Qualification,
    target: pi_adapter::native::export::Target,
}

async fn run(
    store: Store,
    who: Caller,
    key: storage::Lookup,
    authorized: Authorized,
    backend: Backend,
    service: Service,
    attempts: Option<watch::Sender<u64>>,
) {
    let connections = &service.connections;
    let fence = backend.connection();
    if !is_running(&store, &who, key).await || !backend.still_connected(&service, &who) {
        finish_attempt(
            store,
            who,
            key,
            (storage::Outcome::Cancelled, None),
            (connections.clone(), fence),
            attempts.as_ref(),
            None,
        )
        .await;
        return;
    }
    let (stop, cancel) = watch::channel(false);
    let (headers, mut received) = tokio::sync::oneshot::channel();
    let mut track = attempts.is_some() && !team(&who) && matches!(backend, Backend::Loopback(_));
    let task = authorized.preview().binding.task;
    let job = complete(
        authorized,
        backend.clone(),
        cancel,
        pi_adapter::Journal::new(store.clone(), who.clone(), key),
        track.then_some(headers),
    );
    tokio::pin!(job);
    let (mut outcome, reply) = loop {
        tokio::select! {
            done = &mut job => break done,
            result=&mut received, if track=>{
                track=false;
                let db=store.clone();
                let owner=who.clone();
                if result.is_ok() && let Some(signal)=&attempts &&
                    provider_db(move||db.provider_waiting(&owner.claim(),key)).await.unwrap_or(false){
                    live::invalidate(signal);
                }
            },
            _ = tokio::time::sleep(Duration::from_millis(70)) => {
                if !backend.still_connected(&service, &who) || !is_running(&store, &who, key).await {
                    if backend.is_pi() {
                        let _ = stop.send(true);
                        let _ = tokio::time::timeout(Duration::from_millis(500), &mut job).await;
                    }
                    break (storage::Outcome::Cancelled, None);
                }
            }
        }
    };
    if fence.is_none()
        && outcome == storage::Outcome::Completed
        && !backend.still_connected(&service, &who)
    {
        outcome = storage::Outcome::Cancelled;
    }
    let review = match (&backend, key.attempt_id, i64::try_from(task)) {
        (Backend::NativePi(adapter, qualified), Some(attempt_id), Ok(task))
            if qualified.uses_worktree() && outcome == storage::Outcome::Completed =>
        {
            Some(PiReviewCompletion {
                adapter: adapter.clone(),
                qualified: qualified.clone(),
                target: pi_adapter::native::export::Target {
                    task,
                    thread_id: key.thread_id,
                    attempt_id,
                },
            })
        }
        _ => None,
    };
    finish_attempt(
        store,
        who,
        key,
        (outcome, reply),
        (connections.clone(), fence),
        attempts.as_ref(),
        review,
    )
    .await;
}

async fn finish_attempt(
    store: Store,
    who: Caller,
    key: storage::Lookup,
    (outcome, reply): (storage::Outcome, Option<String>),
    (connections, fence): (
        connections::Connections,
        Option<(connections::Provider, Uuid)>,
    ),
    attempts: Option<&watch::Sender<u64>>,
    review: Option<PiReviewCompletion>,
) {
    let completed = provider_db(move || {
        store.provider_complete(&who.claim(), key, outcome, reply.as_deref(), || {
            connections.guard_if_private(who.principal, fence)
        })?;
        if let (Some(review), Some(reply)) = (review, reply.as_deref()) {
            let target = review.target;
            if store
                .provider_pi_review(
                    &who.claim(),
                    target.attempt_id,
                    target.thread_id,
                    target.task,
                )
                .is_ok_and(|saved| saved == reply)
            {
                review
                    .adapter
                    .remember_export(who.principal, target, &review.qualified, reply);
            }
        }
        Ok(())
    })
    .await;
    if completed.is_ok()
        && let Some(attempts) = attempts
    {
        live::invalidate(attempts);
    }
}

async fn is_running(store: &Store, who: &Caller, key: storage::Lookup) -> bool {
    let store = store.clone();
    let who = who.clone();
    provider_db(move || store.provider_executing(&who.claim(), key))
        .await
        .unwrap_or(false)
}

async fn complete(
    authorized: Authorized,
    backend: Backend,
    cancel: watch::Receiver<bool>,
    journal: pi_adapter::Journal,
    headers: Option<tokio::sync::oneshot::Sender<()>>,
) -> (storage::Outcome, Option<String>) {
    use storage::Outcome;
    match backend {
        Backend::Fixture(fixture, timeout) | Backend::Personal(_, _, fixture, timeout) => {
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
        Backend::Pi(mode, fixture, timeout) => {
            pi_adapter::turn(mode, authorized, fixture, timeout, cancel, journal).await
        }
        Backend::NativePi(adapter, qualified) => {
            adapter.turn(qualified, authorized, cancel, journal).await
        }
        Backend::Loopback(endpoint) => {
            model_result(complete_loopback(&endpoint, authorized.payload(), headers).await)
        }
        Backend::Cloud(account, _) => model_result(match decoded(authorized.payload()) {
            Ok(messages) => account.complete(&messages).await,
            Err(e) => Err(e),
        }),
    }
}

fn model_result(result: Result<String, loopback::Failure>) -> (storage::Outcome, Option<String>) {
    use storage::Outcome;
    match result {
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

async fn complete_loopback(
    endpoint: &loopback::Endpoint,
    payload: &[u8],
    headers: Option<tokio::sync::oneshot::Sender<()>>,
) -> Result<String, loopback::Failure> {
    endpoint
        .complete_with_headers(&decoded(payload)?, Duration::from_secs(30), headers)
        .await
}

fn decoded(payload: &[u8]) -> Result<Vec<Message>, loopback::Failure> {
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
    Ok(messages)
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

pub(super) async fn provider_db<T: Send + 'static>(
    operation: impl FnOnce() -> storage::Result<T> + Send + 'static,
) -> Result<T, ApiError> {
    tokio::task::spawn_blocking(operation)
        .await
        .map_err(stopped)?
        .map_err(|error| match error {
            storage::Error::Task(error) => error.into(),
            storage::Error::Conflict(reason) => ApiError(StatusCode::CONFLICT, reason),
            storage::Error::Quota(reason) => ApiError(StatusCode::TOO_MANY_REQUESTS, reason),
        })
}

#[cfg(test)]
mod reply_only_tests {
    use super::*;

    #[test]
    fn local_bearer_routes_keep_their_names_and_stay_out_of_team_configuration() {
        let endpoint = || {
            loopback::Endpoint::parse("http://127.0.0.1:12345/fixture", "fictional")
                .unwrap()
                .with_local_bearer("fictional-token".to_owned())
                .unwrap()
        };
        let mut service = Service::configured(false, "", 20);
        service.personal = Some(endpoint());
        service.harness = Some(endpoint());
        assert_eq!(service.engines(false), ["Veritas", "My harness"]);
        assert!(service.engines(true).is_empty());
        assert!(service.backend(true, "Veritas").is_none());
        assert!(service.backend(true, "My harness").is_none());
        assert!(service.workspace_endpoint(true).is_none());
    }

    #[test]
    fn original_ticket_never_defaults_explicit_review_fields() {
        let ticket = json!({"requestId":Uuid::new_v4(),"threadId":Uuid::new_v4(),"mode":"start","engine":"My harness","messages":[]});
        assert!(original_harness_ticket(&ticket));
        for key in ["previewRevision", "providerRevision", "task", "other"] {
            let mut changed = ticket.clone();
            changed[key] = Value::Null;
            assert!(!original_harness_ticket(&changed));
        }
        for engine in ["Veritas", "Pi", "Workspace model", "My OpenAI"] {
            let mut changed = ticket.clone();
            changed["engine"] = json!(engine);
            assert!(!original_harness_ticket(&changed));
        }
    }

    #[test]
    fn only_original_local_requests_can_use_reply_only_defaults() {
        for engine in ["Veritas", "My harness"] {
            let original =
                json!({"engine": engine, "messages": [{"role": "user", "content": "Hi"}]});
            assert_eq!(reply_only_engine(&original), Some(engine));
            for key in [
                "providerRevision",
                "previewRevision",
                "task",
                "requestId",
                "threadId",
                "mode",
            ] {
                let mut extended = original.clone();
                extended[key] = Value::Null;
                assert_eq!(reply_only_engine(&extended), None);
            }
        }
        for engine in ["Pi", "Workspace model", "Gemini", ""] {
            assert_eq!(
                reply_only_engine(&json!({"engine":engine,"messages":[]})),
                None
            );
        }
    }
}
