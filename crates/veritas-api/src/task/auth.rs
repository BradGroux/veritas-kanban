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
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::sync::Semaphore;
use uuid::Uuid;

use super::{
    ApiError, INVALID, Input, Preview, UNAVAILABLE, authorize, database, input, now,
    validate_request,
};

const SESSION_SECONDS: i64 = 14 * 24 * 60 * 60;
const AUTH_WINDOW: Duration = Duration::from_secs(60);
const THROTTLED: ApiError = ApiError(
    StatusCode::TOO_MANY_REQUESTS,
    "Too many attempts. Try again in a minute.",
);
const WRONG_CREDENTIALS: ApiError =
    ApiError(StatusCode::FORBIDDEN, "Incorrect username or password.");

#[derive(Clone)]
pub(super) struct Security {
    window: Arc<Mutex<Attempts>>,
    password_slots: Arc<Semaphore>,
}

impl Default for Security {
    fn default() -> Self {
        Self {
            window: Arc::new(Mutex::new(Attempts::new())),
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

impl Security {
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
        .map_err(|_| UNAVAILABLE)?
    }
}

fn credential_fields(body: &Value) -> Result<(String, String), ApiError> {
    let username = body["username"]
        .as_str()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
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
    let password = body["password"].as_str().unwrap_or_default();
    if !(12..=256).contains(&password.encode_utf16().count()) {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "Use 12–256 characters for your password.",
        ));
    }
    Ok((username, password.to_owned()))
}

fn hash_password(password: &str) -> Result<String, ApiError> {
    let salt_id = Uuid::new_v4();
    let salt = SaltString::encode_b64(salt_id.as_bytes()).map_err(|_| UNAVAILABLE)?;
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|hash| hash.to_string())
        .map_err(|_| UNAVAILABLE)
}

fn digest(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}

fn cookie_name(workspace: Uuid) -> String {
    format!("vk7_preview_{}", workspace.simple())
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
    if token.len() == 64 && token.bytes().all(|c| c.is_ascii_hexdigit()) {
        Some(digest(token))
    } else {
        None
    }
}

fn new_session() -> (String, String, i64) {
    let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let hash = digest(&token);
    (token, hash, now().saturating_add(SESSION_SECONDS * 1000))
}

fn session_response(
    workspace: Uuid,
    body: Value,
    token: &str,
    max_age: i64,
) -> Result<Response, ApiError> {
    let cookie = format!(
        "{}={token}; HttpOnly; Path=/; SameSite=Lax; Max-Age={max_age}",
        cookie_name(workspace)
    );
    let mut response = axum::Json(body).into_response();
    response.headers_mut().insert(
        header::SET_COOKIE,
        HeaderValue::from_str(&cookie).map_err(|_| UNAVAILABLE)?,
    );
    Ok(response)
}

pub(super) async fn setup(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Result<Response, ApiError> {
    let workspace = validate_request(&preview, &headers, true).await?;
    let body = input(body, workspace, preview.save_limit)?;
    let (username, password) = credential_fields(&body)?;
    let name = body["name"].as_str().unwrap_or_default().trim();
    if name.is_empty() || name.encode_utf16().count() > 100 {
        return Err(ApiError(StatusCode::BAD_REQUEST, "Enter a display name."));
    }
    if body
        .get("confirm")
        .is_some_and(|value| value.as_str() != Some(password.as_str()))
    {
        return Err(INVALID);
    }
    preview.auth.allow(&username)?;
    let name = name.to_owned();
    let password_hash = preview
        .auth
        .password(move || hash_password(&password))
        .await?;
    let (token, hash, expiry) = new_session();
    let actor = database(move || {
        preview
            .store
            .preview_setup(&username, &name, &password_hash, &hash, expiry)
    })
    .await?;
    session_response(
        workspace,
        json!({"actor":actor.id.to_string()}),
        &token,
        SESSION_SECONDS,
    )
}

pub(super) async fn login(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Result<Response, ApiError> {
    let workspace = validate_request(&preview, &headers, true).await?;
    let body = input(body, workspace, preview.save_limit)?;
    let (username, password) = credential_fields(&body)?;
    preview.auth.allow(&username)?;
    let store = preview.store.clone();
    let credential = database(move || store.preview_login(&username)).await?;
    let actor = preview
        .auth
        .password(move || {
            let Some(credential) = credential else {
                // Keep the amount of password work consistent for an unknown username.
                hash_password(&password)?;
                return Err(WRONG_CREDENTIALS);
            };
            let hash = PasswordHash::new(&credential.password_hash).map_err(|_| UNAVAILABLE)?;
            Argon2::default()
                .verify_password(password.as_bytes(), &hash)
                .map_err(|_| WRONG_CREDENTIALS)?;
            Ok(credential.actor.id)
        })
        .await?;
    let (token, hash, expiry) = new_session();
    let prior = cookie_hash(&headers, workspace);
    database(move || {
        preview.store.preview_sign_in(actor, &hash, expiry)?;
        if let Some(prior) = prior {
            preview.store.preview_logout(&prior)?;
        }
        Ok(())
    })
    .await?;
    session_response(
        workspace,
        json!({"actor":actor.to_string()}),
        &token,
        SESSION_SECONDS,
    )
}

pub(super) async fn logout(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Result<Response, ApiError> {
    let workspace = validate_request(&preview, &headers, true).await?;
    input(body, workspace, preview.save_limit)?;
    let (_, hash) = authorize(&preview, &headers, workspace).await?;
    let store = preview.store.clone();
    database(move || store.preview_logout(&hash)).await?;
    preview.commits.send_replace(());
    session_response(workspace, json!({}), "", 0)
}
