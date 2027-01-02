//! The separate address for apps that run on another computer.
//!
//! It answers saved request paths for a lasting key and nothing else. The app
//! itself, sign-in and local connection codes never work here.

use std::time::Duration;

use veritas_storage::task::connections::{AppKey, HostedCaller};

use super::*;

const SLOTS: usize = 8;
const BODY_TIME: Duration = Duration::from_secs(10);
const ABSENT: ApiError = ApiError(StatusCode::NOT_FOUND, "Not found.");

/// The public name of the address, when an owner has turned it on.
#[derive(Clone, Default)]
pub(in crate::task) struct Apps {
    pub host: Option<Arc<str>>,
    slots: Option<Arc<Semaphore>>,
}

impl Apps {
    pub(in crate::task) fn new(host: Option<String>) -> Self {
        Self {
            slots: host.is_some().then(|| Arc::new(Semaphore::new(SLOTS))),
            host: host.map(Into::into),
        }
    }
}

pub(in crate::task) fn router(preview: Preview) -> Router {
    Router::new().fallback(answer).with_state(preview)
}

/// Only the owner's own HTTPS proxy, using the exact name they chose.
fn proxied(host: &str, request: &Request) -> bool {
    let headers = request.headers();
    let only = |name: &str, expected: &str| {
        let mut values = headers.get_all(name).iter();
        values.next().is_some_and(|value| value == expected) && values.next().is_none()
    };
    only("host", host)
        && request
            .uri()
            .authority()
            .is_none_or(|value| value.as_str() == host)
        && only("x-forwarded-proto", "https")
        && !headers.contains_key("forwarded")
}

async fn answer(State(preview): State<Preview>, request: Request) -> Result<Response, ApiError> {
    let host = preview.connections.apps.host.clone().ok_or(ABSENT)?;
    if !proxied(&host, &request) {
        return Err(ApiError(StatusCode::FORBIDDEN, "Unrecognized origin."));
    }
    let uri = request.uri();
    if request.method() != Method::POST
        || uri.query().is_some()
        || uri.path() == wire::BASE
        || !caller_path(uri.path())
    {
        return Err(ABSENT);
    }
    let headers = request.headers();
    // A browser page has no business here, even one from this address.
    if [header::COOKIE, header::ORIGIN, header::AUTHORIZATION]
        .iter()
        .any(|name| headers.contains_key(name))
    {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Send only the connection key.",
        ));
    }
    let slots = preview.connections.apps.slots.clone().ok_or(ABSENT)?;
    let _slot = slots.try_acquire_owned().map_err(|_| BUSY)?;
    let key = credential(headers, CALLER_CODE)
        .ok_or(RECONNECT)?
        .to_owned();
    // Check the key before reading anything the sender wrote.
    let store = preview.store.clone();
    let digest = auth::digest(&key);
    let found = database(move || store.app_key(AppKey::Digest(&digest), now()))
        .await?
        .ok_or(RECONNECT)?;
    let workspace = validate_request(&preview, headers).await?;
    let (parts, body) = request.into_parts();
    let doc = tokio::time::timeout(BODY_TIME, read(parts.uri.path(), body, workspace))
        .await
        .map_err(|_| {
            ApiError(
                StatusCode::REQUEST_TIMEOUT,
                "Send the whole request within ten seconds.",
            )
        })??;
    respond(preview, Some(found), doc, key).await
}

/// Files an owner shares stay in memory, as they do for a local code. Keep them
/// while the same key is in use.
pub(super) fn code(
    hosted: &mut HashMap<Uuid, Code>,
    HostedCaller { identity, expires }: HostedCaller,
) -> &mut Code {
    let entry = hosted.entry(identity.grant).or_insert_with(|| Code {
        identity: identity.clone(),
        expires,
        shares: HashMap::new(),
    });
    if entry.identity.key != identity.key {
        entry.shares.clear();
    }
    entry.identity = identity;
    entry.expires = expires;
    entry
}

#[cfg(test)]
#[path = "hosted_test.rs"]
mod tests;
