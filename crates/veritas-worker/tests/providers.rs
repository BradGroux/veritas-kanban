use serde_json::{Value, json};
use std::{collections::BTreeMap, num::NonZeroU16, time::Duration};
use tokio::sync::watch;
use uuid::Uuid;
use veritas_worker::providers::{
    Attempt, Authorized, Billing, Catalog, Error, Fixture, Kind, MemberRole, Outcome, Principal,
    Readiness, Registration, Request, Surface, Use, pi, rex, run_fixture,
};

fn principal(surface: Surface, role: MemberRole) -> Principal {
    Principal {
        workspace: Uuid::new_v4(),
        actor: Uuid::new_v4(),
        session: Uuid::new_v4(),
        surface,
        role,
    }
}

fn route(who: Principal, kind: Kind, model: &str, personal: bool) -> Registration {
    Registration {
        kind,
        model: model.to_owned(),
        generation: Uuid::new_v4(),
        readiness: Readiness::Ready,
        uses: match kind {
            Kind::Pi => vec![Use::Chat, Use::Review],
            Kind::Codex => vec![Use::Chat, Use::Coding],
            Kind::Harness => vec![Use::Chat, Use::Review, Use::Coding],
            _ => vec![Use::Chat],
        },
        primary: true,
        workspace: who.workspace,
        owner: personal.then_some((who.actor, who.session)),
        monthly_limit: (kind == Kind::WorkspaceModel).then_some(2),
    }
}

fn request(who: Principal, engine: &str) -> Request {
    serde_json::from_value(json!({
        "binding": {
            "workspace": who.workspace, "session": who.session,
            "attempt": Uuid::new_v4(), "task": 7
        },
        "thread": Uuid::new_v4(),
        "engine": engine,
        "purpose": "chat",
        "messages": [{"role":"user","content":"Fictional private prompt"}],
        "context": "Fictional private task data"
    }))
    .unwrap()
}

fn allow(catalog: &Catalog, who: Principal, request: &Request) -> Authorized {
    let preview = catalog.preview(who, request).unwrap();
    catalog
        .authorize(who, request, &preview, true, |_| Ok(()))
        .unwrap()
}

#[test]
fn picker_preserves_route_names_scope_and_defaults_without_optional_runtimes() {
    let mut catalog = Catalog::default();
    let team = principal(Surface::TeamWeb, MemberRole::Owner);
    let mac = principal(Surface::MacPersonal, MemberRole::Owner);
    let web = principal(Surface::PersonalWeb, MemberRole::Owner);
    let entries = |catalog: &Catalog, who, task| {
        catalog
            .picker(who, task)
            .into_iter()
            .map(|entry| entry.engine)
            .collect::<Vec<_>>()
    };
    assert_eq!(entries(&catalog, web, Some(7)), [""]);
    let mut secondary = route(team, Kind::WorkspaceModel, "fixture-fast", false);
    secondary.primary = false;
    catalog.register(secondary).unwrap();
    for (who, kind, model, private) in [
        (team, Kind::WorkspaceModel, "fixture-default", false),
        (team, Kind::PersonalOpenAi, "fixture-openai", true),
        (team, Kind::PersonalGemini, "fixture-gemini", true),
        (team, Kind::PersonalGeminiApi, "fixture-gemini-key", true),
        (web, Kind::Veritas, "fixture-local", false),
        (web, Kind::Harness, "fixture-harness", false),
        (web, Kind::Pi, "fixture-pi", false),
        (mac, Kind::Apple, "fixture-apple", false),
        (mac, Kind::OpenAi, "fixture-openai", true),
        (mac, Kind::Codex, "fixture-codex", true),
        (mac, Kind::Antigravity, "fixture-antigravity", true),
        (mac, Kind::Pi, "fixture-pi", false),
    ] {
        catalog.register(route(who, kind, model, private)).unwrap();
    }
    assert_eq!(
        entries(&catalog, team, Some(7)),
        [
            "",
            "Workspace model",
            "Workspace model:fixture-fast",
            "My OpenAI",
            "My Gemini",
            "My Gemini API"
        ]
    );
    assert_eq!(entries(&catalog, web, None), ["", "Veritas", "My harness"]);
    assert_eq!(
        entries(&catalog, web, Some(7)),
        ["", "Veritas", "My harness", "Pi"]
    );
    assert_eq!(
        entries(&catalog, mac, Some(7)),
        [
            "",
            "On this Mac",
            "OpenAI",
            "ChatGPT via Codex",
            "Google Antigravity",
            "Pi"
        ]
    );
    let mut member = Principal {
        actor: Uuid::new_v4(),
        session: Uuid::new_v4(),
        role: MemberRole::Member,
        ..team
    };
    let own = request(member, "Workspace model");
    assert_eq!(
        catalog.preview(member, &own).unwrap().route.billing,
        Billing::Workspace
    );
    assert_eq!(
        entries(&catalog, member, None),
        ["", "Workspace model", "Workspace model:fixture-fast"]
    );
    assert_eq!(
        catalog.preview(member, &request(member, "My OpenAI")),
        Err(Error::Unavailable)
    );
    for allowed in [MemberRole::Admin, MemberRole::Member] {
        member.role = allowed;
        assert!(catalog.preview(member, &own).is_ok());
    }
    for denied in [MemberRole::Reviewer, MemberRole::Viewer, MemberRole::Agent] {
        member.role = denied;
        assert!(entries(&catalog, member, Some(7)).is_empty());
        assert_eq!(catalog.preview(member, &own), Err(Error::Denied));
    }
    let foreign = Principal {
        workspace: Uuid::new_v4(),
        ..team
    };
    assert_eq!(
        catalog.preview(foreign, &request(foreign, "Workspace model")),
        Err(Error::Unavailable)
    );
    let stale = Principal {
        session: Uuid::new_v4(),
        ..team
    };
    assert_eq!(
        catalog.preview(stale, &request(stale, "My OpenAI")),
        Err(Error::Unavailable)
    );
    catalog.remove(
        team.workspace,
        Some((team.actor, team.session)),
        "My OpenAI",
    );
    assert_eq!(
        catalog.preview(team, &request(team, "My OpenAI")),
        Err(Error::Unavailable)
    );

    use veritas_worker::providers::profiles;
    assert_eq!(profiles::CODING.len(), 13);
    assert!(
        profiles::CODING
            .iter()
            .all(|profile| profile.purpose == Use::Coding
                && profile.readiness == Readiness::MissingRuntime)
    );
    assert_eq!(profiles::REVIEW.len(), 8);
    assert!(profiles::REVIEW.iter().all(
        |profile| profile.purpose == Use::Review && profile.readiness == Readiness::Unqualified
    ));
}

#[test]
fn consent_is_exact_and_quota_and_duplicate_denials_precede_dispatch() {
    let who = principal(Surface::TeamWeb, MemberRole::Member);
    let mut catalog = Catalog::default();
    let registration = route(who, Kind::WorkspaceModel, "fixture", false);
    catalog.register(registration.clone()).unwrap();
    let mut request = request(who, "Workspace model");
    let preview = catalog.preview(who, &request).unwrap();
    assert!(preview.requires_consent);
    let preview_json = serde_json::to_string(&preview).unwrap();
    assert!(!preview_json.contains("Fictional private"));
    assert!(matches!(
        catalog.authorize(who, &request, &preview, false, |_| panic!()),
        Err(Error::ConsentRequired)
    ));
    request.context.push_str(" changed");
    assert!(matches!(
        catalog.authorize(who, &request, &preview, true, |_| panic!()),
        Err(Error::Changed)
    ));
    request.context = "x".repeat(16_000);
    assert_eq!(catalog.preview(who, &request), Err(Error::Invalid));
    request.context.clear();
    let preview = catalog.preview(who, &request).unwrap();
    request.purpose = Use::Coding;
    assert_eq!(catalog.preview(who, &request), Err(Error::Denied));
    request.purpose = Use::Chat;
    // This fixture stands in for one atomic reservation transaction.
    let mut admitted = BTreeMap::new();
    let mut reserve = |reservation: veritas_worker::providers::Reservation| {
        assert_eq!(reservation.billing, Billing::Workspace);
        assert_eq!(reservation.binding.workspace, who.workspace);
        assert_eq!(reservation.monthly_limit, Some(2));
        if admitted.contains_key(&reservation.binding.attempt) {
            return Err(Error::Duplicate);
        }
        if admitted.len() >= 2 {
            return Err(Error::Quota);
        }
        admitted.insert(reservation.binding.attempt, reservation.decision_digest);
        Ok(())
    };
    assert!(
        catalog
            .authorize(who, &request, &preview, true, &mut reserve)
            .is_ok()
    );
    assert!(matches!(
        catalog.authorize(who, &request, &preview, true, &mut reserve),
        Err(Error::Duplicate)
    ));
    request.binding.attempt = Uuid::new_v4();
    let current = catalog.preview(who, &request).unwrap();
    assert!(
        catalog
            .authorize(who, &request, &current, true, &mut reserve)
            .is_ok()
    );
    request.binding.attempt = Uuid::new_v4();
    let current = catalog.preview(who, &request).unwrap();
    assert!(matches!(
        catalog.authorize(who, &request, &current, true, &mut reserve),
        Err(Error::Quota)
    ));
    catalog
        .register(Registration {
            generation: Uuid::new_v4(),
            ..registration.clone()
        })
        .unwrap();
    assert!(matches!(
        catalog.authorize(who, &request, &current, true, |_| panic!()),
        Err(Error::Changed)
    ));
    catalog
        .register(Registration {
            readiness: Readiness::MissingModel,
            ..registration
        })
        .unwrap();
    assert_eq!(catalog.preview(who, &request), Err(Error::Unavailable));
}

#[tokio::test]
async fn fixture_result_keeps_reply_private_and_handles_denials_timeout_and_cancel() {
    let who = principal(Surface::MacPersonal, MemberRole::Owner);
    let mut catalog = Catalog::default();
    catalog
        .register(route(who, Kind::Codex, "fixture", true))
        .unwrap();
    let mut request = request(who, "ChatGPT via Codex");
    request.purpose = Use::Coding;
    let (cancel, receiver) = watch::channel(false);
    for (fixture, timeout, expected) in [
        (Fixture::Reply, 200, Outcome::Review),
        (Fixture::Slow, 10, Outcome::Timeout),
        (Fixture::Failure, 200, Outcome::Failed),
        (Fixture::Unavailable, 200, Outcome::Unavailable),
    ] {
        request.binding.attempt = Uuid::new_v4();
        let result = run_fixture(
            allow(&catalog, who, &request),
            fixture,
            Duration::from_millis(timeout),
            receiver.clone(),
        )
        .await;
        assert_eq!(result.evidence.outcome, expected);
        assert_eq!(result.evidence.binding, request.binding);
        assert_eq!(result.reply.is_some(), expected == Outcome::Review);
        assert!(result.evidence.synthetic);
        let evidence = serde_json::to_string(&result.evidence).unwrap();
        assert!(!evidence.contains("Fictional private"));
        assert!(!evidence.contains("Fixture reply"));
    }
    request.binding.attempt = Uuid::new_v4();
    let (cancelled, ()) = tokio::join!(
        run_fixture(
            allow(&catalog, who, &request),
            Fixture::Slow,
            Duration::from_secs(1),
            receiver.clone()
        ),
        async {
            tokio::time::sleep(Duration::from_millis(10)).await;
            cancel.send(true).unwrap();
        }
    );
    assert_eq!(cancelled.evidence.outcome, Outcome::Cancelled);
    assert!(cancelled.reply.is_none());
    let (disconnect, receiver) = watch::channel(false);
    drop(disconnect);
    let interrupted = run_fixture(
        allow(&catalog, who, &request),
        Fixture::Slow,
        Duration::from_secs(1),
        receiver,
    )
    .await;
    assert_eq!(interrupted.evidence.outcome, Outcome::Interrupted);
}

fn probe(version: &str, model: bool) -> Result<pi::Model, pi::CapabilityError> {
    let (mut probe, commands) = pi::Probe::new(Some(version), true)?;
    for command in commands.into_iter().rev() {
        let packet = serde_json::to_value(command).unwrap();
        let selected = json!({"provider":"fixture","id":"fixture-pi"});
        let data = match packet["type"].as_str().unwrap() {
            "get_state" => json!({"isStreaming":false,"messageCount":0,"pendingMessageCount":0,
                "model": if model { selected.clone() } else { Value::Null }}),
            "get_session_stats" => json!({"totalMessages":0,"toolCalls":0}),
            "get_available_models" => json!({"models":[selected]}),
            _ => panic!("unexpected readiness request"),
        };
        probe.receive(&serde_json::to_vec(&json!({
            "type":"response", "success":true, "command": packet["type"], "id": packet["id"], "data": data
        })).unwrap())?;
    }
    probe.finish()
}

#[test]
fn pi_probe_distinguishes_runtime_model_and_protocol() {
    use pi::CapabilityError::{Disabled, Incompatible, MissingModel, MissingRuntime};
    assert!(matches!(
        pi::Probe::new(Some("1.12.0"), false),
        Err(Disabled)
    ));
    assert!(matches!(pi::Probe::new(None, true), Err(MissingRuntime)));
    assert!(matches!(
        pi::Probe::new(Some("1.9.0"), true),
        Err(Incompatible)
    ));
    assert_eq!(probe("1.8.0", false), Err(MissingModel));
    assert_eq!(probe("1.12.0", true).unwrap().id, "fixture-pi");
    let (mut bad, _) = pi::Probe::new(Some("1.12.0"), true).unwrap();
    assert_eq!(bad.receive(b"malformed"), Err(Incompatible));
    assert_eq!(bad.finish(), Err(Incompatible));
}

fn turn() -> (pi::Turn, Value, Attempt) {
    let who = principal(Surface::PersonalWeb, MemberRole::Owner);
    let mut catalog = Catalog::default();
    catalog
        .register(route(who, Kind::Pi, "fixture-pi", false))
        .unwrap();
    let mut request = request(who, "Pi");
    request.purpose = Use::Review;
    let probed = probe("1.10.0", true).unwrap();
    assert!(matches!(
        pi::Turn::start(allow(&catalog, who, &request), "1.8.0", &probed, &probed),
        Err(pi::CapabilityError::Incompatible)
    ));
    let drifted = pi::Model {
        provider: "fixture-other".to_owned(),
        ..probed.clone()
    };
    assert!(matches!(
        pi::Turn::start(allow(&catalog, who, &request), "1.10.0", &probed, &drifted),
        Err(pi::CapabilityError::Changed)
    ));
    let authorized = allow(&catalog, who, &request);
    let payload = String::from_utf8(authorized.payload().to_vec()).unwrap();
    let (turn, command) = pi::Turn::start(authorized, "1.10.0", &probed, &probed).unwrap();
    let command = serde_json::to_value(command).unwrap();
    assert_eq!(command["type"], "prompt");
    assert_eq!(command["message"], payload);
    (turn, command["id"].clone(), request.binding)
}

fn receive(turn: &mut pi::Turn, row: Value) {
    turn.receive(&serde_json::to_vec(&row).unwrap());
}

fn accept(turn: &mut pi::Turn, id: &Value, disposition: &str) {
    receive(
        turn,
        json!({"type":"response","command":"prompt","id":id,"success":true,"data":{"disposition":disposition}}),
    );
}

#[test]
fn pi_requires_settle_and_exact_resume_preserves_order_without_partial_text() {
    let (mut turn, id, binding) = turn();
    accept(&mut turn, &id, "started");
    receive(&mut turn, json!({"type":"agent_start"}));
    receive(
        &mut turn,
        json!({"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"private partial"}}),
    );
    receive(&mut turn, json!({"type":"auto_retry_start"}));
    receive(&mut turn, json!({"type":"auto_retry_end","success":true}));
    receive(
        &mut turn,
        json!({"type":"compaction_end","result":{"usage":{"input":5}}}),
    );
    receive(
        &mut turn,
        json!({"type":"message_end","message":{
            "role":"assistant","stopReason":"stop","content":[{"type":"text","text":"Ready for review."}],
            "usage":{"input":19,"output":4}
        }}),
    );
    receive(&mut turn, json!({"type":"agent_end"}));
    let progress = turn.resume(binding, true).unwrap();
    assert_eq!(progress.status, None);
    assert_eq!(
        progress.usage,
        pi::Usage {
            input: 24,
            output: 4
        }
    );
    assert!(
        !serde_json::to_string(progress)
            .unwrap()
            .contains("private partial")
    );
    assert!(turn.resume(binding, false).is_err());
    for wrong in [
        Attempt {
            workspace: Uuid::new_v4(),
            ..binding
        },
        Attempt {
            session: Uuid::new_v4(),
            ..binding
        },
        Attempt {
            attempt: Uuid::new_v4(),
            ..binding
        },
        Attempt {
            task: 900,
            ..binding
        },
    ] {
        assert!(turn.resume(wrong, true).is_err());
    }
    receive(&mut turn, json!({"type":"agent_settled","aborted":false}));
    assert!(turn.resume(binding, true).is_err());
    let result = turn.finish(true);
    assert_eq!(result.reply.as_deref(), Some("Ready for review."));
    assert_eq!(result.progress.status, Some(pi::Status::Review));
    assert_eq!(
        result.progress.events,
        [
            pi::Event::Accepted,
            pi::Event::AgentStart,
            pi::Event::Streaming,
            pi::Event::AutoRetryStart,
            pi::Event::AutoRetryEnd,
            pi::Event::CompactionEnd,
            pi::Event::Assistant,
            pi::Event::AgentEnd,
            pi::Event::Settled
        ]
    );
}

#[test]
fn pi_fences_late_completion_and_handles_tool_drift_and_transport_failure() {
    for timeout in [false, true] {
        let (mut active, id, _) = turn();
        accept(&mut active, &id, "started");
        let abort = serde_json::to_value(active.stop_and_abort(timeout).unwrap()).unwrap();
        assert_eq!(abort["type"], "abort");
        assert_ne!(abort["id"], id);
        assert!(active.stop_and_abort(timeout).is_none());
        receive(&mut active, json!({"type":"agent_settled","aborted":false}));
        let result = active.finish(false);
        assert_eq!(
            result.progress.status,
            Some(if timeout {
                pi::Status::Timeout
            } else {
                pi::Status::Cancelled
            })
        );
        assert!(result.reply.is_none());
    }
    let (mut active, id, _) = turn();
    accept(&mut active, &id, "started");
    receive(
        &mut active,
        json!({"type":"tool_execution_start","toolName":"private tool"}),
    );
    let denied = active.finish(true);
    assert_eq!(denied.progress.status, Some(pi::Status::Denied));
    assert!(
        !serde_json::to_string(&denied.progress)
            .unwrap()
            .contains("private tool")
    );
    let (mut active, id, _) = turn();
    accept(&mut active, &id, "handled");
    assert_eq!(
        active.finish(true).progress.status,
        Some(pi::Status::Handled)
    );
    let (mut active, id, _) = turn();
    receive(
        &mut active,
        json!({"type":"response","command":"prompt","id":id,"success":false}),
    );
    assert_eq!(
        active.finish(true).progress.status,
        Some(pi::Status::Rejected)
    );
    let (mut active, id, _) = turn();
    accept(&mut active, &id, "started");
    assert_eq!(
        active.finish(false).progress.status,
        Some(pi::Status::Interrupted)
    );
    let (mut active, _, _) = turn();
    accept(&mut active, &json!(Uuid::new_v4()), "started");
    assert_eq!(
        active.finish(true).progress.status,
        Some(pi::Status::Invalid)
    );
}

fn current(task: u64) -> rex::Current {
    let who = principal(Surface::PersonalWeb, MemberRole::Owner);
    rex::Current {
        identity: rex::Identity {
            binding: Attempt {
                workspace: who.workspace,
                session: who.session,
                attempt: Uuid::new_v4(),
                task,
            },
            client: Uuid::new_v4(),
            terminal_session: Uuid::new_v4(),
        },
        pane: rex::Pane {
            checkout_digest: [1; 32],
            window: Uuid::new_v4(),
            block: Uuid::new_v4(),
        },
        allowed: true,
        local: true,
        capability: rex::Capability::StatusProtocol,
        state: rex::State::Working,
    }
}

#[test]
fn rex_reconnect_is_read_only_and_revalidates_the_exact_current_pane() {
    let current = current(7);
    let other = rex::Current {
        identity: rex::Identity {
            binding: Attempt {
                task: 8,
                attempt: Uuid::new_v4(),
                ..current.identity.binding
            },
            ..current.identity
        },
        pane: rex::Pane {
            block: Uuid::new_v4(),
            ..current.pane
        },
        ..current
    };
    let record = rex::Viewers::bind(current.identity, current).unwrap();
    let other_record = rex::Viewers::bind(other.identity, other).unwrap();
    let port = NonZeroU16::new(2100).unwrap();
    let mut watchers = rex::Viewers::default();
    let first = watchers.attach(record, current).unwrap();
    assert_eq!(watchers.attach(record, current).unwrap(), first);
    let second = watchers.attach(other_record, other).unwrap();
    assert_eq!(
        watchers.poll(second, other, port).unwrap().link,
        "http://127.0.0.1:2100/#task/VK-8"
    );
    watchers.disconnect(first);
    assert!(watchers.poll(first, current, port).is_err());
    assert!(watchers.poll(second, other, port).is_ok());
    let stored: rex::Record =
        serde_json::from_slice(&serde_json::to_vec(&record).unwrap()).unwrap();
    let mut restart = rex::Viewers::default();
    let restored = restart.attach(stored, current).unwrap();
    assert_ne!(first, restored);
    assert!(restart.attach(stored, other).is_err());
    for stale in [
        rex::Current {
            allowed: false,
            ..current
        },
        rex::Current {
            local: false,
            ..current
        },
        rex::Current {
            capability: rex::Capability::Missing,
            ..current
        },
        rex::Current {
            pane: rex::Pane {
                window: Uuid::new_v4(),
                ..current.pane
            },
            ..current
        },
    ] {
        assert!(restart.attach(stored, stale).is_err());
    }
    assert!(
        restart
            .poll(
                restored,
                rex::Current {
                    allowed: false,
                    ..current
                },
                port
            )
            .is_err()
    );
    assert!(restart.poll(restored, current, port).is_err());
    let finished = rex::Current {
        state: rex::State::Finished,
        ..current
    };
    let viewer = restart.attach(stored, finished).unwrap();
    assert_eq!(
        restart.poll(viewer, finished, port).unwrap().status,
        rex::State::Finished
    );

    for (state, text, osc) in [
        (
            rex::State::Working,
            "Working",
            "state=working:app=veritas:msg=V29ya2luZw==",
        ),
        (
            rex::State::Blocked,
            "Blocked",
            "state=blocked:app=veritas:msg=QmxvY2tlZA==",
        ),
        (
            rex::State::Permission,
            "Permission needed in VERITAS",
            "state=blocked:kind=permission:app=veritas:msg=UGVybWlzc2lvbiBuZWVkZWQgaW4gVkVSSVRBUw==",
        ),
        (
            rex::State::Finished,
            "Finished",
            "state=done:app=veritas:msg=RmluaXNoZWQ=",
        ),
        (
            rex::State::Failed,
            "Run failed",
            "state=error:app=veritas:msg=UnVuIGZhaWxlZA==",
        ),
    ] {
        assert_eq!(
            rex::report_status(Some(state), rex::Capability::Plain),
            text
        );
        assert_eq!(
            rex::report_status(Some(state), rex::Capability::StatusProtocol),
            format!("\x1b]7501;{osc}\x1b\\")
        );
    }
}

#[test]
fn rex_status_matches_frozen_provider_trace() {
    let events = [
        "working",
        "blocked",
        "permission",
        "finished",
        "failed",
        "\x1b]fictional\n",
    ]
    .map(|value| {
        let state = rex::State::parse(value);
        json!({
            "operation": if state.is_some() {value} else {"unsupported state"},
            "status": rex::report_status(state, rex::Capability::Plain),
            "programStatus": rex::report_status(state, rex::Capability::StatusProtocol)
        })
    });
    let observed = json!({"source":"issue:1919","surface":"provider","scenario":"rex-sanitized-status","events":events});
    let frozen: Vec<Value> =
        serde_json::from_str(include_str!("../../../docs/v7/rust/reference/traces.json")).unwrap();
    assert_eq!(
        Some(&observed),
        frozen
            .iter()
            .find(|row| row["scenario"] == "rex-sanitized-status")
    );
    println!("CANDIDATE_REX_TRACE {observed}");
}
