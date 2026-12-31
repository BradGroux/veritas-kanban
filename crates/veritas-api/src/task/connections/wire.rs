use super::*;

const PREFIX: &str = "/api/connections/caller/v1/";
const BASE: &str = "/api/connections/caller";
const DOWNLOAD: &str = "attachment.download";

fn named(path: &str) -> Option<(&str, Option<Uuid>)> {
    let name = path.strip_prefix(PREFIX)?;
    if let Some(id) = name.strip_prefix("attachment.download/") {
        return Some((DOWNLOAD, Some(Uuid::parse_str(id).ok()?)));
    }
    match name {
        "testReceipt" | "discover" | "project.summary" | "task.create" | "task.update"
        | "prd.generate" | "brief.review" | "demo.record" | "quorum.request" | "guide.generate"
        | "workflow.start" | "status" | "decision" | "attachment" | "attachment.link"
        | "cancel" | "history" | "next" | "ack" => Some((name, None)),
        _ => None,
    }
}

pub(in crate::task) fn caller_path(path: &str) -> bool {
    path == BASE || named(path).is_some()
}

pub(super) fn envelope(path: &str, input: Value) -> Result<Value, ApiError> {
    if path == BASE {
        return Ok(input);
    }
    let (name, link) = named(path).ok_or(SCHEMA)?;
    let input = input.as_object().ok_or(SCHEMA)?;
    let workspace = input
        .get("workspace")
        .and_then(Value::as_str)
        .filter(|v| !v.is_empty())
        .ok_or(SCHEMA)?;
    let mut result = json!({"workspace":workspace,"version":1,"command":name});
    let allowed = match name {
        "testReceipt" | "discover" => &[][..],
        "status" | "decision" | "attachment" | "attachment.link" | DOWNLOAD | "cancel" => &["job"],
        "history" => &["before", "limit"],
        "next" => &["cursor"],
        "ack" => &["event", "attempt", "retryAfterMs"],
        _ => &["project", "key", "fields"],
    };
    if input
        .keys()
        .any(|key| key != "workspace" && !allowed.contains(&key.as_str()))
    {
        return Err(SCHEMA);
    }
    if allowed == ["project", "key", "fields"] {
        let fields = input
            .get("fields")
            .filter(|fields| fields.is_object())
            .ok_or(SCHEMA)?;
        let key = input
            .get("key")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|key| !key.is_empty() && key.encode_utf16().count() <= 128)
            .ok_or(SCHEMA)?;
        let project = input
            .get("project")
            .and_then(Value::as_str)
            .filter(|v| {
                v.parse::<i64>()
                    .ok()
                    .is_some_and(|n| n >= 0 && n.to_string() == *v)
            })
            .ok_or(SCHEMA)?;
        result["command"] = json!("submit");
        result["request"] =
            json!({"key":key,"project":project,"action":name,"edition":"1","fields":fields});
    } else {
        if allowed == ["job"]
            && input
                .get("job")
                .and_then(Value::as_str)
                .and_then(|v| Uuid::parse_str(v).ok())
                .is_none()
        {
            return Err(SCHEMA);
        }
        for field in allowed {
            if let Some(value) = input.get(*field) {
                result[*field] = value.clone();
            }
        }
        if let Some(link) = link {
            result["linkId"] = json!(link);
        }
    }
    Ok(result)
}
