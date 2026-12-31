use super::*;
use serde_json::json;
use uuid::Uuid;

fn actor(slot: i64, role: &str) -> Actor {
    Actor {
        id: Uuid::new_v4(),
        slot,
        username: format!("fixture-{slot}"),
        name: format!("Fixture {slot}"),
        role: role.into(),
    }
}

fn session(actor: &Actor, away: bool, task: i64, at: Instant) -> Client {
    Client {
        actor: actor.clone(),
        hash: String::new(),
        pulse: Some((
            Pulse {
                away,
                editing: Some(task),
                field: Some("Title".into()),
            },
            at,
        )),
    }
}

#[test]
fn presence_merges_tabs_and_filters_revoked_expired_and_hidden_activity() {
    let at = Instant::now();
    let owner = actor(0, "owner");
    let member = actor(1, "member");
    let observer = actor(2, "viewer");
    let demoted = Actor {
        role: "viewer".into(),
        ..member.clone()
    };
    let expired = actor(3, "admin");
    let hidden = actor(4, "member");
    let gone = actor(5, "member");
    let board = json!({
        "archived": [9],
        "tasks": [{"id":1}, {"id":2,"p":9}, {"id":3,"bin":"archive"}]
    });
    let clients = vec![
        (0, session(&owner, true, 1, at)),
        (1, session(&owner, false, 1, at)),
        (2, session(&owner, false, 1, at)),
        (3, session(&member, false, 1, at)),
        (4, session(&observer, false, 1, at)),
        (5, session(&expired, false, 1, at - PULSE_LIFETIME)),
        (6, session(&hidden, false, 2, at)),
        (7, session(&hidden, false, 3, at)),
        (8, session(&gone, false, 1, at)),
    ];
    let actors = vec![
        Some(owner.clone()),
        Some(owner.clone()),
        Some(owner),
        Some(demoted),
        Some(observer),
        Some(expired),
        Some(hidden.clone()),
        Some(hidden),
        None,
    ];
    let frame = combine(7, clients, actors, Some(&board), at);
    assert_eq!(frame.recipients, HashSet::from([0, 1, 2, 4, 6, 7]));
    assert_eq!(
        serde_json::from_str::<Value>(&frame.text).unwrap(),
        json!({"presence":[
            {"slot":0,"away":false,"editing":[1],"fields":{"1":"Title"}},
            {"slot":2,"away":false,"editing":[]},
            {"slot":4,"away":false,"editing":[]}
        ]})
    );
}
