//! One request per operation. Redirects, inherited proxies, retries and
//! cookie jars are disabled. The only credential source is an explicit
//! private session or a narrowly scoped code piped to the selected operation.
use super::*;
use serde::{Deserialize, Serialize};
use std::{
    env,
    fs::{File, OpenOptions},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    time::Duration,
};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Session {
    origin: String,
    cookie: String,
    actor: Uuid,
    pub workspace: Uuid,
}
pub(super) struct Client {
    origin: String,
    agent: ureq::Agent,
}
pub(super) struct Response {
    pub data: Value,
    cookie: Option<String>,
}
const PRIVATE: &str = "Use a private session file owned by this user.";
const INVALID: &str = "Invalid arguments or session.";
const NETWORK: &str = "Workspace unavailable. Check the current state before retrying.";
fn target() -> Result<PathBuf> {
    env::var_os("VERITAS_LINK_SESSION")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| Failure::from("Set VERITAS_LINK_SESSION to a private session file."))
}
/// An agent's token stays in its own private file, outside client settings.
pub(super) fn agent_token() -> Result<String> {
    const PRIVATE: &str =
        "Set VERITAS_AGENT_TOKEN_FILE to a private file that holds the agent token.";
    let path = env::var_os("VERITAS_AGENT_TOKEN_FILE")
        .filter(|s| !s.is_empty())
        .ok_or(PRIVATE)?;
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(|_| PRIVATE)?;
    let meta = file.metadata().map_err(|_| PRIVATE)?;
    if !meta.is_file()
        || meta.uid() != rustix::process::getuid().as_raw()
        || meta.mode() & 0o077 != 0
    {
        return Err(PRIVATE.into());
    }
    let mut text = String::new();
    file.take(512)
        .read_to_string(&mut text)
        .map_err(|_| PRIVATE)?;
    let code = text.trim();
    if !secret(code) {
        return Err(PRIVATE.into());
    }
    Ok(code.to_owned())
}
pub(super) fn secret(value: &str) -> bool {
    value.len() == 43
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}
fn valid_token(path: &str, value: &str) -> bool {
    if path != "connections/reviewer" {
        return secret(value);
    }
    // Operators register a digest of their own key. Preserve its exact bytes
    // and reject values that HTTP would trim or interpret as control data.
    (1..=8192).contains(&value.len())
        && value.trim() == value
        && value.bytes().all(|b| b == b' ' || b.is_ascii_graphic())
}

fn valid_cookie(cookie: &str, workspace: Option<Uuid>) -> bool {
    let Some((key, value)) = cookie.split_once('=') else {
        return false;
    };
    if !secret(value) {
        return false;
    }
    if key == "vk7" {
        return true;
    }
    let Some(id) = key.strip_prefix("vk7_") else {
        return false;
    };
    Uuid::parse_str(id).is_ok_and(|parsed| {
        id == parsed.to_string() && workspace.is_none_or(|expected| expected == parsed)
    })
}
fn sync_parent(path: &Path) -> Result<()> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    File::open(parent)
        .and_then(|dir| dir.sync_all())
        .map_err(|_| Failure::from("Could not sync the private session directory."))
}
fn same(path: &Path, file: &File) -> bool {
    path.symlink_metadata()
        .ok()
        .zip(file.metadata().ok())
        .is_some_and(|(a, b)| a.is_file() && a.dev() == b.dev() && a.ino() == b.ino())
}
impl Client {
    pub fn new() -> Result<Self> {
        let origin = if let Some(host) = env::var_os("VERITAS_TEAM_HOST").filter(|v| !v.is_empty())
        {
            let host = host
                .to_str()
                .filter(|v| veritas_core::access::valid_host(v))
                .ok_or("Invalid team hostname.")?;
            format!("https://{host}")
        } else {
            let port = env::var("PORT")
                .unwrap_or_else(|_| "7030".into())
                .parse::<u16>()
                .ok()
                .filter(|n| *n > 0)
                .ok_or("Invalid port.")?;
            format!("http://127.0.0.1:{port}")
        };
        let agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(10)))
            .http_status_as_error(false)
            .max_redirects(0)
            .proxy(None)
            .build()
            .new_agent();
        Ok(Self { origin, agent })
    }
    fn open(&self, exclusive: bool) -> Result<(Session, File)> {
        let path = target()?;
        let mut file = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(&path)
            .map_err(|_| PRIVATE)?;
        let meta = file.metadata().map_err(|_| PRIVATE)?;
        if !meta.is_file()
            || meta.uid() != rustix::process::getuid().as_raw()
            || meta.mode() & 0o077 != 0
            || meta.nlink() != 1
            || meta.len() > 4096
        {
            return Err(PRIVATE.into());
        }
        if exclusive {
            file.try_lock()
                .map_err(|_| "Session update already in progress.")?;
        }
        if !same(&path, &file) {
            return Err(PRIVATE.into());
        }
        let auth: Session =
            serde_json::from_reader(file.by_ref().take(4097)).map_err(|_| INVALID)?;
        if auth.origin != self.origin || !valid_cookie(&auth.cookie, Some(auth.workspace)) {
            return Err(INVALID.into());
        }
        Ok((auth, file))
    }
    pub fn load(&self) -> Result<Session> {
        Ok(self.open(false)?.0)
    }
    pub fn request(
        &self,
        path: &str,
        body: Option<&Value>,
        auth: Option<&Session>,
        token: Option<&str>,
    ) -> Result<Response> {
        let url = format!("{}/api/{path}", self.origin);
        let mut headers = vec![
            ("origin", self.origin.clone()),
            ("content-type", "application/json".to_owned()),
        ];
        if path == "connections/capabilities" {
            headers.push(("x-veritas-connection-version", "1".into()))
        }
        if let Some(code) = token {
            if !valid_token(path, code) || auth.is_some() {
                return Err(INVALID.into());
            }
            if matches!(path, "agent/summary" | "agent/tasks") {
                headers.push(("authorization", format!("Bearer {code}")))
            } else {
                if self.origin.starts_with("https:") {
                    return Err("Use a local connection code.".into());
                }
                let name = match path {
                    "connections/worker" | "native/worker" => "x-veritas-worker",
                    "connections/reviewer" => "x-veritas-reviewer",
                    s if s == "connections/caller" || s.starts_with("connections/caller/v1/") => {
                        "x-veritas-caller"
                    }
                    _ => return Err(INVALID.into()),
                };
                headers.push((name, code.to_owned()));
            }
        }
        if let Some(auth) = auth {
            headers.push(("cookie", auth.cookie.clone()));
            headers.push(("x-veritas-user", auth.actor.to_string()));
            if !auth.workspace.is_nil() {
                headers.push(("x-veritas-workspace", auth.workspace.to_string()));
            }
        }
        let mut response = if let Some(data) = body {
            let mut req = self.agent.post(&url);
            for (key, value) in headers {
                req = req.header(key, value);
            }
            req.send(data.to_string().as_bytes())
        } else {
            let mut req = self.agent.get(&url);
            for (key, value) in headers {
                req = req.header(key, value);
            }
            req.call()
        }
        .map_err(|_| NETWORK)?;
        let status = response.status().as_u16();
        if (300..400).contains(&status) {
            return Err("Workspace redirects are not allowed.".into());
        }
        if matches!(status, 404 | 405 | 501)
            && (path == "reviews"
                || path == "workspace"
                    && body.is_some_and(|v| {
                        matches!(
                            v["action"].as_str(),
                            Some("preview-plan" | "apply-plan" | "undo-plan")
                        )
                    }))
        {
            let view = if path == "reviews" { "Results" } else { "Plan" };
            return Err(Failure {
                status,
                message: format!(
                    "Operation unavailable. Open the task in {view} and check its current state before trying again."
                ),
                refusal: None,
            });
        }
        let cookie = response
            .headers()
            .get("set-cookie")
            .and_then(|h| h.to_str().ok())
            .and_then(|v| v.split(';').next())
            .map(str::to_owned);
        let retry_after = response
            .headers()
            .get("retry-after")
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.parse().ok());
        let raw = response
            .body_mut()
            .with_config()
            .limit(128 * 1024 * 1024)
            .read_to_vec()
            .map_err(|_| NETWORK)?;
        let data: Value = serde_json::from_slice(&raw).map_err(|_| NETWORK)?;
        if !(200..300).contains(&status) {
            let message = data["error"]
                .as_str()
                .filter(|s| s.len() <= 512 && !s.chars().any(char::is_control))
                .unwrap_or("Request refused.");
            return Err(Failure {
                status,
                message: message.to_owned(),
                // The Node server and earlier versions send no code.
                refusal: data["code"]
                    .as_str()
                    .and_then(Code::parse)
                    .map(|code| Refusal {
                        code,
                        retry_after,
                        request: data["request"]
                            .as_str()
                            .and_then(|id| Uuid::parse_str(id).ok()),
                        comments: data.get("comments").cloned().map(Box::new),
                    }),
            });
        }
        Ok(Response { data, cookie })
    }
    pub fn start(&self, action: &str, input: Value) -> Result<Value> {
        let path = target()?;
        let prior = if action == "password" {
            Some(self.open(true)?)
        } else {
            None
        };
        let stage = if prior.is_some() {
            path.with_extension(format!("{}.tmp", Uuid::new_v4()))
        } else {
            path.clone()
        };
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&stage)
            .map_err(|_| "Choose a new private session path.")?;
        let mut committed = false;
        let mut pending = None;
        let result = (|| {
            let previous = prior.as_ref().map(|p| &p.0);
            let response = self.request(action, Some(&input), previous, None)?;
            if response.cookie.is_none() && response.data["accepted"] == true {
                return Ok(response.data);
            }
            let cookie = response
                .cookie
                .filter(|v| valid_cookie(v, None))
                .ok_or("No session issued. Sign in again.")?;
            let actor = response.data["actor"]
                .as_str()
                .and_then(|s| Uuid::parse_str(s).ok())
                .or_else(|| previous.map(|a| a.actor))
                .ok_or(INVALID)?;
            let auth = pending.insert(Session {
                origin: self.origin.clone(),
                actor,
                cookie,
                workspace: Uuid::nil(),
            });
            let state = self.request("state", None, Some(auth), None)?.data;
            auth.workspace = uuid(&state["workspace"])?;
            if !valid_cookie(&auth.cookie, Some(auth.workspace))
                || state["slot"]
                    .as_u64()
                    .and_then(|slot| usize::try_from(slot).ok())
                    .and_then(|slot| state["accounts"].get(slot))
                    .is_none_or(|a| a["id"] != actor.to_string())
            {
                return Err(INVALID.into());
            }
            serde_json::to_writer(&mut file, &auth).map_err(|_| PRIVATE)?;
            file.sync_all().map_err(|_| PRIVATE)?;
            if !same(&stage, &file) {
                return Err(PRIVATE.into());
            }
            if let Some((_, old)) = &prior {
                if !same(&path, old) {
                    return Err(PRIVATE.into());
                }
                std::fs::rename(&stage, &path).map_err(|_| PRIVATE)?;
            }
            committed = true;
            sync_parent(&path)?;
            Ok(response.data)
        })();
        if !committed {
            if same(&stage, &file) {
                let _ = std::fs::remove_file(stage);
            }
            if let Some(auth) = pending {
                let _ = self.request("logout", Some(&json!({})), Some(&auth), None);
            }
        }
        result
    }
    pub fn logout(&self) -> Result<()> {
        let (auth, handle) = self.open(true)?;
        if let Err(err) = self.request("logout", Some(&json!({})), Some(&auth), None)
            && err.status != 401
        {
            return Err(err);
        }
        let path = target()?;
        if !same(&path, &handle) {
            return Err(PRIVATE.into());
        }
        std::fs::remove_file(&path).map_err(|_| PRIVATE)?;
        sync_parent(&path)
    }
}

impl Client {
    pub fn health(&self) -> Result<Value> {
        let mut response = self
            .agent
            .get(format!("{}/health", self.origin))
            .call()
            .map_err(|_| NETWORK)?;
        if response.status() != 200 {
            return Err(NETWORK.into());
        }
        let body = response
            .body_mut()
            .with_config()
            .limit(4096)
            .read_to_vec()
            .map_err(|_| NETWORK)?;
        let value: Value = serde_json::from_slice(&body).map_err(|_| NETWORK)?;
        if value["status"] != "ok" {
            return Err(NETWORK.into());
        }
        Ok(
            json!({"status":"ok","version":value["version"].as_str().filter(|v|v.len()<48&&v.bytes().all(|b|b.is_ascii_alphanumeric()||b".+-".contains(&b)))}),
        )
    }
    pub fn diagnostics(&self) -> Value {
        let session = if env::var_os("VERITAS_LINK_SESSION").is_none() {
            "unset"
        } else if self.load().is_ok() {
            "valid-file"
        } else {
            "invalid-file"
        };
        json!({"client":env!("CARGO_PKG_VERSION"),"target":if self.origin.starts_with("https:"){"team"}else{"loopback"},"session":session,
        "server":self.health().unwrap_or_else(|_|json!({"status":"unavailable"}))})
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_registered_reviewers_use_operator_defined_key_formats() {
        let route = "connections/reviewer";
        let hex = "ab".repeat(32);
        assert!(valid_token(route, &hex));
        assert!(valid_token(route, "fixture/with+padding="));
        assert!(valid_token(route, &"x".repeat(8192)));
        for value in [
            "",
            " extra",
            "extra ",
            "x\r\ny",
            "x\ty",
            "x\0",
            "é",
            &"x".repeat(8193),
        ] {
            assert!(!valid_token(route, value));
        }
        for other in [
            "connections/caller",
            "connections/caller/v1/discover",
            "connections/worker",
            "agent/summary",
        ] {
            assert!(!valid_token(other, &hex));
            assert!(valid_token(other, &"x".repeat(43)));
        }
    }

    #[test]
    fn session_cookie_names_require_the_exact_workspace_format() {
        let workspace = Uuid::new_v4();
        let token = "x".repeat(43);
        assert!(valid_cookie(&format!("vk7={token}"), Some(workspace)));
        let cookie = format!("vk7_{workspace}={token}");
        assert!(valid_cookie(&cookie, None));
        assert!(valid_cookie(&cookie, Some(workspace)));
        assert!(!valid_cookie(&cookie, Some(Uuid::new_v4())));
        assert!(!valid_cookie(&format!("{cookie}a"), Some(workspace)));
        for name in [
            format!("vk7_preview_{}", workspace.simple()),
            format!("vk7_{}", workspace.simple()),
            format!("vk7_urn:uuid:{workspace}"),
        ] {
            assert!(!valid_cookie(&format!("{name}={token}"), None));
        }
    }
}
