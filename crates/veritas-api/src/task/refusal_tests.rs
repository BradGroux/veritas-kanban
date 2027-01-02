use super::{tests::*, *};
use crate::refusal::finish;
use axum::{middleware::from_fn, routing::get};
use rusqlite::{Connection, OpenFlags};
use tokio::net::TcpListener;

async fn listen(app: Router) -> std::net::SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    address
}

#[tokio::test]
async fn a_locked_workspace_is_busy_and_the_same_request_succeeds_later() {
    let directory = tempfile::tempdir().unwrap();
    let store = Store::open(directory.path()).unwrap();
    let path = store.data_directory().join("veritas-rust.sqlite");
    store.preview_workspace().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let origin = format!("http://{address}");
    tokio::spawn(crate::serve(
        listener,
        store,
        veritas_core::SaveLimit::DEFAULT,
        None,
        None,
        std::future::pending(),
    ));
    let setup = json!({"username":"fixture","name":"Fixture","password":"Fictional locked phrase"})
        .to_string();
    let headers = [("origin", origin.as_str())];

    let lock = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE).unwrap();
    lock.execute_batch("BEGIN IMMEDIATE").unwrap();
    let busy = send(address, "POST", "/api/setup", &headers, &setup).await;
    assert_eq!(busy.0, 503);
    assert_eq!(busy.2["code"], "busy");
    assert_eq!(busy.2["retryable"], true);
    assert_eq!(busy.2["error"], BUSY.message);
    assert!(busy.1.to_lowercase().contains("\r\nretry-after: 1"));
    let request = busy.2["request"].as_str().unwrap();
    assert!(busy.1.contains(&format!("x-request-id: {request}")));

    lock.execute_batch("ROLLBACK").unwrap();
    assert_eq!(
        send(address, "POST", "/api/setup", &headers, &setup)
            .await
            .0,
        200
    );
    let again = send(address, "POST", "/api/setup", &headers, &setup).await;
    assert_eq!((again.0, &again.2["code"]), (409, &json!("already_set_up")));
    assert!(again.2.get("request").is_none());
    let unknown = send(address, "GET", "/none", &[], "").await;
    assert_eq!((unknown.0, &unknown.2["code"]), (404, &json!("not_found")));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_flood_during_a_lock_is_refused_quickly_and_service_recovers() {
    let directory = tempfile::tempdir().unwrap();
    let store = veritas_storage::Store::open(directory.path()).unwrap();
    store.preview_workspace().unwrap();
    let path = store.data_directory().join("veritas-rust.sqlite");
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(crate::serve(
        listener,
        store,
        veritas_core::SaveLimit::DEFAULT,
        None,
        None,
        std::future::pending(),
    ));
    assert_eq!(send(address, "GET", "/api/state", &[], "").await.0, 200);

    let lock = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE).unwrap();
    lock.execute_batch("BEGIN EXCLUSIVE").unwrap();
    let began = std::time::Instant::now();
    let mut flood = Vec::new();
    for _ in 0..8 {
        flood.extend((0..50).map(|_| tokio::spawn(send(address, "GET", "/api/state", &[], ""))));
        // Stay under the system's queue of unopened connections.
        tokio::time::sleep(std::time::Duration::from_millis(15)).await;
    }
    for request in flood {
        let (status, headers, body) = request.await.unwrap();
        assert_eq!((status, &body["code"]), (503, &json!("busy")));
        assert_eq!(body["retryable"], true);
        assert!(headers.to_lowercase().contains("\r\nretry-after: 1"));
    }
    // Waiting in turn for 250 ms each would take far longer than this.
    assert!(began.elapsed() < std::time::Duration::from_secs(5));
    lock.execute_batch("ROLLBACK").unwrap();
    assert_eq!(send(address, "GET", "/api/state", &[], "").await.0, 200);
}

#[tokio::test]
async fn a_full_disk_and_a_crash_are_distinct_and_keep_content_private() {
    async fn full() -> Result<Json<Value>, ApiError> {
        database(|| Err(TaskError::Storage(veritas_storage::Error::Full))).await
    }
    async fn broken() -> Result<Json<Value>, ApiError> {
        database(|| Err(TaskError::Storage(veritas_storage::Error::Sqlite(1290)))).await
    }
    async fn crash() -> Result<Json<Value>, ApiError> {
        database(|| panic!("Private task title")).await
    }
    let address = listen(
        Router::new()
            .route("/api/full", get(full))
            .route("/api/broken", get(broken))
            .route("/api/crash", get(crash))
            .layer(from_fn(finish)),
    )
    .await;
    for (path, status, code) in [
        ("/api/full", 503, "storage_full"),
        ("/api/broken", 503, "storage_failed"),
        ("/api/crash", 500, "internal"),
    ] {
        let reply = send(address, "GET", path, &[], "").await;
        assert_eq!((reply.0, reply.2["code"].as_str()), (status, Some(code)));
        assert_eq!(reply.2["retryable"], false);
        assert!(reply.2["request"].is_string());
        assert!(!reply.1.to_lowercase().contains("retry-after"));
        assert!(!reply.2.to_string().contains("Private"));
    }
}

#[test]
fn rate_limits_state_a_delay_and_quotas_do_not() {
    let wait = ApiError(StatusCode::TOO_MANY_REQUESTS, "Wait.").rate_limited(60);
    assert_eq!(
        (wait.detail.code, wait.detail.retry_after),
        (Code::RateLimited, 60)
    );
    let quota = ApiError(StatusCode::TOO_MANY_REQUESTS, "Used up.");
    assert_eq!(quota.detail.code, Code::LimitReached);
}
