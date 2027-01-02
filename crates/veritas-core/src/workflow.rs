//! Pure workflows. Callers bind access and persist the returned state with a
//! revision check. This module never schedules, dispatches or calls providers.
mod exercise;
mod preview;

pub use exercise::{act_on_exercise, begin_exercise, compare_steps, finished, start_workflow_run};
pub use preview::{advance_preview, preview_impact, preview_key, simulate};

use serde_json::{Value, json};

use crate::library::{Error, compile_workflow};

const PREVIEW_CHANGED: Error = Error::Changed("Access, inputs or workflow changed. Preview again.");
const RUN_CHANGED: Error = Error::Changed("The run changed. Reopen it to see the latest step.");

fn array(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

fn index(value: &Value) -> Option<usize> {
    value
        .as_u64()
        .and_then(|number| usize::try_from(number).ok())
}

fn text(value: &Value) -> &str {
    value.as_str().unwrap_or("")
}

fn same(a: &Value, b: &Value) -> bool {
    match (a.as_f64(), b.as_f64()) {
        (Some(a), Some(b)) => a == b,
        _ => a == b,
    }
}

fn display(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Number(number) => number.as_f64().map_or_else(
            || number.to_string(),
            |number| ryu_js::Buffer::new().format_finite(number).to_owned(),
        ),
        _ => value.to_string(),
    }
}

fn exact_json(value: &Value) -> Vec<u8> {
    crate::migration::personal::json_bytes(value)
}

fn event_shape(event: &Value) -> Result<(), Error> {
    if event.as_object().is_some_and(|fields| fields.len() == 3)
        && super::library::workflow_label(&event["title"])
        && event["units"].as_f64().is_some_and(f64::is_finite)
        && event["ready"].is_boolean()
    {
        Ok(())
    } else {
        Err(Error::Invalid(
            "Enter an example title, number and readiness.",
        ))
    }
}

/// Project only the authorized task input. This never reads webhook payloads
/// or provider output. The caller scopes the task to the authorized workspace.
pub fn workflow_input(board: &Value, trigger: &str, task: &Value, project: i64) -> Option<Value> {
    if !crate::board::visible_task(board, task)
        || task["p"] != project
        || task["bin"].as_str().is_some_and(|bin| !bin.is_empty())
        || !matches!(trigger, "agent" | "webhook" | "task")
    {
        return None;
    }
    let ready = if trigger == "agent" {
        let notice = array(&task["agentNotices"]).last()?;
        let status = text(&notice["status"]);
        if notice["project"] != project || !matches!(status, "completed" | "failed") {
            return None;
        }
        status == "completed"
    } else {
        task["s"] == 2
    };
    let units = array(&task["checks"])
        .iter()
        .filter(|check| check[1] != true)
        .count();
    Some(json!({"title":task["title"],"units":units,"ready":ready}))
}

#[cfg(test)]
mod tests;
