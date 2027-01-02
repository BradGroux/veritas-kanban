use super::*;
use serde_json::json;

const OWNER_HASH: &str = "fictional owner hash";
const OWNER_RECOVERY: &str = "fictional owner recovery digest";
const OWNER_SESSION: &str = "fictional owner session digest";

pub(super) fn fixture() -> (tempfile::TempDir, Store, Actor) {
    let directory = tempfile::tempdir().unwrap();
    let store = Store::open(directory.path()).unwrap();
    store.preview_workspace().unwrap();
    let owner = store
        .preview_setup_with_recovery(
            "owner",
            "Owner",
            OWNER_HASH,
            OWNER_RECOVERY,
            OWNER_SESSION,
            1,
            14 * DAY,
        )
        .unwrap();
    (directory, store, owner)
}

#[test]
fn idle_refresh_does_not_extend_hard_expiry_and_recovery_is_single_use() {
    let (_directory, store, owner) = fixture();
    assert!(store.preview_session(OWNER_SESSION, DAY).unwrap().is_some());
    assert!(
        store
            .preview_session(OWNER_SESSION, DAY + 1)
            .unwrap()
            .is_none()
    );
    store
        .preview_sign_in_checked(owner.id, OWNER_HASH, "active", 2, 2 * DAY)
        .unwrap();
    assert!(
        store
            .preview_touch_session("active", DAY)
            .unwrap()
            .is_some()
    );
    assert!(
        store
            .preview_session("active", 2 * DAY - 1)
            .unwrap()
            .is_some()
    );
    assert!(store.preview_session("active", 2 * DAY).unwrap().is_none());
    let recovered = store
        .preview_recover(
            "owner",
            OWNER_RECOVERY,
            "new password",
            "new recovery",
            "new session",
            3,
            14 * DAY,
        )
        .unwrap();
    assert_eq!(recovered.id, owner.id);
    assert!(store.preview_session(OWNER_SESSION, 4).unwrap().is_none());
    assert!(store.preview_session("new session", 4).unwrap().is_some());
    assert!(matches!(
        store.preview_recover(
            "owner",
            OWNER_RECOVERY,
            "another password",
            "another recovery",
            "another session",
            5,
            14 * DAY
        ),
        Err(TaskError::Denied(_))
    ));
    assert!(matches!(
        store.preview_sign_in_checked(owner.id, OWNER_HASH, "stale password", 5, 14 * DAY),
        Err(TaskError::Denied(_))
    ));
    assert_eq!(
        store
            .preview_authority_watermark()
            .unwrap()
            .audit
            .iter()
            .filter(|outcome| outcome.action == "recover")
            .count(),
        1
    );
}

#[test]
fn reviewer_can_comment_and_decide_only_their_assigned_active_review() {
    let reviewer = Actor {
        id: Uuid::new_v4(),
        slot: 1,
        username: "reviewer".into(),
        name: "Reviewer".into(),
        role: "reviewer".into(),
    };
    let old = json!({"tasks":[{"id":1,"title":"Review","reviewer":1,"s":2,"bin":"","events":[],"checks":[]}]});
    let mut board = old.clone();
    board["tasks"][0]["events"] = json!([[1, "Confirmed", "clock", "comment"]]);
    assert_eq!(authorize_board(&reviewer, Some(&old), &board), Ok(()));
    board["tasks"][0]["events"] = json!([[7, "Forged", "clock", "comment"]]);
    assert!(matches!(
        authorize_board(&reviewer, Some(&old), &board),
        Err(TaskError::Denied(_))
    ));
    board["tasks"][0]["events"] = json!([[1, "Approved", "clock", "decision"]]);
    board["tasks"][0]["s"] = json!(3);
    board["tasks"][0]["decision"] = json!("Approved");
    assert_eq!(authorize_board(&reviewer, Some(&old), &board), Ok(()));
    let mut reassigned = old.clone();
    reassigned["tasks"][0]["reviewer"] = json!(0);
    assert!(matches!(
        authorize_board(&reviewer, Some(&reassigned), &board),
        Err(TaskError::Denied(_))
    ));
    board["tasks"][0]["title"] = json!("Secret edit");
    assert!(matches!(
        authorize_board(&reviewer, Some(&old), &board),
        Err(TaskError::Denied(_))
    ));
}

#[test]
fn loss_of_reviewer_authority_withdraws_only_the_last_deciders_approval_atomically() {
    for remove in [false, true] {
        let (_dir, store, owner) = fixture();
        let id = Uuid::new_v4();
        let mut db = store
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
            .unwrap();
        let tx = db.transaction().unwrap();
        tx.execute("INSERT INTO accounts(slot,id,username,name,role,prefs) VALUES(1,?1,'peer','Peer','reviewer','{}')",[id.to_string()]).unwrap();
        let original = json!({"projects":["Lab"],"types":["Task"],"tasks":[
            {"id":1,"reviewer":0,"decision":"Approved","events":[[1,1,"","decision"],[0,2,"Note","comment"]]},
            {"id":2,"reviewer":1,"decision":"Approved","events":[[1,1,"","decision"],[0,2,"","decision"]]}
        ]});
        let rev: i64 = tx
            .query_row(
                "UPDATE workspace SET revision=revision+1 RETURNING revision",
                [],
                |r| r.get(0),
            )
            .unwrap();
        records::commit(&tx, rev, &original).unwrap();
        tx.execute_batch("CREATE TRIGGER stop_journal BEFORE INSERT ON journal BEGIN SELECT RAISE(ABORT,'full'); END;").unwrap();
        tx.commit().unwrap();
        let revoke = || {
            store.preview_admin(
                owner.id,
                OWNER_SESSION,
                3,
                if remove {
                    Admin::Remove { id, previous: None }
                } else {
                    Admin::SetRole {
                        id,
                        previous: None,
                        role: "viewer".into(),
                    }
                },
            )
        };
        assert!(revoke().is_err());
        assert_eq!(account_by_id(&db, id).unwrap().unwrap().role, "reviewer");
        assert_eq!(
            records::read(&db.transaction().unwrap()).unwrap(),
            Some(original.clone())
        );
        db.execute_batch("DROP TRIGGER stop_journal").unwrap();
        revoke().unwrap();
        if !remove {
            store
                .preview_admin(
                    owner.id,
                    OWNER_SESSION,
                    4,
                    Admin::SetRole {
                        id,
                        previous: None,
                        role: "reviewer".into(),
                    },
                )
                .unwrap();
        }
        let mut expected = original;
        expected["tasks"][0]["decision"] = json!("Earlier decision · review updated work");
        assert_eq!(
            records::read(&db.transaction().unwrap()).unwrap(),
            Some(expected)
        );
        let rows:i64=db.query_row("SELECT count(*) FROM journal WHERE task=1 AND revision=?1 AND actor=?2 AND json_extract(delta,'$.decision[0]')='Approved'",params![rev+1,owner.id.to_string()],|r|r.get(0)).unwrap();
        assert_eq!(rows, 1);
    }
}
