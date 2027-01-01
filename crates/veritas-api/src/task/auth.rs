use crate::task::stopped;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use axum::{
    extract::State,
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::sync::Semaphore;
use uuid::Uuid;
use veritas_storage::task::Join;

use super::{
    ApiError, INVALID, Input, Preview, SIGN_IN, UNAVAILABLE, authorize, database, input, now,
    remote, validate_request,
};

const SESSION_SECONDS: i64 = 14 * 24 * 60 * 60;
const AUTH_WINDOW: Duration = Duration::from_secs(60);
const THROTTLED: ApiError = ApiError(
    StatusCode::TOO_MANY_REQUESTS,
    "Too many attempts. Try again in a minute.",
)
.rate_limited(60);
const WRONG_CREDENTIALS: ApiError =
    ApiError(StatusCode::FORBIDDEN, "Incorrect username or password.");

#[derive(Clone)]
pub(super) struct Security {
    window: Arc<Mutex<Attempts>>,
    password_slots: Arc<Semaphore>,
    host_windows: Arc<Mutex<HashMap<String, HostWindow>>>,
}

impl Default for Security {
    fn default() -> Self {
        Self {
            window: Arc::new(Mutex::new(Attempts::new())),
            host_windows: Arc::new(Mutex::new(HashMap::new())),
            password_slots: Arc::new(Semaphore::new(2)),
        }
    }
}

struct Attempts {
    since: Instant,
    total: usize,
    accounts: HashMap<String, usize>,
}

impl Attempts {
    fn new() -> Self {
        Self {
            since: Instant::now(),
            total: 0,
            accounts: HashMap::new(),
        }
    }
}

struct HostWindow {
    since: Instant,
    count: usize,
}

impl Security {
    pub(super) fn host_limit(&self, action: &str, max: usize) -> Result<(), ApiError> {
        self.host_limit_with_clock(action, max, Instant::now)
    }

    fn host_limit_with_clock(
        &self,
        action: &str,
        max: usize,
        clock: impl FnOnce() -> Instant,
    ) -> Result<(), ApiError> {
        let mut windows = self.host_windows.lock().map_err(|_| UNAVAILABLE)?;
        let at = clock();
        windows.retain(|_, window| at.saturating_duration_since(window.since) < AUTH_WINDOW);
        let window = windows.entry(action.to_owned()).or_insert(HostWindow {
            since: at,
            count: 0,
        });
        if window.count >= max {
            return Err(THROTTLED);
        }
        window.count += 1;
        Ok(())
    }

    pub(super) fn agent_limit(&self, actor: Uuid) -> Result<(), ApiError> {
        self.host_limit(&format!("agent:{actor}"), 20)
    }

    fn allow(&self, username: &str) -> Result<(), ApiError> {
        let mut attempts = self.window.lock().map_err(|_| UNAVAILABLE)?;
        if attempts.since.elapsed() >= AUTH_WINDOW {
            *attempts = Attempts::new();
        }
        if attempts.total >= 50 {
            return Err(THROTTLED);
        }
        attempts.total += 1;
        let count = attempts.accounts.entry(username.to_owned()).or_default();
        *count += 1;
        if *count > 12 {
            return Err(THROTTLED);
        }
        Ok(())
    }

    async fn password<T: Send + 'static>(
        &self,
        operation: impl FnOnce() -> Result<T, ApiError> + Send + 'static,
    ) -> Result<T, ApiError> {
        let slot = self
            .password_slots
            .clone()
            .try_acquire_owned()
            .map_err(|_| THROTTLED)?;
        tokio::task::spawn_blocking(move || {
            let _slot = slot;
            operation()
        })
        .await
        .map_err(stopped)?
    }
}

pub(super) fn username(raw: &Value) -> Result<String, ApiError> {
    let username = raw.as_str().unwrap_or_default().trim().to_ascii_lowercase();
    let valid = (2..=48).contains(&username.len())
        && username.as_bytes()[0].is_ascii_alphanumeric()
        && username
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c));
    if !valid {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "Use 2–48 letters, numbers, periods, dashes or underscores.",
        ));
    }
    Ok(username)
}

fn password_field(raw: &Value) -> Result<String, ApiError> {
    let password = raw.as_str().unwrap_or_default();
    if !(12..=256).contains(&password.encode_utf16().count()) {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "Use 12 to 256 characters.",
        ));
    }
    Ok(password.to_owned())
}

pub(super) fn display_name(raw: &Value) -> Result<String, ApiError> {
    let name = raw.as_str().unwrap_or_default().trim();
    if name.is_empty() || name.encode_utf16().count() > 100 {
        return Err(ApiError(StatusCode::BAD_REQUEST, "Enter a display name."));
    }
    Ok(name.to_owned())
}

fn verify_confirmation(body: &Value, password: &str) -> Result<(), ApiError> {
    if body
        .get("confirm")
        .is_some_and(|value| value.as_str() != Some(password))
    {
        return Err(INVALID);
    }
    Ok(())
}

fn verify_password(password: &str, password_hash: &str) -> Result<bool, ApiError> {
    let hash = PasswordHash::new(password_hash).map_err(|_| UNAVAILABLE)?;
    Ok(Argon2::default()
        .verify_password(password.as_bytes(), &hash)
        .is_ok())
}

fn hash_password(password: &str) -> Result<String, ApiError> {
    let salt_id = Uuid::new_v4();
    let salt = SaltString::encode_b64(salt_id.as_bytes()).map_err(|_| UNAVAILABLE)?;
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|hash| hash.to_string())
        .map_err(|_| UNAVAILABLE)
}

pub(super) fn digest(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}

fn cookie_name(workspace: Uuid) -> String {
    format!("vk7_{workspace}")
}

pub(super) fn cookie_hash(headers: &HeaderMap, workspace: Uuid) -> Option<String> {
    let name = cookie_name(workspace);
    let token = headers
        .get(header::COOKIE)?
        .to_str()
        .ok()?
        .split(';')
        .filter_map(|part| part.trim().split_once('='))
        .find_map(|(key, token)| (key == name).then_some(token))?;
    if token.len() == 43
        && token
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
        || token.len() == 64 && token.bytes().all(|c| c.is_ascii_hexdigit())
    {
        Some(digest(token))
    } else {
        None
    }
}

pub(super) fn new_token() -> Result<(String, String), ApiError> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| UNAVAILABLE)?;
    let token = URL_SAFE_NO_PAD.encode(bytes);
    let hash = digest(&token);
    Ok((token, hash))
}

fn expiry(now: i64) -> i64 {
    now.saturating_add(SESSION_SECONDS * 1000)
}

fn secret_field(body: &Value) -> Result<String, ApiError> {
    body["code"]
        .as_str()
        .filter(|value| value.len() <= 256)
        .map(digest)
        .ok_or(INVALID)
}

fn session_response(
    workspace: Uuid,
    body: Value,
    token: &str,
    max_age: i64,
    secure: bool,
) -> Result<Response, ApiError> {
    let cookie = format!(
        "{}={token}; HttpOnly; Path=/; SameSite=Lax; Max-Age={max_age}{}",
        cookie_name(workspace),
        if secure { "; Secure" } else { "" },
    );
    let mut response = axum::Json(body).into_response();
    response.headers_mut().insert(
        header::SET_COOKIE,
        HeaderValue::from_str(&cookie).map_err(|_| UNAVAILABLE)?,
    );
    Ok(response)
}

fn browser(preview: &Preview, headers: &HeaderMap) -> veritas_storage::Store {
    preview.store.for_browser(
        headers
            .get(header::USER_AGENT)
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default(),
    )
}

pub(super) async fn setup(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Result<Response, ApiError> {
    let workspace = validate_request(&preview, &headers).await?;
    let body = input(body, workspace, preview.save_limit)?;
    let store = preview.store.clone();
    let secure = remote(&preview, &headers);
    if secure || database(move || store.preview_team()).await?.is_some() {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Create the owner on the host.",
        ));
    }
    let username = username(&body["username"])?;
    let password = password_field(&body["password"])?;
    let name = display_name(&body["name"])?;
    verify_confirmation(&body, &password)?;
    preview.auth.allow(&username)?;
    let password_hash = preview
        .auth
        .password(move || hash_password(&password))
        .await?;
    let (recovery, recovery_hash) = new_token()?;
    let (session, session_hash) = new_token()?;
    let store = browser(&preview, &headers);
    let actor = database(move || {
        let now = now();
        store.preview_setup_with_recovery(
            &username,
            &name,
            &password_hash,
            &recovery_hash,
            &session_hash,
            now,
            expiry(now),
        )
    })
    .await?;
    session_response(
        workspace,
        json!({"actor":actor.id.to_string(),"recovery":recovery}),
        &session,
        SESSION_SECONDS,
        secure,
    )
}

async fn record_denial(preview: &Preview) -> Result<(), ApiError> {
    let store = preview.store.clone();
    database(move || store.preview_auth_denied(now())).await
}

async fn auth_outcome<T>(preview: &Preview, result: Result<T, ApiError>) -> Result<T, ApiError> {
    if let Err(error) = &result
        && error.status == StatusCode::FORBIDDEN
    {
        record_denial(preview).await?;
    }
    result
}

pub(super) async fn login(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Result<Response, ApiError> {
    let workspace = validate_request(&preview, &headers).await?;
    let body = input(body, workspace, preview.save_limit)?;
    let username = username(&body["username"])?;
    let password = password_field(&body["password"])?;
    preview.auth.allow(&username)?;
    let store = preview.store.clone();
    let credential = database(move || store.preview_login(&username)).await?;
    let verified = preview
        .auth
        .password(move || {
            let Some(credential) = credential else {
                hash_password(&password)?;
                return Ok(None);
            };
            Ok(verify_password(&password, &credential.password_hash)?
                .then_some((credential.actor.id, credential.password_hash)))
        })
        .await?;
    let Some((actor, expected)) = verified else {
        record_denial(&preview).await?;
        return Err(WRONG_CREDENTIALS);
    };
    let (token, hash) = new_token()?;
    let prior = cookie_hash(&headers, workspace);
    let secure = remote(&preview, &headers);
    let store = browser(&preview, &headers);
    let issued = database(move || {
        let now = now();
        store.preview_sign_in_replacing(actor, &expected, &hash, prior.as_deref(), now, expiry(now))
    })
    .await;
    auth_outcome(&preview, issued).await?;
    preview.commits.send_replace(());
    session_response(
        workspace,
        json!({"actor":actor.to_string()}),
        &token,
        SESSION_SECONDS,
        secure,
    )
}

pub(super) async fn join(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Result<Response, ApiError> {
    let workspace = validate_request(&preview, &headers).await?;
    let body = input(body, workspace, preview.save_limit)?;
    let secure = remote(&preview, &headers);
    let username = username(&body["username"])?;
    let password = password_field(&body["password"])?;
    let name = display_name(&body["name"])?;
    let invitation_hash = secret_field(&body)?;
    verify_confirmation(&body, &password)?;
    preview.auth.allow(&username)?;
    let store = preview.store.clone();
    let lookup = username.clone();
    let (team, existing) = database(move || {
        let team = store.preview_team()?.is_some();
        let existing = if team {
            store.preview_login(&lookup)?
        } else {
            None
        };
        Ok((team, existing))
    })
    .await?;
    let credential = preview
        .auth
        .password(move || match existing {
            Some(credential) => Ok(verify_password(&password, &credential.password_hash)?
                .then_some((
                    credential.password_hash.clone(),
                    Some(credential.password_hash),
                ))),
            None => Ok(Some((hash_password(&password)?, None))),
        })
        .await?;
    let Some((password_hash, existing_password_hash)) = credential else {
        record_denial(&preview).await?;
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Invalid or expired invitation.",
        ));
    };
    let (recovery, recovery_hash) = new_token()?;
    let (token, session_hash) = new_token()?;
    let request = Join {
        username,
        name,
        password_hash,
        recovery_hash,
        invitation_hash,
        existing_password_hash,
        session_hash: (!team).then_some(session_hash),
        now: now(),
        hard_expires: expiry(now()),
    };
    let joined = database({
        let store = browser(&preview, &headers);
        move || store.preview_join(request)
    })
    .await;
    let result = auth_outcome(&preview, joined).await?;
    preview.commits.send_replace(());
    let mut body = json!({"actor":result.actor.id.to_string()});
    if result.recovery_created {
        body["recovery"] = json!(recovery);
    }
    if result.accepted {
        body["accepted"] = json!(true);
        Ok(axum::Json(body).into_response())
    } else {
        session_response(workspace, body, &token, SESSION_SECONDS, secure)
    }
}

pub(super) async fn recover(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Result<Response, ApiError> {
    let workspace = validate_request(&preview, &headers).await?;
    let body = input(body, workspace, preview.save_limit)?;
    let username = username(&body["username"])?;
    let password = password_field(&body["password"])?;
    let recovery_hash = secret_field(&body)?;
    verify_confirmation(&body, &password)?;
    preview.auth.allow(&username)?;
    let password_hash = preview
        .auth
        .password(move || hash_password(&password))
        .await?;
    let (next_code, next_digest) = new_token()?;
    let (token, session_hash) = new_token()?;
    let secure = remote(&preview, &headers);
    let store = browser(&preview, &headers);
    let recovered = database(move || {
        let now = now();
        store.preview_recover(
            &username,
            &recovery_hash,
            &password_hash,
            &next_digest,
            &session_hash,
            now,
            expiry(now),
        )
    })
    .await;
    let actor = auth_outcome(&preview, recovered).await?;
    preview.commits.send_replace(());
    session_response(
        workspace,
        json!({"actor":actor.id.to_string(),"recovery":next_code}),
        &token,
        SESSION_SECONDS,
        secure,
    )
}

pub(super) async fn change_password(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Result<Response, ApiError> {
    let workspace = validate_request(&preview, &headers).await?;
    let body = input(body, workspace, preview.save_limit)?;
    let (actor, previous_session) = authorize(&preview, &headers, workspace).await?;
    preview
        .auth
        .host_limit(&format!("password:{}", actor.id), 8)?;
    let current = password_field(&body["current"])?;
    let next = password_field(&body["password"])?;
    verify_confirmation(&body, &next)?;
    let store = preview.store.clone();
    let username = actor.username;
    let stored = database(move || store.preview_login(&username))
        .await?
        .ok_or(SIGN_IN)?;
    let updated = preview
        .auth
        .password(move || {
            if !verify_password(&current, &stored.password_hash)? {
                return Ok(None);
            }
            Ok(Some((stored.password_hash, hash_password(&next)?)))
        })
        .await?;
    let Some((expected, password_hash)) = updated else {
        record_denial(&preview).await?;
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Current password is incorrect.",
        ));
    };
    let (token, session_hash) = new_token()?;
    let store = browser(&preview, &headers);
    database(move || {
        let now = now();
        store.preview_change_password(
            actor.id,
            &previous_session,
            &expected,
            &password_hash,
            &session_hash,
            now,
            expiry(now),
        )
    })
    .await?;
    preview.commits.send_replace(());
    session_response(
        workspace,
        json!({}),
        &token,
        SESSION_SECONDS,
        remote(&preview, &headers),
    )
}

pub(super) async fn logout(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Result<Response, ApiError> {
    let workspace = validate_request(&preview, &headers).await?;
    input(body, workspace, preview.save_limit)?;
    let (actor, hash) = authorize(&preview, &headers, workspace).await?;
    let store = preview.store.clone();
    let removed = database(move || store.preview_logout_authorized(actor.id, &hash, now())).await?;
    preview.providers.forget_personal(None, Some(removed));
    preview.commits.send_replace(());
    session_response(workspace, json!({}), "", 0, remote(&preview, &headers))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_budgets_expire_from_each_first_request() {
        let security = Security::default();
        let start = Instant::now();
        let later = start + Duration::from_secs(59);
        let reset = start + Duration::from_secs(60);
        let limit = |action, max, at| security.host_limit_with_clock(action, max, || at);

        for _ in 0..6 {
            assert!(limit("pi-check", 6, start).is_ok());
        }
        for _ in 0..20 {
            assert!(limit("monitor:owner", 20, later).is_ok());
        }

        assert!(matches!(
            limit("pi-check", 6, later),
            Err(ApiError {
                status: StatusCode::TOO_MANY_REQUESTS,
                ..
            })
        ));
        assert!(limit("pi-check", 6, reset).is_ok());
        assert!(matches!(
            limit("monitor:owner", 20, reset),
            Err(ApiError {
                status: StatusCode::TOO_MANY_REQUESTS,
                ..
            })
        ));
        assert!(limit("monitor:other-owner", 20, reset).is_ok());
        assert!(limit("monitor:owner", 20, later + Duration::from_secs(60)).is_ok());
    }
}
