//! Local owner operations. The host chooses repository paths and executable names.
use super::*;
use veritas_storage::task::git::{Commit, GitEdit};
use veritas_worker::coding::{Tooling, resolve_commit};

pub(super) async fn git(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Result<Response, ApiError> {
    let workspace = validate_request(&preview, &headers).await?;
    let doc = input(body, workspace, preview.save_limit)?;
    let (actor, hash) = authorize(&preview, &headers, workspace).await?;
    let denied = ApiError(StatusCode::FORBIDDEN, "Local owner required.");
    if remote(&preview, &headers) || actor.role != "owner" || actor.slot != 0 {
        return Err(denied);
    }
    let state = snapshot(&preview, actor.id, &hash).await?;
    if state.team.is_some() {
        return Err(denied);
    }
    preview.auth.host_limit(&format!("git:{}", actor.id), 30)?;
    let missing = ApiError(StatusCode::NOT_FOUND, "Open an active task.");
    let board = state.shared.as_ref().ok_or(INVALID)?;
    let task = doc["task"].as_i64().ok_or(INVALID)?;
    let project = board["tasks"]
        .as_array()
        .and_then(|tasks| {
            tasks.iter().find(|t| {
                t["id"] == task
                    && t["bin"] == ""
                    && !board["archived"]
                        .as_array()
                        .is_some_and(|a| a.contains(&t["p"]))
            })
        })
        .and_then(|t| t["p"].as_i64())
        .ok_or(missing)?;
    if doc["revision"] != state.revision || doc["version"] != state.version {
        return Err(ApiError(StatusCode::CONFLICT, "Reload the current task."));
    }
    let id = doc["ref"].as_str().unwrap_or_default();
    let (object, link) = match doc["action"].as_str() {
        Some("link") => {
            let config = std::env::var("VERITAS_GIT_REPOSITORIES")
                .ok()
                .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                .unwrap_or_default();
            let entry = config
                .get(project.to_string())
                .or_else(|| config.get(project as usize))
                .unwrap_or(&Value::Null);
            let path = std::path::Path::new(entry["path"].as_str().unwrap_or_default());
            let proof = match resolve_commit(path, &Tooling::system(), id).await {
                Ok(proof) => proof,
                Err(error) => {
                    return Ok((
                        StatusCode::BAD_REQUEST,
                        Json(json!({"error":error.to_string()})),
                    )
                        .into_response());
                }
            };
            let pattern = regex::Regex::new(r"^[A-Za-z0-9_-]+/[A-Za-z0-9_-][A-Za-z0-9._-]*$")
                .map_err(|_| UNAVAILABLE)?;
            let repo = entry["github"]
                .as_str()
                .filter(|s| pattern.is_match(s))
                .map(str::to_owned);
            (
                proof.revision,
                Some(Commit {
                    date: proof.committed,
                    repo,
                }),
            )
        }
        Some("unlink") => (id.to_owned(), None),
        _ => return Err(ApiError(StatusCode::BAD_REQUEST, "Choose link or unlink.")),
    };
    let edit = GitEdit {
        revision: state.revision,
        version: state.version,
        task,
        project,
        hash: object,
        link,
    };
    let store = preview.store.clone();
    let receipt = database(move || store.link_evidence(actor.id, &hash, now(), edit)).await?;
    restore::notify(&preview).await;
    Ok(Json(json!({"revision":receipt.revision,"version":receipt.version})).into_response())
}

const UNKNOWN_STATUS: &str = "Unable to read Tailscale status. Check host permissions.";
const OFFLINE: &str = "Host disconnected. Check the Tailscale client.";
const PUBLIC: &str = "Public Funnel detected. Review host sharing before inviting anyone.";
const TARGET: &str =
    "Personal port targeted by Serve. Remove this route and use a separate team server.";
const CONNECTED: &str = "Host connected. Use a separate team server for private sharing.";

// Never return interface addresses, peer names, raw configuration or command output.
fn message(state: &Value, config: &Value, origin: &str) -> &'static str {
    if state["BackendState"] != "Running" || state["Self"]["Online"] != true {
        return OFFLINE;
    }
    let sections = ["Foreground", "Services"]
        .into_iter()
        .filter_map(|key| config[key].as_object())
        .flat_map(|entries| entries.values());
    if std::iter::once(config).chain(sections).any(|item| {
        item["AllowFunnel"]
            .as_object()
            .is_some_and(|m| m.values().any(|v| v == true))
    }) {
        return PUBLIC;
    }
    let Some(name) = state["Self"]["DNSName"].as_str() else {
        return UNKNOWN_STATUS;
    };
    let host = format!("{}:443", name.trim_end_matches('.').to_lowercase());
    if config["Web"][host]["Handlers"]["/"]["Proxy"]
        .as_str()
        .is_some_and(|proxy| proxy.trim_end_matches('/') == origin)
    {
        TARGET
    } else {
        CONNECTED
    }
}
async fn read(binary: &str, args: &[&str]) -> Option<Value> {
    use std::process::Stdio;
    use tokio::{
        io::AsyncReadExt,
        process::Command,
        time::{Duration, timeout},
    };
    timeout(Duration::from_secs(6), async {
        let mut child = Command::new(binary)
            .args(args)
            .arg("--json")
            .env_clear()
            .env("PATH", std::env::var_os("PATH").unwrap_or_default())
            .env("HOME", std::env::var_os("HOME").unwrap_or_default())
            .env("TAILSCALE_BE_CLI", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .ok()?;
        let mut bytes = Vec::new();
        child
            .stdout
            .take()?
            .take(8_388_609)
            .read_to_end(&mut bytes)
            .await
            .ok()?;
        if bytes.len() > 8_388_608 || !child.wait().await.ok()?.success() {
            return None;
        }
        serde_json::from_slice(&bytes).ok()
    })
    .await
    .ok()
    .flatten()
}
pub(crate) async fn status(origin: &str) -> &'static str {
    let Some(binary) = [
        "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
        "/opt/homebrew/bin/tailscale",
        "/usr/bin/tailscale",
        "/usr/local/bin/tailscale",
    ]
    .into_iter()
    .find(|path| std::path::Path::new(path).is_file()) else {
        return "Tailscale CLI not found on this host.";
    };
    let Some(state) = read(binary, &["status"]).await else {
        return UNKNOWN_STATUS;
    };
    if state["BackendState"] != "Running" || state["Self"]["Online"] != true {
        return OFFLINE;
    }
    let Some(config) = read(binary, &["serve", "status"]).await else {
        return UNKNOWN_STATUS;
    };
    message(&state, &config, origin)
}
pub(super) async fn tailscale(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let workspace = validate_request(&preview, &headers).await?;
    input(body, workspace, preview.save_limit)?;
    let (actor, hash) = authorize(&preview, &headers, workspace).await?;
    let store = preview.store.clone();
    if actor.role != "owner"
        || remote(&preview, &headers)
        || database(move || store.preview_team()).await?.is_some()
    {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Check from the host as owner.",
        ));
    }
    preview.auth.host_limit("tailscale", 10)?;
    let result = status(&preview.origin).await;
    if super::actor(&preview, &hash)
        .await?
        .is_none_or(|a| a.id != actor.id || a.role != "owner")
    {
        return Err(SIGN_IN);
    }
    Ok(Json(json!({"message":result})))
}
#[test]
fn host_status_discloses_only_actionable_messages() {
    let local = "http://127.0.0.1:7030";
    let state = json!({"BackendState":"Running","Self":{"Online":true,"DNSName":"Test."}});
    assert_eq!(message(&Value::Null, &Value::Null, local), OFFLINE);
    assert_eq!(message(&state, &Value::Null, local), CONNECTED);
    let mut config =
        json!({"Web":{"test:443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:7030/"}}}}});
    assert_eq!(message(&state, &config, local), TARGET);
    config["Services"] = json!({"private-name":{"AllowFunnel":{"test:443":true}}});
    assert_eq!(message(&state, &config, local), PUBLIC);
}
