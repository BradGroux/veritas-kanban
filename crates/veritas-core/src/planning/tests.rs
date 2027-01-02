use super::*;

const WORKSPACE: &str = "899d171e-cd3c-4453-b616-792a03e87b73";
const NOW: i64 = 1_900_000_000_000;

fn generated(id: i64) -> String {
    format!("00000000-0000-4000-8000-{id:012x}")
}

fn accounts() -> Vec<Value> {
    vec![
        json!({"id":generated(1),"name":"Owner","role":"owner"}),
        json!({"id":generated(2),"name":"Reviewer","role":"reviewer"}),
        json!({"id":generated(3),"name":"Member","role":"member"}),
    ]
}

fn context(accounts: &[Value], actor_slot: i64) -> Context<'_> {
    Context {
        workspace: WORKSPACE,
        actor_slot,
        accounts,
        personal: false,
        now: NOW,
        discussed: &[],
    }
}

fn sample(id: i64, title: &str) -> Value {
    json!({"id":id,"title":title,"p":0,"type":0,"priority":2,"owner":0,"reviewer":1,
        "s":0,"minutes":0,"bin":"","date":"","desc":"","checks":[],"events":[],"output":""})
}

fn board(tasks: Vec<Value>) -> Value {
    json!({"projects":["Launch"],"types":["Work"],"tasks":tasks})
}

fn outcome(index: i64, label: &str, targets: &[i64], proposal: &str) -> Value {
    json!({"id":generated(100+index),"checkId":generated(200+index),"label":label,
        "proof":"Verify the agreed result","verifier":"Reviewer","targets":targets,"proposal":proposal,"change":""})
}

fn draft(edition: i64, actor: i64, outcomes: Vec<Value>, baseline: &str) -> Value {
    let values: serde_json::Map<_, _> = brief::FIELDS
        .iter()
        .map(|(field, _)| {
            (
                (*field).into(),
                json!(if field == &"baseline" { baseline } else { "" }),
            )
        })
        .collect();
    json!({"kind":"draft","edition":edition,"actor":actor,"workspace":WORKSPACE,"values":values,"outcomes":outcomes})
}

fn submitted(edition: i64) -> Value {
    json!({"kind":"submit","edition":edition,"actor":0,"workspace":WORKSPACE})
}
fn accepted(edition: i64) -> Value {
    json!({"kind":"accept","edition":edition,"actor":1,"workspace":WORKSPACE,"reason":"Evidence reviewed"})
}

fn append(board: &Value, entry: Value, ctx: &Context<'_>) -> Value {
    let mut next = board.clone();
    if let Some(log) = next["tasks"][0]["briefs"].as_array_mut() {
        log.push(entry);
    } else {
        next["tasks"][0]["briefs"] = json!([entry]);
    }
    validate(Some(board), &next, ctx).unwrap();
    next
}

#[test]
fn t1_new_offer_edition_keeps_earlier_decision_without_reusing_it() {
    let people = accounts();
    let owner = context(&people, 0);
    let reviewer = context(&people, 1);
    let source = board(vec![
        sample(1, "Prepare the US offer"),
        sample(2, "Review the pricing page"),
    ]);
    let step = outcome(0, "Match the published offer", &[2], "");
    let source = append(
        &source,
        draft(1, 0, vec![step.clone()], "Rate card 4"),
        &owner,
    );
    let source = append(&source, submitted(1), &owner);
    let source = append(&source, accepted(1), &reviewer);
    let first = preview(&source, 1, 20, 6, &owner).unwrap();
    assert_eq!(first["canApply"], true);
    assert_eq!(first["summary"]["baseline"], "Rate card 4");
    let next = append(
        &source,
        draft(2, 0, vec![step], "Rate card 5 · New US customers"),
        &owner,
    );
    let second = preview(&next, 1, 21, 7, &owner).unwrap();
    assert_eq!(second["canApply"], false);
    assert_eq!(
        second["changes"][0],
        json!({"label":"Baseline","state":"Changed","from":"Rate card 4","to":"Rate card 5 · New US customers"})
    );
    let selection = first["choices"][0]["key"].as_str().unwrap().to_owned();
    let issue = apply_selection(&next, 1, 1, &[selection], &generated(401), &owner).unwrap_err();
    assert_eq!(
        issue.message,
        "Review the current edition and assignment again."
    );
    assert_eq!(next["tasks"][0]["briefs"][2], accepted(1));
}

#[test]
fn t2_preview_keeps_objections_visible_and_selected_work_separate() {
    let people = accounts();
    let owner = context(&people, 0);
    let mut bay = sample(2, "Compare Bay's export");
    bay["links"] = json!([{"v":1,"kind":"dependsOn","target":3}]);
    let mut timezone = sample(3, "Check time zones");
    timezone["block"] = json!("Missing time zones");
    let source = board(vec![sample(1, "Choose weekend coverage"), bay, timezone]);
    let step = outcome(1, "Choose a support rota", &[2], "");
    let source = append(
        &source,
        draft(1, 0, vec![step], "Saved spreadsheet"),
        &owner,
    );
    let result = preview(&source, 1, 1, 0, &owner).unwrap();
    assert_eq!(result["summary"]["rows"][0]["group"], "Needs a decision");
    assert_eq!(
        result["summary"]["rows"][0]["reason"],
        "Resolve the blocker on Check time zones."
    );
    assert_eq!(result["choices"], json!([]));
    let mut resolved = source.clone();
    resolved["tasks"][2]
        .as_object_mut()
        .unwrap()
        .remove("block");
    let result = preview(&resolved, 1, 2, 1, &owner).unwrap();
    assert_eq!(
        result["summary"]["rows"][0]["reason"],
        "Wait for Check time zones"
    );
    assert_eq!(
        result["summary"]["stages"],
        json!([
            [{"title":"Check time zones","proposed":false}],
            [{"title":"Compare Bay's export","proposed":false}]
        ])
    );
}

#[test]
fn t3_lost_acknowledgement_returns_the_same_plan_effect_once() {
    let people = accounts();
    let owner = context(&people, 0);
    let reviewer = context(&people, 1);
    let source = board(vec![sample(1, "Resolve the missing order")]);
    let source = append(
        &source,
        draft(
            1,
            0,
            vec![outcome(
                2,
                "Check request R9",
                &[],
                "Check warehouse receipt",
            )],
            "No dispatch",
        ),
        &owner,
    );
    let source = append(&source, submitted(1), &owner);
    let source = append(&source, accepted(1), &reviewer);
    let chosen = vec![format!("{}/new", generated(102))];
    let receipt = generated(402);
    let saved = apply_selection(&source, 1, 1, &chosen, &receipt, &owner).unwrap();
    validate(Some(&source), &saved, &owner).unwrap();
    assert_eq!(saved["tasks"].as_array().unwrap().len(), 2);
    assert_eq!(
        saved["tasks"][0]["checks"],
        json!([["Verify the agreed result", false]])
    );
    assert_eq!(
        apply_selection(&saved, 1, 1, &chosen, &receipt, &owner).unwrap(),
        saved
    );
    assert!(apply_selection(&saved, 1, 2, &chosen, &receipt, &owner).is_err());
    let discussed = [2];
    let keep = Context {
        discussed: &discussed,
        ..owner
    };
    assert_eq!(
        undo_selection(&saved, 1, &receipt, &keep)
            .unwrap_err()
            .message,
        "A task has a shared discussion. Keep the work and review it with the team."
    );
    let undone = undo_selection(&saved, 1, &receipt, &owner).unwrap();
    validate(Some(&saved), &undone, &owner).unwrap();
    assert_eq!(undone["tasks"][0]["bin"], "archive");
    assert_eq!(
        undo_selection(&undone, 1, &receipt, &owner).unwrap(),
        undone
    );
}

#[test]
fn t4_preview_hides_unavailable_records_without_resolving_unassigned_work() {
    let people = accounts();
    let owner = context(&people, 0);
    let mut imported = sample(2, "Internal only · budget ceiling");
    imported["sources"] = json!([{"name":"Private notes","bytes":"PRIVATE_FIXTURE"}]);
    let source = board(vec![sample(1, "Prepare the meeting recap"), imported]);
    let step = outcome(3, "Ask who took the action", &[2], "");
    let mut authored = draft(1, 0, vec![step], "Notes M8");
    authored["values"]["question"] = json!("Which Jo?");
    let mut source = append(&source, authored, &owner);
    source["tasks"][1]["bin"] = json!("archive");
    let result = preview(&source, 1, 8, 0, &owner).unwrap();
    let rendered = result.to_string();
    assert!(
        !rendered.contains("budget ceiling")
            && !rendered.contains("PRIVATE_FIXTURE")
            && !rendered.contains("Private notes")
    );
    assert_eq!(
        result["summary"]["rows"][0]["reason"],
        "A prerequisite is unavailable."
    );
    assert_eq!(result["summary"]["openDecision"]["question"], "Which Jo?");
    assert_eq!(result["canApply"], false);
}

fn goal_event(number: i64, action: &str, data: Value) -> Value {
    let mut row =
        json!({"id":generated(number),"kind":action,"task":2,"actor":generated(1),"at":NOW});
    row.as_object_mut()
        .unwrap()
        .extend(data.as_object().unwrap().clone());
    row
}

#[test]
fn t5_expired_exception_and_revised_evidence_do_not_verify_the_new_product() {
    let people = accounts();
    let owner = context(&people, 0);
    let mut product = sample(2, "Check review note recovery");
    product["gate"] = json!({"proof":2,"approval":true});
    product["output"] = json!("Change 17");
    let goal = generated(10);
    let check = generated(11);
    let scope = json!([review_evidence(&product), 2, true, "", []]).to_string();
    let mut source = board(vec![sample(1, "Plan review note recovery"), product]);
    let setup = vec![
        goal_event(10, "create", json!({"title":"Recover the final note"})),
        goal_event(
            11,
            "add",
            json!({"goal":goal,"title":"WebKit","method":"Human review"}),
        ),
    ];
    source["goalEvents"] = json!(setup);
    let mut step = outcome(4, "Keep the review note", &[2], "");
    step["goalCheck"] = json!(check);
    step["since"] = json!(2);
    let mut source = append(&source, draft(1, 0, vec![step], "Change 17"), &owner);
    let allowed = goal_event(
        12,
        "allow",
        json!({"goal":goal,"check":check,"revision":1,"edition":1,"product":1,"scope":scope}),
    );
    let grant = goal_event(
        13,
        "waive",
        json!({"goal":goal,"check":check,"permission":generated(12),"note":"WebKit retest scheduled","expires":NOW+60_000,"role":"owner"}),
    );
    for event in [allowed, grant] {
        let mut next = source.clone();
        next["goalEvents"].as_array_mut().unwrap().push(event);
        validate(Some(&source), &next, &owner).unwrap();
        source = next;
    }
    let result = outcome_evidence(&source, &source["tasks"][0], &owner).unwrap();
    assert_eq!(result[0]["status"], "Excepted");
    let expired = Context {
        now: NOW + 60_000,
        ..owner
    };
    assert_eq!(
        outcome_evidence(&source, &source["tasks"][0], &expired).unwrap()[0]["status"],
        "Waiting"
    );
    let result = goal_event(
        14,
        "record",
        json!({"goal":goal,"check":check,"outcome":"Passed","note":"WebKit passed on 17","revision":1,"edition":1,"product":1}),
    );
    let mut measured = source.clone();
    measured["goalEvents"].as_array_mut().unwrap().push(result);
    validate(Some(&source), &measured, &expired).unwrap();
    assert_eq!(
        outcome_evidence(&measured, &measured["tasks"][0], &expired).unwrap()[0]["status"],
        "Verified"
    );
    let mut changed = measured.clone();
    changed["tasks"][1]["versions"] = json!(["Change 17"]);
    changed["tasks"][1]["output"] = json!("Change 18");
    validate(Some(&measured), &changed, &expired).unwrap();
    assert_eq!(
        outcome_evidence(&changed, &changed["tasks"][0], &expired).unwrap()[0]["evidence"][0]["reason"],
        "The work product changed. Check the latest version."
    );
    assert_eq!(
        proof_issue_at(&changed, &changed["tasks"][1], &people, expired.now).as_deref(),
        Some("An active editor must record passing evidence for “WebKit” on this work product.")
    );
}

#[test]
fn t6_title_correction_needs_no_brief_or_provider() {
    let people = accounts();
    let ctx = Context {
        personal: true,
        ..context(&people, 0)
    };
    let original = board(vec![sample(1, "Correct the shiping address")]);
    let mut next = original.clone();
    next["tasks"][0]["title"] = json!("Correct the shipping address");
    validate(Some(&original), &next, &ctx).unwrap();
    assert!(next["tasks"][0].get("briefs").is_none());
    let preview = preview(&next, 1, 1, 1, &ctx).unwrap();
    assert!(preview["summary"].is_null());
    assert_eq!(preview["reason"], "Prepare a brief in Plan first.");
}

#[test]
fn role_loss_retires_granted_exceptions_even_after_promotion() {
    let mut people = accounts();
    people[1]["role"] = json!("admin");
    let mut product = sample(2, "Check the build");
    product["gate"] = json!({"proof":2,"approval":true});
    product["output"] = json!("Build 17");
    let goal = generated(10);
    let check = generated(11);
    let scope = json!([review_evidence(&product), 2, true, "", []]).to_string();
    let mut fixture = board(vec![product]);
    let mut granted = goal_event(
        13,
        "waive",
        json!({"goal":goal,"check":check,"permission":generated(12),
        "note":"Temporary permission","expires":NOW+60_000,"role":"admin"}),
    );
    granted["actor"] = json!(generated(2));
    fixture["goalEvents"] = json!([
        goal_event(10, "create", json!({"title":"Verify build"})),
        goal_event(
            11,
            "add",
            json!({"goal":goal,"title":"WebKit","method":"Human review"})
        ),
        goal_event(
            12,
            "allow",
            json!({"goal":goal,"check":check,"revision":1,"edition":1,"product":1,"scope":scope})
        ),
        granted,
    ]);
    assert_eq!(
        proof_issue_at(&fixture, &fixture["tasks"][0], &people, NOW),
        None
    );
    people[1]["role"] = json!("member");
    revoke_grants(&mut fixture, &generated(1), &generated(2), NOW + 1).unwrap();
    assert_eq!(fixture["goalEvents"][4]["kind"], "revoke");
    assert_eq!(fixture["goalEvents"][4]["permission"], generated(12));
    revoke_grants(&mut fixture, &generated(1), &generated(2), NOW + 2).unwrap();
    assert_eq!(rows(&fixture["goalEvents"]).len(), 5);
    people[1]["role"] = json!("admin");
    assert_eq!(
        proof_issue_at(&fixture, &fixture["tasks"][0], &people, NOW + 2).as_deref(),
        Some("An active editor must record passing evidence for “WebKit” on this work product.")
    );
}
