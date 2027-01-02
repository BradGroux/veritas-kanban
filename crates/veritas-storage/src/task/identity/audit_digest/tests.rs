use super::*;
use crate::task::identity::{audit, tests::fixture};

fn tamper(store: &Store, sql: &str) {
    let path = store.data_directory().join("veritas-rust.sqlite");
    Connection::open(path).unwrap().execute_batch(sql).unwrap();
}

fn history(store: &Store, owner: &str, request: &str) {
    let mut db = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    let tx = db.transaction().unwrap();
    for (at, action) in (10..).zip(["denied", "retention", "denied"]) {
        audit(&tx, owner, action, None, at).unwrap();
    }
    for revision in 1..4 {
        tx.execute(
            "INSERT INTO journal(task,revision,actor,at,created,delta) VALUES(7,?1,?2,10,0,'{\"title\":[null,\"fictional\"]}')",
            rusqlite::params![revision, owner],
        )
        .unwrap();
    }
    tx.execute(
        "INSERT INTO room_messages(actor,request,project,body,at) VALUES(?1,?2,-1,'fictional',10)",
        [owner, request],
    )
    .unwrap();
    tx.commit().unwrap();
}

#[test]
fn a_digest_reports_every_kind_of_outside_change() {
    let (directory, store, owner) = fixture();
    let owner = owner.id.to_string();
    history(&store, &owner, "one");
    let file = directory.path().join("digest.json");
    let made = store.audit_digest(&file, 20).unwrap();
    assert_eq!(made["entries"]["tasks"], 3);
    assert!(store.audit_digest(&file, 21).is_err());
    let clean = store.compare_audit(&file).unwrap();
    assert_eq!(clean["matches"], true);
    assert_eq!(clean["digestSha256"], made["sha256"]);

    // Ordinary work after the digest is newer, not a difference.
    history(&store, &owner, "two");
    let later = store.compare_audit(&file).unwrap();
    assert_eq!(later["matches"], true);
    assert_eq!(later["history"]["tasks"]["newer"], 3);

    // VERITAS can't edit an old row. Someone with the file can.
    let setup = "SELECT min(seq) FROM identity_audit";
    tamper(
        &store,
        &format!(
            "DROP TRIGGER identity_audit_update; DROP TRIGGER identity_audit_delete;
             DROP TRIGGER journal_delete;
             UPDATE identity_audit SET actor='anonymous' WHERE seq=({setup});
             DELETE FROM journal WHERE seq=2;
             UPDATE room_messages SET body='rewritten' WHERE seq=1;"
        ),
    );
    let found = store.compare_audit(&file).unwrap();
    assert_eq!(found["matches"], false);
    assert_eq!(found["history"]["access"]["changed"]["count"], 1);
    assert_eq!(found["history"]["tasks"]["missing"]["entries"], json!([2]));
    assert_eq!(
        found["history"]["messages"]["changed"]["entries"],
        json!([1])
    );

    // A digest taken now can't hide an entry slipped in later.
    let gap = directory.path().join("gap.json");
    store.audit_digest(&gap, 30).unwrap();
    tamper(
        &store,
        "INSERT INTO journal(seq,task,revision,actor,at,created,delta)
         SELECT 2,task,revision,actor,at,created,delta FROM journal WHERE seq=1",
    );
    let slipped = store.compare_audit(&gap).unwrap();
    assert_eq!(slipped["matches"], false);
    assert_eq!(slipped["history"]["tasks"]["added"]["entries"], json!([2]));
}

#[test]
fn only_an_owners_history_limit_explains_missing_entries() {
    let (directory, store, owner) = fixture();
    history(&store, &owner.id.to_string(), "one");
    let file = directory.path().join("digest.json");
    store.audit_digest(&file, 20).unwrap();
    tamper(
        &store,
        "INSERT INTO retention(singleton,years,journal,audit) VALUES(1,1,2,0);
         DELETE FROM journal WHERE seq<=2;",
    );
    let limited = store.compare_audit(&file).unwrap();
    assert_eq!(limited["matches"], true);
    assert_eq!(limited["history"]["tasks"]["expired"], 2);

    // Removing the owner's choice as well is itself a difference.
    tamper(
        &store,
        "DROP TRIGGER identity_audit_delete; DELETE FROM identity_audit WHERE action='retention';",
    );
    let hidden = store.compare_audit(&file).unwrap();
    assert_eq!(hidden["history"]["access"]["missing"]["count"], 1);
    assert_eq!(hidden["history"]["tasks"]["missing"]["count"], 2);
}

#[test]
fn a_digest_from_elsewhere_or_a_damaged_one_is_refused() {
    let (directory, store, _) = fixture();
    let (_other, second, _) = fixture();
    let file = directory.path().join("digest.json");
    store.audit_digest(&file, 20).unwrap();
    assert!(second.compare_audit(&file).is_err());
    std::fs::write(&file, "{}").unwrap();
    assert!(store.compare_audit(&file).is_err());
}
