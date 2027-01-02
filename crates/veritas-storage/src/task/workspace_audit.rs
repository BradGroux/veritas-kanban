//! Workspace audit rows identify changes without copying the changed values.
use super::*;
use rusqlite::Transaction;
use std::collections::HashMap;

const GROUPS: &[(&str, &[&str])] = &[
    (
        "projects",
        &["projects", "projectInfo", "archived", "swatches", "demoIds"],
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
const RESOURCE_ACTIONS: [[&str; 3]; 2] = [
    ["addSkill", "editSkill", "removeSkill"],
    ["addReference", "editReference", "removeReference"],
];

pub(super) fn actions() -> impl Iterator<Item = &'static str> {
    GROUPS
        .iter()
        .map(|(action, _)| *action)
        .chain(["workspaceCreated", "profile", "recurrence"])
        .chain(RESOURCE_ACTIONS.into_iter().flatten())
}

fn resources(board: &Value) -> &[Value] {
    board
        .get("resources")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
}

fn resource_id(item: &Value) -> Result<&str, TaskError> {
    item["id"].as_str().ok_or(Error::InvalidIdentity.into())
}

enum ResourceChange {
    Add,
    Edit,
    Remove,
}

fn resource_action(item: &Value, change: ResourceChange) -> Result<&'static str, TaskError> {
    match item["kind"].as_str() {
        Some("Skill") => Ok(RESOURCE_ACTIONS[0][change as usize]),
        Some("Reference") => Ok(RESOURCE_ACTIONS[1][change as usize]),
        _ => Err(Error::InvalidIdentity.into()),
    }
}

pub(super) fn record(
    tx: &Transaction<'_>,
    actor: &str,
    old: Option<&Value>,
    next: &Value,
    profile_changed: bool,
    now: i64,
) -> Result<(), TaskError> {
    let log = |action, target| identity::audit(tx, actor, action, target, now);
    if profile_changed {
        log("profile", Some(actor))?;
    }
    let Some(old) = old else {
        return log("workspaceCreated", None);
    };
    for (action, keys) in GROUPS {
        if keys.iter().any(|key| old.get(*key) != next.get(*key)) {
            log(action, None)?;
        }
    }

    let mut previous_by_id = resources(old)
        .iter()
        .map(|item| Ok((resource_id(item)?, item)))
        .collect::<Result<HashMap<_, _>, TaskError>>()?;
    for item in resources(next) {
        let id = resource_id(item)?;
        let change = match previous_by_id.remove(id) {
            Some(previous) if previous == item => continue,
            Some(_) => ResourceChange::Edit,
            None => ResourceChange::Add,
        };
        log(resource_action(item, change)?, Some(id))?;
    }
    // Reference removes follow their original board order.
    for item in resources(old) {
        let id = resource_id(item)?;
        if previous_by_id.contains_key(id) {
            log(resource_action(item, ResourceChange::Remove)?, Some(id))?;
        }
    }
    Ok(())
}
