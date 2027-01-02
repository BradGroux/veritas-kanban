use super::*;
use legacy::{Destination, Observation, SelectedFile};
use uuid::Uuid;

fn destination() -> Value {
    json!({"projects":["Test"],"types":["Task"],"tasks":[],"messages":[],"templates":[],"order":[0]})
}

fn legacy_row(id: &str, status: &str, extra: Value) -> Value {
    let mut task = json!({"id":id,"title":format!("Review {id}"),"description":"Private prose",
        "project":"Launch","type":"Bug","status":status,"priority":"high"});
    task.as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    json!({"id":task["id"],"title":task["title"],"project":task["project"],"type":task["type"],
        "status":task["status"],"priority":task["priority"],"storage_state":"active","workspace_id":"source","task_json":task.to_string()})
}

#[test]
fn legacy_inventory_and_receipt_preserve_mapping_and_fence_destination() {
    let rows = json!([
        legacy_row(
            "task_First",
            "done",
            json!({
            "subtasks":[{"title":"Check","completed":false,"owner":"other"}],
            "blockedBy":["task_Second"],"dependencies":{"depends_on":["task_Second"]},
            "timeTracking":{"totalSeconds":121},"attempt":{"secret":"do not copy"},
            "attachments":[{"filename":"stored","originalName":"note.txt","size":3,
                "validationStatus":"valid","sha256":sha256(b"abc")}]})
        ),
        legacy_row("task_Second", "todo", json!({})),
        legacy_row("task_Deleted", "todo", json!({})),
    ]);
    let mut rows = rows;
    rows[2]["deleted_at"] = json!("earlier");
    rows[1]["storage_state"] = json!("backlog");
    let raw = rows.to_string().into_bytes();
    let manifest = json!({"formatVersion":3,"scope":{"type":"workspace","workspaceId":"source"},
        "tables":legacy::TABLES.into_iter().map(|table| (table.to_owned(),json!(if table=="tasks" {3} else {0})))
            .collect::<serde_json::Map<_,_>>()});
    let check = legacy::inspect_bundle(manifest.to_string().as_bytes(), |table| {
        Ok(if table == "tasks" {
            raw.clone()
        } else {
            b"[]".to_vec()
        })
    })
    .unwrap();
    assert_eq!(check["inventory"].as_object().unwrap().len(), 40);
    assert_eq!(
        check["inventory"]["tasks"]["records"][2]["disposition"],
        "deleted, archive only"
    );
    let source = destination();
    let mut plan = legacy::plan(&source, &raw).unwrap();
    let checksum = plan.verify_inventory(&check).unwrap();
    assert_eq!(plan.new_tasks().len(), 2);
    assert_eq!(plan.data["tasks"][0]["minutes"], 2);
    assert_eq!(
        plan.data["tasks"][0]["links"],
        json!([{"v":1,"kind":"dependsOn","target":2}])
    );
    assert_eq!(plan.data["tasks"][1]["bin"], "backlog");
    assert!(source["tasks"].as_array().unwrap().is_empty());
    assert!(!plan.data.to_string().contains("do not copy"));
    assert!(
        legacy::plan(&plan.data, &raw)
            .err()
            .unwrap()
            .message
            .contains("Already imported")
    );
    assert!(
        plan.attach_selected(&[SelectedFile {
            stored_name: "stored",
            bytes: b"bad"
        }])
        .is_err()
    );
    assert!(plan.data["tasks"][0].get("sources").is_none());
    plan.attach_selected(&[SelectedFile {
        stored_name: "stored",
        bytes: b"abc",
    }])
    .unwrap();
    let target = Destination {
        workspace: "target",
        revision: 1,
        version: 0,
        name: "Owner",
        limit: 8 << 20,
    };
    let report = plan.reconciliation(&target, Some(&checksum), "preview", None);
    assert_eq!(
        report["rows"][0]["attachments"][0]["disposition"],
        "selected"
    );
    assert_eq!(report["rows"][0]["discardedSeconds"].as_f64(), Some(1.0));
    assert!(!report.to_string().contains("Private prose"));
    let record =
        legacy::prepare_record(&plan, &target, &checksum, "owner", Uuid::from_u128(1), 0).unwrap();
    assert!(!record.to_string().contains("Review task_First"));
    assert_eq!(
        legacy::retry_record(std::slice::from_ref(&record), &record),
        Ok(Some(&record))
    );
    let mut state = json!({"workspace":"target","revision":1,"version":0,"slot":0,
        "accounts":[{"id":"owner","role":"owner"}],"shared":source});
    assert_eq!(legacy::observed(&record, &state, None), Observation::Retry);
    state["shared"] = plan.data.clone();
    state["revision"] = json!(2);
    state["version"] = json!(1);
    let receipt = json!({"revision":2,"version":1});
    assert_eq!(
        legacy::observed(&record, &state, Some(&receipt)),
        Observation::Committed
    );
    state["shared"]["tasks"][0]["sources"][0]["bytes"] = json!("YWJh");
    assert_eq!(
        legacy::observed(&record, &state, Some(&receipt)),
        Observation::Review
    );
    state["workspace"] = json!("same-name-replacement");
    assert_eq!(
        legacy::observed(&record, &state, Some(&receipt)),
        Observation::Review
    );
}

#[test]
fn legacy_rejects_broken_graph_and_cross_workspace_export() {
    let a = legacy_row("task_First", "todo", json!({"blockedBy":["task_Second"]}));
    let b = legacy_row("task_Second", "todo", json!({"blockedBy":["task_First"]}));
    let message = |raw: Value| {
        legacy::plan(&destination(), raw.to_string().as_bytes())
            .err()
            .unwrap()
            .message
    };
    assert!(message(json!([a, b])).contains("dependency cycle"));
    assert!(message(json!([a])).contains("missing or deleted"));
    let mut second = b.clone();
    second["workspace_id"] = json!("another");
    assert_eq!(
        message(json!([a, second])),
        "Export one workspace at a time."
    );
}

#[test]
fn transfer_moves_an_independent_work_selection_without_approval_or_private_fields() {
    let mut board = destination();
    board["projects"] = json!(["First", "Second"]);
    board["tasks"] = json!([
        {"id":12,"title":"Review","p":0,"type":0,"s":2,"date":"","bin":"","checks":[["Run",true,"Veritas"]],
        "desc":"optional","decision":"Approved","sources":[{"name":"secret","bytes":"YWJj"}],"links":[{"v":1,"kind":"dependsOn","target":17}]},
        {"id":17,"title":"Requirement","p":1,"type":0,"s":0,"date":"2028-02-29","bin":"backlog","checks":[]},
        {"id":18,"title":"Part","p":1,"type":0,"s":0,"date":"","bin":"","checks":[],"parent":12},
    ]);
    assert!(portable::export(&board, "source", &[0], false).is_err());
    let content = portable::export(&board, "source", &[0, 1], false).unwrap();
    let transfer = portable::plan(&destination(), &content, "destination").unwrap();
    assert_eq!(transfer.pairs, vec![(12, 1), (17, 2), (18, 3)]);
    assert_eq!(transfer.data["tasks"][0]["s"], 0);
    assert_eq!(transfer.data["tasks"][0]["desc"], "");
    assert_eq!(transfer.data["tasks"][0]["owner"], -1);
    assert_eq!(transfer.data["tasks"][0]["checks"], json!([["Run", true]]));
    assert_eq!(transfer.data["tasks"][0]["links"][0]["target"], 2);
    assert_eq!(transfer.data["tasks"][2]["parent"], 1);
    assert!(!transfer.data.to_string().contains("secret"));
    assert!(!transfer.data.to_string().contains("Approved"));
    assert!(portable::plan(&transfer.data, &content, "destination").is_err());
    let mut changed = transfer.data.clone();
    changed["tasks"][0]["transferKey"] = json!("[\"source\",17]");
    assert!(validate_provenance(Some(&transfer.data), &changed).is_err());
}

#[test]
fn issues_preview_tracks_file_errors_duplicates_scopes_and_safe_rollback() {
    let mut board = destination();
    let jira = issues::parse(
        issues::Origin::Jira,
        "\u{feff}Summary,Issue key\r\n\"A, 子\nB\",S-1\r\nSecond,S-1\r\nMissing,\r\n".as_bytes(),
    )
    .unwrap();
    assert_eq!(jira.defaults, [Some(1), Some(0)]);
    let preview = issues::preview(&board, 0, &jira, [1, 0], "").unwrap();
    assert_eq!(preview[0]["title"], "A, 子\nB");
    assert_eq!(preview[1]["duplicate"], true);
    assert_eq!(preview[2]["error"], "Missing or invalid ID");
    let batch = Uuid::from_u128(1);
    board = issues::apply(&board, 0, &jira, [1, 0], "", batch).unwrap();
    assert_eq!(issues::rollback_candidates(&board, batch, 0), [1]);
    assert!(issues::apply(&board, 0, &jira, [1, 0], "", Uuid::from_u128(2)).is_err());
    let linear = issues::parse(issues::Origin::Linear, b"ID,Title\nS-1,Different origin").unwrap();
    board = issues::apply(&board, 0, &linear, [0, 1], "", Uuid::from_u128(3)).unwrap();
    let github = issues::parse(issues::Origin::GitHub,br#"[{"number":1,"title":"One","repository":"a/repo"},{"number":1,"title":"Also one","repository":"b/repo"},{"number":1,"title":"PR","pull_request":{}}]"#).unwrap();
    let preview = issues::preview(&board, 0, &github, [0, 1], "").unwrap();
    assert_eq!(preview[1]["duplicate"], false);
    assert_eq!(preview[2]["error"], "Pull requests are unsupported");
    board = issues::apply(&board, 0, &github, [0, 1], "", Uuid::from_u128(4)).unwrap();
    board["tasks"][1]["links"] = json!([{"v":1,"kind":"related","target":1}]);
    assert!(issues::rollback_candidates(&board, batch, 0).is_empty());
    assert!(issues::parse(issues::Origin::Jira, b"ID,Title\n\"unclosed").is_err());
}

fn personal_state() -> Value {
    let mut board = destination();
    board["tasks"] = json!([{
        "id":1,"title":"First","p":0,"type":0,"s":2,"events":[],"checks":[],
        "sources":[{"name":"source.txt","bytes":"YWJj"}],"versions":["prior output"]
    }]);
    board["views"] = json!([]);
    board["alerts"] = json!([]);
    board["sops"] = json!([{"name":"Checklist","steps":["Start"],"version":2,
        "history":[{"name":"Earlier","steps":["Start"],"version":1}]}]);
    board["chats"] = json!([{"private":true}]);
    board["recurring"] = json!([{"id":Uuid::from_u128(1),"title":"Check","kind":"task",
        "actor":0,"project":0,"frequency":"daily","next":1,"paused":false}]);
    json!({"personal":true,"workspace":"backup","slot":0,"version":0,"revision":4,
        "accounts":[{"id":"owner","name":"Owner","role":"owner"}],"invites":[],"engines":[],
        "journal":[{"seq":1,"revision":4,"task":1}],"shared":board})
}

fn envelope(state: Value, recordings: Option<Value>) -> Vec<u8> {
    let mut data =
        json!({"format":"veritas-personal-backup","version":if recordings.is_some() {2} else {1}});
    if let Some(recordings) = recordings {
        data["recordings"] = recordings;
    }
    data["created"] = json!("2026-01-01T00:00:00.000Z");
    data["state"] = state;
    data["sha256"] = json!(personal::digest_json(&data));
    data.to_string().into_bytes()
}

#[test]
fn personal_backup_restores_only_into_fresh_workspace_and_pauses_schedules() {
    let state = personal_state();
    let data = envelope(state.clone(), None);
    let backup = personal::read(&data).unwrap();
    assert_eq!(&backup.state, &state);
    let fresh = json!({"workspace":"current","personal":true,"revision":1,"shared":destination(),"journal":[]});
    let new = Uuid::from_u128(5);
    let restored = backup.restore(&fresh, "current", 1, new, 9).unwrap();
    assert_eq!(restored["workspace"], new.to_string());
    assert_eq!(restored["shared"]["recurring"][0]["paused"], true);
    assert_eq!(restored["journal"], state["journal"]);
    for key in ["tasks", "sops", "chats"] {
        assert_eq!(restored["shared"][key], state["shared"][key]);
    }
    assert!(backup.restore(&fresh, "other", 1, new, 9).is_err());
    assert!(
        backup
            .restore(&restored, &new.to_string(), 4, Uuid::from_u128(6), 9)
            .is_err()
    );
    let mut bad = state.clone();
    bad["shared"]["tasks"][0]["sources"][0]["bytes"] = json!("YWJ");
    assert!(personal::read(&envelope(bad, None)).is_err());
    assert!(personal::read(br#"{"manifest":{"format":"veritas-personal-copy"}}"#).is_err());
    let mut bad = state.clone();
    bad["shared"]["gallery"] = json!([{}]);
    assert!(personal::read(&envelope(bad, None)).is_err());
}

#[test]
fn vkb2_checks_every_recording_digest_and_task_ref() {
    let mut state = personal_state();
    let movie = b"synthetic-enclosed-bytes";
    let hash = sha256(movie);
    let manifest = json!({"version":1,"boardId":"backup",
        "files":[{"id":hash,"tasks":[1],"size":movie.len(),"type":"video/webm"}]})
    .to_string()
    .into_bytes();
    let data = envelope(
        state.clone(),
        Some(json!({"count":1,"sha256":sha256(&manifest)})),
    );
    let mut container = b"VKB2".to_vec();
    container.extend((data.len() as u32).to_be_bytes());
    container.extend(data);
    container.extend((manifest.len() as u32).to_be_bytes());
    container.extend(manifest);
    container.extend(movie);
    assert_eq!(
        personal::read(&container).unwrap().recordings[0].bytes,
        movie
    );
    let last = container.last_mut().unwrap();
    *last = b'q';
    assert!(personal::read(&container).is_err());
    state["shared"]["tasks"][0]["id"] = json!(999);
    let data = envelope(state, None);
    assert!(personal::read(&data).is_ok());
}

#[test]
fn provenance_rejects_duplicate_sources_and_later_identity_substitution() {
    let board = json!({"tasks":[{"id":1,"legacyId":"task_first","transferKey":"[\"scope\",9]"},
        {"id":2,"legacyId":"task_second","transferKey":"[\"other\",9]"}]});
    assert!(validate_provenance(None, &board).is_ok());
    assert!(validate_provenance(Some(&board), &board).is_ok());
    let mut edited = board.clone();
    edited["tasks"][0]["legacyId"] = json!("task_second");
    assert!(validate_provenance(None, &edited).is_err());
    edited["tasks"][0]["legacyId"] = json!("task_third");
    assert!(validate_provenance(Some(&board), &edited).is_err());
    edited["tasks"][0]["legacyId"] = json!("task_first");
    edited["tasks"][0]["transferKey"] = json!("[\"other\",9]");
    assert!(validate_provenance(None, &edited).is_err());
    edited["tasks"][0]["transferKey"] = json!("[\"scope\", 9]");
    assert!(validate_provenance(None, &edited).is_err());
}

#[test]
fn javascript_json_digest_uses_numeric_keys_and_ecmascript_numbers() {
    let value: Value =
        serde_json::from_str(r#"{"z":-0.0,"10":[1e-7,1e21,1e-6],"2":1.0,"a":"α"}"#).unwrap();
    assert_eq!(
        personal::json_bytes(&value),
        r#"{"2":1,"10":[1e-7,1e+21,0.000001],"z":0,"a":"α"}"#.as_bytes()
    );
}
