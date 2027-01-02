use tokio::net::TcpListener;

use super::*;
use crate::task::tests::send;

const HOST: &str = "apps.fixture.example";
const DAY: i64 = 86_400_000;

#[tokio::test]
async fn hosted_keys_work_only_on_their_own_address() {
    let directory = tempfile::tempdir().unwrap();
    let store = Store::open(directory.path()).unwrap();
    let workspace = store.preview_workspace().unwrap().to_string();
    let main = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let apps = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (local, hosted) = (main.local_addr().unwrap(), apps.local_addr().unwrap());
    let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
    let service = tokio::spawn(crate::serve(
        main,
        store.clone(),
        veritas_core::SaveLimit::DEFAULT,
        None,
        Some(crate::Apps {
            listener: apps,
            host: HOST.into(),
        }),
        async move {
            let _ = stopped.await;
        },
    ));
    let origin = format!("http://{local}");
    let setup = send(
        local,
        "POST",
        "/api/setup",
        &[("origin", &origin)],
        r#"{"username":"fixture","name":"Fixture","password":"Fictional hosted phrase"}"#,
    )
    .await;
    assert_eq!(setup.0, 200);
    let cookie = setup
        .1
        .lines()
        .find_map(|line| line.strip_prefix("set-cookie: "))
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_owned();
    let actor = setup.2["actor"].as_str().unwrap().to_owned();
    let signed = [
        ("origin", origin.as_str()),
        ("cookie", cookie.as_str()),
        ("x-veritas-user", actor.as_str()),
    ];
    let state = send(local, "GET", "/api/state", &signed[1..], "").await.2;
    let save = json!({"workspace":workspace,"revision":state["revision"],"version":state["version"],"mutation":Uuid::new_v4(),"name":"Fixture",
        "data":{"projects":["Fixture"],"types":["Task"],"tasks":[],"templates":[],"messages":[]}});
    let saved = send(local, "POST", "/api/save", &signed, &save.to_string()).await;
    assert_eq!(saved.0, 200, "{}", saved.2);
    let manage = async |mut body: Value| {
        body["workspace"] = json!(workspace);
        body["version"] = json!(1);
        send(
            local,
            "POST",
            "/api/connections/owner",
            &signed,
            &body.to_string(),
        )
        .await
    };
    let policy = |hosted: bool| {
        let mut policy = json!({"caller":"Fixture","project":"0","action":"project.summary","edition":"1",
            "fields":["revision"],"expires":now() + if hosted {30 * DAY} else {600_000},"maxRequests":5,
            "maxConcurrent":1,"maxMillis":15000,"maxCents":0,"approval":false});
        if hosted {
            policy["hosted"] = json!(true);
        }
        json!({"command":"create","policy":policy,"_key":{"digest":"chosen by the sender"}})
    };
    let lasting = manage(policy(true)).await.2;
    let temporary = manage(policy(false)).await.2;
    assert_eq!(lasting["appsHost"], HOST);
    assert!(temporary.get("appsHost").is_none());
    let key = lasting["code"].as_str().unwrap();
    let code = temporary["code"].as_str().unwrap();
    let body = json!({"workspace":workspace}).to_string();
    let proxy = [("host", HOST), ("x-forwarded-proto", "https")];
    let ask = async |to, path: &str, headers: &[(&str, &str)], key: &str, body: &str| {
        let mut all = headers.to_vec();
        all.push(("x-veritas-caller", key));
        let method = if path.ends_with("GET") { "GET" } else { "POST" };
        send(to, method, path.trim_end_matches(" GET"), &all, body).await
    };
    let test = "/api/connections/caller/v1/testReceipt";
    let discover = "/api/connections/caller/v1/discover";

    // The setup check works while paused, and the owner then resumes.
    let checked = ask(hosted, test, &proxy, key, &body).await;
    assert_eq!(checked.0, 200, "{}", checked.2);
    assert_eq!(checked.2["testReceipt"], lasting["testReceipt"]);
    assert_eq!(ask(hosted, discover, &proxy, key, &body).await.0, 403);
    for grant in [&lasting, &temporary] {
        let resumed = manage(json!({"command":"resume","grantId":grant["grantId"]})).await;
        assert_eq!(resumed.0, 200);
    }
    assert_eq!(ask(hosted, test, &proxy, key, &body).await.0, 403);

    // Each credential opens its own address and not the other.
    let here = [("origin", origin.as_str())];
    assert_eq!(ask(hosted, discover, &proxy, key, &body).await.0, 200);
    assert_eq!(ask(local, discover, &here, code, &body).await.0, 200);
    assert_eq!(ask(hosted, discover, &proxy, code, &body).await.0, 401);
    assert_eq!(ask(local, discover, &here, key, &body).await.0, 401);

    // Everything else VERITAS serves is absent here.
    for path in [
        "/",
        "/health GET",
        "/api/state GET",
        "/api/login",
        "/api/connections/owner",
        "/api/connections/reviewer",
        "/api/connections/caller",
        "/api/connections/caller/v1/discover GET",
        "/api/connections/caller/v1/discover?key=1",
        "/api/connections/caller/v1/unknown",
    ] {
        let reply = ask(hosted, path, &proxy, key, &body).await;
        assert_eq!(reply.0, 404, "{path}");
    }
    for (headers, status) in [
        (vec![("host", HOST)], 403),
        (vec![("host", HOST), ("x-forwarded-proto", "http")], 403),
        (vec![("host", "other.example"), proxy[1]], 403),
        (vec![("x-forwarded-proto", "https")], 403),
        (vec![proxy[0], proxy[1], proxy[1]], 403),
        (vec![proxy[0], proxy[1], ("forwarded", "proto=https")], 403),
        (vec![proxy[0], proxy[1], ("cookie", cookie.as_str())], 403),
        (
            vec![proxy[0], proxy[1], ("origin", "https://x.example")],
            403,
        ),
        (vec![proxy[0], proxy[1], ("authorization", "Bearer x")], 403),
        (vec![proxy[0], proxy[1], ("x-veritas-caller", key)], 401),
    ] {
        let reply = ask(hosted, discover, &headers, key, &body).await;
        assert_eq!(reply.0, status, "{headers:?}");
    }
    // An unknown key is refused before its body is read.
    let long = "x".repeat(CALLER_LIMIT + 1);
    assert_eq!(ask(hosted, discover, &proxy, key, &long).await.0, 413);
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut stranger = tokio::net::TcpStream::connect(hosted).await.unwrap();
    let head = format!(
        "POST {discover} HTTP/1.1\r\nHost: {HOST}\r\nX-Forwarded-Proto: https\r\nX-Veritas-Caller: unknown\r\nContent-Length: 10\r\n\r\n"
    );
    stranger.write_all(head.as_bytes()).await.unwrap();
    let mut reply = [0; 12];
    tokio::time::timeout(
        std::time::Duration::from_secs(2),
        stranger.read_exact(&mut reply),
    )
    .await
    .expect("a refusal must not wait for the body")
    .unwrap();
    assert_eq!(&reply, b"HTTP/1.1 401");
    drop(stranger);

    // Signing out ends the local code. The lasting key carries on.
    assert_eq!(
        send(local, "POST", "/api/logout", &signed, "{}").await.0,
        200
    );
    assert_eq!(ask(local, discover, &here, code, &body).await.0, 401);
    assert_eq!(ask(hosted, discover, &proxy, key, &body).await.0, 200);

    stop.send(()).unwrap();
    service.await.unwrap().unwrap();
    assert!(tokio::net::TcpStream::connect(hosted).await.is_err());
}
