use super::*;
use crate::task::{Admin, Join, Save};

#[test]
fn room_commands_retain_only_text_within_the_message_limit() {
    let parse = |text: String| {
        let command = serde_json::from_value::<RoomRequest>(json!({
            "action": "send",
            "workspace": Uuid::new_v4(),
            "project": -1,
            "task": null,
            "request": Uuid::new_v4(),
            "body": text,
        }))
        .unwrap();
        let RoomRequest::Send { body, .. } = command else {
            panic!("Expected a send command.");
        };
        body
    };

    let at_limit = "🚀".repeat(MAX_MESSAGE_UNITS / 2);
    assert_eq!(parse(format!("  {at_limit}  ")), at_limit);
    assert!(parse(format!("{at_limit}!")).is_empty());
}

#[test]
fn task_threads_and_inbox_share_one_authorized_idempotent_message() {
    let scratch = tempfile::tempdir().unwrap();
    let store = Store::open(scratch.path()).unwrap();
    let workspace = store.preview_workspace().unwrap();
    let owner = store
        .preview_setup(
            "owner",
            "Fixture owner",
            "test-password-hash",
            "owner-session",
            100_000,
        )
        .unwrap();
    store
        .preview_admin(
            owner.id,
            "owner-session",
            100,
            Admin::Invite {
                label: "Fixture member".into(),
                username: None,
                role: None,
                verified: false,
                replace: None,
                digest: "invite-digest".into(),
            },
        )
        .unwrap();
    let member = store
        .preview_join(Join {
            username: "fixture-peer".into(),
            name: "Fixture peer".into(),
            password_hash: "test-peer-password-hash".into(),
            recovery_hash: "peer-recovery-hash".into(),
            invitation_hash: "invite-digest".into(),
            existing_password_hash: None,
            session_hash: Some("member-session".into()),
            now: 101,
            hard_expires: 100_000,
        })
        .unwrap()
        .actor;
    let state = store.preview_state(owner.id).unwrap();
    let mut board = json!({
        "projects":["Fixture","Follow-up"],"types":["Task"],"templates":[],"messages":[],
        "tasks":[{"id":1,"title":"Fixture task","desc":"","p":0,"type":0,"s":0,
            "owner":-1,"reviewer":-1,"bin":"","date":"","minutes":0,"checks":[],"events":[]}]
    });
    let committed = store
        .preview_save(
            owner.id,
            "owner-session",
            102,
            Save {
                revision: state.revision,
                version: state.version,
                name: owner.name.clone(),
                mutation: Uuid::new_v4(),
                data: board.clone(),
            },
        )
        .unwrap();
    let request = Uuid::new_v4();
    let send = |body: &str| RoomRequest::Send {
        workspace,
        project: 0,
        task: Some(1),
        request,
        body: body.into(),
    };
    let first = store
        .preview_room(
            owner.id,
            "owner-session",
            103,
            send("  Hello @Fixture-Peer.  "),
        )
        .unwrap();
    assert!(first.posted);
    let replay = store
        .preview_room(owner.id, "owner-session", 104, send("Hello @Fixture-Peer."))
        .unwrap();
    assert!(!replay.posted);
    assert_eq!(replay.payload, first.payload);
    assert!(matches!(
        store.preview_room(owner.id, "owner-session", 105, send("Another body")),
        Err(TaskError::AccountChanged("Request ID already used."))
    ));
    let recipient = store.preview_state(member.id).unwrap();
    assert_eq!(
        recipient.prefs["notices"],
        json!([{
            "task":1,"project":0,"actor":owner.id,"reason":"mention"
        }])
    );
    assert_eq!(recipient.task_unread, json!({"1":1}));
    let live = store
        .preview_live_state(member.id, "member-session", 106)
        .unwrap();
    assert_eq!(live.role, recipient.actor.role);
    assert_eq!(live.revision, recipient.revision);
    assert_eq!(live.version, recipient.version);
    assert_eq!(json!(live.chat_revision), first.payload["seq"]);
    assert!(matches!(
        store.preview_live_state(owner.id, "member-session", 106),
        Err(TaskError::Unauthenticated)
    ));
    assert!(matches!(
        store.preview_live_state(member.id, "member-session", 100_000),
        Err(TaskError::Unauthenticated)
    ));
    let author = store.preview_state(owner.id).unwrap();
    assert!(author.prefs["notices"].is_null());
    assert_eq!(author.room_unread, json!({}));

    let list = |project, task| RoomRequest::List {
        workspace,
        project,
        task,
        before: None,
    };
    let thread = store
        .preview_room(member.id, "member-session", 106, list(0, Some(1)))
        .unwrap();
    assert_eq!(thread.payload["firstUnread"], first.payload["seq"]);
    assert_eq!(
        thread.payload["messages"][0]["body"],
        "Hello @Fixture-Peer."
    );
    assert!(thread.payload["messages"][0].get("request").is_none());
    let read = RoomRequest::Read {
        workspace,
        project: 0,
        task: Some(1),
        seq: first.payload["seq"].as_i64().unwrap(),
    };
    assert_eq!(
        store
            .preview_room(member.id, "member-session", 107, read)
            .unwrap()
            .payload,
        json!({"unread":{},"threads":{}})
    );

    let preferences = |version, alerts| InboxSave {
        workspace,
        version,
        alerts,
        quiet: None,
        muted_tasks: None,
    };
    let read_version = store
        .preview_save_inbox(
            member.id,
            "member-session",
            108,
            preferences(recipient.version, vec![]),
        )
        .unwrap();
    assert_eq!(
        store
            .preview_save_inbox(
                member.id,
                "member-session",
                109,
                preferences(recipient.version, vec![])
            )
            .unwrap(),
        read_version
    );
    assert!(matches!(
        store.preview_save_inbox(
            member.id,
            "member-session",
            110,
            preferences(recipient.version, vec![1])
        ),
        Err(TaskError::AccountChanged(_))
    ));
    store
        .preview_save_inbox(
            member.id,
            "member-session",
            111,
            preferences(read_version, vec![1, 9, 1]),
        )
        .unwrap();
    assert_eq!(
        store.preview_state(member.id).unwrap().prefs["alerts"],
        json!([1])
    );

    board["tasks"][0]["p"] = json!(1);
    store
        .preview_save(
            owner.id,
            "owner-session",
            112,
            Save {
                revision: committed.revision,
                version: committed.version,
                name: owner.name.clone(),
                mutation: Uuid::new_v4(),
                data: board,
            },
        )
        .unwrap();
    assert!(matches!(
        store.preview_room(member.id, "member-session", 113, list(0, Some(1))),
        Err(TaskError::Missing("Linked task unavailable."))
    ));
    assert_eq!(
        store
            .preview_room(member.id, "member-session", 113, list(0, None))
            .unwrap()
            .payload["messages"][0]["task"],
        Value::Null
    );
    let reopened = Store::open(scratch.path()).unwrap();
    reopened.preview_workspace().unwrap();
    assert_eq!(
        reopened.preview_state(member.id).unwrap().prefs["alerts"],
        json!([])
    );
    assert_eq!(
        reopened
            .preview_room(member.id, "member-session", 114, list(1, Some(1)))
            .unwrap()
            .payload["messages"],
        json!([])
    );
}
