use super::*;
use serde_json::json;
use std::collections::HashMap;
use uuid::Uuid;

const ACTOR: Actor<'_> = Actor {
    id: "0255da34-44b7-4f76-aa0e-ee474f1ee5e3",
    slot: 0,
    role: "owner",
};
const SKILL: &str = "c0078a11-ba10-4343-86ab-ddbb02d10530";
const REFERENCE: &str = "77e411f3-04a4-4a60-b8e8-1353cb65946c";
const FLOW: &str = "09adf9a8-dea2-4a09-8c8d-877e12886ccb";

fn library() -> Value {
    json!({
        "projects":["Launch"],"types":["Writing"],"people":["Owner"],"tasks":[],
        "actions":[{"name":"Read checklist","usage":"Read the open items","runner":"checklist.open","effect":"Read only","approval":"No approval for reads"}],
        "sops":[{"name":"Check a release","steps":["Check launch copy"],"owner":0,"kind":0,"tools":[0]}],
        "templates":[["Launch list","Check launch copy",{"taskTitle":"Review launch","projectId":0,"kind":0,
                         "assignee":-1,"reviewBy":-1,"description":"Check the brief","days":"0"}]],
        "resources":[
            {"kind":"Skill","id":SKILL,"name":"check-launch","summary":"Check launch copy","body":"Review supplied text",
                "examples":"Fictional sample","tests":"Kept out of assignment","references":[REFERENCE],"sops":[]},
            {"kind":"Reference","id":REFERENCE,"name":"Launch brief","summary":"Approved source","body":"Approved copy",
                "examples":"","tests":"","references":[],"sops":[0]}
        ],
    })
}

#[test]
fn restores_reference_and_skill_in_both_orders_and_refuses_active_name_collisions() {
    let initial = library();
    let skill = Uuid::parse_str(SKILL).unwrap();
    let reference = Uuid::parse_str(REFERENCE).unwrap();
    for archive_order in [[skill, reference], [reference, skill]] {
        for restore_order in [[skill, reference], [reference, skill]] {
            let mut state = initial.clone();
            for id in archive_order {
                archive_resource(&mut state, id).unwrap();
            }
            assert_eq!(state["resources"], json!([]));
            for id in restore_order {
                let previous = state.clone();
                restore_resource(&mut state, id).unwrap();
                validate(Some(&previous), &mut state, ACTOR).unwrap();
            }
            assert_eq!(
                skill_references(&state, skill).unwrap(),
                [initial["resources"][1].clone()]
            );
            assert_eq!(
                procedure_references(&state, 0).unwrap(),
                [initial["resources"][1].clone()]
            );
        }
    }
    let mut state = initial.clone();
    archive_resource(&mut state, reference).unwrap();
    let mut replacement = initial["resources"][1].clone();
    replacement["id"] = json!("31bbf464-5c6b-4fab-b00e-d987302a20b8");
    replacement["name"] = json!("launch BRIEF");
    array_mut(&mut state, "resources")
        .unwrap()
        .push(replacement);
    let before = state.clone();
    assert!(restore_resource(&mut state, reference).is_err());
    assert_eq!(state, before);
}

#[test]
fn skill_snapshot_keeps_the_used_edition_and_a_restore_remains_a_draft() {
    let before = library();
    let id = Uuid::parse_str(SKILL).unwrap();
    let first = skill_snapshot(&before, id, None).unwrap();
    let mut next = before.clone();
    let mut edition = next["resources"][0].as_object().unwrap().clone();
    edition.retain(|key, _| {
        matches!(
            key.as_str(),
            "name" | "summary" | "body" | "examples" | "tests" | "references"
        )
    });
    edition.insert("at".to_owned(), json!(1000));
    next["resources"][0]["versions"] = json!([edition]);
    next["resources"][0]["body"] = json!("Check different instructions");
    validate(Some(&before), &mut next, ACTOR).unwrap();
    assert_eq!(skill_snapshot(&next, id, Some(1)).unwrap(), first);
    assert_eq!(skill_snapshot(&next, id, None).unwrap().edition, 2);
    assert!(!first.instructions.contains("Fictional sample"));
    assert_eq!(
        restore_skill_draft(&next, id, 1).unwrap()["body"],
        first.instructions
    );
    assert_eq!(next["resources"][0]["body"], "Check different instructions");
    let previous = next.clone();
    next["resources"][0]["versions"][0]["body"] = json!("Rewritten history");
    assert_eq!(
        validate(Some(&previous), &mut next, ACTOR),
        Err(Error::Changed("Keep earlier skill versions unchanged."))
    );
}

#[test]
fn use_published_procedure_without_or_with_a_later_edit_and_preserve_action_slots() {
    let initial = library();
    let mut current = initial.clone();
    let copied = procedure_snapshot(&initial, 0).unwrap();
    assert_eq!(copied["allowed"], initial["actions"]);
    current["tasks"] = json!([{"id":1,"procedure":copied,"events":[],"checks":[],"s":0,"bin":""}]);
    validate(Some(&initial), &mut current, ACTOR).unwrap();
    let started = current.clone();
    let earlier = initial["sops"][0].clone();
    let procedure = &mut current["sops"][0];
    procedure["name"] = json!("Use the checked launch copy");
    procedure["version"] = json!(2);
    procedure["author"] = json!(ACTOR.id);
    procedure["change"] = json!("Record updated source");
    procedure["history"] = json!([earlier]);
    procedure["allowed"] = initial["actions"].clone();
    validate(Some(&started), &mut current, ACTOR).unwrap();
    assert_eq!(current["tasks"][0]["procedure"], copied);
    assert_eq!(procedure_snapshot(&current, 0).unwrap()["version"], 2);
    let published = current.clone();
    current["removedActions"] = json!([0]);
    validate(Some(&published), &mut current, ACTOR).unwrap();
    assert!(
        procedure_snapshot(&current, 0).is_err(),
        "retired action blocks future starts"
    );
    restore_action(&mut current, 0).unwrap();
    assert_eq!(procedure_snapshot(&current, 0).unwrap()["version"], 2);
    current["tasks"][0]["procedure"]["steps"][0] = json!("Tampered task snapshot");
    assert!(validate(Some(&published), &mut current, ACTOR).is_err());
}

#[test]
fn import_is_a_bounded_draft_with_local_review_and_no_tool_grant() {
    let board = library();
    let imported = json!({
        "format":"veritas-playbook","version":1,"type":"Writing",
        "procedure":{"name":"Reviewed import","steps":["Make a checklist"],"owner":27,
            "allowed":[board["actions"][0],{"name":"External publishing","usage":"Publish externally"}],
            "history":[{"name":"Prior"}],"limits":"Keep the result local"},
    });
    let draft = import_procedure(&board, &serde_json::to_vec(&imported).unwrap()).unwrap();
    assert_eq!(draft["draft"]["owner"], -1);
    assert_eq!(draft["draft"]["tools"], json!([]));
    assert_eq!(draft["availableActions"], json!(["Read checklist"]));
    assert_eq!(
        draft["draft"]["missingActions"],
        json!(["External publishing"])
    );
    assert!(!draft["draft"].as_object().unwrap().contains_key("history"));
    let mut too_large = serde_json::to_vec(&imported).unwrap();
    too_large.resize(1024 * 1024 + 1, b' ');
    assert!(import_procedure(&board, &too_large).is_err());
}

#[test]
fn archived_template_cannot_choose_a_missing_project_and_can_restore() {
    let mut board = library();
    let template = template_for_task(&board, 0).unwrap();
    assert_eq!(template["title"], "Review launch");
    assert_eq!(template["projectId"], 0);
    board["archived"] = json!([0]);
    assert_eq!(
        template_for_task(&board, 0).unwrap()["requiresProject"],
        true
    );
    archive_template(&mut board, 0).unwrap();
    assert!(template_for_task(&board, 0).is_err());
    restore_template(&mut board, 0).unwrap();
    assert_eq!(
        template_for_task(&board, 0).unwrap()["checks"],
        "Check launch copy"
    );
}

#[test]
fn validates_workflow_path_inputs_and_preserves_earlier_editions() {
    let mut board = library();
    let definition = json!({
        "name":"Review input","edition":1,"trigger":"manual","steps":[
            {"kind":"condition","field":"ready","equals":true,"yes":1,"no":2},
            {"kind":"agent","label":"Read input","field":"title","next":3,"retries":1},
            {"kind":"wait","seconds":1,"next":3},
            {"kind":"result","label":"Show input","field":"title"},
        ],
    });
    assert_eq!(
        compile_workflow(&definition).unwrap()[3],
        json!({"title":"text","units":"number","ready":"boolean"})
    );
    let mut invalid = definition.clone();
    invalid["steps"][3]["field"] = json!("reply2");
    assert_eq!(
        compile_workflow(&invalid).unwrap_err().to_string(),
        "Step 4 needs a value from every incoming path."
    );
    board["workflows"] = json!([{"id":FLOW,"archived":false,"editions":[definition]}]);
    validate(None, &mut board, ACTOR).unwrap();
    let old = board.clone();
    let mut new = definition.clone();
    new["edition"] = json!(2);
    new["name"] = json!("Review the updated input");
    array_mut(&mut board["workflows"][0], "editions")
        .unwrap()
        .push(new.clone());
    validate(Some(&old), &mut board, ACTOR).unwrap();
    let id = Uuid::parse_str(FLOW).unwrap();
    assert_eq!(workflow_edition(&board, id, Some(1)).unwrap(), definition);
    assert_eq!(workflow_edition(&board, id, None).unwrap(), new);
    board["workflows"][0]["editions"][0]["name"] = json!("Rewritten workflow");
    assert!(validate(Some(&old), &mut board, ACTOR).is_err());
}

#[test]
fn workflow_task_controls_are_attributed_and_recipes_hold_typed_values() {
    let mut old = library();
    let snap = procedure_snapshot(&old, 0).unwrap();
    old["tasks"] = json!([{"id":1,"procedure":snap,"events":[],"checks":[["Check release",false]],"s":1,"bin":""}]);
    let mut failed = old.clone();
    failed["tasks"][0]["block"] = json!("Step failed · Check again");
    failed["tasks"][0]["events"] = json!([[
        0,
        "Step failed · Check again — Step 1 · Check release",
        "fixture",
        "step-failed"
    ]]);
    validate(Some(&old), &mut failed, ACTOR).unwrap();
    let mut changed = failed.clone();
    changed["tasks"][0]["checks"][0][1] = json!(true);
    assert!(validate(Some(&failed), &mut changed, ACTOR).is_err());
    let source = vec!["Check {{date:Deadline}} and {{number:Total}}".into()];
    let mut values = HashMap::from([
        ("Deadline".into(), "2027-02-29".into()),
        ("Total".into(), " 2.5 ".into()),
    ]);
    assert!(fill_recipe(&source, &values).is_err());
    values.insert("Deadline".into(), "2028-02-29".into());
    assert_eq!(
        fill_recipe(&source, &values).unwrap(),
        ["Check 2028-02-29 and 2.5"]
    );
    assert_eq!(
        recipe_from(&json!({"s":3,"bin":"","checks":[["Review data",true],["Private",true]]})),
        Some(vec![
            "Review {{text:Item 1}}".into(),
            "Check {{text:Item 2}}".into()
        ])
    );
}
