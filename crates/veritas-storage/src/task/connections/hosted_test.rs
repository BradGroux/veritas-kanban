use super::*;
use crate::task::connections::hosted::{AppKey, LONGEST};

const DAY: i64 = 86_400_000;

fn policy(expires: i64, limit: i64) -> Value {
    json!({"caller":"Hosted fixture","project":"0","action":"task.create","edition":"1",
        "fields":["title","revision"],"expires":expires,"maxRequests":limit,"maxConcurrent":1,
        "maxMillis":15000,"maxCents":0,"approval":true,"hosted":true})
}

fn create(fixture: &Fixture, digest: &str, now: i64) -> Uuid {
    let input = json!({"command":"create","policy":policy(now + 30 * DAY, 1000),
        "_key":{"digest":digest}});
    let grant = id(&fixture.manage(input, now).unwrap(), "grantId").unwrap();
    fixture
        .manage(json!({"command":"resume","grantId":grant}), now)
        .unwrap();
    grant
}

fn held(fixture: &Fixture) -> i64 {
    fixture
        .store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap()
        .query_row("SELECT count(*) FROM app_keys", [], |row| row.get(0))
        .unwrap()
}

#[test]
fn limits_for_days_need_a_hosted_connection_and_its_key() {
    let fixture = Fixture::new();
    let attempt = |policy: Value, key: Value| {
        fixture.manage(json!({"command":"create","policy":policy,"_key":key}), 10)
    };
    let key = || json!({"digest":"one"});
    for refused in [
        policy(10 + LONGEST + 1, 5),
        policy(10 + DAY, 1001),
        {
            let mut local = policy(10 + DAY, 5);
            local.as_object_mut().unwrap().remove("hosted");
            local
        },
        {
            let mut off = policy(10 + DAY, 5);
            off["hosted"] = json!(false);
            off
        },
        {
            let mut webhook = policy(10 + DAY, 5);
            webhook["source"] =
                json!({"type":"order.changed","map":{"title":"subject","revision":"revision"}});
            webhook
        },
    ] {
        assert!(attempt(refused.clone(), key()).is_err(), "{refused}");
    }
    // Nothing is saved unless the key is saved with it.
    assert!(attempt(policy(10 + DAY, 5), Value::Null).is_err());
    let listed = fixture.manage(json!({"command":"list"}), 11).unwrap();
    assert_eq!(listed["entries"], json!([]));
    assert!(attempt(policy(10 + LONGEST, 1000), key()).is_ok());
    // A demo needs the owner's recorder, as it does for a local app.
    let mut demo = policy(10 + DAY, 5);
    demo["action"] = json!("demo.record");
    demo["fields"] = json!(["revision", "task", "scene", "theme"]);
    assert!(attempt(demo.clone(), json!({"digest":"demo"})).is_err());
    let create = json!({"command":"create","policy":demo,"_key":{"digest":"demo"}});
    let recorder = ["demo.record".to_owned()];
    assert!(
        fixture
            .store
            .preview_connection_owner_with_routes(&fixture.owner, create, 11, &recorder)
            .is_ok()
    );
}

#[test]
fn a_hosted_key_outlives_sign_out_but_not_the_owners_decisions() {
    let fixture = Fixture::new();
    let grant = create(&fixture, "first", 10);
    let find = |digest: &str, now| fixture.store.app_key(AppKey::Digest(digest), now).unwrap();
    let caller = find("first", 11).unwrap().identity;
    let discover = || json!({"command":"discover"});
    fixture
        .store
        .preview_logout(&fixture.owner.session)
        .unwrap();
    // Well past the browser session, with no one signed in.
    assert_eq!(
        fixture.call(&caller, discover(), 29 * DAY).unwrap()["caller"],
        json!(["task.create"])
    );
    let proposal = json!({"command":"submit","request":{"key":"one","project":"0",
        "action":"task.create","edition":"1","fields":{"title":"From an app","revision":fixture.revision()}}});
    let receipt = fixture.call(&caller, proposal.clone(), 29 * DAY).unwrap();
    assert_eq!(receipt["status"], "pending approval");
    assert_eq!(fixture.call(&caller, proposal, 29 * DAY).unwrap(), receipt);
    assert!(find("first", 10 + 30 * DAY).is_none());
    assert!(find(&grant.to_string(), 11).is_none());

    let fixture = Fixture::new();
    let grant = create(&fixture, "first", 10);
    let find = |digest: &str| fixture.store.app_key(AppKey::Digest(digest), 20).unwrap();
    let first = find("first").unwrap().identity;
    fixture
        .manage(json!({"command":"pause","grantId":grant}), 11)
        .unwrap();
    assert_eq!(fixture.call(&first, discover(), 12).unwrap_err(), PAUSED);
    fixture
        .manage(
            json!({"command":"rotate","grantId":grant,"_key":{"digest":"second"}}),
            13,
        )
        .unwrap();
    assert!(find("first").is_none());
    assert_eq!(
        fixture.call(&first, discover(), 14).unwrap_err(),
        reconnect()
    );
    fixture
        .manage(json!({"command":"resume","grantId":grant}), 15)
        .unwrap();
    let second = find("second").unwrap().identity;
    assert!(fixture.call(&second, discover(), 16).is_ok());
    fixture
        .manage(json!({"command":"revoke","grantId":grant}), 17)
        .unwrap();
    assert!(find("second").is_none());
    assert_eq!(
        fixture.call(&second, discover(), 18).unwrap_err(),
        reconnect()
    );
}

#[test]
fn a_password_change_or_a_restored_backup_ends_hosted_keys() {
    let fixture = Fixture::new();
    create(&fixture, "first", 10);
    assert_eq!(held(&fixture), 1);
    let file = fixture.dir.path().join("copy.vkbackup");
    fixture.store.backup(&file).unwrap();
    let restored = fixture.dir.path().join("restored");
    crate::task::backup::restore(&file, &restored, 20).unwrap();
    let copy = Store::open(&restored).unwrap();
    assert!(
        copy.app_key(AppKey::Digest("first"), 21).unwrap().is_none(),
        "a backup carried a key"
    );
    fixture
        .store
        .preview_change_password(
            fixture.owner.id,
            &fixture.owner.session,
            "fixture-password",
            "another-fixture-password",
            "next-session",
            30,
            10_000_000,
        )
        .unwrap();
    assert_eq!(held(&fixture), 0);
}

#[test]
fn a_person_who_stops_being_the_owner_loses_their_hosted_keys() {
    let fixture = Fixture::new();
    create(&fixture, "first", 10);
    let find = || fixture.store.app_key(AppKey::Digest("first"), 20).unwrap();
    let caller = find().unwrap().identity;
    // VERITAS keeps its first person as the owner, so this needs a direct edit.
    for role in ["admin", "removed"] {
        fixture
            .store
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
            .unwrap()
            .execute("UPDATE accounts SET slot=9,role=?1", [role])
            .unwrap();
        assert!(find().is_none(), "{role}");
        // A request already on its way is checked again.
        assert_eq!(
            fixture
                .call(&caller, json!({"command":"discover"}), 21)
                .unwrap_err(),
            reconnect()
        );
    }
}

#[test]
fn spent_keys_make_room_and_live_keys_are_limited() {
    let fixture = Fixture::new();
    for index in 0..32 {
        create(&fixture, &format!("key {index}"), 10);
    }
    let another = |now| {
        fixture.manage(
            json!({"command":"create","policy":policy(now + DAY, 5),"_key":{"digest":"more"}}),
            now,
        )
    };
    assert!(matches!(another(11), Err(TaskError::Board(429, _))));
    let first =
        fixture.manage(json!({"command":"list"}), 12).unwrap()["entries"][0]["grantId"].clone();
    fixture
        .manage(json!({"command":"revoke","grantId":first}), 13)
        .unwrap();
    assert!(another(14).is_ok());
}
