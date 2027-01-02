use super::*;

fn headers(pairs: &[(&'static str, &str)]) -> HeaderMap {
    let mut headers = HeaderMap::new();
    for (name, value) in pairs {
        headers.append(*name, value.parse().unwrap());
    }
    headers
}

fn current(name: Option<&str>) -> Value {
    let mut params = json!({"_meta":{META_VERSION:MODERN,META_CLIENT:{}}});
    if let Some(name) = name {
        params["name"] = json!(name);
    }
    params
}

#[test]
fn each_protocol_version_is_recognized_from_matching_headers() {
    let code = |pairs: &[(&'static str, &str)], method: &str, params: &Value| {
        modern(&headers(pairs), method, params).map_err(|refusal| (refusal.0.as_u16(), refusal.1))
    };
    let none = json!({});
    let version = ("mcp-protocol-version", MODERN);
    let listing = ("mcp-method", "tools/list");
    let calling = ("mcp-method", "tools/call");
    let asked = current(None);
    let called = current(Some("get_access"));

    assert_eq!(code(&[], "initialize", &none), Ok(false));
    assert_eq!(code(&[], "tools/list", &none), Ok(false));
    for known in LEGACY {
        let sent = [("mcp-protocol-version", known)];
        assert_eq!(code(&sent, "tools/list", &none), Ok(false));
    }
    let strange = [("mcp-protocol-version", "1900-01-01")];
    assert_eq!(code(&strange, "tools/list", &none), Err((400, -32022)));

    assert_eq!(code(&[version, listing], "tools/list", &asked), Ok(true));
    assert_eq!(
        code(&[version, listing], "tools/list", &none),
        Err((400, -32602))
    );
    let mut partial = asked.clone();
    partial["_meta"]
        .as_object_mut()
        .unwrap()
        .remove(META_CLIENT);
    assert_eq!(
        code(&[version, listing], "tools/list", &partial),
        Err((400, -32602))
    );
    for wrong in [
        vec![listing],
        vec![version],
        vec![version, calling],
        vec![version, listing, listing],
        vec![("mcp-protocol-version", "2025-11-25"), listing],
    ] {
        assert_eq!(
            code(&wrong, "tools/list", &asked),
            Err((400, -32020)),
            "{wrong:?}"
        );
    }
    let mut future = asked.clone();
    future["_meta"][META_VERSION] = json!("2099-01-01");
    let sent = [("mcp-protocol-version", "2099-01-01"), listing];
    assert_eq!(code(&sent, "tools/list", &future), Err((400, -32022)));

    for (name, expected) in [
        ("get_access", Ok(true)),
        ("=?base64?Z2V0X2FjY2Vzcw==?=", Ok(true)),
        ("=?base64?!?=", Err((400, -32020))),
        ("propose_task", Err((400, -32020))),
    ] {
        let sent = [version, calling, ("mcp-name", name)];
        assert_eq!(code(&sent, "tools/call", &called), expected, "{name}");
    }
    assert_eq!(
        code(&[version, calling], "tools/call", &called),
        Err((400, -32020))
    );
}

#[test]
fn tools_cover_every_hosted_request_and_hide_what_the_key_decides() {
    let workspace = Uuid::new_v4();
    let names = |action: &str, fields: &[&str]| {
        let policy = json!({"caller":"Fixture","action":action,"project":"3","fields":fields});
        let tools = list("apps.fixture.example", workspace, &policy).unwrap();
        let text = json!(tools).to_string();
        assert!(!text.contains(&workspace.to_string()) && !text.contains("x-ms-"));
        for tool in &tools {
            let schema = &tool["inputSchema"];
            assert_eq!(schema["type"], "object");
            for fixed in ["workspace", "project"] {
                assert!(schema["properties"].get(fixed).is_none());
                assert!(
                    !schema["required"]
                        .as_array()
                        .unwrap()
                        .contains(&json!(fixed))
                );
            }
        }
        // Every path in the connector file has a tool, apart from the setup
        // check, which get_access answers.
        let doc = connector::definition("apps.fixture.example", workspace, &policy).unwrap();
        let paths = doc["paths"].as_object().unwrap();
        let expected = paths.keys().filter(|path| *path != "/testReceipt").count();
        assert_eq!(tools.len(), expected, "{action}");
        tools
            .iter()
            .map(|tool| tool["name"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>()
    };
    for (path, name, ..) in TOOLS.iter().filter(|tool| tool.0.contains('.')) {
        assert!(names(path, &["title", "task", "revision"]).contains(&(*name).to_owned()));
    }
    assert_eq!(
        names("events.read", &["task"]),
        ["get_access", "next_event", "confirm_event"]
    );
    assert_eq!(
        names("task.create", &["title", "revision"]),
        [
            "get_access",
            "propose_task",
            "get_request",
            "get_decision",
            "get_file",
            "cancel_request",
            "list_requests"
        ]
    );
    let policy = json!({"caller":"Fixture","action":"events.read","project":"3","fields":[]});
    let tools = list("apps.fixture.example", workspace, &policy).unwrap();
    let attempt = &tools[2]["inputSchema"]["properties"]["attempt"];
    assert_eq!(attempt["exclusiveMinimum"], 0);
    assert!(attempt.get("minimum").is_none());
}

#[test]
fn reviewers_get_two_tools_that_ask_for_every_reply_field() {
    let tools = review_tools();
    let names: Vec<_> = tools
        .as_array()
        .unwrap()
        .iter()
        .map(|t| &t["name"])
        .collect();
    assert_eq!(names, ["get_review", "answer_review"]);
    let schema = &tools[1]["inputSchema"];
    for field in [
        "attempt",
        "revision",
        "elapsedMs",
        "usage",
        "actualCents",
        "body",
    ] {
        assert!(schema["properties"][field].is_object(), "{field}");
    }
    let finding = &schema["properties"]["body"]["items"];
    let required = finding["required"].as_array().unwrap();
    assert_eq!(
        required.len(),
        finding["properties"].as_object().unwrap().len()
    );
}
