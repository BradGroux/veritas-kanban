//! Native client for the same HTTP and stdio contracts as standalone/vk.js.
mod mcp;
mod transport;
mod wake;
mod worker;
use serde_json::{Value, json};
use std::{
    ffi::OsString,
    io::{self, IsTerminal, Read},
    process::ExitCode,
};
use transport::{Client, Session};
use uuid::Uuid;
use veritas_core::refusal::Code;
const LIMIT: u64 = 128 * 1024 * 1024;
const BAD: &str = "Invalid arguments. Run vk --help.";
const INVALID: &str = "Invalid tool arguments";
const MAX: u64 = 9_007_199_254_740_991;
struct Failure {
    status: u16,
    message: String,
    /// The server's stable code, retry delay and log reference.
    refusal: Option<Refusal>,
}
struct Refusal {
    code: Code,
    retry_after: Option<u16>,
    request: Option<Uuid>,
    /// What an agent missed, so it can decide whether its reply still fits.
    comments: Option<Box<Value>>,
}
impl Refusal {
    fn json(&self, message: &str) -> Value {
        let mut error = json!({"code":self.code.as_str(),"message":message,
            "retryable":self.code.retryable()});
        if let Some(seconds) = self.retry_after {
            error["retryAfter"] = json!(seconds);
        }
        if let Some(request) = self.request {
            error["request"] = json!(request);
        }
        if let Some(comments) = &self.comments {
            error["comments"] = Value::clone(comments);
        }
        json!({"error":error})
    }
}
impl From<&str> for Failure {
    fn from(reason: &str) -> Self {
        Self {
            status: 0,
            message: reason.to_owned(),
            refusal: None,
        }
    }
}
type Result<T> = std::result::Result<T, Failure>;
fn number(v: &str) -> Result<u64> {
    v.parse()
        .ok()
        .filter(|n| *n <= MAX && v.bytes().all(|c| c.is_ascii_digit()))
        .ok_or_else(|| BAD.into())
}
fn uuid(v: &Value) -> Result<Uuid> {
    v.as_str()
        .filter(|s| s.len() == 36)
        .and_then(|s| Uuid::parse_str(s).ok())
        .ok_or_else(|| INVALID.into())
}
fn stdin(limit: u64) -> Result<String> {
    if io::stdin().is_terminal() {
        return Err("Pipe input on stdin.".into());
    }
    let mut text = String::new();
    io::stdin()
        .lock()
        .take(limit + 1)
        .read_to_string(&mut text)
        .map_err(|_| "Could not read input.")?;
    if text.len() as u64 > limit {
        return Err("Input too large.".into());
    }
    Ok(text)
}
fn object(text: &str) -> Result<Value> {
    serde_json::from_str::<Value>(text)
        .ok()
        .filter(Value::is_object)
        .ok_or_else(|| "Expected a JSON object on stdin.".into())
}
fn input() -> Result<Value> {
    object(&stdin(LIMIT)?)
}
fn directory() -> Value {
    serde_json::from_str(include_str!("../../veritas-api/src/task/operations.json"))
        .expect("static operations")
}
fn api(client: &Client, args: &[&str]) -> Result<Value> {
    let catalog = directory();
    let Some((&name, args)) = args.split_first() else {
        return Ok(catalog);
    };
    let piped = args == ["--stdin"];
    if name == "agent/summary" {
        if !piped {
            return Err(BAD.into());
        }
        return Ok(client
            .request(name, None, None, Some(stdin(512)?.trim()))?
            .data);
    }
    if catalog["operations"]["GET"].get(name).is_some() {
        let mut query = form_urlencoded::Serializer::new(String::new());
        let mut keys = std::collections::HashSet::new();
        for arg in args {
            let (key, value) = arg.split_once('=').ok_or(BAD)?;
            if name != "changes"
                || !matches!(key, "since" | "cursor" | "limit")
                || value.is_empty()
                || !keys.insert(key)
            {
                return Err(BAD.into());
            }
            query.append_pair(key, value);
        }
        let path = if args.is_empty() {
            name.to_owned()
        } else {
            format!("{name}?{}", query.finish())
        };
        let auth = if name == "personal" {
            None
        } else {
            Some(client.load()?)
        };
        let data = client.request(&path, None, auth.as_ref(), None)?.data;
        if auth.is_some() && data["login"] == true {
            return Err("Sign in again.".into());
        }
        return Ok(data);
    }
    if matches!(name, "login" | "logout") {
        return Err("Use vk login USER or vk logout.".into());
    }
    let download = name
        .strip_prefix("connections/caller/v1/attachment.download/")
        .is_some_and(|id| id.len() == 36 && Uuid::parse_str(id).is_ok());
    if !piped
        || (!download && name != "agent/tasks" && catalog["operations"]["POST"].get(name).is_none())
        || name.contains('{')
    {
        return Err(BAD.into());
    }
    let body = input()?;
    if matches!(
        name,
        "agent/tasks" | "connections/caller" | "connections/worker" | "connections/reviewer"
    ) || name.starts_with("connections/caller/v1/")
    {
        if body.as_object().is_none_or(|o| o.len() != 2) || !body["request"].is_object() {
            return Err(BAD.into());
        }
        return Ok(client
            .request(
                name,
                Some(&body["request"]),
                None,
                Some(body["code"].as_str().ok_or(BAD)?),
            )?
            .data);
    }
    if matches!(name, "setup" | "join" | "recover" | "password") {
        return client.start(name, body);
    }
    Ok(client
        .request(name, Some(&body), Some(&client.load()?), None)?
        .data)
}
fn task_args(command: &str, args: &[&str]) -> Result<(&'static str, Value)> {
    let (&id, args) = args.split_first().ok_or(BAD)?;
    let mut doc = json!({"task":number(id)?});
    let name = match command {
        "show" | "task" if args.is_empty() => "get_task_fields",
        "links" if args.is_empty() => "list_task_links",
        "assignments" if args.is_empty() => "get_task_assignments",
        "edit" | "update" | "assign" | "add" | "remove" => {
            let (name, revision, version, id) = match (command, args) {
                ("edit" | "update", [r, v, id @ ..]) => {
                    doc["patch"] = input()?;
                    ("change_task_fields", r, v, id)
                }
                ("assign", [r, v, patch, id @ ..]) => {
                    doc["patch"] = object(patch)?;
                    ("change_task_assignments", r, v, id)
                }
                ("add" | "remove", [kind, target, r, v, id @ ..]) => {
                    doc["action"] = json!(command);
                    doc["link"] = json!({"v":1,"kind":kind,"target":number(target)?});
                    ("change_task_link", r, v, id)
                }
                _ => return Err(BAD.into()),
            };
            let mutation = match id {
                [] => Uuid::new_v4(),
                [value] => uuid(&json!(value))?,
                _ => return Err(BAD.into()),
            };
            doc["mutation"] = json!(mutation);
            doc["revision"] = json!(number(revision)?);
            doc["version"] = json!(number(version)?);
            eprintln!("Mutation ID {mutation}");
            name
        }
        _ => return Err(BAD.into()),
    };
    Ok((name, doc))
}
fn workspace(client: &Client, cmd: &str, args: &[&str]) -> Result<Value> {
    let auth = client.load()?;
    let mut body = match cmd {
        "list" => json!({"action":"read","resource":"tasks"}),
        "read" if directory()["resources"].get(args[0]).is_some() => {
            json!({"action":"read","resource":args[0]})
        }
        "read" => return Err(BAD.into()),
        "preview-plan" if args[0].len() > 1 && args[0].starts_with('0') => return Err(BAD.into()),
        "preview-plan" => json!({"action":cmd,"task":number(args[0])?}),
        _ => {
            let mut body = input()?;
            body["action"] = json!(cmd);
            body
        }
    };
    if body
        .get("workspace")
        .is_some_and(|v| v != &auth.workspace.to_string())
    {
        return Err(BAD.into());
    }
    body["workspace"] = json!(auth.workspace);
    Ok(client
        .request("workspace", Some(&body), Some(&auth), None)?
        .data)
}
const RETIRED: &str = "VERITAS 7 retired task-only completion. Finish 6.4 jobs on the original host. For 7.0 jobs use vk api agent/status --stdin with the launch ticket.";
fn run(args: &[&str]) -> Result<()> {
    let (&cmd, args) = args.split_first().ok_or(BAD)?;
    let client = Client::new()?;
    let data = match (cmd, args) {
        ("automation:complete", _) => return Err(RETIRED.into()),
        ("login", [username]) if !username.is_empty() => {
            let raw = stdin(65536)?;
            let password = raw
                .strip_suffix("\r\n")
                .or_else(|| raw.strip_suffix('\n'))
                .unwrap_or(&raw);
            client.start("login", json!({"username":username,"password":password}))?;
            return Ok(());
        }
        ("logout", []) => return client.logout(),
        ("api", _) => api(&client, args)?,
        ("worker", ["once", "--stdin"]) => worker::once(&client)?,
        ("worker", ["serve", repository, scratch]) => worker::serve(&client, repository, scratch)?,
        ("status", []) => client.health()?,
        ("diagnostics", []) => client.diagnostics(),
        ("run", []) => {
            let auth = client.load()?;
            let mut body = input()?;
            if !matches!(
                body["action"].as_str(),
                Some("schedule" | "arm" | "webhook")
            ) || body
                .get("workspace")
                .is_some_and(|w| w != &auth.workspace.to_string())
            {
                return Err(BAD.into());
            }
            body["workspace"] = json!(auth.workspace);
            client
                .request("workflow/runs", Some(&body), Some(&auth), None)?
                .data
        }
        ("agent", ["wake", "--", command @ ..]) => return wake::serve(&client, command),
        ("mcp", ["--agent"]) => return mcp::serve_agent(&client),
        ("mcp", _)
            if args
                .iter()
                .all(|a| matches!(*a, "--tasks" | "--assignments")) =>
        {
            return mcp::serve(&client, &client.load()?, args);
        }
        ("list", [])
        | ("read", [_])
        | ("preview-plan", [_])
        | (
            "apply-plan" | "undo-plan" | "initialize" | "create" | "replace" | "archive"
            | "restore" | "backlog" | "board",
            [],
        ) => workspace(&client, cmd, args)?,
        (
            "links" | "show" | "task" | "assign" | "assignments" | "add" | "remove" | "edit"
            | "update",
            _,
        ) => {
            let auth = client.load()?;
            let (name, doc) = task_args(cmd, args)?;
            mcp::invoke(&client, &auth, name, doc)?
        }
        _ => return Err(BAD.into()),
    };
    println!("{data}");
    Ok(())
}
pub(super) fn main(args: &[OsString]) -> ExitCode {
    let args = args
        .iter()
        .map(|s| s.to_str().ok_or_else(|| Failure::from(BAD)))
        .collect::<Result<Vec<_>>>();
    match args.and_then(|args| run(&args)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("{}", error.message);
            if let Some(refusal) = &error.refusal {
                eprint!("Code: {}", refusal.code.as_str());
                if let Some(seconds) = refusal.retry_after {
                    eprint!(". Retry after {seconds} seconds");
                }
                if let Some(request) = refusal.request {
                    eprint!(". Server log reference: {request}");
                }
                eprintln!();
            }
            ExitCode::from(if error.status == 409 { 3 } else { 1 })
        }
    }
}
