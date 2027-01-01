use super::*;
use crate::task::connections::reservation::tests::fixture;
use std::{sync::Barrier, thread};

fn policy() -> Policy {
    Policy {
        caller: "Fictional reviewer".into(),
        project: 0,
        fields: vec!["payload".into(), "binding".into()],
        expires: 250,
        max_requests: 2,
        max_concurrent: 1,
        max_millis: 100,
        max_cents: 5,
        approval: false,
    }
}

fn profile(model: &str, generation: Uuid, estimate: Option<i64>) -> Reviewer<'_> {
    Reviewer {
        identity: "Fictional reviewer",
        role: "reviewer",
        model,
        generation,
        qualified: true,
        estimate_cents: estimate,
    }
}

fn material(checks: &[Value]) -> Material<'_> {
    Material {
        round: Uuid::new_v4(),
        revision: "1",
        question: "Check the price",
        checks,
        output: "Fictional work product",
        context: Some("Private context"),
        deadline: 140,
    }
}

fn created_scope<'a>(workspace: Uuid, owner: &'a Owner, created: &Value) -> Scope<'a> {
    assert_eq!(created["action"], READ_ONLY_ACTION);
    assert_eq!(created["state"], "paused");
    Scope {
        workspace,
        grant: id(created, "grantId").unwrap(),
        generation: created["generation"].as_i64().unwrap(),
        caller: "Fictional reviewer",
        owner,
    }
}

fn ready_preview(value: Preview) -> Review {
    match value {
        Preview::Ready(review) => review,
        Preview::Manual(_) => panic!("Expected an eligible fictional reviewer"),
    }
}

fn failure(result: Result<Started, TaskError>) -> String {
    result
        .err()
        .expect("start must refuse this request")
        .to_string()
}

#[test]
fn consent_pins_reviewer_evidence_budget_and_deadline_without_persisting_packet() {
    let (directory, store, workspace, owner, _) = fixture();
    let created = store
        .create_read_only_review(workspace, &owner, policy(), 100)
        .unwrap();
    let scope = created_scope(workspace, &owner, &created);
    let generation = Uuid::new_v4();
    let selected = profile("Fixture model", generation, Some(3));
    let checks = [json!({"key":"price","title":"Monthly","internal":"Private annotation"})];
    let material = material(&checks);
    assert!(matches!(
        store
            .preview_read_only_review(&scope, &selected, &material, false, 100)
            .unwrap(),
        Preview::Manual(MANUAL)
    ));
    store
        .control_review_reservation(&scope, Control::Resume, 100)
        .unwrap();

    let preview = |profile: &Reviewer<'_>, include_context| {
        ready_preview(
            store
                .preview_read_only_review(&scope, profile, &material, include_context, 100)
                .unwrap(),
        )
    };
    let reviewed = preview(&selected, false);
    assert_eq!(reviewed.model, "Fixture model");
    assert_eq!(
        (
            reviewed.deadline,
            reviewed.max_millis,
            reviewed.estimate_cents,
            reviewed.limit_cents
        ),
        (140, 100, Some(3), 5)
    );
    assert_eq!(
        reviewed.packet["checks"],
        json!([{"key":"price","title":"Monthly"}])
    );
    assert!(reviewed.packet.get("context").is_none());
    assert_ne!(preview(&selected, true).consent, reviewed.consent);
    let long_output = "a".repeat(LIMIT);
    let oversized = Material {
        output: &long_output,
        ..material
    };
    assert!(matches!(
        store
            .preview_read_only_review(&scope, &selected, &oversized, false, 100)
            .unwrap(),
        Preview::Manual(TOO_LARGE)
    ));
    let different = Material {
        output: "Changed work product",
        ..material
    };
    assert_eq!(
        failure(store.start_read_only_review(
            &scope,
            &selected,
            &different,
            false,
            &reviewed.consent,
            100,
        )),
        CHANGED
    );

    let start = |profile: &Reviewer<'_>, context, consent: &str| {
        store.start_read_only_review(&scope, profile, &material, context, consent, 100)
    };
    for changed in [
        profile("Replacement model", generation, Some(3)),
        profile("Fixture model", Uuid::new_v4(), Some(3)),
        profile("Fixture model", generation, Some(4)),
        Reviewer {
            role: "coder",
            ..profile("Fixture model", generation, Some(3))
        },
        Reviewer {
            qualified: false,
            ..profile("Fixture model", generation, Some(3))
        },
    ] {
        assert_eq!(failure(start(&changed, false, &reviewed.consent)), CHANGED);
    }
    assert_eq!(failure(start(&selected, true, &reviewed.consent)), CHANGED);
    let unknown = profile("Fixture model", generation, None);
    let unknown_preview = preview(&unknown, false);
    assert_eq!(
        failure(start(&unknown, false, &unknown_preview.consent)),
        UNKNOWN_COST
    );
    assert_eq!(
        store
            .control_review_reservation(&scope, Control::Inspect, 100)
            .unwrap()["used"],
        0
    );

    let barrier = Barrier::new(2);
    let claim = || {
        barrier.wait();
        start(&selected, false, &reviewed.consent).unwrap()
    };
    let (one, two) = thread::scope(|threads| {
        let one = threads.spawn(claim);
        let two = threads.spawn(claim);
        (one.join().unwrap(), two.join().unwrap())
    });
    assert_eq!(one.receipt, two.receipt);
    let dispatch = match (one.dispatch, two.dispatch) {
        (Some(dispatch), None) | (None, Some(dispatch)) => dispatch,
        _ => panic!("Exactly one caller should receive a dispatch packet"),
    };
    assert_eq!(dispatch.packet, reviewed.packet);
    assert_eq!(one.receipt["deadline"], 140);
    let job = id(&one.receipt, "id").unwrap();
    let raw = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap();
    let recorded = runs::job(&raw, scope.grant, job).unwrap();
    for withheld in [
        "Fictional work product",
        "Check the price",
        "Private context",
        "Private annotation",
        "Monthly",
        "Fixture model",
    ] {
        assert!(!recorded.request.to_string().contains(withheld));
    }
    assert_eq!(recorded.request["fields"]["binding"], reviewed.consent);
    assert!(
        recorded.request["fields"]["payload"]
            .as_str()
            .is_some_and(|digest| digest.len() == 64)
    );

    let next = Material {
        round: Uuid::new_v4(),
        deadline: 200,
        ..material
    };
    let next_preview = |profile: &Reviewer<'_>, now| {
        ready_preview(
            store
                .preview_read_only_review(&scope, profile, &next, false, now)
                .unwrap(),
        )
    };
    let over_budget = next_preview(&selected, 100);
    assert_eq!(
        failure(store.start_read_only_review(
            &scope,
            &selected,
            &next,
            false,
            &over_budget.consent,
            100
        )),
        "Spending limit reached."
    );
    let cheaper = profile("Fixture model", generation, Some(2));
    let next_review = next_preview(&cheaper, 100);
    assert_eq!(
        failure(store.start_read_only_review(
            &scope,
            &cheaper,
            &next,
            false,
            &next_review.consent,
            100
        )),
        "Concurrent run limit reached."
    );
    let grace = store
        .control_review_reservation(&scope, Control::Inspect, 100)
        .unwrap();
    assert_eq!(grace["used"], 1);
    assert_eq!(grace["cents"], 3);

    let deadline = store
        .finish_read_only_review(
            &scope,
            job,
            &selected,
            dispatch.attempt,
            Outcome::Succeeded("late-advice"),
            140,
        )
        .unwrap();
    assert_eq!(deadline["status"], "uncertain");
    assert!(deadline["result"].is_null());
    let expired = Material {
        deadline: 140,
        ..next
    };
    let expired_preview = ready_preview(
        store
            .preview_read_only_review(&scope, &cheaper, &expired, false, 140)
            .unwrap(),
    );
    assert_eq!(
        failure(store.start_read_only_review(
            &scope,
            &cheaper,
            &expired,
            false,
            &expired_preview.consent,
            140
        )),
        CHANGED
    );
    assert_eq!(
        failure(store.start_read_only_review(
            &scope,
            &cheaper,
            &next,
            false,
            &next_review.consent,
            141
        )),
        "Concurrent run limit reached."
    );
    store
        .advance_review_reservation(
            &scope,
            job,
            Transition::Reconcile(Outcome::Failed("no-advice-received")),
            141,
        )
        .unwrap();
    let follow_up = store
        .start_read_only_review(&scope, &cheaper, &next, false, &next_review.consent, 141)
        .unwrap();
    assert!(follow_up.dispatch.is_some());
    assert_eq!(follow_up.receipt["deadline"], 200);

    let reopened = Store::open(directory.path()).unwrap();
    let history = reopened
        .review_reservation_history(&scope, None, 25, 142)
        .unwrap();
    assert_eq!(history["entries"][1]["status"], "failed");
    assert_eq!(history["entries"][1]["cents"], 3);
    assert_eq!(history["entries"][1].get("result"), Some(&Value::Null));
    assert!(!history.to_string().contains("Fictional work product"));
    assert!(!history.to_string().contains("no-advice-received"));
    let receipt = reopened
        .review_reservation_status(&scope, job, 142)
        .unwrap();
    assert_eq!(receipt["result"], "no-advice-received");
    let replay = reopened
        .start_read_only_review(&scope, &cheaper, &next, false, &next_review.consent, 142)
        .unwrap();
    assert_eq!(replay.receipt, follow_up.receipt);
    assert!(replay.dispatch.is_none());
    let completed = reopened
        .finish_read_only_review(
            &scope,
            id(&follow_up.receipt, "id").unwrap(),
            &cheaper,
            follow_up.dispatch.unwrap().attempt,
            Outcome::Succeeded("local-review-receipt"),
            143,
        )
        .unwrap();
    assert_eq!(completed["status"], "succeeded");
    assert_eq!(completed["result"], "local-review-receipt");
    let terminal_replay = reopened
        .start_read_only_review(&scope, &cheaper, &next, false, &next_review.consent, 144)
        .unwrap();
    assert_eq!(terminal_replay.receipt, completed);
    assert!(terminal_replay.dispatch.is_none());
}

#[test]
fn raw_reservation_and_replaced_reviewer_cannot_bypass_the_read_only_route() {
    let (_directory, store, workspace, owner, _) = fixture();
    let created = store
        .create_read_only_review(workspace, &owner, policy(), 100)
        .unwrap();
    let scope = created_scope(workspace, &owner, &created);
    store
        .control_review_reservation(&scope, Control::Resume, 100)
        .unwrap();
    let generation = Uuid::new_v4();
    let selected = profile("Fixture model", generation, Some(0));
    let checks = [json!({"key":"price","title":"Monthly","internal":"Private annotation"})];
    let material = material(&checks);
    let reviewed = ready_preview(
        store
            .preview_read_only_review(&scope, &selected, &material, true, 100)
            .unwrap(),
    );
    assert_eq!(reviewed.packet["context"], "Private context");
    assert!(!reviewed.packet.to_string().contains("Private annotation"));
    assert!(
        store
            .reserve_review(
                &scope,
                Request {
                    key: "bypass".into(),
                    project: 0,
                    edition: "1".into(),
                    fields: BTreeMap::from([("payload".into(), "unreviewed".into())]),
                },
                0,
                100,
            )
            .is_err()
    );

    let peer = Owner {
        id: owner.id,
        session: "other-owner-browser".into(),
    };
    store.preview_sign_in(peer.id, &peer.session, 5000).unwrap();
    let other = Scope {
        owner: &peer,
        ..scope
    };
    assert_eq!(
        failure(store.start_read_only_review(
            &other,
            &selected,
            &material,
            true,
            &reviewed.consent,
            100
        )),
        CHANGED
    );
    let running = store
        .start_read_only_review(&scope, &selected, &material, true, &reviewed.consent, 100)
        .unwrap();
    let job = id(&running.receipt, "id").unwrap();
    let attempt = running.dispatch.unwrap().attempt;
    assert!(
        store
            .advance_review_reservation(
                &scope,
                job,
                Transition::Finish {
                    attempt,
                    outcome: Outcome::Succeeded("bypass")
                },
                101,
            )
            .is_err()
    );
    assert!(
        store
            .finish_read_only_review(
                &other,
                job,
                &selected,
                attempt,
                Outcome::Succeeded("wrong-browser"),
                101,
            )
            .is_err()
    );
    let replaced = profile("Fixture model", Uuid::new_v4(), Some(0));
    let fenced = store
        .finish_read_only_review(
            &scope,
            job,
            &replaced,
            attempt,
            Outcome::Succeeded("old-destination"),
            102,
        )
        .unwrap();
    assert_eq!(fenced["status"], "uncertain");
    assert!(fenced["result"].is_null());

    let fresh = ready_preview(
        store
            .preview_read_only_review(&scope, &replaced, &material, true, 102)
            .unwrap(),
    );
    assert_eq!(
        failure(store.start_read_only_review(
            &scope,
            &replaced,
            &material,
            true,
            &fresh.consent,
            102,
        )),
        "Use a new request key for changed input."
    );
    assert!(
        store
            .advance_review_reservation(&scope, job, Transition::ReconcileWorkspaceTask, 102)
            .is_err()
    );
    store
        .control_review_reservation(&scope, Control::Pause, 103)
        .unwrap();
    assert!(matches!(
        store
            .preview_read_only_review(&scope, &replaced, &material, true, 103)
            .unwrap(),
        Preview::Manual(MANUAL)
    ));
}
