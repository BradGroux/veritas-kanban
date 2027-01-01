use crate::task::stopped;
use std::sync::{Arc, Mutex};

use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode, header},
};
use serde_json::{Value, json};
use uuid::Uuid;
use veritas_storage::{
    Store,
    task::feed::{ChangePage, FeedError, ReaderAuthority},
};

use super::super::{
    ApiError, INVALID, Input, Preview, Reply, UNAVAILABLE, auth, authorize, input, now, remote,
    validate_request,
};
use super::VERSION;

const RECONNECT: ApiError = ApiError(StatusCode::UNAUTHORIZED, "Reconnect the reader.");
const LOCAL_OWNER: ApiError = ApiError(StatusCode::FORBIDDEN, "Local owner required.");
const ORIGINAL_WORKSPACE: ApiError =
    ApiError(StatusCode::FORBIDDEN, "Choose the original workspace.");
const MAX_GRANTS: usize = 32;
const GRANT_LIFETIME_MS: i64 = 15 * 60_000;
const GRANT_REQUESTS: usize = 1000;
const FEED_SCOPE: &str = "changes.read";

#[derive(Clone, Default)]
pub(in crate::task) struct Readers(Arc<Mutex<Grants>>);

#[derive(Default)]
struct Grants {
    current: Vec<Grant>,
    paused: bool,
}

struct Grant {
    digest: String,
    id: Uuid,
    session: String,
    authority: ReaderAuthority,
    paused: bool,
    expires: i64,
    remaining: usize,
}

impl Grant {
    fn status(&self) -> Value {
        json!({
            "id": self.id, "actor": self.authority.actor, "paused": self.paused,
            "expires": self.expires, "remaining": self.remaining, "scope": FEED_SCOPE,
            "projects": "all", "fields": ["seq","revision","task","actor","at","kind","fields"], "spend": 0
        })
    }

    fn issued(&self, code: String, workspace: Uuid) -> Value {
        let mut result = self.status();
        result["code"] = code.into();
        result["workspace"] = workspace.to_string().into();
        result
    }
}

enum Manage {
    List,
    PauseAll,
    ResumeAll,
    Pause(String),
    Resume(String),
    Rotate(String),
    Disconnect(String),
    Issue,
}

impl Manage {
    fn parse(body: &Value) -> Result<Self, ApiError> {
        let len = body.as_object().ok_or(INVALID)?.len();
        if let Some(action) = body.get("manage") {
            return match (action.as_str(), len) {
                (Some("list"), 3) => Ok(Self::List),
                (Some("pauseAll"), 3) => Ok(Self::PauseAll),
                (Some("resumeAll"), 3) => Ok(Self::ResumeAll),
                (Some("pause"), 4) => Ok(Self::Pause(Self::id(body, "id")?)),
                (Some("resume"), 4) => Ok(Self::Resume(Self::id(body, "id")?)),
                (Some("rotate"), 4) => Ok(Self::Rotate(Self::id(body, "id")?)),
                _ => Err(INVALID),
            };
        }
        if body.get("disconnect").is_some() && len == 3 {
            return Ok(Self::Disconnect(Self::id(body, "disconnect")?));
        }
        if body["scope"] == FEED_SCOPE && len == 3 {
            return Ok(Self::Issue);
        }
        Err(INVALID)
    }

    fn id(body: &Value, key: &str) -> Result<String, ApiError> {
        body[key].as_str().map(str::to_owned).ok_or(INVALID)
    }
}

impl Readers {
    pub(super) fn request<T>(
        &self,
        store: &Store,
        workspace: Uuid,
        headers: &HeaderMap,
        action: impl FnOnce(&Store, &str, &ReaderAuthority, i64) -> Result<T, ApiError>,
    ) -> Result<T, ApiError> {
        // The middleware applies the same boundary to all routes. Keep this
        // check at the credential use site as well, so a cookie never opts
        // into a reader grant if the gate changes.
        if headers.contains_key(header::COOKIE) {
            return Err(ApiError(
                StatusCode::FORBIDDEN,
                "Reader grants allow local change reads only.",
            ));
        }
        let code = headers
            .get("x-veritas-reader")
            .and_then(|code| code.to_str().ok())
            .ok_or(RECONNECT)?;
        let digest = auth::digest(code);
        let mut grants = self.0.lock().map_err(|_| UNAVAILABLE)?;
        let paused = grants.paused;
        let at = now();
        let grant = grants
            .current
            .iter_mut()
            .find(|grant| grant.digest == digest && grant.expires > at)
            .ok_or(RECONNECT)?;
        let authority = store.preview_reader_authority(&grant.session, at)?;
        if authority.as_ref() != Some(&grant.authority)
            || headers
                .get("x-veritas-user")
                .is_none_or(|id| id != grant.authority.actor.to_string().as_str())
        {
            return Err(RECONNECT);
        }
        if headers
            .get("x-veritas-workspace")
            .is_none_or(|scope| scope != workspace.to_string().as_str())
        {
            return Err(ORIGINAL_WORKSPACE);
        }
        if headers
            .get("x-veritas-connection-version")
            .is_none_or(|version| version != "1")
        {
            return Err(VERSION);
        }
        if paused || grant.paused {
            return Err(ApiError(
                StatusCode::FORBIDDEN,
                "The owner paused this reader.",
            ));
        }
        if grant.remaining == 0 {
            return Err(ApiError(
                StatusCode::TOO_MANY_REQUESTS,
                "Reader request limit reached. Ask the owner to reconnect.",
            ));
        }
        grant.remaining -= 1;
        action(store, &grant.session, &grant.authority, at)
    }

    fn manage(
        &self,
        store: &Store,
        workspace: Uuid,
        owner: Uuid,
        session: String,
        command: Manage,
    ) -> Result<Value, ApiError> {
        let mut grants = self.0.lock().map_err(|_| UNAVAILABLE)?;
        let at = now();
        let authority = store
            .preview_reader_authority(&session, at)?
            .filter(|authority| authority.actor == owner)
            .ok_or(LOCAL_OWNER)?;
        grants.prune(store, &authority.epoch, at)?;
        match command {
            Manage::List | Manage::PauseAll | Manage::ResumeAll => {
                match command {
                    Manage::PauseAll => grants.paused = true,
                    Manage::ResumeAll => grants.paused = false,
                    _ => {}
                }
                Ok(
                    json!({"readersPaused": grants.paused, "readers": grants.current.iter()
                    .filter(|grant| grant.authority.actor == owner).map(Grant::status).collect::<Vec<_>>()}),
                )
            }
            Manage::Pause(ref id) | Manage::Resume(ref id) => {
                let index = grants.index(owner, id)?;
                grants.current[index].paused = matches!(command, Manage::Pause(_));
                Ok(
                    json!({"readersPaused": grants.paused, "reader": grants.current[index].status()}),
                )
            }
            Manage::Rotate(id) => {
                let index = grants.index(owner, &id)?;
                let (code, digest) = auth::new_token()?;
                let mut current = grants.current.remove(index);
                current.digest = digest;
                let result = current.issued(code, workspace);
                grants.current.push(current);
                Ok(result)
            }
            Manage::Disconnect(id) => {
                if let Ok(index) = grants.index(owner, &id) {
                    grants.current.remove(index);
                }
                Ok(json!({"disconnected": true}))
            }
            Manage::Issue => {
                if grants.paused {
                    return Err(ApiError(
                        StatusCode::FORBIDDEN,
                        "Resume readers before connecting.",
                    ));
                }
                if grants.current.len() >= MAX_GRANTS {
                    return Err(ApiError(
                        StatusCode::TOO_MANY_REQUESTS,
                        "Disconnect an unused reader.",
                    ));
                }
                let (code, digest) = auth::new_token()?;
                let grant = Grant {
                    digest,
                    id: Uuid::new_v4(),
                    session,
                    authority,
                    paused: false,
                    expires: at + GRANT_LIFETIME_MS,
                    remaining: GRANT_REQUESTS,
                };
                let result = grant.issued(code, workspace);
                grants.current.push(grant);
                Ok(result)
            }
        }
    }
}

impl Grants {
    fn prune(&mut self, store: &Store, epoch: &str, at: i64) -> Result<(), ApiError> {
        let mut index = 0;
        while let Some(grant) = self.current.get(index) {
            let valid = grant.expires > at
                && grant.authority.epoch == epoch
                && store.preview_reader_authority(&grant.session, at)?.as_ref()
                    == Some(&grant.authority);
            if valid {
                index += 1;
            } else {
                self.current.remove(index);
            }
        }
        Ok(())
    }

    fn index(&self, owner: Uuid, id: &str) -> Result<usize, ApiError> {
        self.current
            .iter()
            .position(|grant| grant.authority.actor == owner && grant.id.to_string() == id)
            .ok_or(ApiError(
                StatusCode::NOT_FOUND,
                "Check the reader and try again.",
            ))
    }
}

pub(in crate::task) async fn reader(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let workspace = validate_request(&preview, &headers).await?;
    let body = input(body, workspace, preview.save_limit)?;
    let (owner, session) = authorize(&preview, &headers, workspace).await?;
    if remote(&preview, &headers)
        || owner.role != "owner"
        || body["workspace"] != workspace.to_string()
    {
        return Err(LOCAL_OWNER);
    }
    if body["version"].as_f64() != Some(1.0) {
        return Err(VERSION);
    }
    let command = Manage::parse(&body)?;
    let result = tokio::task::spawn_blocking(move || {
        preview
            .readers
            .manage(&preview.store, workspace, owner.id, session, command)
    })
    .await
    .map_err(stopped)??;
    Ok(Json(result))
}

pub(super) fn granted_page(
    store: &Store,
    session: &str,
    authority: &ReaderAuthority,
    at: i64,
    query: Vec<(String, String)>,
) -> Result<ChangePage, ApiError> {
    store
        .preview_reader_feed(session, at, authority, query)
        .map_err(|error| match error {
            FeedError::Unauthenticated => RECONNECT,
            other => other.into(),
        })
}

#[cfg(test)]
mod tests;
