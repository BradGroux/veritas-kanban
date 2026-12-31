use axum::{
    Json,
    extract::Request,
    http::{Method, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use serde_json::json;

fn lookup(path: &str) -> Option<(&'static str, &'static [u8])> {
    let path = if path == "/" { "/index.html" } else { path };
    if path == "/personal-worker.js" {
        return Some((
            "text/javascript",
            include_bytes!(concat!(env!("OUT_DIR"), "/worker.js")),
        ));
    }
    include!(concat!(env!("OUT_DIR"), "/public.rs"))
}

/// Only the embedded client can be served inside the isolated demo browser.
pub fn demo_asset(path: &str) -> Option<(&'static str, &'static [u8])> {
    if path == "/personal-worker.js"
        || !(path == "/"
            || [".js", ".css", ".html", ".png", ".svg", ".woff2"]
                .iter()
                .any(|suffix| path.ends_with(suffix)))
    {
        return None;
    }
    lookup(path)
}

pub async fn serve(request: Request) -> Response {
    if request.method() == Method::GET
        && let Some(response) = super::legacy::redirect(request.uri())
    {
        return response;
    }
    if request.method() == Method::GET
        && (request.uri().path() != "/personal-worker.js" || request.uri().query().is_none())
        && let Some((mime, bytes)) = lookup(request.uri().path())
    {
        return ([(header::CONTENT_TYPE, mime)], bytes).into_response();
    }
    (
        StatusCode::NOT_FOUND,
        Json(json!({"error":"Page not found."})),
    )
        .into_response()
}

pub async fn headers(request: Request, next: Next) -> Response {
    let path = request.uri().path();
    let personal_wasm = personal_core_enabled()
        && request.method() == Method::GET
        && path == "/"
        && super::legacy::personal(request.uri());
    let reference_route = (path.starts_with("/api/") && !path.starts_with("/api/native/"))
        || path.starts_with("/live/");
    let mut response = next.run(request).await;
    if reference_route {
        response.headers_mut().remove(header::ALLOW);
    }
    for (name, value) in [
        (
            header::CONTENT_SECURITY_POLICY,
            if personal_wasm {
                "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'"
            } else {
                "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'"
            },
        ),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::REFERRER_POLICY, "no-referrer"),
        (header::CACHE_CONTROL, "no-store"),
    ] {
        response
            .headers_mut()
            .insert(name, axum::http::HeaderValue::from_static(value));
    }
    response
}

fn personal_core_enabled() -> bool {
    include_str!(concat!(env!("OUT_DIR"), "/personal-enabled")) == "1"
}

pub(crate) fn personal_core_path(path: &str) -> bool {
    personal_core_enabled() && matches!(path, "/personal-core.js" | "/personal-core.wasm")
}
