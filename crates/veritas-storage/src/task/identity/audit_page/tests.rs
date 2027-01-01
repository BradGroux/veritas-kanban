use super::*;
use crate::task::identity::audit;

const AT: i64 = 10;
const NOW: i64 = 11;
const OWNER_HASH: &str = "fixture-owner";

#[test]
fn audit_listing_filters_historical_and_native_events_and_pages_equal_clocks() {
    let directory = tempfile::tempdir().unwrap();
    let store = Store::open(directory.path()).unwrap();
    store.preview_workspace().unwrap();
    let owner = store
        .preview_setup_with_recovery(
            "owner",
            "Owner",
            "password fixture",
            "recovery fixture",
            OWNER_HASH,
            1,
            100,
        )
        .unwrap()
        .id;
    let peer = Uuid::new_v4();
    let mut db = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    let tx = db.transaction().unwrap();
    tx.execute(
        "INSERT INTO preview_accounts(slot,id,username,name,role,prefs) VALUES(1,?1,'peer','Peer','member','{}')",
        [peer.to_string()],
    ).unwrap();
    tx.execute(
        "INSERT INTO preview_sessions(digest,id,actor,credential,idle,expires) VALUES('fixture-peer',?1,?2,1,100,100)",
        params![Uuid::new_v4().to_string(), peer.to_string()],
    ).unwrap();

    let owner_id = owner.to_string();
    let imported = "ab01def0-4962-4383-a021-615d72b8ca7e";
    let pending = "ab01def0-4962-4383-a021-615d72b8ca7f";
    for (action, id, was_pending) in [("addSkill", imported, false), ("recurrence", pending, true)]
    {
        audit(&tx, &owner_id, action, None, AT).unwrap();
        tx.execute(
            "INSERT INTO preview_import_audit VALUES(?1,?2,?3)",
            params![tx.last_insert_rowid(), id, was_pending],
        )
        .unwrap();
    }
    let actions = workspace_audit::actions().collect::<Vec<_>>();
    for &action in actions.iter().cycle().take(PAGE + 1) {
        audit(&tx, &owner_id, action, None, AT).unwrap();
    }
    audit(&tx, "anonymous", "denied", None, AT).unwrap();
    tx.execute(
        "INSERT INTO preview_journal(task,revision,actor,at,created,delta,origin) VALUES(7,5,?1,?2,0,?3,'system')",
        params![owner_id, AT, json!({"title":[null,"fictional task text"],"privateField":[null,"fictional private text"]}).to_string()],
    ).unwrap();
    tx.execute(
        "INSERT INTO preview_room_messages(actor,request,project,task,body,at) VALUES(?1,?2,2,7,'fictional message',?3)",
        params![owner_id, Uuid::new_v4().to_string(), AT],
    ).unwrap();
    tx.commit().unwrap();

    let read = |query| store.preview_audit(owner, OWNER_HASH, NOW, query).unwrap();
    let query = |category: &str, actor: &str, before| AuditQuery {
        category: category.into(),
        actor: actor.into(),
        before,
    };
    let first = read(query("workspace", &owner_id, None));
    assert_eq!(first.items.len(), PAGE);
    assert_eq!(first.items[0]["key"], format!("a{pending}"));
    assert_eq!(first.items[1]["key"], format!("a{imported}"));
    let cursor = first.before.unwrap();
    assert_eq!(cursor.key, first.items[PAGE - 1]["key"]);
    let reopened = Store::open(directory.path()).unwrap();
    let second = reopened
        .preview_audit(
            owner,
            OWNER_HASH,
            NOW,
            query("workspace", &owner_id, Some(cursor)),
        )
        .unwrap();
    assert!(second.before.is_none());
    assert_eq!(second.items.len(), 3);
    let mut keys = Vec::new();
    for row in first.items.into_iter().chain(second.items) {
        assert_eq!(row["category"], "workspace");
        assert_eq!(row["actor"], owner_id);
        assert!(actions.contains(&row["action"].as_str().unwrap()));
        assert!(row["revision"].is_null() && row["origin"].is_null() && row["project"].is_null());
        assert!(row.get("fields").is_none());
        keys.push(row["key"].as_str().unwrap().to_owned());
    }
    assert!(keys.windows(2).all(|pair| pair[0] > pair[1]));

    let access = read(query("access", "anonymous", None));
    assert_eq!(access.items.len(), 1);
    assert_eq!(access.items[0]["action"], "denied");
    assert!(read(query("workspace", "anonymous", None)).items.is_empty());
    assert!(
        read(query("access", &owner_id, None))
            .items
            .iter()
            .all(|row| row["action"] == "setup")
    );
    let mixed = read(AuditQuery::default());
    assert_eq!(mixed.items[0]["category"], "tasks");
    assert_eq!(mixed.items[0]["origin"], "system");
    assert_eq!(mixed.items[0]["fields"], json!(["title"]));
    assert_eq!(mixed.items[0]["target"], 7);
    assert_eq!(mixed.items[1]["category"], "messages");
    assert_eq!(mixed.items[1]["project"], 2);
    assert_eq!(mixed.items[1]["target"], 7);
    let encoded = serde_json::to_string(&mixed).unwrap();
    for private in [
        "fictional task text",
        "fictional private text",
        "privateField",
        "fictional message",
        "fixture-owner",
    ] {
        assert!(!encoded.contains(private));
    }

    let denied = query("workspace", "", None);
    assert!(matches!(
        store.preview_audit(peer, "fixture-peer", NOW, denied),
        Err(TaskError::Denied(_))
    ));
    db.execute(
        "UPDATE preview_accounts SET role='admin' WHERE id=?1",
        [peer.to_string()],
    )
    .unwrap();
    assert_eq!(
        store
            .preview_audit(peer, "fixture-peer", NOW, query("workspace", "", None))
            .unwrap()
            .items
            .len(),
        PAGE
    );
    assert!(matches!(
        store.preview_audit(owner, "fixture-peer", NOW, AuditQuery::default()),
        Err(TaskError::Unauthenticated)
    ));

    for invalid in [
        query("private", "", None),
        query("", &owner.simple().to_string(), None),
        query(
            "",
            "",
            Some(AuditCursor {
                at: MAX_NUMBER + 1,
                key: String::new(),
            }),
        ),
        query(
            "",
            "",
            Some(AuditCursor {
                at: AT,
                key: "😀".repeat(33),
            }),
        ),
    ] {
        assert!(matches!(
            store.preview_audit(owner, OWNER_HASH, NOW, invalid),
            Err(TaskError::InvalidInput(_))
        ));
    }
}
