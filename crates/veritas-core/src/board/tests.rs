use super::*;

const NOW: i64 = 1_820_000_000_000;

fn people() -> Vec<Person> {
    ["owner", "member", "reviewer", "viewer"]
        .into_iter()
        .map(|role| Person {
            id: format!("{role}-id"),
            role: role.into(),
            username: role.into(),
        })
        .collect()
}

fn fixture() -> Value {
    let people = people();
    let board = apply(
        None,
        &json!({"action":"initialize","project":"Launch"}),
        &people,
        0,
        NOW,
    )
    .unwrap();
    let board = apply(
        Some(&board),
        &json!({"action":"create-project","name":"Delivery"}),
        &people,
        0,
        NOW,
    )
    .unwrap();
    let board = apply(
        Some(&board),
        &json!({"action":"create","title":"First","project":0}),
        &people,
        0,
        NOW,
    )
    .unwrap();
    apply(
        Some(&board),
        &json!({"action":"create","title":"Second","project":1}),
        &people,
        0,
        NOW,
    )
    .unwrap()
}

fn command(board: &Value, change: Value) -> Result<Value, BoardError> {
    apply(Some(board), &change, &people(), 0, NOW)
}

#[test]
fn quick_add_defaults_and_calendar_dates_follow_the_task_contract() {
    let board = fixture();
    let revised = command(
        &board,
        json!({"action":"create","title":"  Ship  ","project":0,
        "checks":["  Review evidence "],"date":"2028-02-29"}),
    )
    .unwrap();
    let view = task_fields(&revised, 3).unwrap();
    assert_eq!(view, json!({"title":"Ship","desc":"","date":"2028-02-29"}));
    let task = &revised["tasks"][0];
    assert_eq!(task["checks"], json!([["Review evidence", false]]));
    assert_eq!(
        (
            task["priority"].as_i64(),
            task["owner"].as_i64(),
            task["s"].as_i64()
        ),
        (Some(2), Some(-1), Some(0))
    );
    assert!(
        command(
            &board,
            json!({"action":"create","title":"Bad","project":0,"date":"2027-02-29"})
        )
        .is_err()
    );
    assert!(command(&board, json!({"action":"create","title":"  ","project":0})).is_err());
    assert_eq!(board["tasks"].as_array().unwrap().len(), 2);
}

#[test]
fn link_graph_denies_cycles_duplicates_and_new_links_to_archive() {
    let board = fixture();
    let linked = command(
        &board,
        json!({"action":"add","task":2,"link":{"v":1,"kind":"dependsOn","target":1}}),
    )
    .unwrap();
    assert_eq!(connections(&linked, 1).unwrap()[0]["label"], "Required by");
    assert_eq!(connections(&linked, 2).unwrap()[0]["title"], "First");
    assert_eq!(
        command(
            &linked,
            json!({"action":"add","task":1,"link":{"v":1,"kind":"dependsOn","target":2}})
        )
        .unwrap_err()
        .message,
        "This link would create a dependency cycle."
    );
    assert_eq!(
        command(&linked, json!({"action":"move","task":2,"stage":1}))
            .unwrap_err()
            .message,
        "Complete VK-1 first."
    );
    let archived = command(&linked, json!({"action":"archive","task":1})).unwrap();
    assert!(connections(&archived, 2).unwrap().is_empty());
    assert_eq!(connections(&archived, 1).unwrap_err().status, 404);
    assert_eq!(
        command(
            &archived,
            json!({"action":"add","task":2,"link":{"v":1,"kind":"related","target":1}})
        )
        .unwrap_err()
        .status,
        404
    );
    assert_eq!(archived["tasks"][0]["links"], linked["tasks"][0]["links"]);
    assert_eq!(
        command(&archived, json!({"action":"move","task":2,"stage":1})).unwrap()["tasks"][0]["s"],
        1
    );
}

#[test]
fn archived_data_keeps_attachment_order_and_server_deadline() {
    let mut board = fixture();
    board["tasks"][0]["sources"] = json!([{"name":"proof.txt","bytes":"YWJj"}]);
    let archived = command(&board, json!({"action":"archive","task":2})).unwrap();
    assert_eq!(archived["tasks"][0]["archivedAt"], NOW);
    let mut spoofed = archived.clone();
    spoofed["tasks"][0]["archivedAt"] = json!(NOW + 1);
    validate(Some(&archived), &mut spoofed, &people(), 0, NOW + 1).unwrap();
    assert_eq!(spoofed["tasks"][0]["archivedAt"], NOW);
    let restored = command(&archived, json!({"action":"restore","task":2,"project":0})).unwrap();
    assert_eq!(restored["tasks"][0]["p"], 0);
    assert_eq!(restored["tasks"][0]["bin"], "");
    assert!(restored["tasks"][0].get("archivedAt").is_none());
    assert_eq!(
        restored["tasks"][0]["sources"],
        board["tasks"][0]["sources"]
    );
    let expired = apply(
        Some(&archived),
        &json!({"action":"restore","task":2}),
        &people(),
        0,
        NOW + 30 * 86_400_000,
    );
    assert_eq!(
        expired.unwrap_err().message,
        "The recovery window has expired."
    );
    let mut changed = restored;
    changed["tasks"][0]["sources"] = json!([]);
    assert_eq!(
        validate(Some(&archived), &mut changed, &people(), 0, NOW)
            .unwrap_err()
            .message,
        "Keep archived attachments intact."
    );
}

#[test]
fn assignments_use_workspace_identity_and_eligible_slots() {
    let board = fixture();
    let assigned = command(
        &board,
        json!({"action":"assign","task":2,
        "patch":{"owner":"member-id","reviewer":"reviewer-id","watchers":["viewer-id"]}}),
    )
    .unwrap();
    let read = assignments(&assigned, 2, &people()).unwrap();
    assert_eq!(read["owner"], "member-id");
    assert_eq!(read["reviewer"], "reviewer-id");
    assert_eq!(read["watchers"], json!(["viewer-id"]));
    assert!(read["executor"].is_null());
    let invalid = command(
        &board,
        json!({"action":"assign","task":2,"patch":{"owner":"viewer-id"}}),
    )
    .unwrap_err();
    assert_eq!(invalid.message, "Choose an eligible workspace owner.");
    let invalid = command(
        &board,
        json!({"action":"assign","task":2,"patch":{"watchers":["someone-else"]}}),
    )
    .unwrap_err();
    assert_eq!(
        invalid.message,
        "Choose an active workspace member to watch this task."
    );
    assert_eq!(
        apply(
            Some(&board),
            &json!({"action":"assign","task":2,"patch":{"owner":null}}),
            &people(),
            3,
            NOW
        )
        .unwrap_err()
        .status,
        403
    );
}

#[test]
fn a_project_move_drops_only_mismatched_or_duplicate_private_pins() {
    let board = fixture();
    let moved = command(&board, json!({"action":"move","task":2,"project":0})).unwrap();
    let mut prefs = json!({"pins":[{"id":2,"p":1},{"id":1,"p":0},{"id":1,"p":0},
        {"id":2,"p":0}],"dark":true});
    assert!(prune_pins(&mut prefs, &moved));
    assert_eq!(
        prefs,
        json!({"pins":[{"id":1,"p":0},{"id":2,"p":0}],"dark":true})
    );
    let archived = command(&moved, json!({"action":"archive-project","project":1})).unwrap();
    assert!(command(&archived, json!({"action":"move","task":2,"project":1})).is_err());
    assert!(command(&archived, json!({"action":"restore-project","project":1})).is_ok());
}

#[test]
fn merge_keeps_latest_values_and_requires_selection_for_competing_titles() {
    let base = fixture();
    let mut draft = base.clone();
    draft["tasks"][0]["title"] = json!("My title");
    draft["tasks"][0]["watchers"] = json!(["member-id"]);
    draft["tasks"][0]["events"] = json!([[0, "Edited task", "clock", "activity"]]);
    let mut latest = base.clone();
    latest["tasks"][0]["title"] = json!("Latest title");
    latest["tasks"][0]["watchers"] = json!(["viewer-id"]);
    latest["tasks"][0]["priority"] = json!(3);
    let plan = reconcile(&base, &draft, &latest, 0).unwrap();
    assert_eq!(plan.changes.len(), 2);
    assert!(
        plan.changes
            .iter()
            .any(|choice| choice.fields == ["title"] && choice.conflict)
    );
    let watcher = plan
        .changes
        .iter()
        .position(|choice| choice.fields == ["watchers"])
        .unwrap();
    let selected = merge_selected(&latest, &plan, &[watcher]).unwrap();
    assert_eq!(selected["tasks"][0]["title"], "Latest title");
    assert_eq!(
        selected["tasks"][0]["watchers"],
        json!(["viewer-id", "member-id"])
    );
    assert_eq!(selected["tasks"][0]["priority"], 3);
    assert_eq!(selected["tasks"][0]["events"].as_array().unwrap().len(), 1);
    assert_eq!(
        merge_selected(&selected, &plan, &[watcher])
            .unwrap_err()
            .status,
        409
    );
}

#[test]
fn older_edits_retain_omitted_fields_without_reintroducing_explicit_clears() {
    let mut board = fixture();
    board["tasks"][0]["priority"] = json!(3);
    board["tasks"][0]["watchers"] = json!(["viewer-id"]);
    board["tasks"][0]["executor"] = json!("Veritas");
    let mut next = board.clone();
    next["tasks"][0].as_object_mut().unwrap().remove("priority");
    next["tasks"][0]["watchers"] = json!([]);
    next["tasks"][0]["executor"] = Value::Null;
    assert_eq!(
        preserve_omitted(Some(&board), &mut next, "member")
            .unwrap_err()
            .status,
        403
    );
    preserve_omitted(Some(&board), &mut next, "owner").unwrap();
    assert_eq!(next["tasks"][0]["priority"], 3);
    assert_eq!(next["tasks"][0]["watchers"], json!([]));
    assert!(next["tasks"][0]["executor"].is_null());
}

#[test]
fn typed_preferences_keep_workspace_and_inbox_state_out_of_the_save() {
    let old = json!({
        "dark":false, "notify":true, "views":[],
        "alerts":[1], "quiet":["updates"], "mutedTasks":[4],
        "notices":[{"task":1,"project":0,"reason":"mention"}],
        "defaultAgent":"Veritas", "taskDraft":{"title":"Before"},
        "avatar":"data:image/jpeg;base64,/9j/YQ==",
    });
    let submitted = json!({
        "dark":true,"notify":false,
        "views":[{"title":"Review","p":0,"view":6,"filter":-1,"tasks":3,"ownerRole":"owner"}],
        "boardDefaults":{"layout":"list","compact":true,"owner":false,"unexpected":true},
        "projectViews":{"0":{"layout":6,"stage":-1,"filter":3,"descending":false}},
        "productMode":{"selectedMode":"operations","dismissedHints":["welcome"],"lastSelectedAt":"2027-01-02"},
        "taskDraft":{"title":"Private draft","projectId":1},
        "pins":[{"id":1,"p":0,"role":"owner"}],
        "projects":["Never stored as a preference"],
        "alerts":[2],"notices":[],"quiet":[],"mutedTasks":[],
    });
    let result = preferences(&old, &submitted).unwrap();
    assert_eq!(result["taskDraft"], submitted["taskDraft"]);
    assert_eq!(result["productMode"], submitted["productMode"]);
    assert_eq!(result["projectViews"], submitted["projectViews"]);
    assert_eq!(
        result["boardDefaults"],
        json!({"layout":"list","compact":true,"owner":false})
    );
    assert!(result["views"][0].get("ownerRole").is_none());
    assert_eq!(result["pins"], json!([{"id":1,"p":0}]));
    for key in [
        "alerts",
        "notices",
        "quiet",
        "mutedTasks",
        "avatar",
        "defaultAgent",
    ] {
        assert_eq!(result[key], old[key], "{key}");
    }
    assert!(result.get("projects").is_none());
    let completed = preferences(&result, &json!({"dark":true,"notify":false,"views":[]})).unwrap();
    assert!(completed.get("taskDraft").is_none());
    assert!(completed.get("productMode").is_none());
    assert_eq!(completed["avatar"], old["avatar"]);
    assert_eq!(completed["notices"], old["notices"]);
}

#[test]
fn invalid_preference_edits_fail_without_overwriting_prior_values() {
    let old = json!({"dark":false,"notify":true,"views":[],"defaultAgent":"Veritas"});
    for data in [
        json!({"projectViews":{"01":{"layout":1}}}),
        json!({"projectViews":{"1":{"stage":4}}}),
        json!({"views":[{"title":"Bad","p":0,"view":7,"filter":-1}]}),
        json!({"avatar":"https://file.invalid/photo.jpg"}),
        json!({"productMode":{"selectedMode":"owner","dismissedHints":[]}}),
        json!({"pins":[{"id":1,"p":-1}]}),
        json!({"taskDraft":"Wrong shape"}),
    ] {
        assert_eq!(preferences(&old, &data).unwrap_err().status, 400);
    }
    assert_eq!(
        preferences(&old, &json!({"defaultAgent":"My harness"}))
            .unwrap_err()
            .status,
        403
    );
    assert_eq!(old["defaultAgent"], "Veritas");
}

#[test]
fn full_save_rejects_malformed_checklist_rows() {
    let board = fixture();
    for steps in [
        json!(["invalid"]),
        json!([["Review", "false"]]),
        json!([["Review", false, "unavailable"]]),
    ] {
        let mut next = board.clone();
        next["tasks"][0]["checks"] = steps;
        assert_eq!(
            validate(Some(&board), &mut next, &people(), 0, NOW)
                .unwrap_err()
                .message,
            "Check the task checklist."
        );
    }
    assert_eq!(board["tasks"][0]["checks"], json!([]));
}

#[test]
fn helper_preferences_respect_project_and_agent_scope() {
    let old = fixture();
    let mut profiles = old.clone();
    profiles["helperProfiles"] = json!([{"project":0,"key":"member-id","types":[0],"maxOpen":3,"suspended":false,"budgetHold":false,"limits":"No external work"}]);
    let validate = |before: &Value, after: &Value, role: &str| {
        assignments::validate(
            Some(before),
            after,
            &people(),
            role,
            TaskAgentAuthority::None,
        )
    };
    assert!(validate(&old, &profiles, "member").is_err());
    assert!(validate(&old, &profiles, "admin").is_ok());
    profiles["helperProfiles"][0]["key"] = json!("My harness");
    assert!(validate(&old, &profiles, "admin").is_err());
    assert!(validate(&old, &profiles, "owner").is_ok());
    let mut routed = profiles.clone();
    routed["tasks"][0]["executor"] = json!("My harness");
    assert!(validate(&profiles, &routed, "owner").is_err());
    profiles["helperProfiles"][0]["types"] = json!([0, 0]);
    assert!(validate(&old, &profiles, "owner").is_err());
}

#[test]
fn configured_local_agents_check_role_scope_and_workload() {
    let before = fixture();
    let mut assigned = before.clone();
    assigned["tasks"][0]["executor"] = json!("My harness");
    assigned["tasks"][0]["checks"] = json!([["Check results", false, "My harness"]]);
    let configured = ["My harness".to_owned(), "Pi".to_owned()];
    let local = TaskAgentAuthority::Local(&configured);
    let validate = |prior: &Value, next: &Value, role: &str, authority: TaskAgentAuthority<'_>| {
        assignments::validate(Some(prior), next, &people(), role, authority)
    };
    assert!(validate(&before, &assigned, "owner", local).is_ok());
    assert!(validate(&before, &assigned, "admin", local).is_err());
    assert!(validate(&before, &assigned, "owner", TaskAgentAuthority::None).is_err());
    assert!(validate(&assigned, &assigned, "member", TaskAgentAuthority::None).is_ok());

    for (field, value) in [
        ("executor", json!("Pi")),
        ("block", json!("Wait")),
        ("s", json!(3)),
    ] {
        let mut unavailable = assigned.clone();
        unavailable["tasks"][0][field] = value;
        assert!(validate(&before, &unavailable, "owner", local).is_err());
    }
    for (field, value) in [
        ("suspended", json!(true)),
        ("budgetHold", json!(true)),
        ("maxOpen", json!(1)),
    ] {
        let mut limited = assigned.clone();
        limited["tasks"][1]["p"] = json!(1);
        limited["tasks"][1]["checks"] = json!([["Routed", false, "My harness"]]);
        limited["helperProfiles"] = json!([{"project":1,"key":"My harness","types":[0],"maxOpen":3,"suspended":false,"budgetHold":false,"limits":""}]);
        limited["helperProfiles"][0][field] = value;
        assert!(
            validate(&before, &limited, "owner", local).is_err(),
            "{field}"
        );
    }
    let connection = TaskAgentAuthority::Connection(ConnectionExecutor {
        task: 2,
        project: 1,
        name: "My harness",
    });
    assert!(validate(&before, &assigned, "owner", connection).is_err());
    let mut new_task_only = assigned;
    new_task_only["tasks"][0]["checks"] = json!([]);
    let mut empty = before;
    empty["tasks"][0] = new_task_only["tasks"][1].clone();
    empty["tasks"].as_array_mut().unwrap().pop();
    assert!(validate(&empty, &new_task_only, "owner", connection).is_ok());
    new_task_only["tasks"][0]["checks"] = json!([["Check results", false, "My harness"]]);
    assert!(validate(&empty, &new_task_only, "owner", connection).is_err());
}

#[test]
fn both_review_decisions_bind_assignment_activity_work_and_checks() {
    use crate::planning::review_evidence;
    let people = people();
    let mut before = fixture();
    let task = &mut before["tasks"][0];
    task["s"] = json!(2);
    task["reviewer"] = json!(1);
    task["events"] = json!([[0, "Ready", "today", "comment"]]);
    let evidence = review_evidence(task);
    before["goalEvents"] = json!([{"kind":"record","task":before["tasks"][0]["id"]}]);
    for (label, stage) in [("Changes requested", 1), ("Approved", 3)] {
        let mut next = before.clone();
        let task = &mut next["tasks"][0];
        task["s"] = json!(stage);
        task["decision"] = json!(label);
        task["events"]
            .as_array_mut()
            .unwrap()
            .push(json!([1,label,"today","decision",evidence,{"product":0,"goalCount":1}]));
        let check = |board: &Value, slot| {
            commands::validate_completion(Some(&before), board, &people, slot)
        };
        check(&next, 1).unwrap();
        assert_eq!(check(&next, 0).unwrap_err().status, 403);
        let mut wrong = next.clone();
        wrong["tasks"][0]["events"][1][0] = json!(0);
        assert_eq!(check(&wrong, 0).unwrap_err().status, 403);
        for field in ["title", "reviewer"] {
            let mut changed = next.clone();
            changed["tasks"][0][field] = if field == "title" {
                json!("Other")
            } else {
                json!(0)
            };
            assert_eq!(check(&changed, 1).unwrap_err().status, 409);
        }
        let mut stale = next.clone();
        stale["tasks"][0]["events"][1][5] = Value::Null;
        assert_eq!(check(&stale, 1).unwrap_err().status, 409);
        let mut amended = next.clone();
        amended["goalEvents"][0]["run"] = json!("different");
        assert_eq!(check(&amended, 1).unwrap_err().status, 409);
        let mut removed = next.clone();
        removed["tasks"][0]["events"][0][1] = json!("Rewritten");
        assert!(check(&removed, 1).is_err());
        let mut missing = next.clone();
        missing["tasks"][0]["events"].as_array_mut().unwrap().pop();
        assert!(check(&missing, 1).is_err());
        if stage == 3 {
            let mut changed = next.clone();
            changed["tasks"][0]["title"] = json!("Other");
            assert!(commands::validate_completion(Some(&next), &changed, &people, 0).is_err());
        }
    }
}

#[test]
fn requirements_bind_existing_products_and_retain_their_history() {
    let people = people();
    let mut before = fixture();
    before["tasks"][0]["versions"] = json!(["First"]);
    before["tasks"][0]["output"] = json!("Second");
    let mut next = before.clone();
    next["tasks"][0]["versions"] = json!(["First", "Second"]);
    next["tasks"][0]["output"] = json!("Third");
    let check = |board: &Value| commands::validate_completion(Some(&before), board, &people, 0);
    for version in [json!(null), json!(1), json!(2), json!(3)] {
        next["tasks"][0]["requirements"] = json!([{"title":"Pricing","version":version}]);
        check(&next).unwrap();
    }
    for version in [
        json!(-1),
        json!(0),
        json!(4),
        json!("2"),
        json!(4294967297_i64),
    ] {
        let mut bad = next.clone();
        bad["tasks"][0]["requirements"][0]["version"] = version;
        assert_eq!(check(&bad).unwrap_err().status, 400);
    }
    for versions in [
        json!(["Other", "Second"]),
        json!(["First", "Other"]),
        json!(["First"]),
    ] {
        let mut bad = next.clone();
        bad["tasks"][0]["versions"] = versions;
        bad["tasks"][0]["requirements"][0]["version"] = json!(1);
        assert_eq!(check(&bad).unwrap_err().status, 400);
    }
    next["tasks"][0]["output"] = json!("   ");
    assert_eq!(check(&next).unwrap_err().status, 400);
}
