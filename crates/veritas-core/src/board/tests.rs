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
    assert!(assignments::validate(Some(&old), &profiles, &people(), "member").is_err());
    assert!(assignments::validate(Some(&old), &profiles, &people(), "admin").is_ok());
    profiles["helperProfiles"][0]["key"] = json!("My harness");
    assert!(assignments::validate(Some(&old), &profiles, &people(), "admin").is_err());
    assert!(assignments::validate(Some(&old), &profiles, &people(), "owner").is_ok());
    let mut routed = profiles.clone();
    routed["tasks"][0]["executor"] = json!("My harness");
    assert!(assignments::validate(Some(&profiles), &routed, &people(), "owner").is_err());
    profiles["helperProfiles"][0]["types"] = json!([0, 0]);
    assert!(assignments::validate(Some(&old), &profiles, &people(), "owner").is_err());
}
