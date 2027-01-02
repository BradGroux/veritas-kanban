use std::collections::HashSet;

use serde_json::{Map, Value, json};
use uuid::Uuid;

use super::{Error, array, at, length, trim, uuid};

const INVALID: Error = Error::Invalid("Check the workflow definition and editions.");
const MISSING: Error = Error::Invalid("Workflow edition unavailable.");

fn exact(object: &Value, names: &[&str]) -> bool {
    object.as_object().is_some_and(|map| {
        map.len() == names.len() && names.iter().all(|key| map.contains_key(*key))
    })
}

pub(crate) fn workflow_label(value: &Value) -> bool {
    value.as_str().is_some_and(|text| {
        !trim(text).is_empty() && length(text, 120) && !text.contains(['\r', '\n'])
    })
}

fn step_error(index: usize, message: &str) -> Error {
    Error::Input(format!("Step {} {message}", index + 1))
}

pub fn compile_workflow(def: &Value) -> Result<Vec<Value>, Error> {
    if !exact(def, &["name", "edition", "trigger", "steps"])
        || !workflow_label(&def["name"])
        || !at(&def["edition"]).is_some_and(|edition| (1..=1_000_000).contains(&edition))
        || !matches!(
            def["trigger"].as_str(),
            Some("manual" | "webhook" | "task" | "agent")
        )
    {
        return Err(Error::Invalid("Name the workflow and choose a trigger."));
    }
    let steps = def["steps"]
        .as_array()
        .filter(|steps| (1..=40).contains(&steps.len()))
        .ok_or(Error::Invalid("Use 1 to 40 steps."))?;
    let mut incoming = vec![None; steps.len()];
    incoming[0] = json!({"title":"text","units":"number","ready":"boolean"})
        .as_object()
        .cloned();
    let mut result = Vec::with_capacity(steps.len());

    for (index, step) in steps.iter().enumerate() {
        let mut values = incoming[index]
            .take()
            .ok_or_else(|| step_error(index, "is unreachable."))?;
        result.push(Value::Object(values.clone()));
        let kind = step["kind"].as_str().unwrap_or_default();
        let fields: &[&str] = match kind {
            "condition" => &["kind", "field", "equals", "yes", "no"],
            "approval" => &["kind", "label", "next"],
            "agent" => &["kind", "label", "field", "next", "retries"],
            "wait" => &["kind", "seconds", "next"],
            "result" => &["kind", "label", "field"],
            _ => return Err(step_error(index, "needs a valid action.")),
        };
        if !exact(step, fields) {
            return Err(step_error(index, "needs a valid action."));
        }
        let field_type = if fields.contains(&"field") {
            let key = step["field"]
                .as_str()
                .ok_or_else(|| step_error(index, "needs a value from every incoming path."))?;
            values
                .get(key)
                .and_then(Value::as_str)
                .ok_or_else(|| step_error(index, "needs a value from every incoming path."))?
        } else {
            ""
        };
        if fields.contains(&"label") && !workflow_label(&step["label"]) {
            return Err(step_error(index, "needs a name."));
        }
        match kind {
            "condition" => {
                let match_type = match field_type {
                    "text" => workflow_label(&step["equals"]),
                    "number" => step["equals"].as_f64().is_some_and(f64::is_finite),
                    "boolean" => step["equals"].is_boolean(),
                    _ => false,
                };
                if !match_type || step["yes"] == step["no"] {
                    return Err(step_error(
                        index,
                        "needs a matching value and two different paths.",
                    ));
                }
                route(index, &step["yes"], &values, &mut incoming)?;
                route(index, &step["no"], &values, &mut incoming)?;
                continue;
            }
            "result" => continue,
            "wait" if !at(&step["seconds"]).is_some_and(|time| (1..=3600).contains(&time)) => {
                return Err(step_error(index, "must wait between 1 and 3600 seconds."));
            }
            "agent" => {
                if !at(&step["retries"]).is_some_and(|retries| retries <= 3) {
                    return Err(step_error(index, "allows up to three retries."));
                }
                values.insert(format!("reply{}", index + 1), json!("text"));
            }
            _ => {}
        }
        route(index, &step["next"], &values, &mut incoming)?;
    }
    Ok(result)
}

fn route(
    index: usize,
    value: &Value,
    fields: &Map<String, Value>,
    incoming: &mut [Option<Map<String, Value>>],
) -> Result<(), Error> {
    let next = at(value)
        .filter(|next| *next > index && *next < incoming.len())
        .ok_or_else(|| step_error(index, "needs a later destination."))?;
    if let Some(observed) = &mut incoming[next] {
        observed.retain(|key, value| fields.get(key) == Some(value));
    } else {
        incoming[next] = Some(fields.clone());
    }
    Ok(())
}

fn record_id(record: &Value) -> Option<Uuid> {
    let id = uuid(&record["id"])?;
    if id.get_version_num() == 4
        && id.get_variant() == uuid::Variant::RFC4122
        && record["id"].as_str() == Some(id.to_string().as_str())
    {
        Some(id)
    } else {
        None
    }
}

/// Check the same saved definition format at every Library and backup entry point.
pub fn valid_workflow_record(record: &Value) -> bool {
    exact(record, &["id", "archived", "editions"])
        && record["archived"].is_boolean()
        && record_id(record).is_some()
        && record["editions"].as_array().is_some_and(|editions| {
            (1..=50).contains(&editions.len())
                && editions.iter().enumerate().all(|(i, definition)| {
                    at(&definition["edition"]) == Some(i + 1)
                        && compile_workflow(definition).is_ok()
                })
        })
}

pub(super) fn validate(old: &Value, next: &Value) -> Result<(), Error> {
    let workflows = array(next, "workflows")?;
    if workflows.len() > 100 {
        return Err(INVALID);
    }
    let mut ids = HashSet::new();
    for record in workflows {
        if !exact(record, &["id", "archived", "editions"]) || !record["archived"].is_boolean() {
            return Err(INVALID);
        }
        if !ids.insert(record_id(record).ok_or(INVALID)?) {
            return Err(Error::Invalid("Workflow identifiers must be unique."));
        }
        let editions = array(record, "editions")?;
        if !(1..=50).contains(&editions.len()) {
            return Err(INVALID);
        }
        for (index, edition) in editions.iter().enumerate() {
            if at(&edition["edition"]) != Some(index + 1) {
                return Err(INVALID);
            }
            compile_workflow(edition)?;
        }
    }
    for earlier in array(old, "workflows")? {
        let next = workflows
            .iter()
            .find(|record| record["id"] == earlier["id"]);
        if !next.is_some_and(|record| {
            array(record, "editions")
                .unwrap_or_default()
                .starts_with(array(earlier, "editions").unwrap_or_default())
        }) {
            return Err(Error::Changed(
                "Workflow editions changed. Reload and try again.",
            ));
        }
    }
    Ok(())
}

pub fn workflow_edition(board: &Value, id: Uuid, version: Option<usize>) -> Result<Value, Error> {
    let selected = array(board, "workflows")?
        .iter()
        .find(|record| record_id(record) == Some(id))
        .ok_or(MISSING)?;
    let editions = array(selected, "editions")?;
    if version.is_none() && selected["archived"] == true {
        return Err(MISSING);
    }
    editions
        .get(
            version
                .unwrap_or(editions.len())
                .checked_sub(1)
                .ok_or(MISSING)?,
        )
        .cloned()
        .ok_or(MISSING)
}
