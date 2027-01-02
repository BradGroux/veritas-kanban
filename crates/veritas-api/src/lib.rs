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

/// The separate address for hosted apps. An owner's HTTPS proxy connects to
/// the listener and passes on `host`, the name those apps use.
pub struct Apps {
    pub listener: TcpListener,
    pub host: String,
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
    apps: Option<Apps>,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> io::Result<()> {
    let listeners = [Some(&listener), apps.as_ref().map(|apps| &apps.listener)];
    let mut private = true;
    for listener in listeners.into_iter().flatten() {
        private &= listener.local_addr()?.ip().is_loopback();
    }
    if !private {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "The service listener must use a loopback address.",
        ));
    }

    let origin = format!("http://{}", listener.local_addr()?);
    let host = apps.as_ref().map(|apps| apps.host.clone());
    let (app, hosted) = product_router(store, save_limit, origin, team_origin, host);
    serve_both(listener, finish(app), apps.zip(hosted), shutdown).await
}

fn finish(app: Router) -> Router {
    app.layer(axum::middleware::from_fn(assets::headers))
        .layer(axum::middleware::from_fn(refusal::finish))
}

/// One shutdown drains both addresses. If either stops, the service stops.
async fn serve_both(
    listener: TcpListener,
    app: Router,
    hosted: Option<(Apps, Router)>,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> io::Result<()> {
    let Some((apps, router)) = hosted else {
        return serve_router(listener, app, shutdown, GRACEFUL_SHUTDOWN).await;
    };
    let (stop, mut stopping) = tokio::sync::watch::channel(false);
    let main = serve_router(
        listener,
        app,
        async move {
            shutdown.await;
            stop.send_replace(true);
        },
        GRACEFUL_SHUTDOWN,
    );
    let hosted = serve_router(
        apps.listener,
        finish(router),
        async move {
            let _ = stopping.wait_for(|stop| *stop).await;
        },
        GRACEFUL_SHUTDOWN,
    );
    tokio::try_join!(main, hosted).map(|_| ())
}

/// Serve inside a Linux container. Publish the container port only on host
/// loopback. Team members connect through a private HTTPS proxy on that host.
pub async fn serve_container(
    listener: TcpListener,
    store: Store,
    save_limit: SaveLimit,
    team_origin: Option<String>,
    apps: Option<Apps>,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> io::Result<()> {
    let address = listener.local_addr()?;
    if !cfg!(target_os = "linux") || address.ip() != Ipv4Addr::UNSPECIFIED {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Container mode requires a Linux IPv4 container listener.",
        ));
    }
    let host = apps.as_ref().map(|apps| apps.host.clone());
    let (app, hosted) = container_router(store, save_limit, address.port(), team_origin, host);
    serve_both(listener, app, apps.zip(hosted), shutdown).await
}

fn container_router(
    store: Store,
    save_limit: SaveLimit,
    port: u16,
    team_origin: Option<String>,
    apps_host: Option<String>,
) -> (Router, Option<Router>) {
    let origin = format!("http://127.0.0.1:{port}");
    let authorities = Authorities {
        local: [format!("127.0.0.1:{port}"), format!("localhost:{port}")],
        team: team_origin.clone(),
    };
    let (app, hosted) = product_router(store, save_limit, origin, team_origin, apps_host);
    let app = app.layer(axum::middleware::from_fn_with_state(
        authorities,
        container_authority,
    ));
    (finish(app), hosted)
}

#[derive(Clone)]
struct Authorities {
    local: [String; 2],
    /// The one HTTPS origin that the private proxy serves.
    team: Option<String>,
}

/// Check every path here, including `/health` and the app's own files. The
/// listener can be reached by more than the host's loopback interface.
async fn container_authority(
    State(authorities): State<Authorities>,
    request: Request,
    next: Next,
) -> Response {
    let headers = request.headers();
    let host = headers
        .get(header::HOST)
        .and_then(|host| host.to_str().ok())
        .filter(|host| {
            headers.get_all(header::HOST).iter().count() == 1
                && request
                    .uri()
                    .authority()
                    .is_none_or(|value| value.as_str() == *host)
        });
    let team = authorities
        .team
        .as_deref()
        .filter(|origin| host.is_some() && origin.strip_prefix("https://") == host);
    let origin = if let Some(team) = team {
        // Only the proxy's own HTTPS marker proves the connection was private.
        let mut schemes = headers.get_all("x-forwarded-proto").iter();
        let secure = schemes.next().is_some_and(|scheme| scheme == "https")
            && schemes.next().is_none()
            && !headers.contains_key("forwarded");
        secure.then(|| team.to_owned())
    } else {
        let forwarded = headers.keys().any(|name| {
            let key = name.as_str();
            key == "forwarded" || key.starts_with("x-forwarded-") || key.starts_with("tailscale-")
        });
        host.filter(|host| !forwarded && authorities.local.iter().any(|local| local == host))
            .map(|host| format!("http://{host}"))
    };
    let mut origins = headers.get_all(header::ORIGIN).iter();
    let allowed = origin.is_some_and(|expected| {
        origins.next().is_none_or(|sent| sent == expected.as_str()) && origins.next().is_none()
    });
    if !allowed {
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
    apps_host: Option<String>,
) -> (Router, Option<Router>) {
    let (app, hosted) = task::router(
        store.clone(),
        origin,
        save_limit.bytes(),
        team_origin,
        apps_host,
    );
    let product = router(store, save_limit).merge(app);
    // Run the layer after the inner router sets method-specific headers.
    (Router::new().fallback_service(product), hosted)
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
    async fn a_container_accepts_only_its_local_address_and_team_proxy() {
        use tokio::io::AsyncReadExt;
        const TEAM: &str = "team.fixture.ts.net";
        let directory = tempfile::tempdir().unwrap();
        let store = Store::open(directory.path()).unwrap();
        store.preview_workspace().unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let app = |team: Option<&str>| {
            container_router(
                store.clone(),
                SaveLimit::DEFAULT,
                address.port(),
                team.map(|host| format!("https://{host}")),
                None,
            )
            .0
        };
        let other = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let without_team = other.local_addr().unwrap();
        let (with, without) = (app(Some(TEAM)), app(None));
        tokio::spawn(async move { axum::serve(listener, with).await });
        tokio::spawn(async move { axum::serve(other, without).await });
        let status = |to: std::net::SocketAddr, path: &'static str, headers: String| async move {
            let mut client = TcpStream::connect(to).await.unwrap();
            let request = format!("GET {path} HTTP/1.1\r\nConnection: close\r\n{headers}\r\n");
            client.write_all(request.as_bytes()).await.unwrap();
            let mut reply = Vec::new();
            client.read_to_end(&mut reply).await.unwrap();
            String::from_utf8_lossy(&reply[9..12])
                .parse::<u16>()
                .unwrap()
        };
        let local = format!("Host: {address}\r\n");
        let proxied = format!("Host: {TEAM}\r\nX-Forwarded-Proto: https\r\n");
        for path in ["/health", "/", "/api/state"] {
            assert_eq!(status(address, path, local.clone()).await, 200);
            let real = format!(
                "{proxied}X-Forwarded-For: 100.64.0.9\r\nTailscale-User-Login: a@example.org\r\nOrigin: https://{TEAM}\r\n"
            );
            assert_eq!(status(address, path, real).await, 200, "{path}");
            for refused in [
                // No HTTPS proxy, the wrong scheme, or two answers.
                format!("Host: {TEAM}\r\n"),
                format!("Host: {TEAM}\r\nX-Forwarded-Proto: http\r\n"),
                format!("{proxied}X-Forwarded-Proto: http\r\n"),
                format!("{proxied}Forwarded: proto=https\r\n"),
                // Another site, port or name.
                format!("{proxied}Origin: http://{TEAM}\r\n"),
                format!("{proxied}Origin: https://{TEAM}\r\nOrigin: https://{TEAM}\r\n"),
                format!("Host: {TEAM}:443\r\nX-Forwarded-Proto: https\r\n"),
                "Host: other.fixture.ts.net\r\nX-Forwarded-Proto: https\r\n".into(),
                // A proxied request can't claim to be local.
                format!("{local}X-Forwarded-Proto: https\r\n"),
                format!("{local}Host: {TEAM}\r\nX-Forwarded-Proto: https\r\n"),
            ] {
                assert_eq!(
                    status(address, path, refused.clone()).await,
                    403,
                    "{refused}"
                );
            }
            assert_eq!(status(without_team, path, proxied.clone()).await, 403);
        }
    }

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
