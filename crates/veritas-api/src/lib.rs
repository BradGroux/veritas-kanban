//! HTTP transport for the native VERITAS service.

#![forbid(unsafe_code)]

mod assets;
pub use assets::demo_asset;

/// Bind rehearsals to this exact edition of the embedded Personal shell.
pub fn demo_asset_revision() -> &'static str {
    env!("VK_DEMO_REVISION")
}
mod legacy;
mod refusal;
mod task;
pub use task::run_rex_viewer;
pub use task::supervise_pi_peer;

/// Read the host configuration. The command never changes network settings.
pub async fn tailnet_status(port: u16) -> &'static str {
    task::host::status(&format!("http://127.0.0.1:{port}")).await
}

use std::{
    future::{Future, IntoFuture},
    io,
    net::Ipv4Addr,
    time::Duration,
};

use axum::{
    Json, Router,
    extract::{Request, State},
    http::{StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
    routing::get,
};
use serde_json::json;
use tokio::{net::TcpListener, sync::oneshot, time};
use veritas_core::SaveLimit;
use veritas_storage::Store;

const GRACEFUL_SHUTDOWN: Duration = Duration::from_secs(3);

fn router(store: Store, save_limit: SaveLimit) -> Router {
    Router::new()
        .route("/health", get(health))
        .layer(axum::extract::DefaultBodyLimit::max(save_limit.bytes()))
        .with_state(store)
}

async fn health(State(store): State<Store>) -> Response {
    match tokio::task::spawn_blocking(move || store.health()).await {
        Ok(Ok(())) => {
            Json(json!({ "status": "ok", "version": env!("CARGO_PKG_VERSION") })).into_response()
        }
        failed => {
            let cause = match failed {
                Ok(Err(error)) => refusal::Cause::Storage(error),
                _ => refusal::Cause::Panic,
            };
            let mut response = (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({ "status": "unavailable" })),
            )
                .into_response();
            response.extensions_mut().insert(refusal::Detail {
                code: veritas_core::refusal::Code::StorageFailed,
                cause: Some(cause),
                retry_after: 0,
            });
            response
        }
    }
}

/// Serve the application and its API on a loopback listener.
///
/// When shutdown resolves, the listener stops accepting and gives active
/// connections up to three seconds to drain. Expiry returns `TimedOut`.
pub async fn serve(
    listener: TcpListener,
    store: Store,
    save_limit: SaveLimit,
    team_origin: Option<String>,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> io::Result<()> {
    if !listener.local_addr()?.ip().is_loopback() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "The service listener must use a loopback address.",
        ));
    }

    let origin = format!("http://{}", listener.local_addr()?);
    let app = product_router(store, save_limit, origin, team_origin)
        .layer(axum::middleware::from_fn(assets::headers))
        .layer(axum::middleware::from_fn(refusal::finish));
    serve_router(listener, app, shutdown, GRACEFUL_SHUTDOWN).await
}

/// Serve inside a Linux container. Publish the container port only on host loopback.
pub async fn serve_container(
    listener: TcpListener,
    store: Store,
    save_limit: SaveLimit,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> io::Result<()> {
    let address = listener.local_addr()?;
    if !cfg!(target_os = "linux") || address.ip() != Ipv4Addr::UNSPECIFIED {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Container mode requires a Linux IPv4 container listener.",
        ));
    }
    let port = address.port();
    let origin = format!("http://127.0.0.1:{port}");
    let app = product_router(store, save_limit, origin, None)
        .layer(axum::middleware::from_fn_with_state(
            [format!("127.0.0.1:{port}"), format!("localhost:{port}")],
            container_authority,
        ))
        .layer(axum::middleware::from_fn(assets::headers))
        .layer(axum::middleware::from_fn(refusal::finish));
    serve_router(listener, app, shutdown, GRACEFUL_SHUTDOWN).await
}

async fn container_authority(
    State(authorities): State<[String; 2]>,
    request: Request,
    next: Next,
) -> Response {
    let headers = request.headers();
    let host = headers
        .get(header::HOST)
        .and_then(|host| host.to_str().ok());
    let allowed = host.is_some_and(|host| {
        authorities.iter().any(|authority| authority == host)
            && request
                .uri()
                .authority()
                .is_none_or(|value| value.as_str() == host)
    });
    let forwarded = headers.keys().any(|name| {
        let key = name.as_str();
        key == "forwarded" || key.starts_with("x-forwarded-") || key.starts_with("tailscale-")
    });
    let origin_matches = headers.get(header::ORIGIN).is_none_or(|origin| {
        origin
            .to_str()
            .ok()
            .and_then(|value| value.strip_prefix("http://"))
            == host
    });
    if !allowed
        || !origin_matches
        || forwarded
        || headers.get_all(header::HOST).iter().count() != 1
        || headers.get_all(header::ORIGIN).iter().count() > 1
    {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "Unrecognized origin." })),
        )
            .into_response();
    }
    next.run(request).await
}

fn product_router(
    store: Store,
    save_limit: SaveLimit,
    origin: String,
    team_origin: Option<String>,
) -> Router {
    let product = router(store.clone(), save_limit).merge(task::router(
        store,
        origin,
        save_limit.bytes(),
        team_origin,
    ));
    // Run the layer after the inner router sets method-specific headers.
    Router::new().fallback_service(product)
}

async fn serve_router(
    listener: TcpListener,
    app: Router,
    shutdown: impl Future<Output = ()> + Send + 'static,
    grace: Duration,
) -> io::Result<()> {
    let (begin_drain, drain_requested) = oneshot::channel();
    let service = axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            let _ = drain_requested.await;
        })
        .into_future();
    tokio::pin!(service, shutdown);

    tokio::select! {
        result = &mut service => result,
        () = &mut shutdown => {
            let _ = begin_drain.send(());
            time::timeout(grace, &mut service)
                .await
                .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "Service shutdown timed out."))?
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use tokio::{io::AsyncWriteExt, net::TcpStream, sync::Notify};

    use super::*;

    #[tokio::test]
    async fn graceful_shutdown_does_not_wait_indefinitely_for_a_request() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let request_started = Arc::new(Notify::new());
        let app = Router::new().route(
            "/held",
            get({
                let request_started = request_started.clone();
                move || async move {
                    request_started.notify_one();
                    std::future::pending::<StatusCode>().await
                }
            }),
        );
        let (shutdown, signal) = oneshot::channel();
        let service = tokio::spawn(serve_router(
            listener,
            app,
            async move { signal.await.unwrap() },
            Duration::from_millis(25),
        ));
        let mut client = TcpStream::connect(address).await.unwrap();
        client
            .write_all(b"GET /held HTTP/1.1\r\nHost: localhost\r\n\r\n")
            .await
            .unwrap();
        time::timeout(Duration::from_secs(2), request_started.notified())
            .await
            .expect("the server should start handling the request");

        shutdown.send(()).unwrap();
        let result = time::timeout(Duration::from_secs(2), service)
            .await
            .expect("the drain must finish despite the held request")
            .unwrap();
        assert_eq!(result.unwrap_err().kind(), io::ErrorKind::TimedOut);
        assert!(TcpStream::connect(address).await.is_err());
    }
}
