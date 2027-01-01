use super::*;
use crate::task::workspace_audit;

const SESSION: &str = "opaque session hash";
const SKILL: &str = "c0078a11-ba10-4343-86ab-ddbb02d10530";
const REFERENCE: &str = "77e411f3-04a4-4a60-b8e8-1353cb65946c";

fn audit(db: &Connection) -> Vec<(String, Option<String>)> {
    db.prepare(
        "SELECT action,target FROM preview_identity_audit WHERE action<>'setup' ORDER BY seq",
    )
    .unwrap()
    .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
    .unwrap()
    .collect::<std::result::Result<_, _>>()
    .unwrap()
}

fn rows(values: &[(&str, Option<&str>)]) -> Vec<(String, Option<String>)> {
    values
        .iter()
        .map(|(action, target)| ((*action).to_owned(), target.map(str::to_owned)))
        .collect()
}

#[test]
fn workspace_audit_maps_every_group_field_and_records_one_row_per_group() {
    let (_directory, store, _, actor) = setup();
    let mut db = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    let fixture = [
        (
            "projects",
            &["projects", "projectInfo", "archived", "swatches", "demoIds"][..],
        ),
        ("taskTypes", &["types"]),
        ("taskOrder", &["order"]),
        ("templates", &["templates"]),
        ("procedures", &["sops"]),
        ("actions", &["actions", "removedActions"]),
        ("goals", &["goalEvents"]),
        ("helpers", &["helperProfiles"]),
        ("discussion", &["messages"]),
    ];
    for (action, fields) in fixture {
        let mut changed = json!({});
        for field in fields {
            let tx = db.transaction().unwrap();
            workspace_audit::record(
                &tx,
                &actor.to_string(),
                Some(&json!({})),
                &json!({*field:[]}),
                false,
                1,
            )
            .unwrap();
            assert_eq!(audit(&tx), rows(&[(action, None)]), "{field}");
            tx.rollback().unwrap();
            changed[*field] = json!([]);
        }
        let tx = db.transaction().unwrap();
        workspace_audit::record(
            &tx,
            &actor.to_string(),
            Some(&json!({})),
            &changed,
            false,
            1,
        )
        .unwrap();
        assert_eq!(audit(&tx), rows(&[(action, None)]));
        tx.rollback().unwrap();
    }
}

fn resource(id: &str, kind: &str, name: &str) -> Value {
    json!({"id":id,"kind":kind,"name":name,"summary":"Fictional private summary",
           "body":"Fictional private body","examples":"","tests":"","references":[],"sops":[]})
}

#[test]
fn workspace_audit_shared_saves_are_private_atomic_and_replay_safe() {
    let (directory, store, _, actor) = setup();
    let owner = actor.to_string();
    let mut initial = save(1, 0, "Original title");
    initial.name = "Renamed Owner".to_owned();
    let db = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    let first = store
        .preview_save(actor, SESSION, 1, initial.clone())
        .unwrap();
    assert_eq!(store.preview_save(actor, SESSION, 2, initial), Ok(first));
    let expected = [
        ("profile", Some(owner.as_str())),
        ("workspaceCreated", None),
    ];
    assert_eq!(audit(&db), rows(&expected));

    let mut private = save(first.revision, first.version, "Original title");
    private.name = "Renamed Owner".into();
    private.data["taskDraft"] = json!({"title":"Local draft"});
    private.data["dark"] = json!(true);
    let private = store.preview_save(actor, SESSION, 3, private).unwrap();
    assert_eq!(private.revision, first.revision);
    assert_eq!(audit(&db), rows(&expected));

    let mut avatar = save(private.revision, private.version, "Original title");
    avatar.name = "Renamed Owner".into();
    avatar.data["avatar"] = json!("data:image/jpeg;base64,/9j/YQ==");
    let avatar = store.preview_save(actor, SESSION, 4, avatar).unwrap();
    assert_eq!(avatar.revision, private.revision + 1);
    let mut later = rows(&expected);
    later.push(("profile".into(), Some(owner.clone())));
    assert_eq!(audit(&db), later);

    let skill = resource(SKILL, "Skill", "fixture-skill");
    let reference = resource(REFERENCE, "Reference", "Fixture reference");
    let mut add = save(avatar.revision, avatar.version, "Original title");
    add.name = "Renamed Owner".into();
    add.data["resources"] = json!([skill, reference]);

    db.execute_batch(
        "CREATE TRIGGER broken_workspace_audit BEFORE INSERT ON preview_identity_audit
         WHEN new.action='addReference' BEGIN SELECT RAISE(ABORT,'offline'); END;",
    )
    .unwrap();
    assert!(store.preview_save(actor, SESSION, 4, add.clone()).is_err());
    assert_eq!(audit(&db), later);
    let unchanged = store.preview_state(actor).unwrap();
    assert_eq!(
        (unchanged.revision, unchanged.version),
        (avatar.revision, avatar.version)
    );
    assert!(unchanged.shared.unwrap().get("resources").is_none());
    db.execute_batch("DROP TRIGGER broken_workspace_audit")
        .unwrap();

    let added = store.preview_save(actor, SESSION, 5, add.clone()).unwrap();
    let reopened = Store::open(directory.path()).unwrap();
    assert_eq!(
        reopened.preview_save(actor, SESSION, 6, add.clone()),
        Ok(added)
    );
    later.extend(rows(&[
        ("addSkill", Some(SKILL)),
        ("addReference", Some(REFERENCE)),
    ]));
    assert_eq!(audit(&db), later);

    let mut edit = add.clone();
    edit.revision = added.revision;
    edit.version = added.version;
    edit.mutation = Uuid::new_v4();
    let skill = &mut edit.data["resources"][0];
    skill["versions"] = json!([{
        "name":skill["name"], "summary":skill["summary"], "body":skill["body"],
        "examples":skill["examples"], "tests":skill["tests"], "references":skill["references"],
        "at":7
    }]);
    skill["body"] = json!("Fictional changed skill body");
    edit.data["resources"][1]["body"] = json!("Fictional changed reference body");
    let saved = reopened
        .preview_save(actor, SESSION, 7, edit.clone())
        .unwrap();
    let mut remove = edit;
    remove.revision = saved.revision;
    remove.version = saved.version;
    remove.mutation = Uuid::new_v4();
    remove.data["resources"] = json!([]);
    reopened.preview_save(actor, SESSION, 8, remove).unwrap();
    later.extend(rows(&[
        ("editSkill", Some(SKILL)),
        ("editReference", Some(REFERENCE)),
        ("removeSkill", Some(SKILL)),
        ("removeReference", Some(REFERENCE)),
    ]));
    let saved = reopened
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap();
    assert_eq!(audit(&saved), later);
}
