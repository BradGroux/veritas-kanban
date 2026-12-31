use super::*;

const WORKSPACE: &str = "899d171e-cd3c-4453-b616-792a03e87b73";
const NOW: i64 = 1_900_000_000_000;
const DEADLINE: i64 = NOW + 10_000;

fn id(n: i64) -> String {
    format!("00000000-0000-4000-8000-{n:012x}")
}
fn identities() -> Vec<Value> {
    ["owner","reviewer","member","admin","reviewer","viewer"].into_iter().enumerate()
        .map(|(index,role)|json!({"id":id(index as i64+1),"role":role,"name":format!("Member {index}")})).collect()
}
fn board() -> Value {
    json!({"projects":["Launch"],"tasks":[{
        "id":1,"title":"Review the launch result","p":0,"type":0,"owner":0,"reviewer":1,
        "s":2,"bin":"","checks":[["Verify the result",true]],"output":"Results for the current edition",
        "events":[],"desc":"","date":""
    }]})
}
fn context<'a>(board: &'a Value, accounts: &'a [Value], actor: &'a str) -> Context<'a> {
    Context {
        workspace: WORKSPACE,
        board,
        accounts,
        profiles: &[],
        actor,
        revision: 6,
        now: NOW,
    }
}
fn request(command: &str, extra: Value) -> Value {
    let mut request = json!({"workspace":WORKSPACE,"apiVersion":1,"task":1,"command":command});
    request
        .as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    request
}
fn invoke(
    ctx: &Context,
    latest: Option<&Value>,
    request: &Value,
    next: i64,
) -> Result<Update, BoardError> {
    let mut counter = next;
    command(ctx, request, latest, None, &mut || {
        let value = id(counter);
        counter += 1;
        value
    })
}
fn opened(ctx: &Context, mode: &str, seats: Vec<String>) -> Update {
    invoke(
        ctx,
        None,
        &request(
            "open",
            json!({
                "mode":mode,"seats":seats,"previous":null,"revision":ctx.revision,
                "question":"Is this ready?","deadline":DEADLINE,
                "starting":opinion("Keep the current draft"),
            }),
        ),
        100,
    )
    .unwrap()
}
fn opinion(recommendation: &str) -> Value {
    json!({"recommendation":recommendation,"alternative":"Try a limited launch",
        "evidence":"Compare the last two measured outcomes","reconsider":"The capacity check changes"})
}
fn answer(finding: &str) -> Value {
    json!([{"check":"task-0","finding":finding,"evidence":"Reopened the saved result",
        "location":"Summary","observation":"The final total needs independent confirmation"}])
}
fn partner<'a>(ctx: &Context<'a>, actor: &'a str) -> Context<'a> {
    Context {
        workspace: ctx.workspace,
        board: ctx.board,
        accounts: ctx.accounts,
        profiles: ctx.profiles,
        actor,
        revision: ctx.revision,
        now: ctx.now,
    }
}
fn restored(value: &Value) -> Value {
    assert!(valid_archive(value));
    let mut invalid = value.clone();
    invalid["closed"] = json!("unknown");
    assert!(!valid_archive(&invalid));
    if let Some((_, seal)) = invalid["seals"].as_object_mut().unwrap().iter_mut().next() {
        seal["body"] = json!([]);
        invalid["closed"] = value["closed"].clone();
        assert!(!valid_archive(&invalid));
    }
    serde_json::from_str(&value.to_string()).unwrap()
}

#[test]
fn choice_round_rejects_duplicate_or_ineligible_human_seats() {
    let board = board();
    let people = identities();
    let decider_id = id(2);
    let ctx = context(&board, &people, &decider_id);
    for seats in [
        vec![id(3), id(3), id(4)],
        vec![id(1), id(3), id(4)],
        vec![id(2), id(3), id(4)],
        vec![id(3), id(4), id(6)],
    ] {
        let result = invoke(
            &ctx,
            None,
            &request(
                "open",
                json!({
                    "mode":"choice","seats":seats,"previous":null,"revision":6,
                    "question":"Is this ready?","deadline":DEADLINE,
                    "starting":opinion("Keep the current draft")
                }),
            ),
            100,
        )
        .unwrap_err();
        assert_eq!(
            result.message,
            "Choose different active people for each independent role."
        );
    }
    let opened = opened(&ctx, "choice", vec![id(3), id(4), id(5)]);
    assert_eq!(opened.reply["received"], 0);
    assert_eq!(opened.reply["roles"].as_array().unwrap().len(), 3);
    let mut round = opened.rounds[0].clone();
    for seat in 3..=5 {
        let identity = id(seat);
        let participant = partner(&ctx, &identity);
        let draft = invoke(
            &participant,
            Some(&round),
            &request(
                "submit",
                json!({
                    "id":id(100),"body":opinion("Approve a limited launch")
                }),
            ),
            100 + seat,
        )
        .unwrap();
        round = restored(&draft.rounds[0]);
        if seat < 5 {
            let outsider = id(5);
            let read = invoke(
                &partner(&ctx, &outsider),
                Some(&round),
                &request("read", json!({})),
                110,
            )
            .unwrap();
            assert_eq!(read.reply["replies"], json!({}));
            assert!(read.reply.get("starting").is_none());
        }
    }
    let result = invoke(
        &ctx,
        Some(&round),
        &request(
            "choose",
            json!({"id":id(100),"reason":"The measured scope was ready."}),
        ),
        110,
    )
    .unwrap();
    assert_eq!(result.reply["closed"], "choose");
    assert_eq!(result.reply["received"], 3);
    assert!(
        invoke(
            &ctx,
            result.rounds.first(),
            &request("choose", json!({"id":id(100),"reason":"Another choice."})),
            111
        )
        .is_err()
    );
}

#[test]
fn result_drafts_survive_restart_and_sealed_dissent_requires_a_current_retest() {
    let board = board();
    let people = identities();
    let decider_id = id(2);
    let peer_id = id(3);
    let ctx = context(&board, &people, &decider_id);
    let peer = partner(&ctx, &peer_id);
    let opened = opened(&ctx, "result", vec![decider_id.clone(), peer_id.clone()]);
    let round = &opened.rounds[0];
    let first = invoke(
        &peer,
        Some(round),
        &request(
            "draft",
            json!({"id":id(100),"version":0,"text":"Private concern"}),
        ),
        101,
    )
    .unwrap();
    let round = restored(&first.rounds[0]);
    assert_eq!(first.reply["draft"]["text"], "Private concern");
    let another = invoke(&ctx, Some(&round), &request("read", json!({})), 101).unwrap();
    assert!(another.reply.get("draft").is_none());
    assert!(
        invoke(
            &peer,
            Some(&round),
            &request("draft", json!({"id":id(100),"version":0,"text":"Stale"})),
            101
        )
        .is_err()
    );
    let sent = request("submit", json!({"id":id(100),"body":answer("concern")}));
    let first = invoke(&peer, Some(&round), &sent, 101).unwrap();
    let round = restored(&first.rounds[0]);
    let retry = invoke(&peer, Some(&round), &sent, 999).unwrap();
    assert_eq!(retry.reply, first.reply);
    assert!(retry.rounds.is_empty());
    let different = request("submit", json!({"id":id(100),"body":answer("supported")}));
    assert!(invoke(&peer, Some(&round), &different, 111).is_err());
    let second = invoke(&ctx, Some(&round), &different, 102).unwrap();
    let round = restored(&second.rounds[0]);
    let deny = invoke(
        &ctx,
        Some(&round),
        &request("approve", json!({"id":id(100),"reason":"Approve"})),
        110,
    )
    .unwrap_err();
    assert_eq!(deny.message, "Resolve each material concern first.");
    let read = invoke(&ctx, Some(&round), &request("read", json!({})), 110).unwrap();
    let key = read.reply["concerns"][0]["key"].clone();
    let closed=invoke(&ctx,Some(&round),&request("resolve",json!({"id":id(100),"key":key,"version":0,
        "outcome":"resolved","reason":"The retest reproduced the reported total.","evidence":"Two independent calculations matched."})),110).unwrap();
    let approved = invoke(
        &ctx,
        closed.rounds.first(),
        &request(
            "approve",
            json!({"id":id(100),"reason":"The retest passed."}),
        ),
        111,
    )
    .unwrap();
    let round = restored(&approved.rounds[0]);
    assert_eq!(approved.reply["closed"], "approve");
    assert_eq!(rows(&approved.reply["concerns"][0]["history"]).len(), 1);
    assert_eq!(
        check_completion(&ctx, &board["tasks"][0], Some(&round)),
        Ok(())
    );
    let mut new_board = board.clone();
    new_board["tasks"][0]["output"] = json!("Different evidence");
    let changed = context(&new_board, &people, &decider_id);
    assert!(check_completion(&changed, &new_board["tasks"][0], Some(&round)).is_err());
    let stale = invoke(&changed, Some(&round), &request("read", json!({})), 111).unwrap();
    assert_eq!(stale.reply["stale"], true);
    let mut removed = round.clone();
    withdraw_account(&mut removed, &peer_id);
    assert!(check_completion(&ctx, &board["tasks"][0], Some(&removed)).is_err());
    assert_eq!(removed["decision"], round["decision"]);
}

#[test]
fn absent_seat_keeps_deadline_from_becoming_approval() {
    let board = board();
    let people = identities();
    let decider_id = id(2);
    let peer_id = id(3);
    let ctx = context(&board, &people, &decider_id);
    let opened = opened(&ctx, "result", vec![id(2), peer_id.clone()]);
    let round = restored(&opened.rounds[0]);
    let expired = Context {
        now: DEADLINE,
        ..ctx
    };
    let result = invoke(&expired, Some(&round), &request("read", json!({})), 111).unwrap();
    assert_eq!(result.reply["closed"], "deadline");
    assert_eq!(result.reply["received"], 0);
    assert_eq!(result.reply["missing"], json!([id(2), peer_id]));
    let peer = partner(&expired, &peer_id);
    assert_eq!(
        invoke(
            &peer,
            result.rounds.first(),
            &request("submit", json!({"id":id(100),"body":answer("supported")})),
            111
        )
        .unwrap_err()
        .message,
        "This seat is closed."
    );
    assert_eq!(
        invoke(
            &expired,
            result.rounds.first(),
            &request("approve", json!({"id":id(100),"reason":"Missing reply."})),
            111
        )
        .unwrap_err()
        .message,
        "Complete the required independent responses first."
    );
    assert_eq!(
        inbox_entry(&expired, 1, &round).unwrap().reply["action"],
        "Check missed deadline"
    );
}

fn profile(id: &str, identity: &str, operator: &str, model: &str) -> Value {
    json!({"id":id,"identity":identity,"provider":"Fixture","model":model,"operator":operator,
        "path":"local fixture","version":"1","role":"reviewer","qualified":true})
}
fn returned(packet: &Value, finding: &str) -> Value {
    let mut item = answer(finding)[0].clone();
    item["uncertainty"] = json!("Limited test duration");
    item["suggestion"] = json!("Repeat the longer run");
    json!({"revision":packet["revision"],"attempt":packet["attempt"],"body":[item],"elapsedMs":4,"usage":null,"actualCents":null})
}

#[test]
fn agent_advice_counts_required_nonabstaining_agents_and_never_approves() {
    let board = board();
    let people = identities();
    let decider_id = id(2);
    let profiles = vec![
        profile("first", "first-agent", "operator-one", "one"),
        profile("second", "second-agent", "operator-two", "two"),
    ];
    let ctx = Context {
        profiles: &profiles,
        ..context(&board, &people, &decider_id)
    };
    let params = json!({"mode":"advice","seats":[],"previous":null,"revision":6,
        "question":"Is this ready?","deadline":DEADLINE,
        "panel":{"ids":["first","second"],"minimum":1,"required":["first"],"diversity":"both","omitResult":true}});
    let preview = invoke(&ctx, None, &request("preview", params.clone()), 100).unwrap();
    assert_eq!(preview.reply["output"], "");
    assert!(preview.rounds.is_empty());
    let mut confirmed = params;
    confirmed["consent"] = preview.reply["consent"].clone();
    let open = invoke(&ctx, None, &request("open", confirmed), 100).unwrap();
    let initial = restored(&open.rounds[0]);
    let second = AgentPrincipal {
        workspace: WORKSPACE,
        task: 1,
        round: initial["id"].as_str().unwrap(),
        id: "second",
        identity: "second-agent",
        attempt: None,
        expires: DEADLINE,
        registered: Some(&profiles[1]),
    };
    let packet = exchange(&ctx, &second, &initial, None, &mut || id(111)).unwrap();
    assert_eq!(packet.reply["output"], "");
    let saved = exchange(
        &ctx,
        &second,
        &initial,
        Some(&returned(&packet.reply, "supported")),
        &mut || id(112),
    )
    .unwrap();
    let round = restored(&saved.rounds[0]);
    let first = AgentPrincipal {
        id: "first",
        identity: "first-agent",
        registered: Some(&profiles[0]),
        ..second
    };
    let packet = exchange(&ctx, &first, &round, None, &mut || id(111)).unwrap();
    let abstained = exchange(
        &ctx,
        &first,
        &round,
        Some(&returned(&packet.reply, "abstain")),
        &mut || id(113),
    )
    .unwrap();
    let view = invoke(
        &ctx,
        abstained.rounds.first(),
        &request("read", json!({})),
        110,
    )
    .unwrap();
    assert_eq!(
        view.reply["agentProgress"],
        json!({"received":1,"abstentions":1,"missing":["first"],"met":false})
    );
    assert!(view.reply["closed"].is_null());
    assert!(
        invoke(
            &ctx,
            abstained.rounds.first(),
            &request("approve", json!({"id":id(100),"reason":"Advice only."})),
            121
        )
        .is_err()
    );
    let active = &abstained.rounds[0];
    assert_eq!(
        exchange(
            &ctx,
            &first,
            active,
            Some(&returned(&packet.reply, "abstain")),
            &mut || id(114)
        )
        .unwrap()
        .reply,
        abstained.reply
    );
    let changed_profiles = vec![
        profile("first", "first-agent", "operator-two", "one"),
        profiles[1].clone(),
    ];
    let changed = Context {
        profiles: &changed_profiles,
        ..ctx
    };
    let read = invoke(&changed, Some(active), &request("read", json!({})), 115).unwrap();
    assert_eq!(read.reply["closed"], "changed");
    assert_eq!(read.reply["reviewerChanged"], true);
}

#[test]
fn agent_and_operator_must_be_distinct_from_each_human_seat() {
    let board = board();
    let people = identities();
    let decider_id = id(2);
    let peer_id = id(3);
    let colliding = vec![profile("first", "separate-agent", &peer_id, "one")];
    let ctx = Context {
        profiles: &colliding,
        ..context(&board, &people, &decider_id)
    };
    let result = invoke(
        &ctx,
        None,
        &request(
            "preview",
            json!({
                "mode":"result","seats":[id(2),id(3)],"previous":null,"revision":6,
                "question":"Is this ready?","deadline":DEADLINE,
                "panel":{"ids":["first"],"minimum":1,"required":[],"diversity":"identity"}
            }),
        ),
        100,
    )
    .unwrap_err();
    assert_eq!(
        result.message,
        "An agent or its operator also has a human seat. Choose a different reviewer."
    );
}

#[test]
fn mixed_result_needs_human_decision_and_current_evidence_after_restart() {
    let board = board();
    let people = identities();
    let decider_id = id(2);
    let peer_id = id(3);
    let profiles = vec![profile("first", "sample-agent", "sample-operator", "one")];
    let ctx = Context {
        profiles: &profiles,
        ..context(&board, &people, &decider_id)
    };
    let mut params = json!({
        "mode":"result","seats":[decider_id,peer_id],"previous":null,"revision":6,
        "question":"Is the launch result ready?","deadline":DEADLINE,
        "panel":{"ids":["first"],"minimum":1,"required":["first"],"diversity":"identity"}
    });
    let preview = invoke(&ctx, None, &request("preview", params.clone()), 100).unwrap();
    params["consent"] = preview.reply["consent"].clone();
    let open = invoke(&ctx, None, &request("open", params), 100).unwrap();
    let mut round = restored(&open.rounds[0]);
    let submit = request("submit", json!({"id":id(100),"body":answer("supported")}));
    let approve = request(
        "approve",
        json!({"id":id(100),"reason":"The required checks passed."}),
    );
    for actor in [&decider_id, &peer_id] {
        let response = invoke(&partner(&ctx, actor), Some(&round), &submit, 104).unwrap();
        round = restored(&response.rounds[0]);
    }
    assert!(invoke(&ctx, Some(&round), &approve, 106).is_err());
    let round_id = id(100);
    let agent = AgentPrincipal {
        workspace: WORKSPACE,
        task: 1,
        round: &round_id,
        id: "first",
        identity: "sample-agent",
        attempt: None,
        expires: DEADLINE,
        registered: Some(&profiles[0]),
    };
    let packet = exchange(&ctx, &agent, &round, None, &mut || id(107)).unwrap();
    let reply = returned(&packet.reply, "supported");
    let mut wrong_revision = reply.clone();
    wrong_revision["revision"] = json!("0".repeat(64));
    assert!(exchange(&ctx, &agent, &round, Some(&wrong_revision), &mut || id(107)).is_err());
    let mut wrong_attempt = reply.clone();
    wrong_attempt["attempt"] = json!(id(108));
    assert!(exchange(&ctx, &agent, &round, Some(&wrong_attempt), &mut || id(107)).is_err());
    let output = exchange(&ctx, &agent, &round, Some(&reply), &mut || id(109)).unwrap();
    let round = restored(&output.rounds[0]);
    let read = invoke(&ctx, Some(&round), &request("read", json!({})), 110).unwrap();
    assert_eq!(read.reply["agentProgress"]["met"], true);
    assert_eq!(read.reply["received"], 2);
    assert_eq!(read.reply["closed"], "collected");
    assert_eq!(read.reply["decision"], Value::Null);
    assert!(check_completion(&ctx, &board["tasks"][0], Some(&round)).is_err());
    assert!(invoke(&partner(&ctx, &peer_id), Some(&round), &approve, 111).is_err());
    let approved = invoke(&ctx, Some(&round), &approve, 111).unwrap();
    assert_eq!(approved.reply["closed"], "approve");
    assert!(check_completion(&ctx, &board["tasks"][0], approved.rounds.first()).is_ok());
}
