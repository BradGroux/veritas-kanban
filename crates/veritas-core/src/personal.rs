//! Versioned, pure domain values shared by the Personal browser and Mac app.
//! The host owns browser sessions, IndexedDB writes and revision checks.
use crate::{board, migration, settings, workflow};
use serde_json::{Value, json};

pub const VERSION: u32 = 1;

pub fn failure(status: u16, message: &str) -> Value {
    json!({"version":VERSION,"ok":false,"error":{"status":status,"message":message}})
}

fn success(result: Value) -> Value {
    json!({"version":VERSION,"ok":true,"result":result})
}

pub fn dispatch(input: &Value) -> Value {
    if input["version"] != VERSION {
        return failure(409, "This Personal rule version is unavailable.");
    }
    let action = input["action"].as_str().unwrap_or_default();
    match action {
        "ping" => success(Value::Null),
        "settings.transfer" => {
            let actor = &input["actor"];
            let (Some(id), Some(role)) = (actor["id"].as_str(), actor["role"].as_str()) else {
                return failure(403, "Your access changed. Reopen Settings.");
            };
            if role != "owner" {
                return failure(403, "Your access changed. Reopen Settings.");
            }
            match settings::transfer(id, role, &input["request"]) {
                Ok(result) => success(result),
                Err(error) => failure(error.status, &error.message),
            }
        }
        "board.links" => match board::validate_graph(&input["board"]) {
            Ok(()) => success(Value::Null),
            Err(error) => failure(error.status, &error.message),
        },
        "workflow.simulate" => {
            let Some(commands) = input["commands"].as_array() else {
                return failure(400, "Start a new preview.");
            };
            let commands = commands
                .iter()
                .map(|command| command.as_str().map(str::to_owned))
                .collect::<Option<Vec<_>>>();
            let Some(commands) = commands else {
                return failure(400, "Start a new preview.");
            };
            match workflow::simulate(
                &input["definition"],
                &input["event"],
                &input["access"],
                &commands,
            ) {
                Ok(result) => success(result),
                Err(error) => failure(error.status(), &error.to_string()),
            }
        }
        "work.transfer" => {
            let Some(destination) = input["destination"].as_str().filter(|id| !id.is_empty())
            else {
                return failure(400, "Choose the destination workspace.");
            };
            match migration::portable::plan(&input["board"], &input["file"], destination) {
                Ok(plan) => success(json!({"board":plan.data,"pairs":plan.pairs})),
                Err(error) => failure(error.status, &error.message),
            }
        }
        _ => failure(400, "Choose a supported Personal rule."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_boundary_returns_domain_values_and_rejects_unknown_requests() {
        assert_eq!(
            dispatch(&json!({"version":1,"action":"ping"})),
            success(Value::Null)
        );
        let actor = json!({"id":"fixture","role":"owner"});
        let choice = json!({"version":1,"action":"settings.transfer","actor":actor,
            "request":{"actor":"fixture","role":"owner","operation":"reset","confirmed":true}});
        let result = dispatch(&choice);
        assert_eq!(result["result"]["boardDefaults"]["layout"], "project");
        let mut invalid = choice.clone();
        invalid["request"]["actor"] = json!("different");
        assert_eq!(dispatch(&invalid)["error"]["status"], 403);
        invalid["version"] = json!(2);
        assert_eq!(dispatch(&invalid)["error"]["status"], 409);
        assert_eq!(
            dispatch(
                &json!({"version":1,"action":"board.links","board":{"tasks":[{"id":1,"parent":2}]}})
            )["error"]["status"],
            400
        );
        assert_eq!(
            dispatch(&json!({"version":1,"action":"save"}))["error"]["status"],
            400
        );
    }
}
