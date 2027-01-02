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

pub(super) async fn send(
    address: SocketAddr,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: &str,
) -> (u16, String, Value) {
    tokio::time::timeout(Duration::from_secs(5), async {
        let mut extra = headers.iter().map(|(key, value)| format!("{key}: {value}\r\n")).collect::<String>();
        if !headers.iter().any(|(key, _)| key.eq_ignore_ascii_case("host")) {
            extra.push_str(&format!("Host: {address}\r\n"));
        }
        let mut request = TcpStream::connect(address).await.unwrap();
        request.write_all(format!(
            "{method} {path} HTTP/1.1\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n{extra}\r\n{body}",
            body.len()
        ).as_bytes()).await.unwrap();
        let mut response = String::new();
        request.read_to_string(&mut response).await.unwrap();
        let (head, raw) = response.split_once("\r\n\r\n").unwrap();
        let status = head.split_whitespace().nth(1).unwrap().parse().unwrap();
        let body = if raw.is_empty() { Value::Null } else { serde_json::from_str(raw).unwrap() };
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
    let service = tokio::spawn(crate::serve(
        listener,
        store,
        veritas_core::SaveLimit::DEFAULT,
        None,
        None,
        std::future::pending(),
    ));
    let health = send(address, "GET", "/health", &[], "").await;
    assert_eq!(health.0, 200);
    assert_eq!(health.2["status"], "ok");
    assert!(health.1.contains("x-content-type-options: nosniff"));
    let legacy = send(address, "GET", "/reports?personal", &[], "").await;
    assert_eq!(legacy.0, 302);
    assert!(legacy.1.contains("location: /?personal#reports"));
    assert_eq!(
        send(address, "GET", "/personal/worker.js?ignored", &[], "")
            .await
            .0,
        404
    );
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
    for path in [
        "/api/migration-receipt",
        "/api/restore-field",
        "/api/reviews",
        "/api/room",
        "/api/save-inbox",
    ] {
        let response = send(address, "POST", path, &[("origin", &origin)], "{}").await;
        assert_eq!(
            (response.0, response.2["error"].as_str()),
            (401, Some("Sign in again.")),
            "{path}"
        );
    }
    for (method, path, status) in [
        ("GET", "/api/setup", 403),
        ("HEAD", "/api/state", 403),
        ("OPTIONS", "/api/changes", 403),
        ("POST", "/api/state", 403),
        ("POST", "/api/agent/summary", 401),
        ("POST", "/reports", 404),
        ("OPTIONS", "/live/fixture", 404),
    ] {
        let response = send(address, method, path, &identity, "{}").await;
        assert_eq!(response.0, status, "{method} {path}");
        assert!(
            !response.1.to_lowercase().contains("\r\nallow:"),
            "{method} {path}"
        );
    }
    for (path, status, error) in [
        ("/api/history", 400, "Could not process this request."),
        (
            "/api/issueToken",
            409,
            "Access or workspace changed. Refresh Settings.",
        ),
        ("/api/workspace", 400, "Could not process this request."),
        ("/api/save-inbox", 403, "Access changed."),
        (
            "/api/restore-field",
            409,
            "A newer version is available. Reload before editing again.",
        ),
    ] {
        let response = send(address, "POST", path, &identity, "{}").await;
        assert_eq!(
            (response.0, response.2["error"].as_str()),
            (status, Some(error)),
            "{path}"
        );
    }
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

fn session_cookie(headers: &str) -> &str {
    headers
        .lines()
        .find_map(|line| line.strip_prefix("set-cookie: "))
        .and_then(|cookie| cookie.split(';').next())
        .unwrap()
}

#[tokio::test]
async fn enrolled_team_requires_private_origin_and_recovers_only_current_credentials() {
    let fixture = FixtureDirectory(env::temp_dir().join(format!("vk-team-api-{}", Uuid::new_v4())));
    let store = Store::open(&fixture.0).unwrap();
    let workspace = store.preview_workspace().unwrap();
    let host = "fixture.test.ts.net";
    let team_origin = format!("https://{host}");
    let enrollment = auth::new_token().unwrap();
    store
        .plan_team(host, "Fixture Team", "fixture-owner")
        .unwrap();
    store
        .preview_enroll_team(
            workspace,
            host,
            "Fixture Team",
            "fixture-owner",
            &enrollment.1,
            now(),
        )
        .unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let origin = format!("http://{address}");
    let app = router(
        store,
        origin.clone(),
        SAVE_BYTES_FOR_TEST,
        Some(team_origin.clone()),
        None,
    )
    .0;
    let service = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let private = [
        ("host", host),
        ("origin", team_origin.as_str()),
        ("x-forwarded-proto", "https"),
    ];
    let enrollment = json!({
        "username":"fixture-owner","password":"Fictional fixture owner password","code":enrollment.0
    })
    .to_string();
    let initial = send(address, "GET", "/api/state", &[private[0]], "").await;
    assert_eq!(initial.0, 403);
    let initial = send(address, "GET", "/api/state", &private, "").await;
    assert_eq!(initial.0, 200);
    assert_eq!(initial.2["remoteLogin"], true);
    assert_eq!(initial.2["teamInvite"], true);
    assert_eq!(initial.2["setup"], false);
    let person = send(address, "GET", "/api/personal", &private, "").await;
    assert_eq!(person.0, 403);
    let worker = send(address, "GET", "/personal-worker.js", &private, "").await;
    assert_eq!(worker.0, 403);
    for path in ["/personal/", "/personal/worker.js"] {
        assert_eq!(send(address, "GET", path, &private, "").await.0, 403);
    }
    let foreign = [
        private[0],
        ("origin", "https://elsewhere.test.ts.net"),
        private[2],
    ];
    assert_eq!(
        send(address, "POST", "/api/recover", &foreign, &enrollment)
            .await
            .0,
        403
    );
    let enrolled = send(
        address,
        "POST",
        "/api/recover",
        &[("origin", &origin)],
        &enrollment,
    )
    .await;
    assert_eq!(enrolled.0, 200);
    assert!(
        enrolled.2["recovery"] != serde_json::from_str::<Value>(&enrollment).unwrap()["code"],
        "enrollment should rotate the recovery key"
    );
    assert_eq!(
        send(address, "POST", "/api/recover", &private, &enrollment)
            .await
            .0,
        403
    );
    let owner = send(address, "POST", "/api/login", &private, &enrollment).await;
    assert_eq!(owner.0, 200);
    assert!(owner.1.contains("; Secure"));
    let owner_authority = [
        private[0],
        private[1],
        private[2],
        ("cookie", session_cookie(&owner.1)),
        ("x-veritas-user", owner.2["actor"].as_str().unwrap()),
    ];

    let invite = send(
        address,
        "POST",
        "/api/invite",
        &owner_authority,
        r#"{
        "username":"fixture-member","role":"member","label":"Fixture Member","verified":true
    }"#,
    )
    .await;
    assert_eq!(invite.0, 200);
    let member = json!({
        "username":"fixture-member","name":"Fixture Member","password":"Fictional fixture member password",
        "code":invite.2["code"]
    }).to_string();
    let joined = send(address, "POST", "/api/join", &private, &member).await;
    assert_eq!(joined.0, 200);
    assert_eq!(joined.2["accepted"], true);
    assert!(joined.2["recovery"].is_string());
    assert!(!joined.1.contains("set-cookie: "));
    let signed_in = send(address, "POST", "/api/login", &private, &member).await;
    assert_eq!(signed_in.0, 200);
    let member_id = signed_in.2["actor"].as_str().unwrap();
    let member_authority = [
        private[0],
        private[1],
        private[2],
        ("cookie", session_cookie(&signed_in.1)),
        ("x-veritas-user", member_id),
    ];
    // Members start coding work over the team address. Workers stay local.
    let command =
        |command: Value| json!({"workspace":workspace,"version":1,"command":command}).to_string();
    let connect = command(json!({"action":"connect","name":"Studio"}));
    let coding = "/api/native/coding";
    assert_eq!(
        send(address, "POST", coding, &foreign, &connect).await.0,
        403
    );
    assert_eq!(
        send(address, "POST", coding, &private, &connect).await.0,
        401
    );
    let connected = send(address, "POST", coding, &member_authority, &connect).await;
    assert_eq!(connected.0, 200);
    let token = connected.2["data"]["token"].as_str().unwrap();
    let claim = command(json!({"action":"claim","worker":connected.2["data"]["worker"]}));
    let remote_worker = [
        private[0],
        private[1],
        private[2],
        ("x-veritas-worker", token),
    ];
    let worker = "/api/native/worker";
    assert_eq!(
        send(address, "POST", worker, &remote_worker, &claim)
            .await
            .0,
        403
    );
    let local_worker = [("origin", origin.as_str()), ("x-veritas-worker", token)];
    let claimed = send(address, "POST", worker, &local_worker, &claim).await;
    assert_eq!((claimed.0, &claimed.2["data"]), (200, &Value::Null));
    // The credential can't read the board or approve work.
    let pause = command(json!({"action":"pause","paused":false}));
    for request in [&connect, &pause] {
        assert_eq!(
            send(address, "POST", coding, &local_worker, request)
                .await
                .0,
            403
        );
    }
    assert_eq!(
        send(address, "POST", coding, &member_authority, &pause)
            .await
            .0,
        403
    );
    let demotion = json!({"id":member_id,"previous":"member","role":"viewer"}).to_string();
    assert_eq!(
        send(address, "POST", "/api/role", &owner_authority, &demotion)
            .await
            .0,
        200
    );
    let state = send(address, "GET", "/api/state", &member_authority, "").await;
    assert_eq!(state.2["accounts"][1]["role"], "viewer");
    assert_eq!(state.2["slot"], 1);
    assert_eq!(
        send(
            address,
            "POST",
            "/api/invite",
            &member_authority,
            r#"{"label":"Denied"}"#
        )
        .await
        .0,
        403
    );

    let target = json!({"id":member_id}).to_string();
    let reset = send(
        address,
        "POST",
        "/api/resetMember",
        &owner_authority,
        &target,
    )
    .await;
    assert_eq!(reset.0, 200);
    assert_eq!(
        send(address, "GET", "/api/changes", &member_authority, "")
            .await
            .0,
        401
    );
    let recover_member = json!({
        "username":"fixture-member","password":"Fictional replacement password","code":reset.2["code"]
    }).to_string();
    let recovered = send(address, "POST", "/api/recover", &private, &recover_member).await;
    assert_eq!(recovered.0, 200);
    assert_eq!(recovered.2["actor"], member_id);
    assert!(
        recovered.2["recovery"] != reset.2["code"],
        "recovery should rotate the reset key"
    );
    assert_eq!(
        send(address, "POST", "/api/remove", &owner_authority, &target)
            .await
            .0,
        200
    );
    let removed_authority = [
        private[0],
        private[1],
        private[2],
        ("cookie", session_cookie(&recovered.1)),
        ("x-veritas-user", member_id),
    ];
    assert_eq!(
        send(address, "GET", "/api/changes", &removed_authority, "")
            .await
            .0,
        401
    );
    assert_eq!(
        send(address, "POST", "/api/login", &private, &recover_member)
            .await
            .0,
        403
    );

    let (_, _, audit) = send(
        address,
        "POST",
        "/api/audit",
        &owner_authority,
        r#"{"category":"access"}"#,
    )
    .await;
    let actions: Vec<_> = audit["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry["action"].as_str().unwrap())
        .collect();
    for expected in [
        "enroll",
        "invite",
        "join",
        "role",
        "resetMember",
        "recover",
        "remove",
        "denied",
    ] {
        assert!(
            actions.contains(&expected),
            "missing audit action: {expected}"
        );
    }

    service.abort();
    let _ = service.await;
}
