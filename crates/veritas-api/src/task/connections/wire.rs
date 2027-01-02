use super::*;

const PREFIX: &str = "/api/connections/caller/v1/";
pub(super) const BASE: &str = "/api/connections/caller";
const DOWNLOAD: &str = "attachment.download";

fn canonical_id(value: &str) -> Option<Uuid> {
    (value.len() == 36)
        .then(|| Uuid::parse_str(value).ok())
        .flatten()
}

fn integer(input: &Value, min: i64, max: i64) -> bool {
    input
        .as_f64()
        .is_some_and(|value| value.fract() == 0.0 && value >= min as f64 && value <= max as f64)
}

fn named(path: &str) -> Option<(&str, Option<Uuid>)> {
    let name = path.strip_prefix(PREFIX)?;
    if let Some(id) = name.strip_prefix("attachment.download/") {
        return Some((DOWNLOAD, Some(canonical_id(id)?)));
    }
    match name {
        "testReceipt" | "discover" | "project.summary" | "task.create" | "task.update"
        | "prd.generate" | "brief.review" | "demo.record" | "quorum.request" | "guide.generate"
        | "workflow.start" | "status" | "decision" | "attachment" | "attachment.link"
        | "cancel" | "history" | "next" | "ack" => Some((name, None)),
        _ => None,
    }
}

pub(super) fn path(name: &str) -> String {
    format!("{PREFIX}{name}")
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
                .and_then(canonical_id)
                .is_none()
        {
            return Err(SCHEMA);
        }
        let valid = match name {
            "history" => {
                input
                    .get("before")
                    .is_none_or(|v| integer(v, 0, 9007199254740991))
                    && input.get("limit").is_none_or(|v| integer(v, 1, 200))
            }
            "next" => input.get("cursor").is_none_or(Value::is_string),
            "ack" => {
                input.get("event").is_some_and(Value::is_string)
                    && input
                        .get("attempt")
                        .is_some_and(|v| integer(v, 1, 9007199254740991))
                    && input
                        .get("retryAfterMs")
                        .is_none_or(|v| integer(v, 0, 900000))
            }
            _ => true,
        };
        if !valid {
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
