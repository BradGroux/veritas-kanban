//! Line-delimited JSON-RPC. Only tools negotiated at process start can call
//! their fixed endpoints. The client never accepts a URL or session override.
use super::*;
use std::io::{BufRead, Write};
fn exact(doc: &Value, keys: &[&str]) -> bool {
    doc.as_object()
        .is_some_and(|m| m.len() == keys.len() && keys.iter().all(|k| m.contains_key(*k)))
}
fn index(v: &Value) -> bool {
    v.as_u64().is_some_and(|n| n <= MAX)
}
fn valid_patch(doc: &Value, assign: bool) -> bool {
    doc.as_object().is_some_and(|m| {
        !m.is_empty()
            && m.iter().all(|(k, v)| match (assign, k.as_str()) {
                (true, "owner" | "reviewer") => v.is_null() || uuid(v).is_ok(),
                (true, "watchers") => v
                    .as_array()
                    .is_some_and(|a| a.iter().all(|v| uuid(v).is_ok())),
                (false, "title") => v.as_str().is_some_and(|s| {
                    !s.trim().is_empty() && s.trim().encode_utf16().count() <= 500
                }),
                (false, "desc") => v
                    .as_str()
                    .is_some_and(|s| s.encode_utf16().count() <= 16000),
                (false, "date") => v.as_str().is_some_and(|s| {
                    s.is_empty()
                        || s.len() == 10
                            && time::Date::parse(
                                s,
                                &time::format_description::well_known::Iso8601::DEFAULT,
                            )
                            .is_ok()
                }),
                _ => false,
            })
    })
}
pub(super) fn invoke(client: &Client, auth: &Session, name: &str, mut doc: Value) -> Result<Value> {
    if !index(&doc["task"]) {
        return Err(INVALID.into());
    }
    let (path, action) = match name {
        "list_task_links" => ("links", "list"),
        "get_task_assignments" => ("assignments", "list"),
        "get_task_fields" => ("tasks", "list"),
        "change_task_assignments" => ("assignments", "assign"),
        "change_task_fields" => ("tasks", "edit"),
        "change_task_link" => ("links", "link"),
        _ => return Err(INVALID.into()),
    };
    let ok = if action == "list" {
        exact(&doc, &["task"])
    } else {
        index(&doc["revision"])
            && index(&doc["version"])
            && uuid(&doc["mutation"]).is_ok()
            && if action == "link" {
                let link = &doc["link"];
                exact(
                    &doc,
                    &["task", "revision", "version", "mutation", "action", "link"],
                ) && matches!(doc["action"].as_str(), Some("add" | "remove"))
                    && exact(link, &["v", "kind", "target"])
                    && link["v"] == 1
                    && matches!(
                        link["kind"].as_str(),
                        Some("dependsOn" | "related" | "verifies")
                    )
                    && index(&link["target"])
            } else {
                exact(&doc, &["task", "revision", "version", "mutation", "patch"])
                    && valid_patch(&doc["patch"], action == "assign")
            }
    };
    if !ok {
        return Err(INVALID.into());
    }
    doc["workspace"] = json!(auth.workspace);
    if action != "link" {
        doc["action"] = json!(action);
    }
    if let Some(title) = doc["patch"]["title"].as_str() {
        doc["patch"]["title"] = json!(title.trim());
    }
    Ok(client.request(path, Some(&doc), Some(auth), None)?.data)
}
#[derive(PartialEq)]
enum Phase {
    Start,
    Negotiated,
    Ready,
}
type Call<'a> = &'a dyn Fn(&str, Value) -> Result<Value>;
fn message(call: Call<'_>, tools: &[Value], phase: &mut Phase, line: &[u8]) -> Option<Value> {
    let Ok(msg) = serde_json::from_slice::<Value>(line) else {
        return Some(json!({"id":null,"error":{"code":-32700,"message":"Parse error"}}));
    };
    let id = &msg["id"];
    if msg["jsonrpc"] != "2.0"
        || !msg["method"].is_string()
        || (msg.get("id").is_some() && !id.is_string() && !id.is_i64())
    {
        return Some(json!({"id":null,"error":{"code":-32600,"message":"Invalid request"}}));
    }
    let method = msg["method"].as_str()?;
    if msg.get("id").is_none() {
        if method == "notifications/initialized" && *phase == Phase::Negotiated {
            *phase = Phase::Ready;
        }
        return None;
    }
    let reject =
        |code: i64, reason: &str| Some(json!({"id":id,"error":{"code":code,"message":reason}}));
    let params = &msg["params"];
    let result = match method {
        "ping" => json!({}),
        "initialize" if *phase == Phase::Start => {
            if params["protocolVersion"].as_str().is_none_or(str::is_empty) {
                return reject(-32602, "Missing protocol version");
            }
            *phase = Phase::Negotiated;
            json!({"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"veritas-task-links","version":"1.0.0"}})
        }
        _ if *phase != Phase::Ready => return reject(-32002, "Initialize the client first"),
        "tools/list" => json!({"tools":tools}),
        "tools/call" => {
            let Some(name) = params["name"]
                .as_str()
                .filter(|n| tools.iter().any(|t| t["name"] == *n))
            else {
                return reject(-32602, "Unknown tool");
            };
            match call(name, params["arguments"].clone()) {
                Ok(value) => {
                    json!({"content":[{"type":"text","text":value.to_string()}],"structuredContent":value})
                }
                Err(e) if e.message == INVALID => return reject(-32602, INVALID),
                Err(e) => {
                    let mut failed = json!({"isError":true,"content":[{"type":"text","text":if e.status==0{"Workspace unavailable."}else{&e.message}}]});
                    if let Some(refusal) = &e.refusal {
                        let detail = refusal.json(&e.message);
                        // Some clients only show the model the text.
                        if refusal.comments.is_some() {
                            failed["content"][0]["text"] = json!(detail.to_string());
                        }
                        failed["structuredContent"] = detail;
                    }
                    failed
                }
            }
        }
        _ => return reject(-32601, "Unknown method"),
    };
    Some(json!({"id":id,"result":result}))
}
pub(super) fn serve(client: &Client, auth: &Session, flags: &[&str]) -> Result<()> {
    let mut tools: Vec<Value> =
        serde_json::from_str(include_str!("tools.json")).map_err(|_| BAD)?;
    tools.retain(|tool| {
        let name = tool["name"].as_str().unwrap_or("");
        name.contains("link")
            || (name.contains("assignments") && flags.contains(&"--assignments"))
            || (name.contains("fields") && flags.contains(&"--tasks"))
    });
    run(&tools, &|name, doc| invoke(client, auth, name, doc))
}
/// Serve one agent's token. It only lists the tools that token allows.
pub(super) fn serve_agent(client: &Client) -> Result<()> {
    let code = transport::agent_token()?;
    let send = |action: &str, mut doc: Value| {
        if doc.is_null() {
            doc = json!({});
        }
        if !doc.is_object() {
            return Err(INVALID.into());
        }
        doc["action"] = json!(action);
        Ok(client
            .request("agent/tasks", Some(&doc), None, Some(&code))?
            .data)
    };
    let access = send("access", json!({}))?;
    let allowed = access["permissions"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let mut tools: Vec<Value> =
        serde_json::from_str(include_str!("agent-tools.json")).map_err(|_| BAD)?;
    tools.retain_mut(|tool| {
        let permission = tool["permission"].take();
        tool.as_object_mut()
            .is_some_and(|tool| tool.remove("permission").is_some())
            && (permission.is_null() || allowed.contains(&permission))
    });
    run(&tools, &|name, doc| {
        let action = match name {
            "get_access" => "access",
            "get_inbox" => "inbox",
            "acknowledge_inbox" => "acknowledge",
            "list_tasks" => "list",
            "search_tasks" => "search",
            "get_task" => "get",
            "create_task" => "create",
            "add_comment" => "comment",
            _ => return Err(INVALID.into()),
        };
        send(action, doc)
    })
}
fn run(tools: &[Value], call: Call<'_>) -> Result<()> {
    let mut phase = Phase::Start;
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    let mut line = Vec::new();
    loop {
        line.clear();
        if input
            .by_ref()
            .take(1048577)
            .read_until(b'\n', &mut line)
            .map_err(|_| BAD)?
            == 0
        {
            break;
        }
        if line.len() > 1048576 {
            return Err("Tool request exceeds 1 MiB.".into());
        }
        if let Some(mut reply) = message(call, tools, &mut phase, &line) {
            reply["jsonrpc"] = json!("2.0");
            writeln!(output, "{reply}")
                .and_then(|_| output.flush())
                .map_err(|_| "Could not send tool reply.")?;
        }
    }
    Ok(())
}
