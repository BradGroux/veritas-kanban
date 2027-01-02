use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{Connection, OpenFlags, Transaction, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::{INVALID, all_tasks, visible_tasks, workspace_matches};
use crate::{
    Error, Store,
    task::{
        Actor, MAX_NUMBER, TaskError, decode_json, identity, increment, records, session,
        team::attention,
    },
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxSave {
    pub workspace: Uuid,
    pub version: i64,
    pub alerts: Vec<i64>,
    pub quiet: Option<Vec<String>>,
    pub muted_tasks: Option<Vec<i64>>,
}

fn valid_ids(values: &[i64]) -> bool {
    values.iter().all(|id| (0..=MAX_NUMBER).contains(id))
}

fn preferences(
    profile: &mut Value,
    alerts: Vec<i64>,
    quiet: Option<Vec<String>>,
    muted: Option<Vec<i64>>,
) -> Result<(), TaskError> {
    if !valid_ids(&alerts)
        || muted.as_ref().is_some_and(|ids| !valid_ids(ids))
        || quiet.as_ref().is_some_and(|groups| {
            groups
                .iter()
                .any(|group| !matches!(group.as_str(), "mentions" | "assignments" | "updates"))
        })
    {
        return Err(INVALID);
    }
    let known: BTreeSet<_> = profile["alerts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_i64)
        .chain(
            profile["notices"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|notice| notice["task"].as_i64()),
        )
        .collect();
    let mut seen = BTreeSet::new();
    profile["alerts"] = json!(
        alerts
            .into_iter()
            .filter(|id| known.contains(id) && seen.insert(*id))
            .collect::<Vec<_>>()
    );
    let object = profile.as_object_mut().ok_or(Error::StoreUnavailable)?;
    for (key, value) in [
        ("quiet", quiet.map(|value| json!(value))),
        ("mutedTasks", muted.map(|value| json!(value))),
    ] {
        if let Some(value) = value {
            object.insert(key.to_owned(), value);
        } else {
            object.remove(key);
        }
    }
    Ok(())
}

fn visible_index(board: &Value) -> BTreeMap<i64, &Value> {
    visible_tasks(Some(board))
        .filter_map(|task| Some((task["id"].as_i64()?, task)))
        .collect()
}

fn eligible_reviewer(role: &str) -> bool {
    matches!(role, "owner" | "admin" | "member" | "reviewer")
}

fn prune(profile: &mut Value, board: &Value, slot: i64, role: &str) {
    let visible = visible_index(board);
    let mut moved = BTreeSet::new();
    if let Some(notices) = profile.get_mut("notices").and_then(Value::as_array_mut) {
        notices.retain(|notice| {
            let Some(id) = notice["task"].as_i64() else {
                return false;
            };
            let valid = visible.get(&id).is_some_and(|task| {
                task["p"] == notice["project"]
                    && (notice["reason"] != "review"
                        || (task["s"] == 2 && task["reviewer"] == slot && eligible_reviewer(role)))
            });
            if !valid {
                moved.insert(id);
            }
            valid
        });
    }
    if let Some(alerts) = profile.get_mut("alerts").and_then(Value::as_array_mut) {
        alerts.retain(|id| {
            id.as_i64()
                .is_some_and(|id| visible.contains_key(&id) && !moved.contains(&id))
        });
    }
    if let Some(muted) = profile.get_mut("mutedTasks").and_then(Value::as_array_mut) {
        let existing: BTreeSet<_> = all_tasks(Some(board))
            .filter_map(|task| task["id"].as_i64())
            .collect();
        muted.retain(|id| id.as_i64().is_some_and(|id| existing.contains(&id)));
    }
}

/// A demoted viewer no longer has eligible review destinations.
pub(in crate::task) fn prune_member_inbox(
    db: &Transaction<'_>,
    member: Uuid,
) -> Result<(), TaskError> {
    let Some(board) = records::read(db)? else {
        return Ok(());
    };
    let id = member.to_string();
    let (raw, version, slot, role) = db.query_row(
        "SELECT prefs,version,slot,role FROM accounts WHERE id=?1",
        [&id],
        |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, String>(3)?,
            ))
        },
    )?;
    let mut profile = decode_json(&raw)?;
    let before = profile.clone();
    prune(&mut profile, &board, slot, &role);
    if profile != before {
        db.execute(
            "UPDATE accounts SET prefs=?2,version=?3 WHERE id=?1",
            params![id, profile.to_string(), increment(version)?],
        )?;
    }
    Ok(())
}

// Complete board saves can carry the actor's read marks and settings but never
// replace server-owned notice routes or another account's preferences.
pub(in crate::task) fn save_preferences(
    actor: &Actor,
    previous: &Value,
    next: &mut Value,
    board: &Value,
    input: &Value,
) -> Result<(), TaskError> {
    let alerts = input
        .get("alerts")
        .map(|value| serde_json::from_value::<Vec<i64>>(value.clone()).map_err(|_| INVALID))
        .transpose()?;
    let quiet = input
        .get("quiet")
        .map(|value| serde_json::from_value::<Vec<String>>(value.clone()).map_err(|_| INVALID))
        .transpose()?;
    let muted = input
        .get("mutedTasks")
        .map(|value| serde_json::from_value::<Vec<i64>>(value.clone()).map_err(|_| INVALID))
        .transpose()?;
    if alerts.is_some() || quiet.is_some() || muted.is_some() {
        let fallback = previous["alerts"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_i64);
        preferences(
            next,
            alerts.unwrap_or_else(|| fallback.collect()),
            quiet,
            muted,
        )?;
    }
    prune(next, board, actor.slot, &actor.role);
    Ok(())
}

impl Store {
    pub fn preview_save_inbox(
        &self,
        actor: Uuid,
        hash: &str,
        now: i64,
        input: InboxSave,
    ) -> Result<i64, TaskError> {
        if !(0..=MAX_NUMBER).contains(&input.version) {
            return Err(INVALID);
        }
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let user = session(&tx, hash, now)?
            .filter(|user| user.id == actor)
            .ok_or(TaskError::Unauthenticated)?;
        workspace_matches(&tx, input.workspace)?;
        let id = actor.to_string();
        let (previous, version) = tx.query_row(
            "SELECT prefs,version FROM accounts WHERE id=?1",
            [&id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
        )?;
        let mut profile = decode_json(&previous)?;
        let prior = profile.clone();
        preferences(&mut profile, input.alerts, input.quiet, input.muted_tasks)?;
        if let Some(board) = records::read(&tx)? {
            prune(&mut profile, &board, user.slot, &user.role);
        }
        if input.version.checked_add(1) == Some(version) && profile == prior {
            identity::touch(&tx, hash, now)?;
            tx.commit()?;
            return Ok(version);
        }
        if input.version != version {
            return Err(TaskError::AccountChanged(
                "Inbox changed. Refresh before saving.",
            ));
        }
        let version = increment(version)?;
        tx.execute(
            "UPDATE accounts SET prefs=?2,version=?3 WHERE id=?1",
            params![id, profile.to_string(), version],
        )?;
        identity::touch(&tx, hash, now)?;
        tx.commit()?;
        Ok(version)
    }
}

pub(in crate::task) fn mention_handles(text: &str, names: &BTreeSet<String>) -> BTreeSet<String> {
    let mut handles = BTreeSet::new();
    for (start, _) in text.match_indices('@') {
        let boundary = |character: char| character.is_alphanumeric() || "_@.+-".contains(character);
        if text[..start].chars().next_back().is_some_and(boundary) {
            continue;
        }
        let tail = &text[start + 1..];
        if !tail
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
        {
            continue;
        }
        let size = tail
            .bytes()
            .take(48)
            .take_while(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(byte))
            .count();
        if size < 2
            || tail[size..]
                .chars()
                .next()
                .is_some_and(|c| c.is_alphanumeric() || "_.-".contains(c))
        {
            continue;
        }
        let handle = tail[..size].to_ascii_lowercase();
        if names.contains(&handle) {
            handles.insert(handle);
        } else {
            handles.insert(handle.trim_end_matches('.').to_owned());
        }
    }
    handles
}

struct Person {
    id: String,
    username: String,
    slot: i64,
    role: String,
    prefs: String,
    version: i64,
}

struct Change<'a> {
    task: &'a Value,
    previous: Option<&'a Value>,
    chat: bool,
    unblocked: bool,
    comments: bool,
    handles: BTreeSet<String>,
}

fn waiting(task: &Value, visible: &BTreeMap<i64, &Value>) -> bool {
    task["links"].as_array().into_iter().flatten().any(|link| {
        link["kind"] == "dependsOn"
            && link["target"]
                .as_i64()
                .and_then(|id| visible.get(&id))
                .is_some_and(|target| target["s"] != 3)
    })
}

fn reason(person: &Person, change: &Change<'_>) -> Option<(&'static str, &'static str)> {
    let task = change.task;
    let owner = task["owner"] == person.slot
        && matches!(person.role.as_str(), "owner" | "admin" | "member");
    let reviewer = task["reviewer"] == person.slot && eligible_reviewer(&person.role);
    if change.handles.contains(&person.username) {
        return Some(("mentions", "mention"));
    }
    let watcher = task["watchers"]
        .as_array()
        .is_some_and(|ids| ids.iter().any(|id| id == &person.id));
    if !owner && !reviewer && !watcher {
        return None;
    }
    if change.unblocked {
        return Some(("updates", "unblocked"));
    }
    if change.chat {
        return Some(("updates", "chat"));
    }
    let previous = |key: &str| change.previous.and_then(|task| task.get(key));
    if reviewer
        && task["s"] == 2
        && (previous("s") != Some(&json!(2)) || previous("reviewer") != Some(&json!(person.slot)))
    {
        return Some(("assignments", "review"));
    }
    if (owner && previous("owner") != Some(&json!(person.slot)))
        || (reviewer && previous("reviewer") != Some(&json!(person.slot)))
    {
        return Some(("assignments", "assignment"));
    }
    if task["handoff"]
        .as_str()
        .is_some_and(|text| !text.is_empty())
        && previous("handoff") != task.get("handoff")
    {
        return Some(("assignments", "handoff"));
    }
    Some((
        "updates",
        if change.comments { "comment" } else { "update" },
    ))
}

/// People don't hear about their own work. They do hear about their agent's.
fn recipients(
    db: &Connection,
    actor: &Actor,
    agent: Option<&str>,
) -> Result<Vec<Person>, TaskError> {
    let mut selected = db.prepare(
        "SELECT id,username,slot,role,prefs,version FROM accounts WHERE role<>'removed' AND (?2 OR id<>?1)",
    )?;
    let rows = selected.query_map(params![actor.id.to_string(), agent.is_some()], |row| {
        Ok(Person {
            id: row.get(0)?,
            username: row.get(1)?,
            slot: row.get(2)?,
            role: row.get(3)?,
            prefs: row.get(4)?,
            version: row.get(5)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

fn route(
    db: &Connection,
    actor: &Actor,
    agent: Option<&str>,
    people: Vec<Person>,
    changes: &[Change<'_>],
    board: Option<&Value>,
) -> Result<(), TaskError> {
    let sender = actor.id.to_string();
    for person in people {
        let mut profile = decode_json(&person.prefs)?;
        let original = profile.clone();
        if let Some(board) = board {
            veritas_core::board::prune_pins(&mut profile, board);
            prune(&mut profile, board, person.slot, &person.role);
        }
        for change in changes {
            let id = &change.task["id"];
            if profile["mutedTasks"]
                .as_array()
                .is_some_and(|ids| ids.contains(id))
            {
                continue;
            }
            let Some((group, reason)) = reason(&person, change) else {
                continue;
            };
            if profile["quiet"]
                .as_array()
                .is_some_and(|groups| groups.iter().any(|value| value == group))
            {
                continue;
            }
            let mut alerts = profile["alerts"].as_array().cloned().unwrap_or_default();
            alerts.retain(|task| task != id);
            alerts.insert(0, id.clone());
            profile["alerts"] = json!(alerts);
            let mut notices = profile["notices"].as_array().cloned().unwrap_or_default();
            notices.retain(|notice| &notice["task"] != id);
            let mut notice =
                json!({"task":id,"project":change.task["p"],"actor":sender,"reason":reason});
            if let Some(agent) = agent {
                notice["agent"] = json!(agent);
            }
            notices.insert(0, notice);
            profile["notices"] = json!(notices);
        }
        if profile != original {
            db.execute(
                "UPDATE accounts SET prefs=?2,version=?3 WHERE id=?1",
                params![person.id, profile.to_string(), increment(person.version)?],
            )?;
        }
    }
    Ok(())
}

pub(in crate::task) fn notify_chat(
    db: &Connection,
    actor: &Actor,
    agent: Option<&str>,
    task: &Value,
    (text, comment): (&str, i64),
    now: i64,
) -> Result<(), TaskError> {
    if agent.is_none() {
        let event = attention::Event {
            task,
            unblocked: false,
            review: false,
            text: text.to_owned(),
            comment: Some(comment),
        };
        attention::notify(db, actor.id, &[event], now)?;
    }
    let people = recipients(db, actor, agent)?;
    let names = people
        .iter()
        .map(|person| person.username.clone())
        .collect();
    let change = Change {
        task,
        previous: None,
        chat: true,
        comments: true,
        unblocked: false,
        handles: mention_handles(text, &names),
    };
    route(db, actor, agent, people, &[change], None)
}

pub(in crate::task) fn notify_board(
    db: &Connection,
    actor: &Actor,
    agent: Option<&str>,
    board: &Value,
    old: Option<&Value>,
    now: i64,
) -> Result<(), TaskError> {
    let Some(old) = old else { return Ok(()) };
    let people = recipients(db, actor, agent)?;
    let names = people
        .iter()
        .map(|person| person.username.clone())
        .collect();
    let previous: BTreeMap<_, _> = all_tasks(Some(old))
        .filter_map(|task| Some((task["id"].as_i64()?, task)))
        .collect();
    let before_visible = visible_index(old);
    let current = visible_index(board);
    let (mut changes, mut events) = (Vec::new(), Vec::new());
    // Keep input order so simultaneous notices match the shared board ordering.
    for task in visible_tasks(Some(board)) {
        let previous = task["id"]
            .as_i64()
            .and_then(|id| previous.get(&id).copied());
        let unblocked = task["s"] != 3
            && previous.is_some_and(|prior| waiting(prior, &before_visible))
            && !waiting(task, &current);
        if !unblocked && previous == Some(task) {
            continue;
        }
        let prior_events = previous
            .and_then(|task| task["events"].as_array())
            .map_or(0, Vec::len);
        let comments = task["events"]
            .as_array()
            .into_iter()
            .flatten()
            .skip(prior_events)
            .filter(|event| event[3] == "comment")
            .filter_map(|event| event[1].as_str())
            .collect::<Vec<_>>();
        let text = comments.join("\n");
        events.push(attention::Event {
            task,
            unblocked,
            review: task["s"] == 2 && previous.is_some_and(|prior| prior["s"] != 2),
            text: text.clone(),
            comment: None,
        });
        changes.push(Change {
            task,
            previous,
            unblocked,
            chat: false,
            comments: !comments.is_empty(),
            handles: mention_handles(&text, &names),
        });
    }
    if agent.is_none() {
        attention::notify(db, actor.id, &events, now)?;
    }
    route(db, actor, agent, people, &changes, Some(board))
}
