//! Session-bound personal connections. Fixture keys and the local one-time
//! OAuth callback are isolated from the opt-in external transports.
use super::*;
use std::{
    collections::BTreeMap,
    sync::{Mutex, MutexGuard},
};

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
    google: BTreeMap<Browser, google::Phase>,
}

#[derive(Clone, Default)]
pub(super) struct Connections(Arc<Mutex<Links>>);

pub(super) struct ConnectionGuard<'a> {
    _links: MutexGuard<'a, Links>,
}

struct GoogleWork {
    id: Uuid,
    pending: google::Pending,
    code: zeroize::Zeroizing<String>,
    cancelled: tokio::sync::oneshot::Receiver<()>,
}

impl Links {
    fn sweep(&mut self, now: i64) {
        self.active.retain(|_, item| item.expires > now);
        self.pending.retain(|_, item| item.expires > now);
        self.google.retain(|_, phase| phase.expires() > now);
    }

    fn connect(
        &mut self,
        browser: Browser,
        provider: Provider,
        expires: i64,
        account: Option<Arc<cloud::Account>>,
    ) -> Result<(), ApiError> {
        let key = (browser, provider);
        if self.active.len() >= MAX_CONNECTIONS && !self.active.contains_key(&key) {
            return Err(ApiError(
                StatusCode::TOO_MANY_REQUESTS,
                "Too many active provider connections. Try again later.",
            )
            .rate_limited(60));
        }
        self.active.insert(
            key,
            Lease {
                account,
                generation: Uuid::new_v4(),
                expires,
            },
        );
        Ok(())
    }
}

impl Connections {
    pub(super) fn guard_if_private(
        &self,
        principal: Principal,
        expected: Option<(Provider, Uuid)>,
    ) -> Option<Option<ConnectionGuard<'_>>> {
        match expected {
            Some((provider, generation)) => {
                self.guard(principal, provider, Some(generation)).map(Some)
            }
            None => Some(None),
        }
    }

    // Storage already holds its SQLite write transaction when it calls this.
    // Keep that order and never await with either lock held.
    pub(super) fn guard(
        &self,
        principal: Principal,
        provider: Provider,
        expected: Option<Uuid>,
    ) -> Option<ConnectionGuard<'_>> {
        let mut links = self.0.lock().ok()?;
        links.sweep(now());
        let generation = links
            .active
            .get(&(principal.into(), provider))
            .map(|lease| lease.generation);
        (generation == expected).then_some(ConnectionGuard { _links: links })
    }

    pub(super) fn forget(&self, actor: Option<Uuid>, session: Option<Uuid>) {
        if let Ok(mut links) = self.0.lock() {
            let keep = |browser: &Browser| {
                Some(browser.actor) != actor && Some(browser.session) != session
            };
            links.active.retain(|(browser, _), _| keep(browser));
            links.pending.retain(|browser, _| keep(browser));
            links.google.retain(|browser, _| keep(browser));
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
        let real = account.is_some();
        links.connect(
            principal.into(),
            provider,
            now.saturating_add(CONNECTION_TTL),
            account,
        )?;
        if real {
            self.ensure_cleanup(&mut links);
        }
        Ok(())
    }

    fn ensure_cleanup(&self, links: &mut Links) {
        if links.cleaning {
            return;
        }
        links.cleaning = true;
        let weak = Arc::downgrade(&self.0);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(60)).await;
                let Some(shared) = weak.upgrade() else { break };
                let Ok(mut state) = shared.lock() else { break };
                state.sweep(super::now());
                if state.active.is_empty() && state.google.is_empty() {
                    state.cleaning = false;
                    break;
                }
            }
        });
    }

    fn begin_google(
        &self,
        principal: Principal,
        settings: &google::Settings,
        origin: &str,
    ) -> Result<String, ApiError> {
        let now = now();
        let (url, pending) = settings.begin(origin, now)?;
        let mut links = self.0.lock().map_err(|_| UNAVAILABLE)?;
        links.sweep(now);
        let browser = principal.into();
        if links.google.len() >= MAX_CONNECTIONS && !links.google.contains_key(&browser) {
            return Err(ApiError(
                StatusCode::TOO_MANY_REQUESTS,
                "Too many sign-in attempts. Try again later.",
            )
            .rate_limited(60));
        }
        links
            .google
            .insert(browser, google::Phase::Pending(pending));
        self.ensure_cleanup(&mut links);
        Ok(url)
    }

    fn start_google(
        &self,
        principal: Principal,
        state: &str,
        code: Option<&str>,
    ) -> Result<GoogleWork, ApiError> {
        let now = now();
        let mut links = self.0.lock().map_err(|_| UNAVAILABLE)?;
        links.sweep(now);
        let browser = principal.into();
        if !matches!(links.google.get(&browser), Some(google::Phase::Pending(phase)) if phase.matches(state, now))
        {
            return Err(google::SIGN_IN_EXPIRED);
        }
        let Some(google::Phase::Pending(pending)) = links.google.remove(&browser) else {
            return Err(google::SIGN_IN_EXPIRED);
        };
        let code = google::code(code)?;
        let (running, cancelled) = google::Exchange::new(now);
        let id = running.id;
        links
            .google
            .insert(browser, google::Phase::Exchanging(running));
        Ok(GoogleWork {
            id,
            pending,
            code,
            cancelled,
        })
    }

    fn finish_google(
        &self,
        principal: Principal,
        id: Uuid,
        account: Arc<cloud::Account>,
        expires: i64,
    ) -> Result<(), ApiError> {
        let mut links = self.0.lock().map_err(|_| UNAVAILABLE)?;
        let now = now();
        links.sweep(now);
        let browser = principal.into();
        if !google_exchanging(&links, &browser, id) || expires <= now {
            return Err(google::SIGN_IN_EXPIRED);
        }
        links.google.remove(&browser);
        links.connect(browser, Provider::Gemini, expires, Some(account))
    }

    fn abort_google(&self, principal: Principal, id: Uuid) {
        if let Ok(mut links) = self.0.lock() {
            let browser = principal.into();
            if google_exchanging(&links, &browser, id) {
                links.google.remove(&browser);
            }
        }
    }

    fn disconnect(&self, principal: Principal, provider: Provider) -> Result<(), ApiError> {
        let mut links = self.0.lock().map_err(|_| UNAVAILABLE)?;
        let key = principal.into();
        links.active.remove(&(key, provider));
        if provider == Provider::Gemini {
            links.pending.remove(&key);
            links.google.remove(&key);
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
            )
            .rate_limited(60));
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
        links.connect(
            key,
            Provider::Gemini,
            now.saturating_add(CONNECTION_TTL),
            None,
        )
    }
}

fn google_exchanging(links: &Links, browser: &Browser, id: Uuid) -> bool {
    matches!(links.google.get(browser), Some(google::Phase::Exchanging(attempt)) if attempt.id == id)
}

const NO_PERSONAL: ApiError = ApiError(
    StatusCode::FORBIDDEN,
    "Personal provider access unavailable.",
);
const NO_GOOGLE: ApiError = ApiError(StatusCode::FORBIDDEN, "Google sign-in unavailable.");

pub(super) async fn connection(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let (who, mut data) = caller_with_denial(&preview, &headers, body, NO_PERSONAL).await?;
    if !who.remote || !team(&who) {
        return Err(NO_PERSONAL);
    }
    let provider = match data.get("provider") {
        None => Provider::OpenAi,
        Some(value) if value == "gemini" => Provider::GeminiApi,
        _ => {
            return Err(NO_PERSONAL);
        }
    };
    let service = &preview.providers;
    if !service.personal_fixtures && service.cloud.model(provider).is_none() {
        return Err(NO_PERSONAL);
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
    links.authorize(who.principal, provider, account)?;
    Ok(Json(json!({"connected":true})))
}

pub(super) async fn oauth(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let (who, data) = caller_with_denial(&preview, &headers, body, NO_GOOGLE).await?;
    let service = &preview.providers;
    let origin = preview
        .team_origin
        .as_ref()
        .filter(|_| {
            who.remote
                && team(&who)
                && (service.personal_fixtures || service.cloud.google.is_some())
        })
        .ok_or(NO_GOOGLE)?;
    preview
        .auth
        .host_limit(&format!("chat-google:{}", who.principal.actor), 10)?;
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
    let links = &service.connections;
    if service.personal_fixtures {
        let state = links.begin(who.principal)?;
        return Ok(Json(json!({
            "url":format!("{origin}/chat/oauth/google?state={state}&code={OAUTH_CODE}"),
            "synthetic":true
        })));
    }
    let config = service.cloud.google.as_ref().ok_or(AGENT_ACCESS)?;
    let url = links.begin_google(who.principal, config, origin)?;
    Ok(Json(json!({"url":url})))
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
    (
        StatusCode::SEE_OTHER,
        [
            (header::LOCATION, target),
            (header::CACHE_CONTROL, "no-store"),
            (header::REFERRER_POLICY, "no-referrer"),
        ],
    )
        .into_response()
}

async fn complete(
    preview: &Preview,
    headers: &HeaderMap,
    uri: &axum::http::Uri,
) -> Result<(), ApiError> {
    let service = &preview.providers;
    if !service.personal_fixtures && service.cloud.google.is_none() {
        return Err(AGENT_ACCESS);
    }
    let who = google_caller(preview, headers).await?;
    let query = uri
        .query()
        .filter(|query| {
            query.len()
                <= if service.personal_fixtures {
                    1024
                } else {
                    8192
                }
        })
        .ok_or(INVALID)?;
    let values = form_urlencoded::parse(query.as_bytes()).collect::<Vec<_>>();
    let single = |name| {
        let mut entries = values.iter().filter(|(key, _)| key == name);
        let value = entries.next()?.1.as_ref();
        entries.next().is_none().then_some(value)
    };
    let state = single("state").ok_or(INVALID)?;
    let code = if !values.iter().any(|(key, _)| key == "error") {
        single("code")
    } else {
        None
    };
    let links = &service.connections;
    if service.personal_fixtures {
        return links.finish(who.principal, state.parse().map_err(|_| INVALID)?, code);
    }
    let config = service.cloud.google.as_ref().ok_or(AGENT_ACCESS)?;
    let origin = preview.team_origin.as_deref().ok_or(AGENT_ACCESS)?;
    let work = links.start_google(who.principal, state, code)?;
    let id = work.id;
    let result = async {
        let token = tokio::select! {
            biased;
            _ = work.cancelled => Err(google::SIGN_IN_EXPIRED),
            response = config.exchange(origin, &work.pending, &work.code) => response,
        }?;
        let current = google_caller(preview, headers).await?;
        if Browser::from(current.principal) != Browser::from(who.principal)
            || current.principal.role != who.principal.role
        {
            return Err(google::SIGN_IN_EXPIRED);
        }
        let (account, expires) = config.account(token);
        links.finish_google(who.principal, id, account, expires)
    }
    .await;
    if result.is_err() {
        links.abort_google(who.principal, id);
    }
    result
}

async fn google_caller(preview: &Preview, headers: &HeaderMap) -> Result<Caller, ApiError> {
    if !remote(preview, headers) {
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
    Ok(Caller {
        principal: Principal {
            workspace,
            actor: user.id,
            session,
            role,
            surface: Surface::TeamWeb,
        },
        hash,
        remote: true,
    })
}

async fn clear_active(preview: &Preview, who: Caller, provider: Provider) -> Result<(), ApiError> {
    let store = preview.store.clone();
    let links = preview.providers.connections.clone();
    provider_db(move || {
        store.provider_cancel_route(&who.claim(), provider.name(), || {
            links.guard(who.principal, provider, None)
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn principal() -> Principal {
        Principal {
            workspace: Uuid::new_v4(),
            actor: Uuid::new_v4(),
            session: Uuid::new_v4(),
            role: MemberRole::Member,
            surface: Surface::TeamWeb,
        }
    }

    fn pending(links: &Connections, principal: Principal) -> String {
        let (state, phase) = google::test_pending(now());
        links
            .0
            .lock()
            .unwrap()
            .google
            .insert(principal.into(), google::Phase::Pending(phase));
        state
    }

    fn account() -> Arc<cloud::Account> {
        Arc::new(cloud::Account::google(
            "gemini-fixture".into(),
            "fixture-quota".into(),
            zeroize::Zeroizing::new("fictional-google-access-012345678".into()),
        ))
    }

    #[test]
    fn same_browser_and_state_are_required_once() {
        let links = Connections::default();
        let owner = principal();
        let state = pending(&links, owner);
        for wrong in [
            Principal {
                session: Uuid::new_v4(),
                ..owner
            },
            Principal {
                actor: Uuid::new_v4(),
                ..owner
            },
            Principal {
                workspace: Uuid::new_v4(),
                ..owner
            },
        ] {
            assert!(
                links
                    .start_google(wrong, &state, Some("fictional-code"))
                    .is_err()
            );
        }
        assert!(
            links
                .start_google(owner, "the-wrong-state", Some("fictional-code"))
                .is_err()
        );
        let work = links
            .start_google(owner, &state, Some("fictional-code"))
            .unwrap();
        assert!(
            links
                .start_google(owner, &state, Some("fictional-code"))
                .is_err()
        );
        links
            .finish_google(owner, work.id, account(), now() + 60_000)
            .unwrap();
        assert!(links.generation(owner, Provider::Gemini, now()).is_some());
        assert!(
            links
                .start_google(owner, &state, Some("fictional-code"))
                .is_err()
        );

        let cancelled = pending(&links, owner);
        assert!(links.start_google(owner, &cancelled, None).is_err());
        assert!(
            links
                .start_google(owner, &cancelled, Some("fictional-code"))
                .is_err()
        );
    }

    #[test]
    fn replacing_or_revoking_an_exchange_cannot_install_superseded_credentials() {
        let links = Connections::default();
        let owner = principal();
        let state = pending(&links, owner);
        let mut old = links
            .start_google(owner, &state, Some("fictional-code"))
            .unwrap();
        let next = pending(&links, owner);
        assert!(matches!(
            old.cancelled.try_recv(),
            Err(tokio::sync::oneshot::error::TryRecvError::Closed)
        ));
        assert!(
            links
                .finish_google(owner, old.id, account(), now() + 60_000)
                .is_err()
        );
        links.abort_google(owner, old.id);
        let mut next = links
            .start_google(owner, &next, Some("fictional-code"))
            .unwrap();
        links.forget(Some(owner.actor), None);
        assert!(matches!(
            next.cancelled.try_recv(),
            Err(tokio::sync::oneshot::error::TryRecvError::Closed)
        ));
        assert!(
            links
                .finish_google(owner, next.id, account(), now() + 60_000)
                .is_err()
        );

        let state = pending(&links, owner);
        let mut disconnected = links
            .start_google(owner, &state, Some("fictional-code"))
            .unwrap();
        links.disconnect(owner, Provider::Gemini).unwrap();
        assert!(matches!(
            disconnected.cancelled.try_recv(),
            Err(tokio::sync::oneshot::error::TryRecvError::Closed)
        ));
        assert!(
            links
                .finish_google(owner, disconnected.id, account(), now() + 60_000)
                .is_err()
        );
    }

    #[test]
    fn confirmed_connections_expire_rotate_and_are_removed_only_for_the_bound_browser() {
        let links = Connections::default();
        let user = principal();
        let other = Principal {
            session: Uuid::new_v4(),
            ..user
        };
        let start = |user| {
            let state = pending(&links, user);
            links
                .start_google(user, &state, Some("fictional-code"))
                .unwrap()
                .id
        };
        let expires = now() + 60_000;
        links
            .finish_google(user, start(user), account(), expires)
            .unwrap();
        links
            .finish_google(other, start(other), account(), expires)
            .unwrap();
        let original = links.generation(user, Provider::Gemini, now()).unwrap();
        assert!(
            links
                .guard(user, Provider::Gemini, Some(original))
                .is_some()
        );
        links
            .finish_google(user, start(user), account(), expires)
            .unwrap();
        assert_ne!(
            links.generation(user, Provider::Gemini, now()),
            Some(original)
        );
        assert!(
            links
                .guard(user, Provider::Gemini, Some(original))
                .is_none()
        );
        assert!(links.guard(user, Provider::Gemini, None).is_none());
        let replacement = links.generation(user, Provider::Gemini, now()).unwrap();
        assert!(
            links
                .guard(user, Provider::Gemini, Some(replacement))
                .is_some()
        );
        links
            .0
            .lock()
            .unwrap()
            .active
            .get_mut(&(user.into(), Provider::Gemini))
            .unwrap()
            .expires = now();
        assert!(
            links
                .guard(user, Provider::Gemini, Some(replacement))
                .is_none()
        );
        assert!(links.guard(user, Provider::Gemini, None).is_some());
        links.forget(None, Some(user.session));
        assert!(links.generation(user, Provider::Gemini, now()).is_none());
        assert!(
            links
                .generation(other, Provider::Gemini, expires - 1)
                .is_some()
        );
        assert!(links.generation(other, Provider::Gemini, expires).is_none());
    }
}
