//! Task validation and history shared by all workspace commands.
use regex::Regex;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
};

#[derive(Debug, PartialEq, Eq)]
pub enum TaskError {
    Invalid,
    Deleted,
}

const MAX_SAFE: i64 = 9_007_199_254_740_991;
fn tasks(board: &Value) -> Result<&[Value], TaskError> {
    board["tasks"]
        .as_array()
        .map(Vec::as_slice)
        .ok_or(TaskError::Invalid)
}
fn number(value: &Value, min: i64, max: i64) -> Result<i64, TaskError> {
    value
        .as_i64()
        .filter(|v| (min..=max).contains(v))
        .ok_or(TaskError::Invalid)
}
fn id(task: &Value) -> Result<i64, TaskError> {
    number(&task["id"], 0, MAX_SAFE)
}

pub fn validate_board_change(old: Option<&Value>, new: &Value) -> Result<(), TaskError> {
    validate_workspace_change(old, new, 1)
}

const PROJECT_ICONS: &[&str] = &[
    "FolderKanban",
    "Folder",
    "Kanban",
    "LayoutGrid",
    "Layers",
    "Boxes",
    "ClipboardCheck",
    "ListTodo",
    "Flag",
    "CodeXml",
    "GitBranch",
    "Bot",
    "Laptop",
    "Globe",
    "ShieldCheck",
    "LockKeyhole",
    "Zap",
    "Activity",
    "Users",
    "UserRound",
    "MessageSquare",
    "BookOpen",
    "NotebookText",
    "FileText",
    "Pencil",
    "Tags",
    "Paperclip",
    "ChartColumn",
    "ChartNoAxesCombined",
    "CalendarDays",
    "Clock",
    "Timer",
    "Pin",
    "Inbox",
    "Coffee",
    "Sparkles",
];
const PROJECT_COLORS: &[&str] = &[
    "Blue", "Purple", "Green", "Amber", "Rose", "Cyan", "Indigo", "Coral", "Teal", "Lime", "Gold",
    "Slate",
];

pub(crate) fn project_style(row: &Value) -> bool {
    [("icon", PROJECT_ICONS), ("color", PROJECT_COLORS)]
        .iter()
        .all(|(key, presets)| {
            row.get(*key)
                .is_none_or(|v| v.as_str().is_some_and(|v| presets.contains(&v)))
        })
}
fn project_info(row: &Value) -> bool {
    row.is_null()
        || (row.is_object()
            && project_style(row)
            && number(&row["manager"], -1, MAX_SAFE).is_ok()
            && number(&row["landing"], 0, 4).is_ok()
            && row
                .get("owner")
                .is_none_or(|v| number(v, -1, MAX_SAFE).is_ok())
            && [
                "repository",
                "environment",
                "components",
                "dependencies",
                "runbooks",
                "dataHandling",
                "guide",
            ]
            .iter()
            .all(|k| row.get(*k).is_none_or(Value::is_string)))
}
pub fn validate_workspace_change(
    old: Option<&Value>,
    new: &Value,
    members: i64,
) -> Result<(), TaskError> {
    if !(1..=MAX_SAFE).contains(&members)
        || new
            .get("projectInfo")
            .is_some_and(|v| !v.as_array().is_some_and(|a| a.iter().all(project_info)))
    {
        return Err(TaskError::Invalid);
    }
    for field in ["projects", "types"] {
        let names = new[field].as_array().ok_or(TaskError::Invalid)?;
        if names.is_empty()
            || names
                .iter()
                .any(|n| n.as_str().is_none_or(|v| v.trim().is_empty()))
        {
            return Err(TaskError::Invalid);
        }
    }
    if !new["messages"].is_array() || !new["templates"].is_array() {
        return Err(TaskError::Invalid);
    }
    let mut ids = HashSet::new();
    for task in tasks(new)? {
        if !ids.insert(id(task)?)
            || !task["title"].is_string()
            || !task["date"].is_string()
            || !matches!(task["bin"].as_str(), Some("" | "archive" | "backlog"))
            || !task["minutes"].as_f64().is_some_and(|v| v >= 0.)
            || !task["checks"].is_array()
        {
            return Err(TaskError::Invalid);
        }
        for (key, collection) in [("p", "projects"), ("type", "types")] {
            let len = new[collection].as_array().ok_or(TaskError::Invalid)?.len();
            number(&task[key], 0, len as i64 - 1)?;
        }
        for field in ["owner", "reviewer"] {
            number(&task[field], -1, members - 1)?;
        }
        number(&task["s"], 0, 3)?;
        for (key, max) in [("priority", 3), ("points", 9999), ("archivedAt", MAX_SAFE)] {
            if let Some(v) = task.get(key) {
                number(v, 0, max)?;
            }
        }
    }
    if let Some(board) = old {
        for task in tasks(board)? {
            if !ids.contains(&id(task)?) {
                return Err(TaskError::Deleted);
            }
        }
    }
    Ok(())
}

// Match the browser's ASCII word boundaries and UTF-16 length budget.
static RESTRICTED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i-u:\b(?:bearer|password|secret|token|api[_ -]?key|claim[_ -]?key|claim[_ -]?token|access[_ -]?key|cookie|session[_ -]?key|authorization|credential|private[_ -]?key)\b|[\w-]{32,})|(?i:(?:^|[^a-z0-9])(?:~?/|[a-z]:\\)|://)").unwrap()
});

const FIELDS: &[&str] = &[
    "links",
    "priority",
    "parent",
    "title",
    "desc",
    "date",
    "owner",
    "reviewer",
    "watchers",
    "executor",
    "type",
    "p",
    "s",
    "bin",
    "costCents",
    "minutes",
    "block",
    "checks",
    "output",
    "decision",
    "events",
    "started",
    "procedure",
    "gate",
    "commits",
    "importRef",
    "archivedAt",
    "points",
    "versions",
    "handoff",
    "requirements",
    "sources",
];

/// Field names that can appear in public task history and audit entries.
pub fn is_history_field(name: &str) -> bool {
    FIELDS.contains(&name)
        || matches!(
            name,
            "goalResult"
                | "delivery"
                | "galleryEntry"
                | "newlyBlocked"
                | "agentStatus"
                | "briefSubmission"
        )
}

/// Imported journal entries go directly to the shared feed. Require the
/// same field list and redaction rules as entries created here.
pub fn valid_history_delta(delta: &Value) -> bool {
    delta.as_object().is_some_and(|map| {
        map.iter().all(|(key, pair)| {
            is_history_field(key)
                && pair.as_array().is_some_and(|values| {
                    values.len() == 2 && values.iter().all(|v| visible(key, Some(v)) == *v)
                })
        })
    })
}

fn visible(key: &str, v: Option<&Value>) -> Value {
    static GOAL: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^#[1-9][0-9]* · (Passed|Failed|Cancelled)( · Session [a-f0-9]{10})?$")
            .expect("static goal label")
    });
    let Some(value) = v else { return Value::Null };
    let valid = match key {
        "galleryEntry" | "briefSubmission" => {
            value.as_i64().is_some_and(|n| (1..=MAX_SAFE).contains(&n))
        }
        "agentStatus" => matches!(value.as_str(), Some("completed" | "failed")),
        "newlyBlocked" => value == 1,
        "goalResult" => value.as_str().is_some_and(|label| GOAL.is_match(label)),
        _ => true,
    };
    if !valid {
        return Value::Null;
    }
    if key == "goalResult" {
        return value.clone();
    }

    if matches!(
        key,
        "checks"
            | "output"
            | "block"
            | "decision"
            | "events"
            | "procedure"
            | "gate"
            | "commits"
            | "importRef"
            | "versions"
            | "handoff"
            | "requirements"
            | "sources"
    ) {
        return Value::Null;
    }
    match v {
        Some(val @ Value::Number(_)) => val.clone(),
        Some(Value::String(s)) if s.encode_utf16().count() <= 4096 && !RESTRICTED.is_match(s) => {
            Value::String(s.clone())
        }
        _ => Value::Null,
    }
}

/// Only allow the same scalar fields the browser offers for recovery.
/// A missing, private or redacted value cannot be recreated.
pub fn proposed(delta: &Value, field: &str) -> Option<Value> {
    if !matches!(
        field,
        "title" | "desc" | "date" | "owner" | "reviewer" | "type" | "priority" | "points"
    ) {
        return None;
    }
    let before = visible(field, delta.get(field)?.as_array()?.first());
    if before.is_string()
        || before
            .as_i64()
            .is_some_and(|n| (-MAX_SAFE..=MAX_SAFE).contains(&n))
    {
        Some(before)
    } else {
        None
    }
}

pub fn changes(
    old: Option<&Value>,
    new: &Value,
    actor: &str,
    revision: i64,
    at: i64,
) -> Result<Vec<Value>, TaskError> {
    let mut prior = HashMap::new();
    if let Some(old) = old {
        for task in tasks(old)? {
            prior.insert(id(task)?, task);
        }
    }
    fn field<'a>(task: &'a Value, key: &str) -> Option<&'a Value> {
        static DEFAULT_PRIORITY: LazyLock<Value> = LazyLock::new(|| json!(2));
        if key == "priority" && task[key].is_null() {
            Some(&DEFAULT_PRIORITY)
        } else {
            task.get(key)
        }
    }
    let mut rows = Vec::new();
    let prior_len = |field: &str| old.and_then(|b| b[field].as_array()).map_or(0, Vec::len);
    let goal_index = prior_len("goalEvents");
    let goal = &new["goalEvents"][goal_index];
    let gallery_index = prior_len("gallery");
    let entry = &new["gallery"][gallery_index];
    let delivery = &new["deliveries"][prior_len("deliveries")];
    let planned: HashSet<i64> = new["deliveries"]
        .as_array()
        .and_then(|all| {
            all.iter()
                .find(|r| r["kind"] == "preview" && r["id"] == delivery["delivery"])
        })
        .and_then(|plan| plan["items"].as_array())
        .into_iter()
        .flatten()
        .filter_map(|item| item["id"].as_i64())
        .collect();
    for task in tasks(new)? {
        let key = id(task)?;
        let before = prior.get(&key).copied();
        let mut delta = json!({});
        for &name in FIELDS {
            let a = before.and_then(|t| field(t, name));
            let b = field(task, name);
            if a != b {
                delta[name] = json!([visible(name, a), visible(name, b)]);
            }
        }
        if goal["kind"] == "record" && goal["task"] == key && goal["actor"] == actor {
            let suffix = goal["run"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(|run| format!(" · Session {}", run.chars().take(10).collect::<String>()))
                .unwrap_or_default();
            let label = json!(format!(
                "#{} · {}{}",
                goal_index + 1,
                goal["outcome"].as_str().ok_or(TaskError::Invalid)?,
                suffix
            ));
            if visible("goalResult", Some(&label)) != label {
                return Err(TaskError::Invalid);
            }
            delta["goalResult"] = json!([null, label]);
        }
        if delivery["actor"] == actor && planned.contains(&key) {
            delta["delivery"] = json!([null, visible("delivery", delivery.get("kind"))]);
        }
        if entry["actor"] == actor
            && entry["withdraw"] != true
            && entry["task"] == key
            && entry["project"] == task["p"]
        {
            delta["galleryEntry"] = json!([null, gallery_index + 1]);
        }
        for (field, source, dest) in [
            ("agentNotices", "status", "agentStatus"),
            ("briefs", "edition", "briefSubmission"),
        ] {
            let start = before.and_then(|t| t[field].as_array()).map_or(0, Vec::len);
            if let Some(items) = task[field].as_array()
                && items.len() == start + 1
                && (field != "briefs" || items[start]["kind"] == "submit")
            {
                let value = visible(dest, items[start].get(source));
                if !value.is_null() {
                    delta[dest] = json!([null, value]);
                }
            }
        }
        let blocked = |t: &Value| t["block"].as_str().is_some_and(|s| !s.is_empty()) && t["s"] != 3;
        if blocked(task) && !before.is_some_and(blocked) {
            delta["newlyBlocked"] = json!([null, 1]);
        }
        if delta != json!({}) {
            rows.push(json!({"task":key,"revision":revision,"actor":actor,"at":at,"created":before.is_none(),"delta":delta}));
        }
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn derived_history_checks_actor_edition_and_redaction() {
        let old = json!({"tasks":[{"id":7,"p":1}]});
        let board = json!({"tasks":[{"id":7,"p":1,"briefs":[{"kind":"submit","edition":2}],"agentNotices":[{"status":"completed"}],"block":"private"}],
        "deliveries":[{"id":"one","actor":"a","kind":"preview","delivery":"one","items":[{"id":7}]}],
        "gallery":[{"task":7,"project":1,"actor":"a"}],
        "goalEvents":[{"actor":"a","task":7,"kind":"record","outcome":"Passed","run":"abcdef1234567890"}]});
        let row = &changes(Some(&old), &board, "a", 2, 1).unwrap()[0];
        let d = &row["delta"];
        assert!(valid_history_delta(d));
        assert_eq!(d["goalResult"][1], "#1 · Passed · Session abcdef1234");
        for (key, value) in [
            ("galleryEntry", json!(1)),
            ("agentStatus", json!("completed")),
            ("briefSubmission", json!(2)),
            ("newlyBlocked", json!(1)),
            ("delivery", json!("preview")),
        ] {
            assert_eq!(d[key][1], value);
        }
        assert!(changes(Some(&board), &board, "a", 3, 2).unwrap().is_empty());
        assert!(!valid_history_delta(
            &json!({"agentStatus":[null,"private"]})
        ));
        assert!(!valid_history_delta(
            &json!({"goalResult":[null,"#1 · Passed · Session abcdef123456"]})
        ));
    }
    #[test]
    fn project_metadata_matches_every_browser_preset() {
        let source = include_str!("../../../standalone/public/project-icons.js");
        let key = Regex::new(r"([A-Za-z0-9]+):").unwrap();
        for (name, field, presets) in [
            ("projectIcons", "icon", PROJECT_ICONS),
            ("projectPalette", "color", PROJECT_COLORS),
        ] {
            let definition = source
                .split_once(&format!("const {name} = Object.freeze({{"))
                .unwrap()
                .1
                .split_once("});")
                .unwrap()
                .0;
            assert_eq!(
                key.captures_iter(definition)
                    .map(|m| m.get(1).unwrap().as_str())
                    .collect::<Vec<_>>(),
                presets
            );
            for value in presets {
                assert!(project_info(
                    &json!({"manager":-1,"landing":4,(field):value})
                ));
            }
            for value in [json!(null), json!("Unknown"), json!("#123456"), json!(0)] {
                assert!(!project_info(
                    &json!({"manager":-1,"landing":0,(field):value})
                ));
            }
        }
        assert!(!project_info(&json!({"manager":-1,"landing":5})));
    }
    #[test]
    fn empty_boards_still_need_valid_lookups() {
        let board =
            json!({"tasks":[],"projects":["A"],"types":["Task"],"messages":[],"templates":[]});
        assert!(validate_board_change(None, &board).is_ok());
        for name in ["types", "projects", "messages", "templates"] {
            let mut invalid = board.clone();
            invalid[name] = Value::Null;
            assert!(validate_board_change(None, &invalid).is_err());
        }
    }
    #[test]
    fn redact_private_and_structured_history() {
        for value in [
            "api-key",
            "/private/file",
            "C:\\Users",
            "https://example.test",
            "token abc",
            "0123456789abcdef0123456789abcdef",
        ] {
            assert_eq!(visible("title", Some(&json!(value))), Value::Null);
        }
        assert_eq!(visible("output", Some(&json!("draft"))), Value::Null);
        assert_eq!(visible("desc", Some(&json!("a/b"))), json!("a/b"));
    }
    #[test]
    fn distinguish_absent_and_null_but_default_priority() {
        let a = json!({"tasks":[{"id":0,"title":"First"}]});
        let b = json!({"tasks":[{"id":0,"title":"New","priority":2,"executor":null}]});
        let rows = changes(Some(&a), &b, "me", 2, 3).unwrap();
        assert_eq!(
            rows[0]["delta"],
            json!({"title":["First","New"],"executor":[null,null]})
        );
        assert_eq!(
            changes(None, &a, "me", 1, 1).unwrap()[0]["delta"]["priority"],
            json!([null, 2])
        );
    }
}
