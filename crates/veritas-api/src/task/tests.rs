use std::{env, fs, net::SocketAddr, path::PathBuf, time::Duration};

use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};

use super::*;

struct FixtureDirectory(PathBuf);

impl Drop for FixtureDirectory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

async fn send(
    address: SocketAddr,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: &str,
) -> (u16, String, Value) {
    tokio::time::timeout(Duration::from_secs(5), async {
        let extra = headers.iter().map(|(key, value)| format!("{key}: {value}\r\n")).collect::<String>();
        let mut request = TcpStream::connect(address).await.unwrap();
        request.write_all(format!(
            "{method} {path} HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n{extra}\r\n{body}",
            body.len()
        ).as_bytes()).await.unwrap();
        let mut response = String::new();
        request.read_to_string(&mut response).await.unwrap();
        let (head, raw) = response.split_once("\r\n\r\n").unwrap();
        let status = head.split_whitespace().nth(1).unwrap().parse().unwrap();
        let body = serde_json::from_str(raw).unwrap();
        (status, head.to_owned(), body)
    }).await.expect("the preview should answer each request promptly")
}

#[tokio::test]
async fn preview_binds_writes_to_origin_workspace_and_signed_in_actor() {
    let fixture =
        FixtureDirectory(env::temp_dir().join(format!("vk-preview-api-{}", Uuid::new_v4())));
    let store = Store::open(&fixture.0).unwrap();
    let workspace = store.preview_workspace().unwrap().to_string();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let origin = format!("http://{address}");
    let app = router(store, origin.clone(), SAVE_BYTES_FOR_TEST);
    let service = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let credentials = r#"{"username":"preview","name":"Preview Owner","password":"Fictional preview passphrase"}"#;

    let rejected = send(address, "POST", "/api/setup", &[], credentials).await;
    assert_eq!(rejected.0, 403);
    let rejected = send(
        address,
        "POST",
        "/api/setup",
        &[("origin", "http://foreign.invalid")],
        credentials,
    )
    .await;
    assert_eq!(rejected.0, 403);
    let gate = send(address, "GET", "/api/state", &[], "").await;
    assert_eq!(gate.2["setup"], true);
    let setup = send(
        address,
        "POST",
        "/api/setup",
        &[("origin", &origin)],
        credentials,
    )
    .await;
    assert_eq!(setup.0, 200);
    let cookie = setup
        .1
        .lines()
        .find_map(|line| line.strip_prefix("set-cookie: "))
        .unwrap();
    assert!(cookie.contains("; HttpOnly; Path=/; SameSite=Lax;"));
    let cookie = cookie.split(';').next().unwrap();
    let actor = setup.2["actor"].as_str().unwrap();
    let identity = [
        ("origin", origin.as_str()),
        ("cookie", cookie),
        ("x-veritas-user", actor),
    ];
    let wrong_actor = [
        ("origin", origin.as_str()),
        ("cookie", cookie),
        ("x-veritas-user", "other-account"),
    ];
    let other_workspace = [
        identity[0],
        identity[1],
        identity[2],
        ("x-veritas-workspace", "different"),
    ];

    assert_eq!(
        send(address, "POST", "/api/save", &wrong_actor, "{}")
            .await
            .0,
        409
    );
    assert_eq!(
        send(
            address,
            "POST",
            "/api/history",
            &other_workspace,
            r#"{"task":1}"#
        )
        .await
        .0,
        404
    );
    assert_eq!(
        send(
            address,
            "POST",
            "/api/history",
            &[identity[0]],
            r#"{"task":1}"#
        )
        .await
        .0,
        401
    );
    let history = send(
        address,
        "POST",
        "/api/history",
        &identity,
        &format!(r#"{{"workspace":"{workspace}","task":1}}"#),
    )
    .await;
    assert_eq!(history.0, 200);
    assert_eq!(history.2["rows"], json!([]));

    assert_eq!(
        send(address, "POST", "/api/logout", &identity, "{}")
            .await
            .0,
        200
    );
    assert_eq!(
        send(address, "POST", "/api/history", &identity, r#"{"task":1}"#)
            .await
            .0,
        401
    );
    let incorrect = r#"{"username":"preview","password":"An incorrect passphrase"}"#;
    assert_eq!(
        send(address, "POST", "/api/login", &[identity[0]], incorrect)
            .await
            .0,
        403
    );
    let signed_in = send(address, "POST", "/api/login", &[identity[0]], credentials).await;
    assert_eq!(signed_in.0, 200);
    assert_eq!(signed_in.2["actor"], actor);
    assert!(!signed_in.1.contains(cookie));

    service.abort();
    let _ = service.await;
}

const SAVE_BYTES_FOR_TEST: usize = 8 * 1024 * 1024;
