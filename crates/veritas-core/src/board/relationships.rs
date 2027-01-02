use super::*;
use std::collections::{HashMap, HashSet};

const KINDS: [(&str, &str, &str); 3] = [
    ("dependsOn", "Depends on", "Required by"),
    ("related", "Related to", "Related to"),
    ("verifies", "Verifies", "Verified by"),
];

pub fn visible_task(board: &Value, task: &Value) -> bool {
    task.is_object() && task["bin"] != "archive" && !archived(board, &task["p"])
}

fn edge(link: &Value) -> Result<(&str, i64), BoardError> {
    let obj = object(link)?;
    let kind = link["kind"]
        .as_str()
        .filter(|kind| KINDS.iter().any(|entry| entry.0 == *kind));
    match (obj.len(), link["v"].as_i64(), kind, id(&link["target"])) {
        (3, Some(1), Some(kind), Some(target)) => Ok((kind, target)),
        _ => Err(invalid("Invalid task link.")),
    }
}

pub fn connections(board: &Value, task: i64) -> Result<Vec<Value>, BoardError> {
    let tasks = tasks(board)?;
    visible_index(board, task)?;
    let by_id: HashMap<_, _> = tasks
        .iter()
        .filter_map(|row| Some((id(&row["id"])?, row)))
        .collect();
    let mut result = Vec::new();
    for source in tasks.iter().filter(|row| visible_task(board, row)) {
        let source_id = id(&source["id"]).ok_or_else(|| invalid("Invalid task ID."))?;
        for link in rows(&source["links"]) {
            let (kind, target) = edge(link)?;
            if source_id != task && target != task {
                continue;
            }
            let Some(to) = by_id
                .get(&target)
                .copied()
                .filter(|to| visible_task(board, to))
            else {
                continue;
            };
            let reverse = source_id != task;
            let other = if reverse { source } else { to };
            let (_, forward, backward) = KINDS
                .iter()
                .find(|entry| entry.0 == kind)
                .ok_or_else(|| invalid("Invalid task link."))?;
            result.push(json!({"v":1,"kind":kind,"target":target,"source":source_id,
                "title":other["title"],"other":other["id"],"label":if reverse{backward}else{forward}}));
        }
    }
    Ok(result)
}

pub fn prune_pins(profile: &mut Value, board: &Value) -> bool {
    let Some(pins) = profile.get_mut("pins").and_then(Value::as_array_mut) else {
        return false;
    };
    let before = pins.len();
    let locations: HashMap<_, _> = rows(&board["tasks"])
        .iter()
        .filter(|task| visible_task(board, task))
        .filter_map(|task| Some((id(&task["id"])?, &task["p"])))
        .collect();
    let mut seen = HashSet::new();
    pins.retain(|pin| {
        id(&pin["id"]).is_some_and(|id| locations.get(&id) == Some(&&pin["p"]) && seen.insert(id))
    });
    pins.len() != before
}

pub(super) fn change_link(
    board: &mut Value,
    task: i64,
    link: &Value,
    add: bool,
) -> Result<(), BoardError> {
    let (kind, target) = edge(link)?;
    let row = visible_index(board, task)?;
    visible_index(board, target)?;
    let source = &mut tasks_mut(board)?[row];
    let mut links = rows(&source["links"]).to_vec();
    let existing = links
        .iter()
        .position(|link| link["kind"] == kind && link["target"] == target);
    match (add, existing) {
        (true, None) => links.push(link.clone()),
        (false, Some(index)) => {
            links.remove(index);
        }
        _ => return Ok(()),
    }
    source["links"] = json!(links);
    Ok(())
}

pub fn graph(board: &Value) -> Result<(), BoardError> {
    let tasks = tasks(board)?;
    let lookup: HashMap<_, _> = tasks
        .iter()
        .enumerate()
        .map(|(index, row)| {
            id(&row["id"])
                .map(|id| (id, index))
                .ok_or_else(|| invalid("Invalid task ID."))
        })
        .collect::<Result<_, _>>()?;
    if lookup.len() != tasks.len() {
        return Err(invalid("Duplicate task ID."));
    }
    let mut outgoing = vec![HashSet::new(); tasks.len()];
    let mut related = HashSet::new();
    for (index, task) in tasks.iter().enumerate() {
        let source = id(&task["id"]).ok_or_else(|| invalid("Invalid task ID."))?;
        if !task["parent"].is_null() {
            let parent = id(&task["parent"])
                .and_then(|parent| lookup.get(&parent).copied())
                .filter(|parent| *parent != index && tasks[*parent]["parent"].is_null())
                .ok_or_else(|| invalid("Choose a top-level parent task."))?;
            outgoing[parent].insert(index);
        }
        if task.get("links").is_some_and(|link| !link.is_array()) {
            return Err(invalid("Invalid links."));
        }
        let mut seen = HashSet::new();
        for link in rows(&task["links"]) {
            let (kind, id) = edge(link)?;
            let target = lookup
                .get(&id)
                .copied()
                .filter(|target| *target != index)
                .ok_or_else(|| invalid("Choose another task in this workspace."))?;
            if !seen.insert((kind, id))
                || (kind == "related" && !related.insert((source.min(id), source.max(id))))
            {
                return Err(invalid("These tasks are already linked."));
            }
            if kind == "dependsOn" {
                outgoing[index].insert(target);
            }
        }
    }
    let mut incoming = vec![0usize; tasks.len()];
    for targets in &outgoing {
        for &target in targets {
            incoming[target] += 1;
        }
    }
    let mut ready: Vec<_> = incoming
        .iter()
        .enumerate()
        .filter_map(|(index, count)| (*count == 0).then_some(index))
        .collect();
    let mut visited = 0;
    while let Some(index) = ready.pop() {
        visited += 1;
        for &target in &outgoing[index] {
            incoming[target] -= 1;
            if incoming[target] == 0 {
                ready.push(target);
            }
        }
    }
    if visited != tasks.len() {
        return Err(invalid("This link would create a dependency cycle."));
    }
    Ok(())
}

pub(super) fn validate(old: Option<&Value>, board: &Value) -> Result<(), BoardError> {
    graph(board)?;
    let tasks = tasks(board)?;
    let current: HashMap<_, _> = tasks
        .iter()
        .filter_map(|row| Some((id(&row["id"])?, row)))
        .collect();
    let before: HashMap<_, _> = old
        .into_iter()
        .flat_map(|old| rows(&old["tasks"]))
        .filter_map(|row| Some((id(&row["id"])?, row)))
        .collect();
    let pending_parents: HashSet<_> = tasks
        .iter()
        .filter(|row| row["s"] != 3 && visible_task(board, row))
        .filter_map(|row| id(&row["parent"]))
        .collect();
    for task in tasks {
        let Some(task_id) = id(&task["id"]) else {
            continue;
        };
        let Some(prior) = before.get(&task_id) else {
            if id(&task["parent"])
                .and_then(|parent| current.get(&parent))
                .is_some_and(|row| row["s"] == 3)
            {
                return Err(invalid("Reopen the parent first."));
            }
            continue;
        };
        let progressed =
            matches!((prior["s"].as_i64(),task["s"].as_i64()), (Some(from),Some(to)) if to>from);
        if !progressed {
            continue;
        }
        let waiting: Vec<_> = rows(&task["links"])
            .iter()
            .filter(|link| link["kind"] == "dependsOn")
            .filter_map(|link| id(&link["target"]))
            .filter(|target| {
                current
                    .get(target)
                    .is_some_and(|row| visible_task(board, row) && row["s"] != 3)
            })
            .map(|target| format!("VK-{target}"))
            .collect();
        if !waiting.is_empty() {
            return Err(invalid(&format!("Complete {} first.", waiting.join(", "))));
        }
        if task["s"] == 3 && pending_parents.contains(&task_id) {
            return Err(invalid("Complete the subtasks first."));
        }
    }
    Ok(())
}
