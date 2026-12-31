use super::*;

fn definition() -> Value {
    json!({"name":"Review stock","edition":1,"trigger":"task","steps":[
        {"kind":"condition","field":"units","equals":0,"yes":1,"no":5},
        {"kind":"agent","label":"Stock checker","field":"title","next":2,"retries":1},
        {"kind":"wait","seconds":10,"next":3},
        {"kind":"approval","label":"Sales lead","next":4},
        {"kind":"result","field":"reply2","label":"Plan"},
        {"kind":"result","field":"units","label":"Available"}
    ]})
}

fn event() -> Value {
    json!({"title":"Desk","units":0,"ready":true})
}

fn strings<const N: usize>(commands: [&str; N]) -> Vec<String> {
    commands.into_iter().map(str::to_owned).collect()
}

fn restored(value: &Value) -> Value {
    serde_json::from_str(&value.to_string()).unwrap()
}

#[test]
fn forecast_exactly_follows_each_branch_and_never_dispatches() {
    let flow = definition();
    let mut event = event();
    assert_eq!(
        preview_impact(&flow, &event).unwrap(),
        json!({
            "steps":[0,1,2,3,4],"agents":[{"step":1,"label":"Stock checker","field":"title"}],
            "reviewers":[{"step":3,"label":"Sales lead"}],"seconds":10,"expired":false
        })
    );
    event["units"] = json!(3.0);
    assert_eq!(
        preview_impact(&flow, &event).unwrap(),
        json!({
            "steps":[0,5],"agents":[],"reviewers":[],"seconds":0,"expired":false
        })
    );
    let result = simulate(&flow, &event, &json!("owner"), &[]).unwrap();
    assert_eq!(result["result"], 3.0);
    assert_eq!(result["trace"][1]["summary"], "Available · 3");
    event["units"] = json!(0.0);
    assert_eq!(
        simulate(&flow, &event, &json!("owner"), &[]).unwrap()["status"],
        "agent"
    );
}

#[test]
fn preview_replays_after_pause_without_duplicate_responses_and_rejects_changed_inputs() {
    let flow = definition();
    let event = event();
    let access = json!(["workspace", "owner", "editor"]);
    let original = advance_preview(None, &flow, &event, &access, "").unwrap();
    let mut preview = original.clone();
    for action in ["fail", "answer", "advance", "pause"] {
        preview = advance_preview(Some(&preview), &flow, &event, &access, action).unwrap();
    }
    assert_eq!(preview["state"]["status"], "paused");
    let paused = restored(&preview);
    preview = advance_preview(Some(&paused), &flow, &event, &access, "resume").unwrap();
    assert_eq!(preview["state"]["seconds"], 12);
    assert_eq!(preview["state"]["status"], "approval");
    preview = advance_preview(Some(&preview), &flow, &event, &access, "approve").unwrap();
    assert_eq!(
        preview["state"]["result"],
        "Example reply from Stock checker"
    );
    assert_eq!(
        array(&preview["state"]["trace"])
            .iter()
            .filter(|line| line["summary"] == "Received an example reply")
            .count(),
        1
    );
    assert!(advance_preview(Some(&preview), &flow, &event, &access, "approve").is_err());
    let mut changed = event.clone();
    changed["title"] = json!("Different");
    assert!(advance_preview(Some(&paused), &flow, &changed, &access, "resume").is_err());
    assert!(advance_preview(Some(&original), &flow, &event, &json!("viewer"), "answer").is_err());
    for (commands, status) in [
        (strings(["fail", "fail"]), "failed"),
        (strings(["answer", "advance", "reject"]), "rejected"),
        (strings(["cancel"]), "cancelled"),
    ] {
        assert_eq!(
            simulate(&flow, &event, &access, &commands).unwrap()["status"],
            status
        );
    }
    let mut slow = flow;
    slow["steps"][2]["seconds"] = json!(3600);
    assert_eq!(
        simulate(&slow, &event, &access, &strings(["answer", "advance"])).unwrap()["status"],
        "expired"
    );
}

#[test]
fn local_exercise_fences_clock_and_authority_before_each_step() {
    let flow = definition();
    let mut event = event();
    event["title"] = json!("  - [ ] Sweep");
    let access = json!(["workspace", "owner"]);
    let initial = advance_preview(None, &flow, &event, &access, "").unwrap();
    assert!(begin_exercise(&flow, &event, &access, &initial, 0, "fixture").is_err());
    let mut preview = initial;
    for action in ["answer", "advance", "approve"] {
        preview = advance_preview(Some(&preview), &flow, &event, &access, action).unwrap();
    }
    let run = begin_exercise(&flow, &event, &access, &preview, 1, "fixture").unwrap();
    assert_eq!(run["status"], "agent");
    assert!(act_on_exercise(&run, &json!("viewer"), "run", 2, None).is_err());
    assert_eq!(
        act_on_exercise(&run, &json!("viewer"), "cancel", 2, None).unwrap()["status"],
        "cancelled"
    );
    let run = restored(&act_on_exercise(&run, &access, "run", 2, None).unwrap());
    assert_eq!(run["status"], "wait");
    assert_eq!(run["due"], 10_002);
    assert_eq!(run["values"]["reply2"], "- [ ] Sweep");
    assert!(act_on_exercise(&run, &access, "continue", 10_001, None).is_err());
    let paused = restored(&act_on_exercise(&run, &access, "pause", 3, None).unwrap());
    assert_eq!(paused["resume"], "wait");
    let run = act_on_exercise(&paused, &access, "resume", 9_001, None).unwrap();
    let run = restored(&act_on_exercise(&run, &access, "continue", 10_002, None).unwrap());
    assert_eq!(run["status"], "approval");
    let expired = act_on_exercise(&run, &access, "approve", 3_600_001, None).unwrap();
    assert_eq!(expired["status"], "expired");
    let approved = act_on_exercise(&run, &access, "approve", 10_010, None).unwrap();
    assert_eq!(approved["status"], "complete");
    assert_eq!(approved["result"], "- [ ] Sweep");
    assert_eq!(
        compare_steps(&approved),
        "Steps matched. The result differs from the preview."
    );
    assert!(act_on_exercise(&approved, &access, "approve", 10_010, None).is_err());
    assert_eq!(
        array(&approved["trace"])
            .iter()
            .filter(|line| line["detail"] == "Approved locally")
            .count(),
        1
    );
}

#[test]
fn supplied_model_reply_is_data_and_only_pinned_task_fields_drive_triggers() {
    let flow = definition();
    let input = event();
    let access = json!(["workspace", "owner"]);
    let run = start_workflow_run(&flow, &input, &access, 0, "fixture", None).unwrap();
    let result = act_on_exercise(&run, &access, "run", 1, Some("Fixture reply")).unwrap();
    assert_eq!(result["values"]["reply2"], "Fixture reply");
    assert_eq!(
        result["trace"][2]["detail"],
        "Workspace model returned Fixture reply"
    );
    let board = json!({"projects":["First","Archived"],"archived":[1]});
    let task = json!({"title":"Approved fields","p":0,"s":2,"bin":"","desc":"Private details",
        "checks":[["First",true],["Second",false]],"agentNotices":[{"project":0,"status":"failed","trace":"private"}]});
    assert_eq!(
        workflow_input(&board, "webhook", &task, 0).unwrap(),
        json!({"title":"Approved fields","units":1,"ready":true})
    );
    assert_eq!(
        workflow_input(&board, "agent", &task, 0).unwrap()["ready"],
        false
    );
    assert!(workflow_input(&board, "manual", &task, 0).is_none());
    let mut archived = task;
    archived["p"] = json!(1);
    assert!(workflow_input(&board, "task", &archived, 1).is_none());
}

#[test]
fn library_record_and_simulation_use_the_same_definition_compiler() {
    let flow = definition();
    let mut record =
        json!({"id":"98716b37-8794-435c-ad78-00331013344c","archived":false,"editions":[flow]});
    assert!(crate::library::valid_workflow_record(&record));
    record["editions"][0]["steps"][0]["no"] = json!(4);
    assert!(!crate::library::valid_workflow_record(&record));
    assert!(preview_impact(&record["editions"][0], &event()).is_err());
}
