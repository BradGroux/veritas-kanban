//! HTTP transport for the native VERITAS service.

#![forbid(unsafe_code)]

mod assets;
mod legacy;
mod task;

/// Read the host configuration. The command never changes network settings.
pub async fn tailnet_status(port: u16) -> &'static str {
    task::host::status(&format!("http://127.0.0.1:{port}")).await
}

use std::{
    future::{Future, IntoFuture},
    io,
    time::Duration,
};

use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
use serde_json::{Value, json};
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

async fn health(State(store): State<Store>) -> (StatusCode, Json<Value>) {
    match tokio::task::spawn_blocking(move || store.health()).await {
        Ok(Ok(())) => (
            StatusCode::OK,
            Json(json!({ "status": "ok", "version": env!("CARGO_PKG_VERSION") })),
        ),
        _ => (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({ "status": "unavailable" })),
        ),
    }
}

/// Serve the native HTTP router on a loopback listener.
///
/// When shutdown resolves, the listener stops accepting and gives active
/// connections up to three seconds to drain. Expiry returns `TimedOut`.
pub async fn serve(
    listener: TcpListener,
    store: Store,
    save_limit: SaveLimit,
    task_preview: bool,
    team_origin: Option<String>,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> io::Result<()> {
    if !listener.local_addr()?.ip().is_loopback() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "The service listener must use a loopback address.",
        ));
    }

    let mut app = router(store.clone(), save_limit);
    if task_preview {
        let origin = format!("http://{}", listener.local_addr()?);
        let preview = app.merge(task::router(store, origin, save_limit.bytes(), team_origin));
        // This layer runs after the inner router has finished setting
        // method-specific headers, including its generated Allow value.
        app = Router::new()
            .fallback_service(preview)
            .layer(axum::middleware::from_fn(assets::headers));
    }
    serve_router(listener, app, shutdown, GRACEFUL_SHUTDOWN).await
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
