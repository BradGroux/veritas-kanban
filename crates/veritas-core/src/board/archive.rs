use super::*;
use std::collections::HashMap;

const WINDOW: i64 = 30 * 86_400_000;

pub(super) fn transition(
    board: &mut Value,
    task_id: i64,
    action: &str,
    destination: Option<usize>,
    points: Option<&Value>,
) -> Result<(), BoardError> {
    let index = tasks(board)?
        .iter()
        .position(|task| task["id"] == task_id)
        .ok_or_else(|| missing("Task unavailable."))?;
    let current = &tasks(board)?[index];
    let source = super::index(&current["p"]).ok_or_else(|| missing("Task unavailable."))?;
    if archived(board, &current["p"]) && !(action == "restore" && destination.is_some()) {
        return Err(missing("Task unavailable."));
    }
    let bin = current["bin"].as_str().unwrap_or_default();
    let next = match (action, bin) {
        ("archive", "" | "backlog") => "archive",
        ("restore", "archive") => "",
        ("backlog", "") => "backlog",
        ("board", "backlog") => "",
        _ => return Err(conflict("Invalid task transition.")),
    };
    let target = destination.unwrap_or(source);
    if !active_project(board, target) {
        return Err(invalid("Choose an active destination project."));
    }
    if points.is_some() && action != "board" {
        return Err(invalid("Choose a backlog estimate."));
    }
    let current = &mut tasks_mut(board)?[index];
    current["p"] = json!(target);
    current["bin"] = json!(next);
    if let Some(points) = points {
        if points.is_null() {
            if let Some(row) = current.as_object_mut() {
                row.remove("points");
            }
        } else {
            current["points"] = json!(
                number(points, 0, 9999).ok_or_else(|| invalid("Choose a backlog estimate."))?
            );
        }
    }
    Ok(())
}

fn attachments_intact(prior: &Value, updated: &Value) -> bool {
    rows(&prior["sources"])
        .iter()
        .enumerate()
        .all(|(index, file)| {
            rows(&updated["sources"])
                .get(index)
                .is_some_and(|next| next["name"] == file["name"] && next["bytes"] == file["bytes"])
        })
}

pub(super) fn validate(old: Option<&Value>, next: &mut Value, now: i64) -> Result<(), BoardError> {
    let prior: HashMap<_, _> = old
        .into_iter()
        .flat_map(|old| rows(&old["tasks"]))
        .filter_map(|row| Some((id(&row["id"])?, row)))
        .collect();
    let archived_projects = rows(&next["archived"]).to_vec();
    let previous_archived = old.map_or(&[][..], |board| rows(&board["archived"]));
    let projects = rows(&next["projects"]).len();
    for task in tasks_mut(next)? {
        let before = id(&task["id"]).and_then(|id| prior.get(&id)).copied();
        if old.is_some() && before.is_none() && archived_projects.contains(&task["p"]) {
            return Err(invalid("Choose an active destination project."));
        }
        if let Some(before) =
            before.filter(|before| before["p"] != task["p"] && before["bin"] != "archive")
            && (archived_projects.contains(&task["p"])
                || previous_archived.contains(&task["p"])
                || previous_archived.contains(&before["p"]))
        {
            return Err(invalid("Choose an active destination project."));
        }
        if let Some(old) = before.filter(|old| old["bin"] == "archive") {
            if task["bin"] == "archive" {
                if old["p"] != task["p"] {
                    return Err(invalid("Restore the task before moving it."));
                }
                match old.get("archivedAt") {
                    Some(at) => task["archivedAt"] = at.clone(),
                    None => {
                        if let Some(row) = task.as_object_mut() {
                            row.remove("archivedAt");
                        }
                    }
                }
            } else {
                if old["archivedAt"]
                    .as_i64()
                    .is_some_and(|at| now >= at.saturating_add(WINDOW))
                {
                    return Err(invalid("The recovery window has expired."));
                }
                if task["bin"] != ""
                    || index(&task["p"]).is_none_or(|project| project >= projects)
                    || archived_projects.contains(&task["p"])
                    || previous_archived.contains(&task["p"])
                {
                    return Err(invalid("Choose an active destination project."));
                }
            }
            if !attachments_intact(old, task) {
                return Err(invalid("Keep archived attachments intact."));
            }
        } else if task["bin"] == "archive" {
            if before.is_some_and(|old| old["p"] != task["p"]) {
                return Err(invalid("Archive in the original project."));
            }
            task["archivedAt"] = json!(
                number(&json!(now), 0, MAX_SAFE).ok_or_else(|| invalid("Invalid archive time."))?
            );
        }
        if task["bin"] != "archive"
            && let Some(row) = task.as_object_mut()
        {
            row.remove("archivedAt");
        }
    }
    Ok(())
}
