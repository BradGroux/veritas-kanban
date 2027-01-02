use serde_json::json;

use super::*;

const OWNER: &str = "00000000-0000-4000-8000-000000000001";
const PEER: &str = "00000000-0000-4000-8000-000000000002";
const VIEWER: &str = "00000000-0000-4000-8000-000000000003";
const CHANGE: &str = "00000000-0000-4000-8000-000000000004";
const NOTE: &str = "00000000-0000-4000-8000-000000000005";
const REPLY: &str = "00000000-0000-4000-8000-000000000006";
const RESOLVED: &str = "00000000-0000-4000-8000-000000000007";
const DELIVERY: &str = "00000000-0000-4000-8000-000000000008";
const VOTE: &str = "00000000-0000-4000-8000-000000000009";
const ATTEMPT: &str = "00000000-0000-4000-8000-000000000010";
const EVENT: &str = "00000000-0000-4000-8000-000000000011";
const NEXT: &str = "00000000-0000-4000-8000-000000000012";

fn directory() -> Vec<Value> {
    vec![
        json!({"id":OWNER,"role":"owner","username":"owner"}),
        json!({"id":PEER,"role":"member","username":"peer"}),
        json!({"id":VIEWER,"role":"viewer","username":"viewer"}),
    ]
}

fn approved_task(id: i64) -> Value {
    let mut task = json!({
        "id":id,"title":"Release notes","desc":"","output":"Initial report\n\nVerified example",
        "owner":0,"reviewer":1,"p":0,"type":0,"s":3,"bin":"","checks":[["Check totals",true]],
        "gate":{"approval":true,"proof":0},"decision":"Approved"
    });
    let reviewed = review_evidence(&task);
    task["events"] =
        json!([[1,"Approved · checked","fixture time","decision",reviewed,{"product":1}]]);
    task
}

fn board() -> Value {
    json!({"projects":["Release"],"tasks":[approved_task(1),approved_task(2)]})
}

fn append(board: &Value, key: &str, event: Value) -> Value {
    let mut after = board.clone();
    let mut rows = array(&board[key]).to_vec();
    rows.push(event);
    after[key] = json!(rows);
    after
}

fn check(before: &Value, after: &Value, accounts: &[Value], actor: &str) -> Result<(), String> {
    validate_at(Some(before), after, accounts, actor, 100).map_err(|err| {
        assert_eq!(err.status, 400);
        err.message
    })
}

#[test]
fn work_notes_bind_anchors_and_replies_to_the_current_edition_and_assigned_reviewer() {
    let mut initial = board();
    initial["tasks"][0]["sources"] = json!([{"name":"Guide.PNG","bytes":"example image bytes"}]);
    let comment = json!({
        "id":NOTE,"actor":PEER,"at":1,"edition":1,"task":1,"kind":"comment","body":"Confirm this result.",
        "previous":null,"index":0,"original":"Initial report"
    });
    let noted = append(&initial, "workNotes", comment);
    let accounts = directory();
    assert_eq!(check(&initial, &noted, &accounts, PEER), Ok(()));
    assert_eq!(
        check(&initial, &noted, &accounts, OWNER).unwrap_err(),
        "Check the note and its author."
    );

    let mut wrong_anchor = noted.clone();
    wrong_anchor["workNotes"][0]["original"] = json!("Earlier report");
    assert_eq!(
        check(&initial, &wrong_anchor, &accounts, PEER).unwrap_err(),
        "Select a current section."
    );

    let mut picture = noted.clone();
    let note = picture["workNotes"][0].as_object_mut().unwrap();
    note.insert("kind".into(), json!("mark"));
    note.insert("original".into(), json!("Guide.PNG"));
    note.insert("x".into(), json!(50));
    note.insert("y".into(), json!(100));
    note.insert("hash".into(), json!("0".repeat(64)));
    assert_eq!(
        check(&initial, &picture, &accounts, PEER).unwrap_err(),
        "Select the current image."
    );
    let hash = Sha256::digest(b"example image bytes");
    picture["workNotes"][0]["hash"] = json!(format!("{hash:x}"));
    assert_eq!(check(&initial, &picture, &accounts, PEER), Ok(()));

    let reply = json!({
        "id":REPLY,"actor":OWNER,"at":2,"edition":1,"task":1,"kind":"reply","body":"Checked the example.",
        "previous":NOTE,"replacement":"Verified example"
    });
    let replied = append(&noted, "workNotes", reply.clone());
    assert_eq!(check(&noted, &replied, &accounts, OWNER), Ok(()));
    let mut duplicate_reply = reply;
    duplicate_reply["id"] = json!(CHANGE);
    assert_eq!(
        check(
            &replied,
            &append(&replied, "workNotes", duplicate_reply),
            &accounts,
            OWNER
        )
        .unwrap_err(),
        "Review the newer response first."
    );
    let mut resolved = append(
        &replied,
        "workNotes",
        json!({
            "id":RESOLVED,"actor":OWNER,"at":3,"edition":1,"task":1,"kind":"resolve","body":"Recorded.",
            "previous":REPLY
        }),
    );
    assert_eq!(
        check(&replied, &resolved, &accounts, OWNER).unwrap_err(),
        "The assigned reviewer must check the latest response."
    );
    resolved["workNotes"][2]["actor"] = json!(PEER);
    assert_eq!(check(&replied, &resolved, &accounts, PEER), Ok(()));
    assert_eq!(
        check(&resolved, &noted, &accounts, OWNER).unwrap_err(),
        "Keep the earlier notes unchanged."
    );
}

#[test]
fn gallery_replacement_and_withdrawal_keep_exact_approved_editions() {
    let initial = board();
    let accounts = directory();
    let entry = json!({
        "actor":OWNER,"at":1,"audience":"Release team","collection":"Release",
        "edition":0,"project":0,"task":1,"withdraw":false
    });
    let first = append(&initial, "gallery", entry.clone());
    assert_eq!(check(&initial, &first, &accounts, OWNER), Ok(()));
    let mut tampered = first.clone();
    tampered["tasks"][0]["output"] = json!("Unapproved new work");
    assert_eq!(
        check(&initial, &tampered, &accounts, OWNER).unwrap_err(),
        "Select a new approved edition or audience."
    );
    assert!(current_task(&tampered, &entry, &accounts, 100).is_none());
    assert!(current_task(&first, &entry, &accounts, 100).is_some());

    let mut replacement = entry.clone();
    replacement["task"] = json!(2);
    replacement["replaces"] = json!(0);
    let replaced = append(&first, "gallery", replacement.clone());
    assert_eq!(check(&first, &replaced, &accounts, OWNER), Ok(()));
    let mut withdrawn_original = entry.clone();
    withdrawn_original["withdraw"] = json!(true);
    assert_eq!(
        check(
            &replaced,
            &append(&replaced, "gallery", withdrawn_original),
            &accounts,
            OWNER
        )
        .unwrap_err(),
        "Check the current entry before withdrawing it."
    );
    replacement.as_object_mut().unwrap().remove("replaces");
    replacement["withdraw"] = json!(true);
    assert_eq!(
        check(
            &replaced,
            &append(&replaced, "gallery", replacement),
            &accounts,
            OWNER
        ),
        Ok(())
    );

    let mut demoted = accounts.clone();
    demoted[1]["role"] = json!("viewer");
    assert!(current_task(&first, &entry, &demoted, 100).is_none());
    let mut reopened = first.clone();
    reopened["tasks"][0]["s"] = json!(1);
    invalidate_decisions(Some(&first), &mut reopened);
    assert_eq!(
        reopened["tasks"][0]["decision"],
        "Earlier decision · review updated work"
    );
    assert_eq!(reopened["tasks"][0]["events"], first["tasks"][0]["events"]);
}

fn plan(board: &Value) -> Value {
    json!({
        "id":DELIVERY,"actor":OWNER,"at":1,"kind":"preview","delivery":DELIVERY,
        "name":"Release notes","summary":"Review the release summary","target":"Partner portal",
        "channel":"Manual delivery","second":true,"intended":"v2","items":[snapshot(&board["tasks"][0])]
    })
}

fn decision(id: &str, actor: &str, kind: &str, note: &str, at: i64) -> Value {
    json!({
        "id":id,"actor":actor,"delivery":DELIVERY,"kind":kind,"at":at,
        "target":"Partner portal","note":note,"version":""
    })
}

#[test]
fn delivery_approval_is_invalidated_by_changes_to_reviewed_content_and_authority() {
    let initial = board();
    let accounts = directory();
    let preview = plan(&initial);
    let ready = append(&initial, "deliveries", preview.clone());
    assert_eq!(check(&initial, &ready, &accounts, OWNER), Ok(()));
    let mut unsafe_preview = preview.clone();
    unsafe_preview["summary"] = json!("authorization = fixture example");
    assert_eq!(
        check(
            &initial,
            &append(&initial, "deliveries", unsafe_preview),
            &accounts,
            OWNER
        )
        .unwrap_err(),
        "Remove credentials before saving this delivery."
    );

    let mut pending = ready.clone();
    pending["tasks"][0]["output"] = json!("Unapproved newer product");
    let approval = decision(VOTE, PEER, "approve", "Reviewed.", 2);
    assert_eq!(
        check(
            &pending,
            &append(&pending, "deliveries", approval.clone()),
            &accounts,
            PEER
        )
        .unwrap_err(),
        "Work changed. Preview the current results again."
    );
    let rejected = decision(VOTE, OWNER, "approve", "Reviewed.", 2);
    assert_eq!(
        check(
            &ready,
            &append(&ready, "deliveries", rejected),
            &accounts,
            OWNER
        )
        .unwrap_err(),
        "A different editor must approve this delivery."
    );
    let approved = append(&ready, "deliveries", approval);
    assert_eq!(check(&ready, &approved, &accounts, PEER), Ok(()));
    let mut changed_roles = accounts.clone();
    changed_roles[1]["role"] = json!("reviewer");
    let confirmed = append(
        &approved,
        "deliveries",
        decision(ATTEMPT, OWNER, "confirm", "Checked destination.", 3),
    );
    assert_eq!(
        check(&approved, &confirmed, &changed_roles, OWNER).unwrap_err(),
        "The reviewer lost access. Request a new review."
    );
    assert_eq!(check(&approved, &confirmed, &accounts, OWNER), Ok(()));
    let mut confirmed_unknown = decision(EVENT, OWNER, "unknown", "No receipt yet.", 4);
    confirmed_unknown["attempt"] = json!(ATTEMPT);
    let unknown = append(&confirmed, "deliveries", confirmed_unknown);
    assert_eq!(check(&confirmed, &unknown, &accounts, OWNER), Ok(()));
    let mut retry = preview;
    retry["id"] = json!(NEXT);
    retry["delivery"] = json!(NEXT);
    assert_eq!(
        check(
            &unknown,
            &append(&unknown, "deliveries", retry),
            &accounts,
            OWNER
        )
        .unwrap_err(),
        "Check the unresolved delivery at this destination before trying again."
    );

    let mut observed = decision(NEXT, OWNER, "applied", "Found the delivery.", 5);
    observed["attempt"] = json!(ATTEMPT);
    observed["version"] = json!("v1");
    let applied = append(&unknown, "deliveries", observed);
    assert_eq!(check(&unknown, &applied, &accounts, OWNER), Ok(()));
    let mut verify = decision(CHANGE, OWNER, "verified", "Checked the file.", 6);
    verify["attempt"] = json!(ATTEMPT);
    verify["version"] = json!("v1");
    assert_eq!(
        check(
            &applied,
            &append(&applied, "deliveries", verify),
            &accounts,
            OWNER
        )
        .unwrap_err(),
        "The observed delivery differs from the reviewed one. Record a problem."
    );
    assert!(valid_history(applied.get("deliveries")));
}

#[test]
fn inbox_delivery_projects_only_the_approved_work_and_deduplicates_the_edition() {
    let initial = board();
    let accounts = directory();
    let mut preview = plan(&initial);
    preview["second"] = json!(false);
    preview["inbox"] = json!(PEER);
    preview["inboxRole"] = json!("member");
    preview["target"] = json!("@peer");
    preview["channel"] = json!("Team Inbox");
    let planned = append(&initial, "deliveries", preview.clone());
    assert_eq!(check(&initial, &planned, &accounts, OWNER), Ok(()));
    let mut vote = decision(VOTE, OWNER, "approve", "Reviewed.", 2);
    vote["target"] = json!("@peer");
    let approved = append(&planned, "deliveries", vote.clone());
    assert_eq!(check(&planned, &approved, &accounts, OWNER), Ok(()));
    let mut sent = decision(EVENT, OWNER, "sent", "Sent.", 3);
    sent["target"] = json!("@peer");
    let delivered = append(&approved, "deliveries", sent.clone());
    assert_eq!(check(&approved, &delivered, &accounts, OWNER), Ok(()));
    assert_eq!(
        received(&delivered, PEER, &accounts),
        vec![json!({
            "recipient":"@peer","channel":"Team Inbox","editions":[{"id":1,"version":1,"text":"Initial report\n\nVerified example"}]
        })]
    );
    assert!(received(&delivered, OWNER, &accounts).is_empty());
    let mut revoked = accounts.clone();
    revoked[1]["role"] = json!("removed");
    assert!(received(&delivered, PEER, &revoked).is_empty());

    preview["id"] = json!(NEXT);
    preview["delivery"] = json!(NEXT);
    vote["id"] = json!(CHANGE);
    vote["delivery"] = json!(NEXT);
    sent["id"] = json!(ATTEMPT);
    sent["delivery"] = json!(NEXT);
    let duplicate = append(
        &append(&delivered, "deliveries", preview),
        "deliveries",
        vote,
    );
    assert_eq!(
        check(
            &duplicate,
            &append(&duplicate, "deliveries", sent),
            &accounts,
            OWNER
        )
        .unwrap_err(),
        "This edition is already in that Inbox."
    );
}

use sha2::{Digest, Sha256};

#[test]
fn expired_exception_stops_delivery_of_the_same_work() {
    let mut initial = board();
    let task = &mut initial["tasks"][0];
    task["gate"]["proof"] = json!(1);
    let scope = json!([review_evidence(task), 1, true, "", []]).to_string();
    initial["goalEvents"] = json!([
        {"id":NOTE,"kind":"create","actor":OWNER,"at":1,"task":1,"title":"Verify release"},
        {"id":REPLY,"kind":"add","actor":OWNER,"at":2,"task":1,"goal":NOTE,"title":"Manual check","method":"Human review"},
        {"id":RESOLVED,"kind":"allow","actor":OWNER,"at":3,"task":1,"goal":NOTE,"check":REPLY,"revision":1,"edition":1,"product":1,"scope":scope},
        {"id":CHANGE,"kind":"waive","actor":OWNER,"at":4,"task":1,"goal":NOTE,"check":REPLY,
            "permission":RESOLVED,"note":"Manual check expires shortly.","expires":500,"role":"owner"}
    ]);
    let after = append(&initial, "deliveries", plan(&initial));
    let accounts = directory();
    assert_eq!(
        validate_at(Some(&initial), &after, &accounts, OWNER, 499),
        Ok(())
    );
    assert_eq!(
        validate_at(Some(&initial), &after, &accounts, OWNER, 500)
            .unwrap_err()
            .message,
        "Work changed. Preview the current results again."
    );
}

#[test]
fn missed_report_keeps_its_draft_on_revocation_and_delivers_one_approved_edition() {
    let accounts = directory();
    let mut due = board();
    let roles = ["owner".to_owned(), "member".to_owned(), "viewer".to_owned()];
    let day = 86_400_000;
    let now = 20 * day;
    crate::settings::configure(
        &mut due,
        &json!({"action":"add","title":"Weekly update","project":0,"kind":"update",
               "frequency":"weekly","audience":"Leadership","days":7,"missed":"once",
               "overlap":"skip","next":day}),
        0,
        0,
        uuid::Uuid::new_v4(),
    )
    .unwrap();
    assert!(crate::settings::run_due(&mut due, &roles, now).unwrap());
    assert!(!crate::settings::run_due(&mut due, &roles, now).unwrap());
    assert_eq!(array(&due["tasks"]).len(), 3);
    let draft = &mut due["tasks"][0];
    assert_eq!(draft["id"], 3);
    let text = draft["output"].clone();
    assert!(text.as_str().unwrap().starts_with("Leadership · As of "));
    assert_eq!(draft["s"], 0);
    draft["s"] = json!(3);
    assert!(received(&due, PEER, &accounts).is_empty());
    let mut preview = plan(&due);
    preview["name"] = json!("Weekly update");
    preview["second"] = json!(false);
    preview["inbox"] = json!(PEER);
    preview["inboxRole"] = json!("member");
    preview["target"] = json!("@peer");
    preview["channel"] = json!("Team Inbox");
    let planned = append(&due, "deliveries", preview);
    check(&due, &planned, &accounts, OWNER).unwrap();
    let mut vote = decision(VOTE, OWNER, "approve", "Checked totals", 2);
    vote["target"] = json!("@peer");
    let approved = append(&planned, "deliveries", vote);
    check(&planned, &approved, &accounts, OWNER).unwrap();
    let mut send = decision(EVENT, OWNER, "sent", "Reviewed", 3);
    send["target"] = json!("@peer");
    let delivered = append(&approved, "deliveries", send.clone());
    let mut removed = accounts.clone();
    removed[1]["role"] = json!("removed");
    assert!(
        check(&approved, &delivered, &removed, OWNER)
            .unwrap_err()
            .contains("active teammate")
    );
    assert_eq!(approved["tasks"][0]["output"], text);
    assert!(received(&approved, PEER, &removed).is_empty());
    check(&approved, &delivered, &accounts, OWNER).unwrap();
    let inbox = received(&delivered, PEER, &accounts);
    assert_eq!(inbox.len(), 1);
    assert_eq!(inbox[0]["editions"][0]["text"], text);
    send["id"] = json!(NEXT);
    assert!(
        check(
            &delivered,
            &append(&delivered, "deliveries", send),
            &accounts,
            OWNER
        )
        .is_err()
    );
}
