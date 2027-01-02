use super::*;

fn millis(utc: &str) -> i64 {
    utc.parse::<jiff::Timestamp>().unwrap().as_millisecond()
}

fn schedule(board: &mut Value, kind: &str, first: i64, extra: Value) {
    let mut request = json!({
        "action":"add","project":0,"kind":kind,"title":"Review","frequency":"daily","next":first
    });
    request
        .as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    let id = Uuid::from_u128(1 + board["recurring"].as_array().map_or(0, Vec::len) as u128);
    configure(board, &request, 0, first, id).unwrap();
}

use uuid::Uuid;

#[test]
fn personal_transfer_validates_exact_groups_and_confirms_role() {
    let mut choices = defaults();
    choices["highlight"] = json!(2);
    choices["boardDefaults"]["layout"] = json!("list");
    let mut request = json!({
        "actor":"person","role":"viewer","operation":"import","confirmed":true,
        "file":{"format":"veritas-settings","version":1,"settings":choices}
    });
    assert_eq!(transfer("person", "viewer", &request), Ok(choices));
    assert_eq!(
        transfer("person", "member", &request).unwrap_err().status,
        403
    );
    request["file"]["settings"]["boardDefaults"]["privateDraft"] = json!("secret");
    assert_eq!(
        transfer("person", "viewer", &request).unwrap_err().status,
        400
    );
    request["operation"] = json!("reset");
    request["file"] = Value::Null;
    assert_eq!(
        transfer("person", "viewer", &request).unwrap_err().status,
        400
    );
    request.as_object_mut().unwrap().remove("file");
    assert_eq!(transfer("person", "viewer", &request), Ok(defaults()));
}

#[test]
fn chicago_clock_matches_spring_gap_and_autumn_fold() {
    let roles = ["owner".to_string()];
    let mut board = json!({"projects":["Trial"],"tasks":[],"messages":[]});
    schedule(
        &mut board,
        "task",
        millis("2026-03-07T08:30Z"),
        json!({"zone":"America/Chicago"}),
    );
    for instant in [
        "2026-03-07T08:30Z",
        "2026-03-08T08:30Z",
        "2026-03-09T07:30Z",
    ] {
        let at = millis(instant);
        assert_eq!(board["recurring"][0]["next"], at);
        assert!(run_due(&mut board, &roles, at).unwrap());
        assert!(!run_due(&mut board, &roles, at).unwrap());
    }
    assert_eq!(
        board["tasks"][0]["events"][0][2],
        "2026-03-09T07:30:00.000Z"
    );
    let mut board = json!({"projects":["Trial"],"tasks":[],"messages":[]});
    schedule(
        &mut board,
        "task",
        millis("2026-10-31T06:30Z"),
        json!({
            "zone":"America/Chicago","until":millis("2026-11-02T06:00Z")
        }),
    );
    assert!(run_due(&mut board, &roles, millis("2026-10-31T06:30Z")).unwrap());
    assert_eq!(board["recurring"][0]["next"], millis("2026-11-01T06:30Z"));
    assert!(run_due(&mut board, &roles, millis("2026-11-01T06:30Z")).unwrap());
    assert!(!run_due(&mut board, &roles, millis("2026-11-01T07:30Z")).unwrap());
    assert_eq!(board["recurring"][0]["paused"], true);
}

#[test]
fn skipped_runs_keep_budget_and_queue_requires_a_falling_sample() {
    let mut board = json!({"projects":["Trial"],"tasks":[],"messages":[]});
    let first = millis("2026-05-07T10:00Z");
    let roles = ["admin".to_string()];
    schedule(
        &mut board,
        "task",
        first,
        json!({"overlap":"skip","missed":"skip","budget":2}),
    );
    schedule(&mut board, "queue", first, json!({"stage":0,"threshold":1}));
    assert!(run_due(&mut board, &roles, first + 60_000).unwrap());
    assert_eq!(board["recurring"][0]["budget"], 2);
    assert!(board["tasks"].as_array().unwrap().is_empty());
    let next = board["recurring"][0]["next"].as_i64().unwrap();
    assert!(run_due(&mut board, &roles, next).unwrap());
    assert_eq!(board["recurring"][0]["budget"], 1);
    assert_eq!(board["messages"], json!([]));
    assert!(run_due(&mut board, &roles, next).unwrap());
    assert!(!run_due(&mut board, &roles, next).unwrap());
    assert_eq!(board["messages"].as_array().unwrap().len(), 1);
    let due = board["recurring"][0]["next"].as_i64().unwrap();
    assert!(run_due(&mut board, &roles, due).unwrap());
    assert_eq!(board["recurring"][0]["budget"], 1);
    assert_eq!(
        board["recurring"][0]["receipt"]["result"],
        "Skipped while the previous task is open"
    );
    board["tasks"][0]["s"] = json!(3);
    assert!(run_due(&mut board, &roles, due).unwrap());
    assert_eq!(board["recurring"][1]["triggered"], false);
    assert!(run_due(&mut board, &["viewer".to_string()], due).unwrap());
    assert!(
        board["recurring"]
            .as_array()
            .unwrap()
            .iter()
            .all(|rule| rule["paused"] == true)
    );
    assert!(!run_due(&mut board, &roles, due).unwrap());
}

#[test]
fn combined_update_keeps_private_text_out_and_honors_project_scope() {
    let at = millis("2026-06-12T10:00Z");
    let mut board = json!({
        "projects":["Trial","Launch","Other"],"messages":[],
        "tasks":[{"id":1,"p":0,"s":2,"costCents":105,"title":"private"},
            {"id":2,"p":1,"s":2,"costCents":0,"block":"private"},
            {"id":3,"p":2,"s":2,"costCents":900},{"id":4,"p":1,"s":0}]
    });
    let roles = ["owner".to_string()];
    schedule(
        &mut board,
        "update",
        at,
        json!({"include":[1],"audience":"Leadership","days":7}),
    );
    assert!(run_due(&mut board, &roles, at).unwrap());
    let task = &board["tasks"][0];
    assert_eq!(
        task["links"],
        json!([{"v":1,"kind":"related","target":1},{"v":1,"kind":"related","target":2}])
    );
    let text = task["output"].as_str().unwrap();
    for phrase in [
        "Combined totals for 2 projects",
        "2 awaiting review",
        "USD 1.05",
        "unknown costs · 1",
    ] {
        assert!(text.contains(phrase), "{text}");
    }
    assert!(!text.contains("private"));
    board["archived"] = json!([1]);
    assert!(run_due(&mut board, &roles, at).unwrap());
    assert_eq!(board["recurring"][0]["paused"], true);
}

#[test]
fn extended_years_match_browser_zone_anchors_and_next_instants() {
    // Standalone configure(add), then configure(resume) at the first instant.
    for (zone, first, anchor, next, stamp) in [
        (
            "America/Chicago",
            253402268400000_i64,
            32400000,
            253402354800000_i64,
            "9999-12-31T15:00:00.000Z",
        ),
        (
            "America/New_York",
            253408375800123,
            9000123,
            253408462200123,
            "+010000-03-11T07:30:00.123Z",
        ),
        (
            "America/New_York",
            253429018200005,
            5400005,
            253429108200005,
            "+010000-11-05T05:30:00.005Z",
        ),
        (
            "Australia/Lord_Howe",
            266048725500002,
            9900002,
            266048811900002,
            "+010400-09-30T15:45:00.002Z",
        ),
        (
            "Asia/Kathmandu",
            8639999011243000,
            68743000,
            8639999097643000,
            "+275760-09-01T13:20:43.000Z",
        ),
    ] {
        let mut board = json!({"projects":["Trial"],"tasks":[],"messages":[]});
        schedule(&mut board, "task", first, json!({"zone":zone}));
        assert_eq!(board["recurring"][0]["anchor"], anchor);
        let roles = ["owner".into()];
        assert!(run_due(&mut board, &roles, first).unwrap());
        assert_eq!(board["recurring"][0]["next"], next);
        assert_eq!(board["tasks"][0]["events"][0][2], stamp);
        assert!(!run_due(&mut board, &roles, first).unwrap());
    }
}

#[test]
fn recurring_agents_check_capacity_on_each_tick_and_never_launch_work() {
    let now = millis("2026-03-07T08:30Z");
    let roles = ["owner".to_owned()];
    let routes = ["Veritas".to_owned()];
    let mut board = json!({"projects":["Trial"],"tasks":[],"messages":[],"helperProfiles":[
        {"project":0,"key":"Veritas","maxOpen":1,"suspended":false,"budgetHold":false}
    ]});
    let request = json!({"action":"add","project":0,"kind":"task","title":"Review","frequency":"daily","next":now,"executor":"Veritas"});
    let first = Uuid::from_u128(1);
    assert!(configure(&mut board, &request, 0, now, first).is_err());
    for id in [first, Uuid::from_u128(2)] {
        configure_with_agents(&mut board, &request, 0, now, id, &routes).unwrap();
    }
    let mut lost = board.clone();
    run_due(&mut lost, &roles, now).unwrap();
    assert_eq!(lost["tasks"], json!([]));
    assert_eq!(
        lost["recurring"][0]["receipt"]["result"],
        "Skipped · Agent unavailable"
    );
    let mut demoted = board.clone();
    run_due_with_agents(&mut demoted, &["admin".to_owned()], now, &routes).unwrap();
    assert_eq!(demoted["tasks"], json!([]));
    assert_eq!(demoted["recurring"][0]["paused"], true);
    let resume = json!({"action":"resume","id":first});
    assert!(configure(&mut demoted, &resume, 0, now, first).is_err());
    for (field, reason) in [
        ("budgetHold", "Skipped · Budget on hold"),
        ("suspended", "Skipped · Suspended in this project"),
    ] {
        let mut held = board.clone();
        held["helperProfiles"][0][field] = json!(true);
        run_due_with_agents(&mut held, &roles, now, &routes).unwrap();
        assert_eq!(held["tasks"], json!([]));
        assert_eq!(held["recurring"][0]["receipt"]["result"], reason);
    }
    assert!(run_due_with_agents(&mut board, &roles, now, &routes).unwrap());
    assert!(!run_due_with_agents(&mut board, &roles, now, &routes).unwrap());
    assert_eq!(board["tasks"].as_array().unwrap().len(), 1);
    assert_eq!(board["tasks"][0]["executor"], "Veritas");
    assert_eq!(
        board["recurring"][0]["receipt"]["result"],
        "Assigned VK-1 to Veritas · Start manually"
    );
    assert_eq!(
        board["recurring"][1]["receipt"]["result"],
        "Skipped · At project workload limit"
    );
}
