use super::*;

const NOW: i64 = 1_767_225_600_000;
const ORIGINAL_BROWSER: &str = "fixture-handoff-original";
const NEXT_BROWSER: &str = "fixture-handoff-recipient";
const PASSWORD: &str = "fictional handoff password";
const ENGINE: &str = "My harness";
const TASK: i64 = 7;
const LIMIT_FOR_TEST: u32 = 30;

fn with_two_task_chats(store: &Store, actor: Uuid, chats: [Uuid; 2]) {
    let state = store.preview_state(actor).unwrap();
    store
        .preview_save(
            actor,
            ORIGINAL_BROWSER,
            NOW,
            Save {
                revision: state.revision,
                version: state.version,
                mutation: Uuid::new_v4(),
                name: "Operator".into(),
                data: json!({
                    "projects":["Project"],"types":["Work"],"templates":[],"messages":[],
                    "tasks":[{"id":TASK,"p":0,"s":0,"type":0,"title":"Synthetic task","desc":"",
                        "date":"","priority":2,"bin":"","owner":-1,"reviewer":-1,"events":[],
                        "checks":[],"minutes":0,"output":""}],
                    "chats":[
                        {"id":chats[0],"title":"Original chat","project":0,"task":TASK,"messages":[]},
                        {"id":chats[1],"title":"Competing chat","project":0,"task":TASK,"messages":[]}
                    ],
                    "dark":false,"notify":true,"views":[],"alerts":[]
                }),
            },
        )
        .unwrap();
}

fn pending(store: &Store, request: Uuid) -> Option<(String, bool, bool)> {
    let db = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap();
    db.query_row(
        "SELECT p.payload,p.approved,a.executor_attempt IS NULL AND a.executor_session IS NULL
         FROM native_provider_pending p JOIN native_provider_attempts a USING(request)
         WHERE p.request=?1",
        [request.to_string()],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )
    .optional()
    .unwrap()
}

#[test]
fn queued_handoff_moves_the_task_reservation_but_requires_fresh_browser_approval() {
    let directory = tempfile::tempdir().unwrap();
    let store = Store::open(directory.path()).unwrap();
    let workspace = store.preview_workspace().unwrap();
    let actor = store
        .preview_setup_with_recovery(
            "operator",
            "Operator",
            PASSWORD,
            "fictional handoff recovery",
            ORIGINAL_BROWSER,
            NOW,
            NOW + identity::DAY,
        )
        .unwrap()
        .id;
    store
        .preview_sign_in_checked(actor, PASSWORD, NEXT_BROWSER, NOW, NOW + identity::DAY)
        .unwrap();
    let old = Access {
        workspace,
        actor,
        hash: ORIGINAL_BROWSER,
        now: NOW,
    };
    let recipient = Access {
        workspace,
        actor,
        hash: NEXT_BROWSER,
        now: NOW + 1,
    };
    let task_key = TASK.to_string();
    let engines = [ENGINE.to_owned()];
    let targets = [(ENGINE.to_owned(), "a".repeat(64))];
    let [original, competitor] = [Uuid::new_v4(), Uuid::new_v4()];
    with_two_task_chats(&store, actor, [original, competitor]);

    let config = store
        .provider_controls(
            &old,
            &json!({"action":"configure","revision":0,"approve":true,"hard":false,
                "limit":0,"profiles":{}}),
            &engines,
        )
        .unwrap();
    let revision = config["revision"].as_u64().unwrap();
    let payload = json!([{"role":"user","content":"Private fictional request"}]).to_string();
    let admit = |claim: &Access<'_>, request, thread, legacy| {
        store.provider_start_reviewed(
            claim,
            Launch {
                request,
                thread,
                attempt: Uuid::new_v4(),
                task: Some(TASK),
                engine: ENGINE.into(),
                mode: "start".into(),
                signature: "1".repeat(64),
                billing: Billing::Actor,
                monthly_limit: LIMIT_FOR_TEST,
                synthetic: false,
                model_revision: None,
            },
            revision,
            Some(Pending {
                endpoint: targets[0].1.clone(),
                payload: payload.clone(),
                legacy,
            }),
            || Some(()),
        )
    };
    let request = Uuid::new_v4();
    assert_eq!(
        admit(&old, request, original, true),
        Err(Error::Conflict("Use the approval-aware launch endpoint."))
    );
    let (queued, dispatch_now) = admit(&old, request, original, false).unwrap();
    assert!(!dispatch_now);
    assert_eq!(queued.status, "queued");
    let old_key = queued.lookup(request);
    let request_missing = || Error::Task(TaskError::Missing(REQUEST_UNAVAILABLE));
    assert_eq!(
        store.provider_status(&recipient, old_key, false),
        Err(request_missing())
    );
    assert_eq!(
        admit(&recipient, Uuid::new_v4(), competitor, false),
        Err(Error::Conflict(TASK_BUSY))
    );
    assert_eq!(
        store
            .provider_view(&old, "capacity", &json!({}), &engines)
            .unwrap(),
        json!({"full":false,"busy":[ENGINE]})
    );

    let approved = store
        .provider_controls(
            &old,
            &json!({"action":"approve","attempt":queued.attempt_id}),
            &engines,
        )
        .unwrap();
    assert_eq!(approved["used"], 0);
    assert_eq!(
        pending(&store, request),
        Some((payload.clone(), true, true))
    );
    let holders = store
        .provider_view(&old, "holders", &json!({}), &engines)
        .unwrap();
    let holder = &holders[&task_key];
    assert_eq!(holder["state"], "Queued");
    assert_eq!(holder["mine"], true);
    let session = &holder["session"];
    let ask = json!({"action":"request","task":TASK,"session":session});
    let requested = store
        .provider_view(&recipient, "handoff", &ask, &engines)
        .unwrap();
    let transfer = &requested[&task_key]["transfers"][0];
    assert_eq!(transfer["status"], "Pending");
    assert_eq!(transfer["mine"], true);
    let accept = json!({"action":"accept","task":TASK,"session":session,"id":transfer["id"]});
    assert_eq!(
        store.provider_view(&recipient, "handoff", &accept, &engines),
        Err(TaskError::Denied("This browser cannot decide that request.").into())
    );
    assert_eq!(
        pending(&store, request),
        Some((payload.clone(), true, true))
    );

    let deny = json!({"action":"deny","task":TASK,"session":session,"id":transfer["id"]});
    let denied = store
        .provider_view(&old, "handoff", &deny, &engines)
        .unwrap();
    assert_eq!(denied[&task_key]["transfers"][0]["status"], "Denied");
    assert_eq!(denied[&task_key]["mine"], true);
    assert_eq!(
        pending(&store, request),
        Some((payload.clone(), true, true))
    );
    assert_eq!(
        store.provider_status(&recipient, old_key, false),
        Err(request_missing())
    );
    let requested = store
        .provider_view(&recipient, "handoff", &ask, &engines)
        .unwrap();
    let retry = &requested[&task_key]["transfers"][0];
    assert_eq!(retry["status"], "Pending");
    assert_ne!(retry["id"], transfer["id"]);
    let accept = json!({"action":"accept","task":TASK,"session":session,"id":retry["id"]});
    let moved = store
        .provider_view(&old, "handoff", &accept, &engines)
        .unwrap();
    let moved_holder = &moved[&task_key];
    assert_eq!(moved_holder["state"], "Queued");
    assert_eq!(moved_holder["mine"], false);
    assert_ne!(moved_holder["session"], *session);
    assert_eq!(moved_holder["transfers"][0]["status"], "Accepted");
    assert_eq!(
        pending(&store, request),
        Some((payload.clone(), false, true))
    );

    let inspect = json!({"action":"read"});
    let recipient_controls = store
        .provider_controls(&recipient, &inspect, &engines)
        .unwrap();
    let waiting = &recipient_controls["waiting"][0];
    let new_attempt = Uuid::parse_str(waiting["attempt"].as_str().unwrap()).unwrap();
    assert_ne!(new_attempt, queued.attempt_id);
    assert_eq!(waiting["approved"], false);
    assert_eq!(recipient_controls["used"], 0);
    let new_key = Lookup {
        attempt_id: Some(new_attempt),
        ..old_key
    };
    assert_eq!(
        store
            .provider_status(&recipient, new_key, false)
            .unwrap()
            .status,
        "queued"
    );
    assert_eq!(
        store.provider_status(&old, old_key, false),
        Err(request_missing())
    );
    for key in [old_key, new_key] {
        assert_eq!(
            store.provider_status(&old, key, true),
            Err(request_missing())
        );
    }
    assert_eq!(
        store.provider_status(&recipient, old_key, false),
        Err(request_missing())
    );
    assert_eq!(
        store.provider_controls(&old, &inspect, &engines).unwrap()["waiting"],
        json!([])
    );
    assert_eq!(
        admit(&old, Uuid::new_v4(), competitor, false),
        Err(Error::Conflict(TASK_BUSY))
    );
    assert!(
        store
            .provider_next(NOW + 2, &targets, LIMIT_FOR_TEST)
            .unwrap()
            .is_none()
    );

    let approve = json!({"action":"approve","attempt":new_attempt});
    assert_eq!(
        store.provider_controls(&old, &approve, &engines),
        Err(Error::Conflict("Request changed. Refresh the queue."))
    );
    assert_eq!(
        store
            .provider_controls(&recipient, &approve, &engines)
            .unwrap()["waiting"][0]["approved"],
        true
    );
    let dispatch = store
        .provider_next(NOW + 2, &targets, LIMIT_FOR_TEST)
        .unwrap()
        .unwrap();
    assert_eq!(dispatch.hash, NEXT_BROWSER);
    assert_eq!(
        dispatch.session,
        store.provider_session(&recipient).unwrap()
    );
    assert_eq!(dispatch.key.request_id, request);
    assert_eq!(dispatch.key.thread_id, original);
    assert_eq!(dispatch.key.queue_id, old_key.queue_id);
    assert_eq!(dispatch.key.attempt_id, Some(new_attempt));
    assert_eq!(dispatch.payload, payload);
    assert_eq!(pending(&store, request), None);
    assert!(!store.provider_executing(&old, old_key).unwrap());

    store
        .provider_complete(
            &recipient,
            dispatch.key,
            Outcome::Completed,
            Some("Private fictional reply"),
            || Some(()),
        )
        .unwrap();
    let completed = store.provider_status(&recipient, new_key, false).unwrap();
    assert_eq!(completed.status, "completed");
    assert_eq!(completed.reply.as_deref(), Some("Private fictional reply"));
    for key in [old_key, new_key] {
        assert_eq!(
            store.provider_status(&old, key, false),
            Err(request_missing())
        );
    }
    assert_eq!(
        store
            .provider_view(&recipient, "capacity", &json!({}), &engines)
            .unwrap(),
        json!({"full":false,"busy":[]})
    );

    // A completed reply can support a goal only in the new controller's
    // local session. The original controller and remote saves cannot cite it.
    let mut db = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    let tx = db.transaction().unwrap();
    let before = records::read(&tx).unwrap().unwrap();
    let mut after = before.clone();
    let hash = |id: Uuid| format!("{:x}", Sha256::digest(id.to_string().as_bytes()));
    after["goalEvents"] = json!([{"task":TASK,"run":hash(new_attempt)}]);
    let check = |data: &Value, browser: Option<&str>| {
        evidence::protect(&tx, Some(&before), data, browser, NOW + 4)
    };
    assert_eq!(check(&after, Some(NEXT_BROWSER)), Ok(()));
    let denied = Err(TaskError::Denied("Agent attempt unavailable."));
    assert_eq!(check(&after, Some(ORIGINAL_BROWSER)), denied);
    assert_eq!(check(&after, None), denied);
    after["goalEvents"][0]["run"] = json!(hash(old_key.attempt_id.unwrap()));
    assert_eq!(check(&after, Some(NEXT_BROWSER)), denied);
}
