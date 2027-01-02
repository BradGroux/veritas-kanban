use super::super::tokens::TokenChange;
use super::*;
use crate::task::{Save, collaboration::RoomRequest};

struct Board {
    store: Store,
    owner: Uuid,
    workspace: Uuid,
    _directory: tempfile::TempDir,
}

const ALL: Scope = Scope {
    project: 0,
    read: true,
    create: true,
    comment: true,
    days: 7,
};

impl Board {
    fn new() -> Self {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::open(directory.path()).unwrap();
        let workspace = store.preview_workspace().unwrap();
        let owner = store
            .preview_setup("owner", "Owner", "phc", "session", 1_000_000)
            .unwrap()
            .id;
        store
            .preview_save(
                owner,
                "session",
                1,
                Save {
                    revision: 1,
                    version: 0,
                    mutation: Uuid::new_v4(),
                    name: "Owner".into(),
                    data: json!({
                        "tasks":[],"projects":["Launch","Private"],"archived":[],"types":["Work"],
                        "templates":[],"messages":[],"dark":false,"notify":true,"views":[],"alerts":[]
                    }),
                },
            )
            .unwrap();
        Self {
            store,
            owner,
            workspace,
            _directory: directory,
        }
    }
    fn state(&self) -> crate::task::Snapshot {
        self.store
            .preview_state_authorized(self.owner, "session", 2)
            .unwrap()
    }
    fn issue(&self, label: &str, digest: &str, scope: Scope) -> Result<(), TaskError> {
        self.store.change_agent_token(
            self.owner,
            "session",
            2,
            self.state().revision,
            TokenChange::Issue {
                label,
                digest,
                scope: Some(scope),
            },
        )
    }
    fn ask(&self, digest: &str, input: Value) -> Result<Value, TaskError> {
        self.store
            .agent_request(digest, 3, &input)
            .map(|(reply, _)| reply)
    }
    fn create(&self, digest: &str, title: &str) -> i64 {
        self.ask(
            digest,
            json!({"action":"create","request":Uuid::new_v4(),"title":title}),
        )
        .unwrap()["task"]
            .as_i64()
            .unwrap()
    }
}

#[test]
fn an_agent_finds_creates_and_comments_under_its_own_name() {
    let board = Board::new();
    board.issue("Atlas", "atlas", ALL).unwrap();
    let access = board.ask("atlas", json!({"action":"access"})).unwrap();
    assert_eq!(access["agent"]["name"], "Atlas");
    assert_eq!(access["authorizedBy"], "Owner");
    assert_eq!(access["project"]["name"], "Launch");
    assert_eq!(access["permissions"], json!(["read", "create", "comment"]));

    let version = board.state().version;
    let request = Uuid::new_v4();
    let create = json!({"action":"create","request":request,"title":"Write the brief",
        "description":"Cover pricing","priority":"high","checks":["Draft"]});
    let task = board.ask("atlas", create.clone()).unwrap()["task"].clone();
    // A retry returns the same task. Different content under that ID is refused.
    assert_eq!(board.ask("atlas", create).unwrap()["task"], task);
    assert_eq!(
        board.ask(
            "atlas",
            json!({"action":"create","request":request,"title":"Other"})
        ),
        Err(TaskError::MutationUsed)
    );
    assert_eq!(
        board.ask(
            "atlas",
            json!({"action":"comment","request":request,"task":task,"body":"Other"})
        ),
        Err(TaskError::MutationUsed)
    );
    // The owner's open edits still save against the same account version.
    assert_eq!(board.state().version, version);

    let comment =
        json!({"action":"comment","request":Uuid::new_v4(),"task":task,"body":"Draft is ready"});
    let first = board.ask("atlas", comment.clone()).unwrap();
    assert_eq!(board.ask("atlas", comment).unwrap(), first);
    let found = board
        .ask("atlas", json!({"action":"get","task":task}))
        .unwrap();
    assert_eq!(found["description"], "Cover pricing");
    assert_eq!(found["priority"], "high");
    assert_eq!(found["checks"], json!([{"title":"Draft","done":false}]));
    assert_eq!(found["comments"].as_array().unwrap().len(), 1);
    assert_eq!(found["comments"][0]["author"], "Atlas");
    assert_eq!(found["comments"][0]["authorizedBy"], "Owner");

    let history = board
        .store
        .preview_history(board.owner, task.as_i64().unwrap(), None)
        .unwrap();
    assert_eq!(history.rows[0]["origin"], "agent");
    assert_eq!(history.rows[0]["agent"], "Atlas");
    assert_eq!(history.rows[0]["actor"], board.owner.to_string());
    // The responsible person sees the agent's comment as unread.
    let summary = board
        .store
        .preview_room(
            board.owner,
            "session",
            4,
            RoomRequest::Summary {
                workspace: board.workspace,
            },
        )
        .unwrap();
    assert_eq!(summary.payload["threads"][task.to_string()], 1);
}

#[test]
fn each_permission_and_the_project_limit_what_a_token_does() {
    let board = Board::new();
    board.issue("Atlas", "atlas", ALL).unwrap();
    let task = board.create("atlas", "Shared");
    let none = Scope {
        read: false,
        create: false,
        comment: false,
        ..ALL
    };
    assert!(board.issue("Nothing", "nothing", none).is_err());
    assert!(
        board
            .issue("Long", "long", Scope { days: 365, ..ALL })
            .is_err()
    );
    for (name, scope) in [
        ("reader", Scope { read: true, ..none }),
        (
            "creator",
            Scope {
                create: true,
                ..none
            },
        ),
        (
            "commenter",
            Scope {
                comment: true,
                ..none
            },
        ),
    ] {
        board.issue(name, name, scope).unwrap();
        for (action, allowed, input) in [
            ("list", scope.read, json!({})),
            ("search", scope.read, json!({"query":"shared"})),
            ("get", scope.read, json!({"task":task})),
            (
                "create",
                scope.create,
                json!({"request":Uuid::new_v4(),"title":"New"}),
            ),
            (
                "comment",
                scope.comment,
                json!({"request":Uuid::new_v4(),"task":task,"body":"Hi"}),
            ),
        ] {
            let mut input = input;
            input["action"] = json!(action);
            let result = board.ask(name, input);
            assert_eq!(result.is_ok(), allowed, "{name} {action}");
            if !allowed {
                assert!(matches!(result, Err(TaskError::Denied(_))));
            }
        }
    }
    // Another project's work looks the same as work that doesn't exist.
    board
        .issue("Private", "private", Scope { project: 1, ..ALL })
        .unwrap();
    let hidden = board.ask("private", json!({"action":"get","task":task}));
    assert_eq!(
        hidden,
        board.ask("private", json!({"action":"get","task":9999}))
    );
    assert_eq!(
        board.ask(
            "private",
            json!({"action":"comment","request":Uuid::new_v4(),"task":task,"body":"Hi"})
        ),
        Err(TASK)
    );
    assert_eq!(
        board.ask("private", json!({"action":"list"})).unwrap()["total"],
        0
    );
    assert_eq!(
        board.store.agent_summary("private", 3).unwrap()["counts"],
        json!([0, 0, 0, 0])
    );
    assert!(
        board
            .issue("Missing", "missing", Scope { project: 7, ..ALL })
            .is_err()
    );
}

#[test]
fn lists_and_comments_come_in_pages() {
    let board = Board::new();
    board.issue("Atlas", "atlas", ALL).unwrap();
    let tasks: Vec<_> = (0..25)
        .map(|n| board.create("atlas", &format!("Step {n}")))
        .collect();
    let first = board.ask("atlas", json!({"action":"list"})).unwrap();
    assert_eq!(first["total"], 25);
    assert_eq!(first["tasks"].as_array().unwrap().len(), 20);
    let rest = board
        .ask("atlas", json!({"action":"list","before":first["before"]}))
        .unwrap();
    assert_eq!(rest["tasks"].as_array().unwrap().len(), 5);
    assert_eq!(rest["before"], Value::Null);
    assert!(
        board
            .ask("atlas", json!({"action":"list","limit":51}))
            .is_err()
    );
    let found = board
        .ask(
            "atlas",
            json!({"action":"search","query":format!("VK-{}",tasks[3])}),
        )
        .unwrap();
    assert_eq!(found["tasks"][0]["id"], tasks[3]);

    for _ in 0..6 {
        board
            .ask(
                "atlas",
                json!({"action":"comment","request":Uuid::new_v4(),"task":tasks[0],"body":"x".repeat(10_000)}),
            )
            .unwrap();
    }
    assert!(
        board
            .ask(
                "atlas",
                json!({"action":"comment","request":Uuid::new_v4(),"task":tasks[0],"body":"x".repeat(10_001)})
            )
            .is_err()
    );
    let latest = board
        .ask("atlas", json!({"action":"get","task":tasks[0]}))
        .unwrap();
    assert_eq!(latest["comments"].as_array().unwrap().len(), 4);
    let earlier = board
        .ask(
            "atlas",
            json!({"action":"get","task":tasks[0],"before":latest["commentsBefore"]}),
        )
        .unwrap();
    assert_eq!(earlier["comments"].as_array().unwrap().len(), 2);
    assert_eq!(earlier["commentsBefore"], Value::Null);
}

#[test]
fn a_name_belongs_to_one_agent_and_a_token_ends_with_its_access() {
    let board = Board::new();
    assert!(board.issue("owner", "person", ALL).is_err());
    board.issue("Atlas", "first", ALL).unwrap();
    board.issue("atlas", "second", ALL).unwrap();
    let agent = |digest| board.ask(digest, json!({"action":"access"})).unwrap()["agent"].clone();
    assert_eq!(agent("first"), agent("second"));
    assert_eq!(
        board
            .store
            .agent_request("first", 2 + 7 * identity::DAY, &json!({"action":"list"})),
        Err(TaskError::Unauthenticated)
    );
    // A new password, role or removal changes the credential and drops tokens.
    let db = board
        .store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    db.execute("UPDATE accounts SET credential=credential+1", [])
        .unwrap();
    drop(db);
    assert_eq!(
        board.ask("second", json!({"action":"list"})),
        Err(TaskError::Unauthenticated)
    );
}

impl Board {
    fn join(&self, username: &str, role: &str) -> Result<Uuid, TaskError> {
        let digest = Uuid::new_v4().to_string();
        self.store.preview_admin(
            self.owner,
            "session",
            3,
            identity::Admin::Invite {
                label: username.into(),
                username: None,
                role: None,
                verified: false,
                replace: None,
                digest: digest.clone(),
            },
        )?;
        let id = self
            .store
            .preview_join(identity::Join {
                username: username.into(),
                name: username.into(),
                password_hash: "phc".into(),
                recovery_hash: "recovery".into(),
                invitation_hash: digest,
                existing_password_hash: None,
                session_hash: Some(username.into()),
                now: 3,
                hard_expires: 1_000_000,
            })?
            .actor
            .id;
        if role != "member" {
            self.role(id, role);
        }
        Ok(id)
    }
    fn role(&self, id: Uuid, role: &str) {
        self.store
            .preview_admin(
                self.owner,
                "session",
                3,
                identity::Admin::SetRole {
                    id,
                    role: role.into(),
                    previous: None,
                },
            )
            .unwrap();
    }
    fn issue_as(&self, person: Uuid, session: &str, name: &str) -> Result<(), TaskError> {
        self.store.change_agent_token(
            person,
            session,
            3,
            self.state().revision,
            TokenChange::Issue {
                label: name,
                digest: name,
                scope: Some(ALL),
            },
        )
    }
    fn agents(&self) -> Vec<Value> {
        self.store.agents(3).unwrap()
    }
    fn remove(&self, name: &str) -> Result<(), TaskError> {
        let agent = self
            .agents()
            .into_iter()
            .find(|agent| agent["name"] == name)
            .map_or(json!("missing"), |agent| agent["id"].clone());
        self.store.manage_agents(
            self.owner,
            "session",
            3,
            &json!({"action":"remove","agent":agent}),
        )
    }
}

#[test]
fn an_agent_stops_with_its_owners_access_and_keeps_its_name_on_past_work() {
    let board = Board::new();
    let robin = board.join("robin", "admin").unwrap();
    board.issue_as(robin, "robin", "Launch Helper").unwrap();
    let list = json!({"action":"list"});
    let task = board.create("Launch Helper", "Draft");
    let agents = board.agents();
    assert_eq!(agents[0]["handle"], "launch-helper");
    assert_eq!(agents[0]["owner"], 1);
    assert_eq!(agents[0]["projects"], json!([0]));

    // Losing admin access ends the token for good, even if it comes back.
    board.role(robin, "member");
    board.role(robin, "admin");
    assert_eq!(
        board.ask("Launch Helper", list.clone()),
        Err(TaskError::Unauthenticated)
    );
    assert_eq!(board.agents()[0]["projects"], json!([]));
    board.issue_as(robin, "robin", "Launch Helper").unwrap();
    assert_eq!(board.agents()[0]["id"], agents[0]["id"]);
    board
        .store
        .preview_admin(
            board.owner,
            "session",
            3,
            identity::Admin::Remove {
                id: robin,
                previous: None,
            },
        )
        .unwrap();
    assert_eq!(
        board.ask("Launch Helper", list),
        Err(TaskError::Unauthenticated)
    );
    let history = board
        .store
        .preview_history(board.owner, task, None)
        .unwrap();
    assert_eq!(history.rows[0]["agent"], "Launch Helper");
    assert_eq!(history.rows[0]["actor"], robin.to_string());
}

#[test]
fn removing_an_agent_ends_its_tokens_and_holds_its_name() {
    let board = Board::new();
    let robin = board.join("robin", "admin").unwrap();
    board.issue("Atlas", "atlas", ALL).unwrap();
    let id = board.agents()[0]["id"].clone();
    assert!(matches!(
        board.join("atlas", "member"),
        Err(TaskError::InvalidInput(_))
    ));
    assert!(board.issue("At las!", "near", ALL).is_ok());
    assert!(board.issue("at-las", "nearer", ALL).is_err());
    assert!(board.issue("Robin!", "person", ALL).is_err());
    board.remove("Atlas").unwrap();
    assert!(matches!(board.remove("Atlas"), Err(TaskError::Missing(_))));
    assert_eq!(
        board.ask("atlas", json!({"action":"access"})),
        Err(TaskError::Unauthenticated)
    );
    assert!(board.issue_as(robin, "robin", "ATLAS").is_err());
    board.issue("Atlas", "again", ALL).unwrap();
    assert!(board.agents().iter().any(|agent| agent["id"] == id));
}

#[test]
fn an_agent_cannot_decide_a_review() {
    let board = Board::new();
    board.issue("Atlas", "atlas", ALL).unwrap();
    let task = board.create("atlas", "Draft");
    let before = board.state().shared.unwrap();
    board
        .ask(
            "atlas",
            json!({"action":"comment","request":Uuid::new_v4(),"task":task,"body":"Approved"}),
        )
        .unwrap();
    for action in ["approve", "complete", "edit", "review", "save"] {
        assert!(
            board
                .ask("atlas", json!({"action":action,"task":task}))
                .is_err()
        );
    }
    let state = board.state();
    let after = state.shared.unwrap();
    assert_eq!(after["tasks"], before["tasks"]);
    assert_eq!(after["tasks"][0]["owner"], -1);
    assert_eq!(after["tasks"][0]["reviewer"], -1);
    // Review seats come from accounts, and an agent isn't one.
    assert!(state.accounts.iter().all(|person| person.name != "Atlas"));
}

impl Board {
    fn edit(&self, change: impl FnOnce(&mut Value)) {
        let state = self.state();
        let mut data = state.shared.unwrap();
        for key in ["dark", "notify", "views", "alerts"] {
            data[key] = state.prefs[key].clone();
        }
        change(&mut data);
        self.store
            .preview_save(
                self.owner,
                "session",
                4,
                Save {
                    revision: state.revision,
                    version: state.version,
                    mutation: Uuid::new_v4(),
                    name: "Owner".into(),
                    data,
                },
            )
            .unwrap();
    }
    fn say(&self, task: i64, body: &str) {
        let id = Uuid::new_v4();
        self.store
            .preview_room(
                self.owner,
                "session",
                4,
                serde_json::from_value(
                    json!({"action":"send","workspace":self.workspace,"project":0,
                    "task":task,"request":id,"body":body}),
                )
                .unwrap(),
            )
            .unwrap();
    }
    fn request(&self, action: &str, agent: &Value, task: i64, kind: &str) -> Result<(), TaskError> {
        self.store.manage_agents(
            self.owner,
            "session",
            3,
            &json!({"action":action,"agent":agent,"task":task,"kind":kind}),
        )
    }
    fn waiting(&self, digest: &str) -> Vec<(i64, String)> {
        self.ask(digest, json!({"action":"inbox"})).unwrap()["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| {
                (
                    item["task"]["id"].as_i64().unwrap(),
                    item["reason"].as_str().unwrap().to_owned(),
                )
            })
            .collect()
    }
}

#[test]
fn an_inbox_gives_a_reason_for_each_task_until_the_agent_clears_it() {
    let board = Board::new();
    board.issue("Atlas", "atlas", ALL).unwrap();
    board.issue("Beacon", "beacon", ALL).unwrap();
    let agent = board.agents()[0]["id"].clone();
    let (first, second) = (
        board.create("beacon", "First"),
        board.create("beacon", "Second"),
    );
    assert!(board.waiting("atlas").is_empty());

    // Asking again doesn't repeat the entry, and the task keeps its people.
    board.request("assign", &agent, second, "work").unwrap();
    board.request("assign", &agent, second, "work").unwrap();
    board.request("assign", &agent, first, "review").unwrap();
    board.say(
        first,
        "@atlas please read this. @atlas-two is someone else.",
    );
    let reasons = |rows: &[(i64, &str)]| -> Vec<(i64, String)> {
        rows.iter()
            .map(|(id, why)| (*id, why.to_string()))
            .collect()
    };
    assert_eq!(
        board.waiting("atlas"),
        reasons(&[
            (second, "assigned"),
            (first, "review_requested"),
            (first, "mentioned")
        ])
    );
    assert_eq!(board.state().shared.unwrap()["tasks"][0]["owner"], -1);
    assert_eq!(
        board
            .ask("atlas", json!({"action":"get","task":first}))
            .unwrap()["requested"],
        json!(["review"])
    );
    assert_eq!(
        board.ask("atlas", json!({"action":"access"})).unwrap()["waiting"],
        3
    );

    // Reading leaves the entries alone. Only this agent can clear them.
    let inbox = board.ask("atlas", json!({"action":"inbox"})).unwrap();
    assert!(inbox["items"][2]["comment"].is_i64());
    assert_eq!(inbox["items"][0]["from"], "Owner");
    let ids: Vec<_> = inbox["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["id"].clone())
        .collect();
    let clear = json!({"action":"acknowledge","items":ids});
    assert_eq!(
        board.ask("beacon", clear.clone()).unwrap()["acknowledged"],
        0
    );
    // A newer mention isn't cleared with the older one.
    board.say(first, "@atlas one more thing");
    assert_eq!(
        board.ask("atlas", clear.clone()).unwrap()["acknowledged"],
        2
    );
    assert_eq!(board.ask("atlas", clear).unwrap()["acknowledged"], 0);
    assert_eq!(board.waiting("atlas"), reasons(&[(first, "mentioned")]));
}

#[test]
fn saved_work_can_unblock_an_agent_or_ask_it_to_review() {
    let board = Board::new();
    board.issue("Atlas", "atlas", ALL).unwrap();
    board.issue("Beacon", "beacon", ALL).unwrap();
    let agent = board.agents()[0]["id"].clone();
    let (first, second) = (
        board.create("beacon", "First"),
        board.create("beacon", "Second"),
    );
    fn at(data: &mut Value, id: i64) -> &mut Value {
        data["tasks"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|task| task["id"] == id)
            .unwrap()
    }
    board.edit(|data| {
        at(data, second)["links"] = json!([{"v":1,"kind":"dependsOn","target":first}]);
    });
    board.request("assign", &agent, second, "work").unwrap();
    board.request("assign", &agent, second, "review").unwrap();
    let items = board.ask("atlas", json!({"action":"inbox"})).unwrap()["items"].clone();
    let ids: Vec<_> = (0..2).map(|i| items[i]["id"].clone()).collect();
    board
        .ask("atlas", json!({"action":"acknowledge","items":ids}))
        .unwrap();
    board.edit(|data| at(data, first)["s"] = json!(3));
    assert_eq!(board.waiting("atlas"), [(second, "unblocked".to_owned())]);
    board.edit(|data| at(data, second)["s"] = json!(2));
    assert_eq!(
        board.waiting("atlas"),
        [
            (second, "unblocked".to_owned()),
            (second, "review_requested".to_owned())
        ]
    );
    // Another agent was never asked, and agents don't notify each other.
    assert!(board.waiting("beacon").is_empty());
    board
        .ask(
            "beacon",
            json!({"action":"comment","request":Uuid::new_v4(),"task":first,"body":"@atlas hello"}),
        )
        .unwrap();
    assert_eq!(board.waiting("atlas").len(), 2);
    board.request("release", &agent, second, "review").unwrap();
    assert_eq!(board.waiting("atlas"), [(second, "unblocked".to_owned())]);
}

#[test]
fn an_inbox_stays_within_the_projects_and_permissions_of_the_token() {
    let board = Board::new();
    board.issue("Atlas", "atlas", ALL).unwrap();
    let task = board.create("atlas", "Shared");
    let quiet = Scope { read: false, ..ALL };
    board.issue("Quiet", "quiet", quiet).unwrap();
    board
        .issue("Private", "private", Scope { project: 1, ..ALL })
        .unwrap();
    let agents = board.agents();
    let id = |name: &str| agents.iter().find(|agent| agent["name"] == name).unwrap()["id"].clone();
    for name in ["Quiet", "Private"] {
        assert!(board.request("assign", &id(name), task, "work").is_err());
    }
    board.say(task, "@quiet @private hello");
    assert!(matches!(
        board.ask("quiet", json!({"action":"inbox"})),
        Err(TaskError::Denied(_))
    ));
    assert!(board.waiting("private").is_empty());

    // Moving a task out of reach hides it. Moving it back shows it again.
    board.request("assign", &id("Atlas"), task, "work").unwrap();
    board.edit(|data| data["tasks"][0]["p"] = json!(1));
    assert!(board.waiting("atlas").is_empty());
    board.edit(|data| data["tasks"][0]["p"] = json!(0));
    assert_eq!(board.waiting("atlas").len(), 1);

    let viewer = board.join("vic", "viewer").unwrap();
    assert!(matches!(
        board.store.manage_agents(
            viewer,
            "vic",
            3,
            &json!({"action":"assign","agent":id("Atlas"),"task":task,"kind":"work"})
        ),
        Err(TaskError::Denied(_))
    ));
    board.remove("Atlas").unwrap();
    board.issue("Atlas", "renewed", ALL).unwrap();
    assert!(board.waiting("renewed").is_empty());
}

#[test]
fn a_reply_waits_once_when_the_agent_missed_a_comment() {
    let board = Board::new();
    board.issue("Atlas", "atlas", ALL).unwrap();
    board.issue("Beacon", "beacon", ALL).unwrap();
    let task = board.create("atlas", "Draft");
    let reply = |digest: &str, body: &str| {
        board
            .ask(
                digest,
                json!({"action":"comment","request":Uuid::new_v4(),"task":task,"body":body}),
            )
            .unwrap()
    };
    assert!(reply("atlas", "Started")["comment"].is_i64());
    board.say(task, "Wait, the price changed");
    let missed = reply("atlas", "Done");
    assert_eq!(missed["moved"], true);
    assert_eq!(missed["comments"].as_array().unwrap().len(), 1);
    assert_eq!(missed["comments"][0]["body"], "Wait, the price changed");
    // Nothing was saved. The same reply goes through the second time.
    let read = |digest: &str| {
        board
            .ask(digest, json!({"action":"get","task":task}))
            .unwrap()["comments"]
            .as_array()
            .unwrap()
            .len()
    };
    assert_eq!(read("beacon"), 2);
    assert!(reply("atlas", "Done")["comment"].is_i64());

    // Another agent's comment counts. An agent's own comments don't.
    assert_eq!(reply("beacon", "Me too")["moved"], true);
    assert!(reply("beacon", "Me too")["comment"].is_i64());
    assert!(reply("beacon", "And this")["comment"].is_i64());
    assert_eq!(reply("atlas", "Thanks")["moved"], true);

    // Reading the task first is enough. Reading an earlier page isn't.
    board.say(task, "Newest");
    board
        .ask("atlas", json!({"action":"get","task":task,"before":3}))
        .unwrap();
    assert_eq!(reply("atlas", "Thanks")["moved"], true);
    board.say(task, "Newer still");
    read("atlas");
    assert!(reply("atlas", "Thanks")["comment"].is_i64());
}

#[test]
fn a_token_that_cannot_read_is_not_shown_what_it_missed() {
    let board = Board::new();
    board.issue("Atlas", "atlas", ALL).unwrap();
    let task = board.create("atlas", "Draft");
    board
        .issue("Quiet", "quiet", Scope { read: false, ..ALL })
        .unwrap();
    board.say(task, "Private note");
    let sent = board
        .ask(
            "quiet",
            json!({"action":"comment","request":Uuid::new_v4(),"task":task,"body":"Build passed"}),
        )
        .unwrap();
    assert!(sent["comment"].is_i64());
}

impl Board {
    fn at(&self, digest: &str, now: i64, input: Value) -> Result<Value, TaskError> {
        self.store
            .agent_request(digest, now, &input)
            .map(|(reply, _)| reply)
    }
    fn wake(&self, digest: &str, now: i64) -> Value {
        self.at(digest, now, json!({"action":"wake"})).unwrap()
    }
    fn wakes(&self, agent: &Value, daily: i64) -> Result<(), TaskError> {
        self.store.manage_agents(
            self.owner,
            "session",
            3,
            &json!({"action":"wake","agent":agent,"daily":daily}),
        )
    }
    fn pause(&self, paused: bool) {
        self.store
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
            .unwrap()
            .execute("UPDATE worker_control SET paused=?1", [paused])
            .unwrap();
    }
}

#[test]
fn new_work_starts_an_approved_agent_once_and_leaves_its_inbox_alone() {
    let board = Board::new();
    board.issue("Atlas", "atlas", ALL).unwrap();
    let agent = board.agents()[0]["id"].clone();
    let (first, second) = (
        board.create("atlas", "First"),
        board.create("atlas", "Second"),
    );
    assert!(matches!(
        board.at("atlas", 3, json!({"action":"wake"})),
        Err(TaskError::Denied(_))
    ));
    board.wakes(&agent, 2).unwrap();
    assert_eq!(board.wake("atlas", 3)["status"], "paused");
    board.pause(false);
    assert_eq!(board.wake("atlas", 3)["status"], "idle");

    // A burst becomes one start after it settles.
    board.request("assign", &agent, first, "work").unwrap();
    board.request("assign", &agent, second, "work").unwrap();
    assert_eq!(board.wake("atlas", 10_000)["status"], "idle");
    let run = board.wake("atlas", 30_000);
    assert_eq!(
        (&run["status"], &run["items"]),
        (&json!("start"), &json!(2))
    );
    assert_eq!(board.wake("atlas", 30_001)["status"], "idle");
    let check = |now| {
        board
            .at(
                "atlas",
                now,
                json!({"action":"wake-check","run":run["run"]}),
            )
            .unwrap()["continue"]
            == true
    };
    assert!(check(80_000));
    assert_eq!(board.agents()[0]["wake"]["last"]["outcome"], "running");

    // Work that arrives during a run waits for it to end.
    board.say(first, "@atlas one more");
    assert_eq!(board.wake("atlas", 90_000)["status"], "busy");
    board
        .at(
            "atlas",
            91_000,
            json!({"action":"wake-finish","run":run["run"],"outcome":"done"}),
        )
        .unwrap();
    assert!(!check(92_000));
    assert_eq!(board.waiting("atlas").len(), 3);
    assert_eq!(board.wake("atlas", 93_000)["status"], "start");
    // Silence gives the place back. The daily limit then holds new work.
    board.say(second, "@atlas again");
    assert_eq!(board.wake("atlas", 160_000)["status"], "daily_limit");
    assert_eq!(board.agents()[0]["wake"]["last"]["outcome"], "stopped");
    assert_eq!(
        board.wake("atlas", 31_000 + identity::DAY)["status"],
        "start"
    );
}

#[test]
fn a_start_shares_the_worker_limits_and_ends_with_its_approval() {
    let board = Board::new();
    board.pause(false);
    for name in ["Atlas", "Beacon", "Compass"] {
        board.issue(name, &name.to_lowercase(), ALL).unwrap();
    }
    let task = board.create("atlas", "Shared");
    for agent in board.agents() {
        board.wakes(&agent["id"], 12).unwrap();
        board.request("assign", &agent["id"], task, "work").unwrap();
    }
    let atlas = board.wake("atlas", 200_000);
    assert_eq!(atlas["status"], "start");
    assert_eq!(board.wake("beacon", 200_000)["status"], "start");
    // Two jobs run at once across the workspace, whatever their kind.
    assert_eq!(board.wake("compass", 200_000)["status"], "busy");
    let check = || {
        board
            .at(
                "atlas",
                210_000,
                json!({"action":"wake-check","run":atlas["run"]}),
            )
            .unwrap()["continue"]
            .clone()
    };
    assert_eq!(check(), true);
    board.pause(true);
    assert_eq!(check(), false);
    board.pause(false);
    let agent = board.agents()[0]["id"].clone();
    board.wakes(&agent, 0).unwrap();
    assert_eq!(check(), false);

    // Only the agent's owner can turn it on. Any admin can turn it off.
    let robin = board.join("robin", "admin").unwrap();
    let change = |daily: i64| {
        board.store.manage_agents(
            robin,
            "robin",
            3,
            &json!({"action":"wake","agent":board.agents()[1]["id"],"daily":daily}),
        )
    };
    assert!(matches!(change(24), Err(TaskError::Denied(_))));
    change(0).unwrap();
    assert_eq!(board.agents()[1]["wake"], Value::Null);
    assert!(board.wakes(&agent, 25).is_err());
}
