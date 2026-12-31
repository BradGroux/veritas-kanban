//! Convert a registered event into the same reviewed proposal used by Caller.

use std::collections::{BTreeMap, HashSet};

use serde::Deserialize;

use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Source {
    #[serde(rename = "type")]
    kind: String,
    map: BTreeMap<String, String>,
}

fn name(value: &str) -> bool {
    let mut bytes = value.bytes();
    bytes.next().is_some_and(|b| b.is_ascii_alphabetic())
        && value.len() <= 64
        && bytes.all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
        && !matches!(
            value,
            "__proto__"
                | "constructor"
                | "toString"
                | "valueOf"
                | "hasOwnProperty"
                | "propertyIsEnumerable"
                | "isPrototypeOf"
                | "toLocaleString"
        )
}

pub(super) fn validate(source: &Value, fields: &[String]) -> bool {
    let Ok(source) = serde_json::from_value::<Source>(source.clone()) else {
        return false;
    };
    name(&source.kind)
        && source.map.len() == fields.len()
        && source.map.values().collect::<HashSet<_>>().len() == fields.len()
        && fields
            .iter()
            .all(|key| source.map.get(key).is_some_and(|value| name(value)))
}

fn event_id(value: &Value) -> Option<&str> {
    value.as_str().filter(|id| {
        (1..=100).contains(&id.len())
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b':' | b'-'))
    })
}

pub(super) fn reflected(tx: &Connection, key: &str) -> Result<bool, TaskError> {
    let key = key.strip_prefix("event:").unwrap_or(key);
    let Some((identity, seq)) = key.split_once('.') else {
        return Ok(false);
    };
    let (Ok(identity), Ok(seq)) = (Uuid::parse_str(identity), safe_number(seq)) else {
        return Ok(false);
    };
    if seq == 0 {
        return Ok(false);
    }
    let epoch: String = tx.query_row("SELECT epoch FROM preview_stream", [], |row| row.get(0))?;
    if identity.to_string() == epoch {
        return Ok(true);
    }
    Ok(tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM preview_connection_grants AS g,
             json_each(g.policy,'$.subscription.history') AS h
           WHERE g.id=?1 AND json_extract(h.value,'$.seq')=?2)",
        params![identity.to_string(), seq],
        |row| row.get(0),
    )?)
}

pub(super) fn proposal(
    tx: &Connection,
    grant: &Grant,
    input: &Value,
    now: i64,
) -> Result<Value, TaskError> {
    let source = grant
        .policy
        .extra
        .get("source")
        .ok_or(TaskError::Denied("Use a registered event source."))?;
    if !validate(source, &grant.policy.fields) || input.to_string().len() > 65536 {
        return Err(TaskError::Board(413, "Reduce the event to 64 KiB.".into()));
    }
    let source: Source = parse(source.clone())?;
    let event = &input["event"];
    if event.as_object().is_none_or(|fields| {
        fields
            .keys()
            .any(|key| !matches!(key.as_str(), "id" | "originalId" | "at" | "type" | "fields"))
    }) || event["type"] != source.kind
    {
        return Err(TaskError::InvalidInput(
            "Check the event ID and registered event type.",
        ));
    }
    let id = event_id(&event["id"]).ok_or(TaskError::InvalidInput(
        "Check the event ID and registered event type.",
    ))?;
    let original = event
        .get("originalId")
        .map(|value| {
            event_id(value).ok_or(TaskError::InvalidInput(
                "Check the event ID and registered event type.",
            ))
        })
        .transpose()?;
    if event["at"]
        .as_i64()
        .is_none_or(|at| now.abs_diff(at) > 300_000)
    {
        return Err(conflict(
            "Check the source clock. Resend the same event ID with a fresh timestamp.",
        ));
    }
    if let Some(original) = original
        && (reflected(tx, id)? || reflected(tx, original)?)
    {
        return Err(conflict(
            "This notification came from this workspace. Acknowledge it instead.",
        ));
    }
    let mut fields = json!({});
    let mut errors = Vec::new();
    let values = event["fields"].as_object().ok_or(TaskError::InvalidInput(
        "Send an object of named fields. Correct the fields and resend.",
    ))?;
    for field in values
        .keys()
        .filter(|field| !source.map.values().any(|value| value == *field))
    {
        errors.push(format!(
            "Unexpected field: {}",
            field.chars().take(64).collect::<String>()
        ));
    }
    for key in &grant.policy.fields {
        let field = &source.map[key];
        let Some(value) = values.get(field) else {
            errors.push(format!("Missing field: {field}"));
            continue;
        };
        let value = value.as_str().filter(|value| match key.as_str() {
            "title" => (1..=500).contains(&value.trim().encode_utf16().count()),
            "desc" => value.encode_utf16().count() <= 12000,
            "task" => safe_number(value).is_ok() && *value != "0",
            "revision" => safe_number(value).is_ok(),
            "executor" => {
                grant.policy.extra.get("executor").and_then(Value::as_str) == Some(*value)
            }
            _ => false,
        });
        if let Some(value) = value {
            fields[key] = json!(if key == "title" { value.trim() } else { value });
        } else {
            errors.push(format!("Invalid {key} in {field}."));
        }
    }
    if !errors.is_empty() {
        return Err(TaskError::Board(
            400,
            format!(
                "{} Correct the fields and resend.",
                errors.into_iter().take(8).collect::<Vec<_>>().join(" ")
            ),
        ));
    }
    Ok(
        json!({"request":{"key":format!("event:{}",original.unwrap_or(id)), "project":grant.policy.project,
        "action":grant.policy.action,"edition":grant.policy.edition,"fields":fields}}),
    )
}
