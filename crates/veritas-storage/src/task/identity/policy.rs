use serde_json::Value;

use crate::task::{Actor, TaskError};

const REVIEWER: TaskError =
    TaskError::Denied("Reviewers can comment and decide their assigned reviews.");
const READ_ONLY: TaskError = TaskError::Denied("Viewer access is read-only.");

pub(in crate::task) fn command_edit_denial(role: &str, action: Option<&str>) -> TaskError {
    // Ordinary workspace commands use the same role messages as board saves.
    // Task, relationship and plan commands have their own editing boundary.
    match (
        role,
        matches!(
            action,
            Some("create" | "replace" | "archive" | "restore" | "backlog" | "board")
        ),
    ) {
        ("viewer", true) => READ_ONLY,
        ("reviewer", true) => REVIEWER,
        _ => TaskError::Denied("Editing access required."),
    }
}

fn events(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or(&[])
}

fn timeline<'a>(before: &Value, after: &'a Value, slot: i64) -> Result<&'a [Value], TaskError> {
    let before = events(before);
    let after = events(after);
    if !after.starts_with(before) {
        return Err(TaskError::InvalidInput("Keep earlier activity intact."));
    }
    let added = &after[before.len()..];
    if added.iter().any(|row| row[0].as_i64() != Some(slot)) {
        return Err(TaskError::Denied("Activity author mismatch."));
    }
    Ok(added)
}

fn decision_allowed(prior: &Value, task: &Value, actor: &Actor, project_archived: bool) -> bool {
    if prior["reviewer"].as_i64() != Some(actor.slot)
        || prior["bin"] != ""
        || prior["s"] != 2
        || project_archived
    {
        return false;
    }
    let decision = task["decision"].as_str().unwrap_or_default();
    match task["s"].as_i64() {
        Some(3) => {
            (decision == "Approved" || decision.starts_with("Approved · "))
                && task
                    .get("block")
                    .is_none_or(|block| block.is_null() || block == "")
                && task["checks"]
                    .as_array()
                    .is_some_and(|checks| checks.iter().all(|check| check[1] == true))
        }
        Some(1) => decision == "Changes requested" || decision.starts_with("Changes requested · "),
        _ => false,
    }
}

fn reviewer(actor: &Actor, old: &Value, new: &Value) -> Result<(), TaskError> {
    let mut expected = old.clone();
    // Note authorship, thread continuity and anchors are checked by delivery.
    if let Some(notes) = new.get("workNotes") {
        expected["workNotes"] = notes.clone();
    }
    let original = old["tasks"].as_array().ok_or_else(|| REVIEWER.clone())?;
    let current = new["tasks"].as_array().ok_or_else(|| REVIEWER.clone())?;
    if original.len() != current.len() {
        return Err(REVIEWER);
    }
    for (index, (prior, task)) in original.iter().zip(current).enumerate() {
        let added = timeline(&prior["events"], &task["events"], actor.slot)?;
        if added
            .iter()
            .any(|event| !matches!(event[3].as_str(), Some("comment" | "decision")))
        {
            return Err(REVIEWER);
        }
        if !added.is_empty() {
            expected["tasks"][index]["events"] = task["events"].clone();
        }
        if prior["reviewer"] == actor.slot
            && task["briefs"]
                .as_array()
                .and_then(|rows| rows.last())
                .is_some_and(|last| matches!(last["kind"].as_str(), Some("accept" | "return")))
        {
            expected["tasks"][index]["briefs"] = task["briefs"].clone();
        }
        let archived = events(&old["archived"]).contains(&prior["p"]);
        if added.iter().any(|event| event[3] == "decision") {
            if !decision_allowed(prior, task, actor, archived) {
                return Err(REVIEWER);
            }
            expected["tasks"][index]["s"] = task["s"].clone();
            expected["tasks"][index]["decision"] = task["decision"].clone();
        }
    }
    if expected != *new {
        return Err(REVIEWER);
    }
    Ok(())
}

pub(in crate::task) fn authorize_board(
    actor: &Actor,
    old: Option<&Value>,
    new: &Value,
) -> Result<(), TaskError> {
    if !veritas_core::access::allowed(&actor.role, "read") {
        return Err(TaskError::Unauthenticated);
    }
    if old == Some(new) {
        return Ok(());
    }
    if actor.role == "viewer" {
        return Err(READ_ONLY);
    }
    if actor.role == "reviewer" {
        return reviewer(actor, old.ok_or(REVIEWER)?, new);
    }
    if !veritas_core::access::allowed(&actor.role, "edit") {
        return Err(READ_ONLY);
    }
    let empty = Value::Null;
    let old = old.unwrap_or(&empty);
    timeline(&old["messages"], &new["messages"], actor.slot)?;
    let previous: std::collections::HashMap<_, _> = events(&old["tasks"])
        .iter()
        .filter_map(|task| task["id"].as_i64().map(|id| (id, task)))
        .collect();
    for task in events(&new["tasks"]) {
        let prior = task["id"]
            .as_i64()
            .and_then(|id| previous.get(&id))
            .copied()
            .unwrap_or(&empty);
        timeline(&prior["events"], &task["events"], actor.slot)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_command_denials_keep_the_role_message() {
        for (role, expected) in [
            (
                "reviewer",
                "Reviewers can comment and decide their assigned reviews.",
            ),
            ("viewer", "Viewer access is read-only."),
        ] {
            for action in [
                "create", "replace", "archive", "restore", "backlog", "board",
            ] {
                assert!(
                    matches!(command_edit_denial(role, Some(action)), TaskError::Denied(message) if message == expected)
                );
            }
            for action in ["edit", "assign", "add", "remove", "apply-plan", "undo-plan"] {
                assert!(matches!(
                    command_edit_denial(role, Some(action)),
                    TaskError::Denied("Editing access required.")
                ));
            }
        }
    }
}
