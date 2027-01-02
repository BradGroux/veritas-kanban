//! Finish every refused reply in one place.
//!
//! Handlers return a status and a sentence. This layer adds the stable code,
//! a retry delay and, for server failures, a request ID with one log line. The
//! log holds no message, body, query, header or workspace name.
use axum::{
    body::{Body, to_bytes},
    extract::Request,
    http::{HeaderValue, header},
    middleware::Next,
    response::Response,
};
use serde_json::{Value, json};
use uuid::Uuid;
use veritas_core::refusal::Code;

/// What a handler knows beyond the status and sentence.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Detail {
    pub code: Code,
    pub cause: Option<Cause>,
    pub retry_after: u16,
}

#[derive(Clone, Copy, Debug)]
pub(crate) enum Cause {
    Storage(veritas_storage::Error),
    Panic,
}

impl std::fmt::Display for Cause {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Storage(error) => write!(out, "storage {error:?}"),
            Self::Panic => out.write_str("panic"),
        }
    }
}

const LIMIT: usize = 1024 * 1024;

fn route(path: &str) -> String {
    // A live address ends with the workspace ID. API paths are fixed names.
    let known = path.strip_prefix("/api/").is_some_and(|rest| {
        rest.len() <= 64
            && rest
                .bytes()
                .all(|b| b.is_ascii_alphabetic() || b == b'/' || b == b'-')
    });
    if known {
        path.to_owned()
    } else {
        let first = path.split('/').nth(1).unwrap_or_default();
        match first {
            "live" | "personal" | "health" => format!("/{first}"),
            _ => "other".into(),
        }
    }
}

pub(crate) async fn finish(request: Request, next: Next) -> Response {
    let method = request.method().clone();
    let path = route(request.uri().path());
    let response = next.run(request).await;
    let status = response.status().as_u16();
    if status < 400 {
        return response;
    }
    let (mut parts, body) = response.into_parts();
    let detail = parts.extensions.get::<Detail>().copied();
    let code = detail.map_or_else(|| Code::for_status(status), |detail| detail.code);
    let id = (status >= 500).then(Uuid::new_v4);
    if let Some(id) = id {
        let cause = detail
            .and_then(|detail| detail.cause)
            .map_or_else(|| "none recorded".to_owned(), |cause| cause.to_string());
        eprintln!(
            "vk: request={id} {method} {path} status={status} code={} cause=\"{cause}\"",
            code.as_str()
        );
        if let Ok(value) = HeaderValue::from_str(&id.to_string()) {
            parts.headers.insert("x-request-id", value);
        }
    }
    if code.retryable() && !parts.headers.contains_key(header::RETRY_AFTER) {
        let delay = detail.map_or(1, |detail| detail.retry_after.max(1));
        parts.headers.insert(header::RETRY_AFTER, delay.into());
    }
    let json = parts
        .headers
        .get(header::CONTENT_TYPE)
        .and_then(|kind| kind.to_str().ok())
        .is_some_and(|kind| kind.starts_with("application/json"));
    if !json {
        return Response::from_parts(parts, body);
    }
    let Ok(bytes) = to_bytes(body, LIMIT).await else {
        parts.headers.remove(header::CONTENT_LENGTH);
        return Response::from_parts(parts, Body::empty());
    };
    let Some(mut reply) = serde_json::from_slice::<Value>(&bytes)
        .ok()
        .filter(|reply| reply["error"].is_string())
    else {
        return Response::from_parts(parts, Body::from(bytes));
    };
    reply["code"] = json!(code.as_str());
    reply["retryable"] = json!(code.retryable());
    if let Some(id) = id {
        reply["request"] = json!(id);
    }
    parts.headers.remove(header::CONTENT_LENGTH);
    Response::from_parts(parts, Body::from(reply.to_string()))
}

#[cfg(test)]
mod tests {
    use super::route;

    #[test]
    fn logged_routes_hold_only_fixed_names() {
        assert_eq!(route("/api/save"), "/api/save");
        assert_eq!(route("/api/connections/reader"), "/api/connections/reader");
        assert_eq!(route("/live/6f9619ff-8b86-4011-b42d-00cf4fc964ff"), "/live");
        assert_eq!(route("/api/automation/42/complete"), "other");
        assert_eq!(route("/Private plan"), "other");
    }
}
