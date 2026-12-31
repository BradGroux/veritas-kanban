//! Session-bound personal connections. Fixture keys and the local one-time
//! OAuth callback are isolated from the opt-in API key transport.
use super::*;
use std::{collections::BTreeMap, sync::Mutex};

const OPENAI_KEY: &str = "sk-veritas-fixture-only-openai-key";
const GEMINI_KEY: &str = "veritas-fixture-only-gemini-api-key";
const OAUTH_CODE: &str = "veritas-fixture-only-google-code";
const CONNECTION_TTL: i64 = 8 * 60 * 60 * 1000;
const OAUTH_TTL: i64 = 5 * 60 * 1000;
const MAX_CONNECTIONS: usize = 128;

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub(super) enum Provider {
    OpenAi,
    Gemini,
    GeminiApi,
}

impl Provider {
    pub(super) const ALL: [Self; 3] = [Self::OpenAi, Self::Gemini, Self::GeminiApi];

    pub(super) fn kind(self) -> Kind {
        match self {
            Self::OpenAi => Kind::PersonalOpenAi,
            Self::Gemini => Kind::PersonalGemini,
            Self::GeminiApi => Kind::PersonalGeminiApi,
        }
    }

    pub(super) fn name(self) -> &'static str {
        match self {
            Self::OpenAi => "My OpenAI",
            Self::Gemini => "My Gemini",
            Self::GeminiApi => "My Gemini API",
        }
    }

    pub(super) fn model(self) -> &'static str {
        match self {
            Self::OpenAi => "fixture-openai",
            Self::Gemini => "fixture-gemini",
            Self::GeminiApi => "fixture-gemini-api",
        }
    }
}

#[derive(Clone, Copy, Eq, Ord, PartialEq, PartialOrd)]
struct Browser {
    workspace: Uuid,
    actor: Uuid,
    session: Uuid,
}

impl From<Principal> for Browser {
    fn from(user: Principal) -> Self {
        Self {
            workspace: user.workspace,
            actor: user.actor,
            session: user.session,
        }
    }
}

struct Lease {
    account: Option<Arc<cloud::Account>>,
    generation: Uuid,
    expires: i64,
}

#[derive(Default)]
struct Links {
    cleaning: bool,
    active: BTreeMap<(Browser, Provider), Lease>,
    pending: BTreeMap<Browser, Lease>,
}

#[derive(Clone, Default)]
pub(super) struct Connections(Arc<Mutex<Links>>);

impl Links {
    fn sweep(&mut self, now: i64) {
        self.active.retain(|_, item| item.expires > now);
        self.pending.retain(|_, item| item.expires > now);
    }

    fn connect(
        &mut self,
        browser: Browser,
        provider: Provider,
        now: i64,
        account: Option<Arc<cloud::Account>>,
    ) -> Result<(), ApiError> {
        let key = (browser, provider);
        if self.active.len() >= MAX_CONNECTIONS && !self.active.contains_key(&key) {
            return Err(ApiError(
                StatusCode::TOO_MANY_REQUESTS,
                "Too many active provider connections. Try again later.",
            ));
        }
        self.active.insert(
            key,
            Lease {
                account,
                generation: Uuid::new_v4(),
                expires: now.saturating_add(CONNECTION_TTL),
            },
        );
        Ok(())
    }
}

impl Connections {
    pub(super) fn forget(&self, actor: Option<Uuid>, session: Option<Uuid>) {
        if let Ok(mut links) = self.0.lock() {
            let keep = |browser: &Browser| {
                Some(browser.actor) != actor && Some(browser.session) != session
            };
            links.active.retain(|(browser, _), _| keep(browser));
            links.pending.retain(|browser, _| keep(browser));
        }
    }

    pub(super) fn generation(
        &self,
        principal: Principal,
        provider: Provider,
        now: i64,
    ) -> Option<Uuid> {
        self.active(principal, provider, now).map(|item| item.0)
    }

    pub(super) fn active(
        &self,
        principal: Principal,
        provider: Provider,
        now: i64,
    ) -> Option<(Uuid, Option<Arc<cloud::Account>>)> {
        let mut links = self.0.lock().ok()?;
        links.sweep(now);
        links
            .active
            .get(&(principal.into(), provider))
            .filter(|lease| lease.expires > now)
            .map(|lease| (lease.generation, lease.account.clone()))
    }

    fn authorize(
        &self,
        principal: Principal,
        provider: Provider,
        account: Option<Arc<cloud::Account>>,
    ) -> Result<(), ApiError> {
        let mut links = self.0.lock().map_err(|_| UNAVAILABLE)?;
        let now = now();
        links.sweep(now);
        let needs_cleanup = account.is_some() && !links.cleaning;
        links.connect(principal.into(), provider, now, account)?;
        if needs_cleanup {
            links.cleaning = true;
            let weak = Arc::downgrade(&self.0);
            tokio::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(60)).await;
                    let Some(shared) = weak.upgrade() else { break };
                    let Ok(mut state) = shared.lock() else { break };
                    state.sweep(super::now());
                    if state.active.is_empty() {
                        state.cleaning = false;
                        break;
                    }
                }
            });
        }
        Ok(())
    }

    fn disconnect(&self, principal: Principal, provider: Provider) -> Result<(), ApiError> {
        let mut links = self.0.lock().map_err(|_| UNAVAILABLE)?;
        let key = principal.into();
        links.active.remove(&(key, provider));
        if provider == Provider::Gemini {
            links.pending.remove(&key);
        }
        Ok(())
    }

    fn begin(&self, principal: Principal) -> Result<Uuid, ApiError> {
        let mut links = self.0.lock().map_err(|_| UNAVAILABLE)?;
        let now = now();
        links.sweep(now);
        let key = principal.into();
        if links.pending.len() >= MAX_CONNECTIONS && !links.pending.contains_key(&key) {
            return Err(ApiError(
                StatusCode::TOO_MANY_REQUESTS,
                "Too many sign-in attempts. Try again later.",
            ));
        }
        let state = Uuid::new_v4();
        links.pending.insert(
            key,
            Lease {
                account: None,
                generation: state,
                expires: now.saturating_add(OAUTH_TTL),
            },
        );
        Ok(state)
    }

    fn finish(
        &self,
        principal: Principal,
        state: Uuid,
        code: Option<&str>,
    ) -> Result<(), ApiError> {
        let mut links = self.0.lock().map_err(|_| UNAVAILABLE)?;
        let now = now();
        links.sweep(now);
        let key = principal.into();
        let valid = links
            .pending
            .get(&key)
            .is_some_and(|pending| pending.generation == state);
        if !valid {
            return Err(ApiError(
                StatusCode::FORBIDDEN,
                "Sign-in expired. Start again from Chat.",
            ));
        }
        links.pending.remove(&key);
        if code != Some(OAUTH_CODE) {
            return Err(ApiError(
                StatusCode::FORBIDDEN,
                "Google sign-in was cancelled.",
            ));
        }
        links.active.remove(&(key, Provider::Gemini));
        Ok(())
    }
}

pub(super) async fn connection(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let (who, mut data) = caller(&preview, &headers, body).await?;
    if !who.remote || !team(&who) {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Personal provider access unavailable.",
        ));
    }
    let provider = match data.get("provider") {
        None => Provider::OpenAi,
        Some(value) if value == "gemini" => Provider::GeminiApi,
        _ => {
            return Err(ApiError(
                StatusCode::FORBIDDEN,
                "Personal provider access unavailable.",
            ));
        }
    };
    let service = &preview.providers;
    if !service.personal_fixtures && service.cloud.model(provider).is_none() {
        return Err(AGENT_ACCESS);
    }
    preview
        .auth
        .host_limit(&format!("chat-connect:{}", who.principal.actor), 10)?;
    let links = &service.connections;
    if data["action"] == "disconnect" {
        links.disconnect(who.principal, provider)?;
        clear_active(&preview, who, provider).await?;
        return Ok(Json(json!({"connected":false})));
    }
    let account = if service.personal_fixtures {
        let (key, message) = match provider {
            Provider::OpenAi => (OPENAI_KEY, "Enter the fictional OpenAI fixture key."),
            _ => (GEMINI_KEY, "Enter the fictional Gemini fixture key."),
        };
        if data["action"] != "connect" || data["secret"] != key {
            return Err(ApiError(StatusCode::BAD_REQUEST, message));
        }
        None
    } else {
        if data["action"] != "connect" {
            return Err(INVALID);
        }
        let Value::String(secret) = data["secret"].take() else {
            return Err(INVALID);
        };
        Some(service.cloud.account(provider, secret)?)
    };
    links.disconnect(who.principal, provider)?;
    clear_active(&preview, who.clone(), provider).await?;
    links.authorize(who.principal, provider, account)?;
    Ok(Json(json!({"connected":true})))
}

pub(super) async fn oauth(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let (who, data) = caller(&preview, &headers, body).await?;
    let origin = preview
        .team_origin
        .as_ref()
        .filter(|_| who.remote && team(&who) && preview.providers.personal_fixtures)
        .ok_or(ApiError(
            StatusCode::FORBIDDEN,
            "Google sign-in unavailable.",
        ))?;
    let provider = Provider::Gemini;
    if data["action"] == "disconnect" {
        preview
            .providers
            .connections
            .disconnect(who.principal, provider)?;
        clear_active(&preview, who, provider).await?;
        return Ok(Json(json!({"connected":false})));
    }
    if data["action"] != "begin" {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "Choose a sign-in action.",
        ));
    }
    let state = preview.providers.connections.begin(who.principal)?;
    Ok(Json(json!({
        "url":format!("{origin}/chat/oauth/google?state={state}&code={OAUTH_CODE}"),
        "synthetic":true
    })))
}

pub(super) async fn callback(
    State(preview): State<Preview>,
    headers: HeaderMap,
    uri: axum::http::Uri,
) -> Response {
    let target = if complete(&preview, &headers, &uri).await.is_ok() {
        "/#provider-connected"
    } else {
        "/#provider-error"
    };
    (StatusCode::SEE_OTHER, [(header::LOCATION, target)]).into_response()
}

async fn complete(
    preview: &Preview,
    headers: &HeaderMap,
    uri: &axum::http::Uri,
) -> Result<(), ApiError> {
    if !preview.providers.personal_fixtures || !remote(preview, headers) {
        return Err(AGENT_ACCESS);
    }
    let workspace = validate_request(preview, headers).await?;
    let hash = auth::cookie_hash(headers, workspace).ok_or(SIGN_IN)?;
    let user = actor(preview, &hash)
        .await?
        .filter(|actor| allows(actor, true))
        .ok_or(SIGN_IN)?;
    let session = browser_id(&preview.store, workspace, user.id, &hash).await?;
    let role = member_role(&user)?;
    let who = Caller {
        principal: Principal {
            workspace,
            actor: user.id,
            session,
            role,
            surface: Surface::TeamWeb,
        },
        hash,
        remote: true,
    };
    let query = uri
        .query()
        .filter(|query| query.len() <= 1024)
        .ok_or(INVALID)?;
    let values = form_urlencoded::parse(query.as_bytes()).collect::<Vec<_>>();
    let single = |name| {
        let mut entries = values.iter().filter(|(key, _)| key == name);
        let value = entries.next()?.1.as_ref();
        entries.next().is_none().then_some(value)
    };
    let state = single("state")
        .and_then(|value| value.parse().ok())
        .ok_or(INVALID)?;
    let code = if !values.iter().any(|(key, _)| key == "error") {
        single("code")
    } else {
        None
    };
    preview
        .providers
        .connections
        .finish(who.principal, state, code)?;
    clear_active(preview, who.clone(), Provider::Gemini).await?;
    preview
        .providers
        .connections
        .authorize(who.principal, Provider::Gemini, None)?;
    Ok(())
}

async fn clear_active(preview: &Preview, who: Caller, provider: Provider) -> Result<(), ApiError> {
    let store = preview.store.clone();
    provider_db(move || store.provider_cancel_route(&who.claim(), provider.name())).await
}
