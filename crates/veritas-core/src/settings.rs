//! Personal settings transfer and deterministic recurring-work rules.
mod recurrence;

pub use recurrence::{configure, configure_with_agents, pause, run_due, run_due_with_agents};

use crate::board::BoardError;
use serde_json::{Value, json};

pub fn transfer(actor: &str, role: &str, request: &Value) -> Result<Value, BoardError> {
    if !matches!(role, "owner" | "admin" | "member" | "reviewer" | "viewer")
        || request["actor"] != actor
        || request["role"] != role
    {
        return Err(BoardError {
            status: 403,
            message: "Your access changed. Reopen Settings.".into(),
        });
    }
    match request["operation"].as_str() {
        Some("reset") if request["confirmed"] == true && request.get("file").is_none() => {
            Ok(defaults())
        }
        Some("import") if request["confirmed"] == true => validate_file(&request["file"]),
        _ => Err(invalid("Confirm the settings change first.")),
    }
}

fn defaults() -> Value {
    json!({
        "dark":false,"systemTheme":false,"highlight":0,"notify":true,"hideDemos":false,
        "hideHelp":false,"boardDefaults":{
            "layout":"project","compact":false,"expanded":false,"due":true,"owner":true,
            "checks":true,"activity":true
        }
    })
}

fn matches_group(value: &Value, shape: &Value) -> bool {
    let Some(group) = value.as_object() else {
        return false;
    };
    let Some(keys) = shape.as_object().filter(|keys| keys.len() == group.len()) else {
        return false;
    };
    keys.keys().all(|key| {
        let field = &value[key];
        match key.as_str() {
            "boardDefaults" => matches_group(field, &shape[key]),
            "highlight" => field
                .as_f64()
                .is_some_and(|n| n.fract() == 0.0 && (0.0..6.0).contains(&n)),
            "layout" => matches!(field.as_str(), Some("project" | "cards" | "list")),
            _ => field.is_boolean(),
        }
    })
}

fn validate_file(file: &Value) -> Result<Value, BoardError> {
    if !file.as_object().is_some_and(|map| map.len() == 3)
        || file["format"] != "veritas-settings"
        || file["version"].as_f64() != Some(1.0)
        || !matches_group(&file["settings"], &defaults())
    {
        return Err(invalid(
            "Choose an unmodified Veritas settings file (version 1).",
        ));
    }
    Ok(file["settings"].clone())
}

fn invalid(message: &str) -> BoardError {
    BoardError {
        status: 400,
        message: message.into(),
    }
}

#[cfg(test)]
mod tests;
