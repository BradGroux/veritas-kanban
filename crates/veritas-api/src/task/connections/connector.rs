//! An OpenAPI 2.0 definition of one hosted connection, for services such as
//! Power Automate that import a connector file.
//!
//! It starts from the published example, so both describe the same requests.
//! It lists only what this connection allows and never contains the key.

use super::*;

const EXAMPLE: &str = include_str!("../../../../../docs/v7/examples/local-actions.swagger.json");

pub(super) fn definition(host: &str, workspace: Uuid, grant: &Value) -> Result<Value, ApiError> {
    let action = grant["action"].as_str().ok_or(UNAVAILABLE)?;
    let mut doc: Value = serde_json::from_str(EXAMPLE).map_err(|_| UNAVAILABLE)?;
    let caller = grant["caller"].as_str().unwrap_or_default();
    doc["info"]["title"] = json!("VERITAS requests");
    doc["info"]["description"] = json!(format!(
        "Requests {caller} can make in one VERITAS project. The workspace owner reviews changes."
    ));
    doc["host"] = json!(host);
    doc["schemes"] = json!(["https"]);
    let allowed: &[&str] = match action {
        "events.read" => &["discover", "next", "ack"],
        // These share their result in the status alone.
        "project.summary" | "brief.review" => &["discover", "status", "cancel", "history"],
        _ => &[
            "discover",
            "status",
            "decision",
            "attachment",
            "cancel",
            "history",
        ],
    };
    let tested = action == "project.summary" || grant.get("workflow").is_some();
    let paths = doc["paths"].as_object_mut().ok_or(UNAVAILABLE)?;
    paths.retain(|path, _| {
        let name = path.trim_start_matches('/');
        name == action || allowed.contains(&name) || (tested && name == "testReceipt")
    });
    for (path, item) in paths {
        let post = &mut item["post"];
        let parameters = post["parameters"].as_array_mut().ok_or(UNAVAILABLE)?;
        // A browser header. The hosted address refuses it.
        parameters.retain(|parameter| parameter["name"] != "Origin");
        let input = parameters
            .iter_mut()
            .find(|parameter| parameter["in"] == "body")
            .ok_or(UNAVAILABLE)?;
        let properties = &mut input["schema"]["properties"];
        fixed(&mut properties["workspace"], &json!(workspace));
        if path.trim_start_matches('/') == action {
            fixed(&mut properties["project"], &grant["project"]);
            fields(&mut properties["fields"], grant);
        }
    }
    Ok(doc)
}

/// Fill in a value that never changes and hide it from the person building a
/// flow. A hidden, required field needs a default.
fn fixed(property: &mut Value, value: &Value) {
    property["default"] = value.clone();
    property["x-ms-visibility"] = json!("internal");
}

fn fields(schema: &mut Value, grant: &Value) {
    let shared = |name: &str| {
        grant["fields"]
            .as_array()
            .is_some_and(|fields| fields.iter().any(|field| field == name))
    };
    if let Some(properties) = schema["properties"].as_object_mut() {
        properties.retain(|name, _| shared(name));
        if let Some(executor) = properties.get_mut("executor") {
            executor["enum"] = json!([grant["executor"]]);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn grant(action: &str, fields: &[&str]) -> Value {
        json!({"caller":"Fixture flow","action":action,"project":"3","fields":fields,"executor":"Veritas"})
    }

    fn names(doc: &Value) -> Vec<&str> {
        doc["paths"]
            .as_object()
            .unwrap()
            .keys()
            .map(|path| path.trim_start_matches('/'))
            .collect()
    }

    #[test]
    fn a_connector_lists_one_action_at_the_hosted_address() {
        let workspace = Uuid::new_v4();
        for action in [
            "task.create",
            "task.update",
            "prd.generate",
            "guide.generate",
            "quorum.request",
            "workflow.start",
            "brief.review",
            "project.summary",
        ] {
            let fields: &[&str] = if action == "task.create" {
                &["title", "revision"]
            } else {
                &["task", "revision"]
            };
            let doc =
                definition("apps.fixture.example", workspace, &grant(action, fields)).unwrap();
            assert_eq!(doc["swagger"], "2.0");
            assert_eq!(doc["host"], "apps.fixture.example");
            assert_eq!(doc["schemes"], json!(["https"]));
            assert_eq!(
                doc["securityDefinitions"]["Caller"]["name"],
                "X-Veritas-Caller"
            );
            let text = doc.to_string();
            assert!(text.len() < 1_000_000);
            assert!(!text.contains("127.0.0.1") && !text.contains("\"Origin\""));
            let listed = names(&doc);
            assert!(listed.contains(&action));
            let others = [
                "task.create",
                "task.update",
                "prd.generate",
                "guide.generate",
                "quorum.request",
                "workflow.start",
                "brief.review",
                "project.summary",
                "demo.record",
                "next",
                "ack",
            ];
            assert!(
                others
                    .iter()
                    .all(|name| *name == action || !listed.contains(name))
            );
            assert_eq!(listed.contains(&"testReceipt"), action == "project.summary");
            let body = &doc["paths"][format!("/{action}")]["post"]["parameters"][0]["schema"];
            assert_eq!(body["properties"]["workspace"]["default"], json!(workspace));
            assert_eq!(body["properties"]["project"]["default"], "3");
            let offered = body["properties"]["fields"]["properties"]
                .as_object()
                .unwrap();
            assert!(offered.keys().all(|name| fields.contains(&name.as_str())));
        }
        let mut chosen = grant("task.create", &["title", "revision", "executor"]);
        chosen["workflow"] = json!({"name":"Fixture"});
        let doc = definition("apps.fixture.example", workspace, &chosen).unwrap();
        let fields = &doc["paths"]["/task.create"]["post"]["parameters"][0]["schema"]["properties"]
            ["fields"];
        assert_eq!(fields["properties"]["executor"]["enum"], json!(["Veritas"]));
        assert!(names(&doc).contains(&"testReceipt"));
        let events = grant("events.read", &["task"]);
        let doc = definition("apps.fixture.example", workspace, &events).unwrap();
        let mut listed = names(&doc);
        listed.sort_unstable();
        assert_eq!(listed, ["ack", "discover", "next"]);
    }
}
