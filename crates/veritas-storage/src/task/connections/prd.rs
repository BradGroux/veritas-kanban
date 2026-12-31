//! Shape a requirements draft from explicitly granted planning fields.

use super::*;

const REQUIRED: &[&str] = &[
    "title",
    "revision",
    "audience",
    "problem",
    "promise",
    "exclusions",
    "failure",
    "outcome",
    "proof",
    "verifier",
];

pub(super) const LABELS: &[(&str, &str)] = &[
    ("audience", "Audience"),
    ("problem", "Problem"),
    ("promise", "Promise"),
    ("exclusions", "Exclusions"),
    ("evidence", "Evidence and date"),
    ("baseline", "Baseline"),
    ("limits", "Limits"),
    ("deadline", "Deadline"),
    ("failure", "What would count as failure?"),
    ("question", "Open decision"),
    ("answerer", "Who can answer?"),
    ("cost", "Cost"),
    ("impact", "User impact"),
    ("alternatives", "Alternatives"),
    ("recovery", "Recovery"),
    ("data", "Data ownership"),
    ("load", "Workload"),
    ("dependencies", "Dependencies"),
    ("compatibility", "Compatibility"),
    ("rollback", "Rollback"),
];

pub(super) fn permitted(key: &str) -> bool {
    REQUIRED.contains(&key) || LABELS.iter().any(|(field, _)| *field == key)
}

pub(super) fn grant(fields: &[String]) -> bool {
    fields.len() == LABELS.len() + 5
        && LABELS
            .iter()
            .all(|(field, _)| fields.iter().any(|key| key == field))
        && REQUIRED
            .iter()
            .all(|field| fields.iter().any(|key| key == field))
        && fields.iter().all(|key| permitted(key))
}

pub(super) fn normalize(
    fields: &mut std::collections::BTreeMap<String, String>,
) -> Result<(), TaskError> {
    if REQUIRED.iter().any(|key| !fields.contains_key(*key)) {
        return Err(INVALID);
    }
    for (key, value) in fields {
        if key == "revision" {
            safe_number(value)?;
            continue;
        }
        let limit = if key == "title" { 500 } else { 2000 };
        let text = value.trim();
        if !permitted(key) || text.is_empty() || text.encode_utf16().count() > limit {
            return Err(INVALID);
        }
        *value = text.to_owned();
    }
    Ok(())
}

pub(super) fn preview(fields: &Value) -> Value {
    let mut values = json!({});
    let mut sections = Vec::new();
    for &(key, label) in LABELS {
        let text = fields[key].as_str().unwrap_or_default();
        values[key] = json!(text);
        if !text.is_empty() {
            sections.push(json!({"title":label,"text":text}));
        }
    }
    for (key, label) in [
        ("outcome", "Outcome"),
        ("proof", "How to check it"),
        ("verifier", "Who will verify it?"),
    ] {
        sections.push(json!({"title":label,"text":fields[key]}));
    }
    let outcome = json!({"label":fields["outcome"],"proof":fields["proof"],"verifier":fields["verifier"],
        "targets":[],"proposal":"","change":""});
    json!({"sections":sections,"values":values,"outcomes":[outcome]})
}

pub(super) fn initial(tx: &Connection, actor: Uuid, plan: &Value) -> Result<Value, TaskError> {
    let slot = tx.query_row(
        "SELECT slot FROM preview_accounts WHERE id=?1",
        [actor.to_string()],
        |row| row.get::<_, i64>(0),
    )?;
    let mut outcomes = plan["outcomes"].as_array().ok_or(INVALID)?.clone();
    for outcome in &mut outcomes {
        outcome["id"] = json!(Uuid::new_v4());
        outcome["checkId"] = json!(Uuid::new_v4());
    }
    Ok(
        json!([{"kind":"draft","edition":1,"actor":slot,"workspace":workspace(tx)?,
        "values":plan["values"],"outcomes":outcomes}]),
    )
}
