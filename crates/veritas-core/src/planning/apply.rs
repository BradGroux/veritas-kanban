use super::*;
use std::collections::{HashMap, HashSet};

fn active_rows<'a>(source: &'a Value, receipt: &'a Value) -> impl Iterator<Item = &'a Value> {
    let removed = rows(&source["planUndos"])
        .iter()
        .find(|undo| undo["receipt"] == receipt["id"])
        .map_or(&[][..], |undo| rows(&undo["removed"]));
    rows(&receipt["rows"])
        .iter()
        .filter(move |row| !removed.contains(&row["key"]))
}

pub(super) fn linked_draft(source: &Value, draft: Option<&Value>) -> Option<Value> {
    let mut draft = draft?.clone();
    let created: HashMap<_, _> = rows(&source["planReceipts"])
        .iter()
        .filter(|receipt| receipt["edition"] == draft["edition"])
        .flat_map(|receipt| active_rows(source, receipt))
        .filter(|row| row["created"] == true)
        .filter_map(|row| Some((text(&row["outcome"]), id(&row["task"])?)))
        .collect();
    for outcome in draft["outcomes"].as_array_mut()? {
        if let Some(created) = created.get(text(&outcome["id"])) {
            outcome["targets"] = json!([created]);
            outcome["proposal"] = json!("");
        }
    }
    Some(draft)
}

pub(super) fn options(board: &Value, source: &Value) -> Vec<Value> {
    let Some(draft) = current(source) else {
        return Vec::new();
    };
    let applied: HashSet<_> = rows(&source["planReceipts"])
        .iter()
        .filter(|receipt| receipt["edition"] == draft["edition"])
        .flat_map(|receipt| active_rows(source, receipt))
        .map(|row| text(&row["key"]))
        .collect();
    brief::preview(board,draft).0.into_iter().filter_map(|row|{
        if row.group==3{return None}
        let task=row.task.and_then(|task|id(&task["id"]));
        let key=format!("{}/{}",text(&row.outcome["id"]),task.map_or_else(||"new".into(),|id|id.to_string()));
        if applied.contains(key.as_str()) || row.task.is_some_and(|task|
            !text(&row.outcome["change"]).is_empty() && matches!(task["s"].as_i64(),Some(2|3))) {
            return None;
        }
        Some(json!({"key":key,"task":task,"outcome":row.outcome["id"],"check":row.outcome["checkId"],
            "label":row.outcome["label"],"title":row.task.map_or(&row.outcome["proposal"],|task|&task["title"]),
            "add":if task.is_some(){&row.outcome["change"]}else{&row.outcome["proof"]}}))
    }).collect()
}

fn owns_plan(board: &Value, source: &Value, actor: i64) -> bool {
    visible_task(board, source)
        && source["bin"] == ""
        && (source["owner"] == actor
            || (source["owner"].as_i64().is_some_and(|slot| slot < 0)
                && current(source).is_some_and(|draft| draft["actor"] == actor)))
}

pub(super) fn application_problem(
    board: &Value,
    source: &Value,
    edition: Option<i64>,
    ctx: &Context<'_>,
) -> Option<&'static str> {
    let Some(decision) = rows(&source["briefs"]).last() else {
        return Some("Prepare a brief in Plan first.");
    };
    if !owns_plan(board, source, ctx.actor_slot) {
        return Some("Only the task owner or the author of an unassigned brief can apply work.");
    }
    if kind(decision) != if ctx.personal { "self" } else { "accept" }
        || id(&decision["edition"]) != edition
        || decision["workspace"] != ctx.workspace
        || current(source).and_then(|draft| id(&draft["edition"])) != edition
        || (!ctx.personal && id(&decision["actor"]) != assessor(source))
    {
        return Some("Review the current edition and assignment again.");
    }
    if !ctx.personal && !id(&decision["actor"]).is_some_and(|slot| ctx.reviewer(slot)) {
        return Some(
            "The reviewer no longer has review access. Choose a reviewer and submit a new edition.",
        );
    }
    None
}

pub(super) fn owns_receipt(
    board: &Value,
    source: &Value,
    receipt: &Value,
    ctx: &Context<'_>,
) -> bool {
    receipt["workspace"] == ctx.workspace
        && visible_task(board, source)
        && source["bin"] == ""
        && (source["owner"] == ctx.actor_slot
            || (source["owner"].as_i64().is_some_and(|slot| slot < 0)
                && receipt["actor"] == ctx.actor_slot))
}

fn proposed_task(id: i64, title: &Value, source: &Value) -> Value {
    json!({"id":id,"title":title,"p":source["p"],"type":source["type"],"priority":2,
        "owner":-1,"reviewer":-1,"s":0,"minutes":0,"bin":"","date":"","desc":"",
        "checks":[],"events":[],"output":""})
}

fn append_field(task: &mut Value, name: &str, row: Value) -> Result<(), BoardError> {
    let fields = task
        .as_object_mut()
        .ok_or_else(|| invalid("Check the task and board fields."))?;
    fields
        .entry(name.to_owned())
        .or_insert_with(|| json!([]))
        .as_array_mut()
        .ok_or_else(|| invalid("Check the active planning history."))?
        .push(row);
    Ok(())
}

/// Apply selected changes on a clone. A matching receipt returns the same
/// board; changing the selection under an existing request ID fails closed.
pub fn apply_selection(
    board: &Value,
    source_id: i64,
    edition: i64,
    selected: &[String],
    request_id: &str,
    ctx: &Context<'_>,
) -> Result<Value, BoardError> {
    if !ctx.editor() {
        return Err(unauthorized("Editing access required."));
    }
    let source = task(board, source_id)
        .filter(|source| owns_plan(board, source, ctx.actor_slot))
        .ok_or_else(|| {
            conflict("Only the task owner or the author of an unassigned brief can apply work.")
        })?;
    let mut seen = HashSet::new();
    if selected.is_empty()
        || selected.len() > 10_000
        || !uuid(&json!(request_id))
        || selected
            .iter()
            .any(|entry| entry.is_empty() || entry.len() > 64 || !seen.insert(entry))
    {
        return Err(conflict("Select each change once."));
    }
    if let Some(receipt) = rows(&source["planReceipts"])
        .iter()
        .find(|row| row["id"] == request_id)
    {
        if receipt["actor"] != ctx.actor_slot
            || receipt["workspace"] != ctx.workspace
            || receipt["edition"] != edition
            || receipt["selected"] != json!(selected)
        {
            return Err(conflict("This request already has a different selection."));
        }
        return Ok(board.clone());
    }
    if let Some(problem) = application_problem(board, source, Some(edition), ctx) {
        return Err(conflict(problem));
    }
    let options = options(board, source);
    let available: HashMap<_, _> = options
        .iter()
        .map(|option| (text(&option["key"]), option))
        .collect();
    let mut board = board.clone();
    let tasks = board["tasks"]
        .as_array_mut()
        .ok_or_else(|| invalid("Check the task and board fields."))?;
    let mut next = tasks
        .iter()
        .filter_map(|task| id(&task["id"]))
        .max()
        .unwrap_or(0);
    let mut created_tasks = Vec::new();
    let index: HashMap<_, _> = tasks
        .iter()
        .enumerate()
        .filter_map(|(position, task)| Some((id(&task["id"])?, position)))
        .collect();
    let mut changes = Vec::new();
    for key in selected {
        let option = available
            .get(key.as_str())
            .ok_or_else(|| conflict("Work changed. Open a fresh preview."))?;
        let created = option["task"].is_null();
        let target = if created {
            next = next
                .checked_add(1)
                .filter(|id| *id <= MAX_SAFE)
                .ok_or_else(|| conflict("Check the proposed task."))?;
            if text(&option["title"]).trim().is_empty() {
                return Err(conflict("Check the proposed task."));
            }
            created_tasks.push(proposed_task(next, &option["title"], source));
            created_tasks
                .last_mut()
                .ok_or_else(|| conflict("Check the proposed task."))?
        } else {
            let position = id(&option["task"])
                .and_then(|id| index.get(&id))
                .ok_or_else(|| conflict("Work changed. Open a fresh preview."))?;
            &mut tasks[*position]
        };
        let name = text(&option["add"]);
        let added =
            !name.is_empty() && !rows(&target["checks"]).iter().any(|check| check[0] == name);
        if added {
            append_field(target, "checks", json!([name, false]))?;
        }
        changes.push(json!({"key":key,"task":target["id"],"created":created,"added":added,"outcome":option["outcome"],"check":option["check"]}));
    }
    let source = index.get(&source_id).ok_or_else(missing)?;
    append_field(
        &mut tasks[*source],
        "planReceipts",
        json!({"id":request_id,"actor":ctx.actor_slot,
        "workspace":ctx.workspace,"edition":edition,"selected":selected,"rows":changes}),
    )?;
    if !created_tasks.is_empty() {
        tasks.splice(0..0, created_tasks.into_iter().rev());
    }
    Ok(board)
}

pub(super) fn edition_changes(source: &Value) -> Vec<Value> {
    let Some(latest) = current(source) else {
        return Vec::new();
    };
    let accepted: HashSet<_> = rows(&source["briefs"])
        .iter()
        .filter(|row| matches!(kind(row), "accept" | "self"))
        .filter_map(|row| id(&row["edition"]))
        .collect();
    let Some(prior) = rows(&source["briefs"]).iter().rev().find(|row| {
        kind(row) == "draft"
            && id(&row["edition"]).is_some_and(|id| {
                id < latest["edition"].as_i64().unwrap_or(0) && accepted.contains(&id)
            })
    }) else {
        return Vec::new();
    };
    let Some(previous) = linked_draft(source, Some(prior)) else {
        return Vec::new();
    };
    let older = rows(&previous["outcomes"]);
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for (key, label) in brief::FIELDS {
        let from = text(&prior["values"][key]);
        let to = text(&latest["values"][key]);
        if from != to {
            result.push(json!({"label":label,"state":if from.is_empty(){"Added"}else if to.is_empty(){"Removed"}else{"Changed"},
                "from":from,"to":to}));
        }
    }
    for outcome in rows(&latest["outcomes"]) {
        let identity = text(&outcome["id"]);
        seen.insert(identity);
        let old = older.iter().find(|row| row["id"] == identity);
        let state = match old {
            None => Some("Added"),
            Some(old) if old["checkId"] != outcome["checkId"] => Some("Check changed"),
            Some(old)
                if ["label", "verifier", "change", "proposal"]
                    .iter()
                    .any(|key| old[*key] != outcome[*key])
                    || rows(&old["targets"])
                        .iter()
                        .filter_map(id)
                        .collect::<HashSet<_>>()
                        != rows(&outcome["targets"])
                            .iter()
                            .filter_map(id)
                            .collect::<HashSet<_>>() =>
            {
                Some("Changed")
            }
            _ => None,
        };
        if let Some(state) = state {
            result.push(json!({"label":outcome["label"],"state":state}));
        }
    }
    result.extend(
        older
            .iter()
            .filter(|row| !seen.contains(text(&row["id"])))
            .map(|row| json!({"label":row["label"],"state":"Removed"})),
    );
    result
}

fn shared_tasks(board: &Value) -> HashSet<i64> {
    let mut used: HashSet<_> = rows(&board["goalEvents"])
        .iter()
        .filter_map(|row| id(&row["task"]))
        .collect();
    for task in rows(&board["tasks"]) {
        used.extend(id(&task["parent"]));
        used.extend(
            rows(&task["links"])
                .iter()
                .filter_map(|link| id(&link["target"])),
        );
        used.extend(
            rows(&task["briefs"])
                .iter()
                .flat_map(|draft| rows(&draft["outcomes"]))
                .flat_map(|row| rows(&row["targets"]))
                .filter_map(id),
        );
        used.extend(
            rows(&task["planReceipts"])
                .iter()
                .flat_map(|receipt| active_rows(task, receipt))
                .filter(|row| row["created"] != true)
                .filter_map(|row| id(&row["task"])),
        );
    }
    used.extend(
        rows(&board["deliveries"])
            .iter()
            .flat_map(|delivery| rows(&delivery["plan"]["items"]))
            .filter_map(|item| id(&item["id"])),
    );
    used
}

pub(super) fn undo_preview(
    board: &Value,
    source: &Value,
    receipt: &Value,
) -> Result<Vec<Value>, BoardError> {
    let draft = rows(&source["briefs"])
        .iter()
        .find(|row| kind(row) == "draft" && row["edition"] == receipt["edition"])
        .ok_or_else(|| conflict("Check the latest undo preview."))?;
    let used = shared_tasks(board);
    let tasks: HashMap<_, _> = rows(&board["tasks"])
        .iter()
        .filter_map(|task| Some((id(&task["id"])?, task)))
        .collect();
    Ok(rows(&receipt["rows"])
        .iter()
        .map(|row| {
            let target = id(&row["task"])
                .and_then(|id| tasks.get(&id))
                .copied()
                .filter(|task| visible_task(board, task));
            let outcome = rows(&draft["outcomes"])
                .iter()
                .find(|outcome| outcome["id"] == row["outcome"]);
            let title =
                target.map_or_else(|| json!("Unavailable task"), |task| task["title"].clone());
            let Some((task, outcome)) = target.filter(|task| task["bin"] == "").zip(outcome) else {
                return json!({"key":row["key"],"action":"Keep","title":title});
            };
            let action = if row["created"] != true {
                if row["added"] == true {
                    "Keep"
                } else {
                    "Unlink"
                }
            } else if let Some(id) = id(&row["task"]) {
                let mut original = proposed_task(id, &outcome["proposal"], source);
                original["checks"] = json!([[outcome["proof"], false]]);
                if original == *task && !used.contains(&id) {
                    "Archive"
                } else {
                    "Keep"
                }
            } else {
                "Keep"
            };
            json!({"key":row["key"],"action":action,"title":title})
        })
        .collect())
}

pub fn undo_selection(
    board: &Value,
    source_id: i64,
    receipt_id: &str,
    ctx: &Context<'_>,
) -> Result<Value, BoardError> {
    if !ctx.editor() {
        return Err(unauthorized("Editing access required."));
    }
    let source = task(board, source_id)
        .ok_or_else(|| conflict("Check the assignment and applied edition."))?;
    let receipt = rows(&source["planReceipts"])
        .iter()
        .find(|row| row["id"] == receipt_id)
        .filter(|receipt| owns_receipt(board, source, receipt, ctx))
        .ok_or_else(|| conflict("Check the assignment and applied edition."))?;
    if rows(&source["planUndos"])
        .iter()
        .any(|row| row["receipt"] == receipt_id)
    {
        return Ok(board.clone());
    }
    let preview = undo_preview(board, source, receipt)?;
    let mut board = board.clone();
    let tasks = board["tasks"]
        .as_array_mut()
        .ok_or_else(|| invalid("Check the task and board fields."))?;
    let index: HashMap<_, _> = tasks
        .iter()
        .enumerate()
        .filter_map(|(position, task)| Some((id(&task["id"])?, position)))
        .collect();
    let mut removed = Vec::new();
    for (option, row) in preview.iter().zip(rows(&receipt["rows"])) {
        if option["action"] == "Keep" {
            continue;
        }
        if option["action"] == "Archive" {
            let id = id(&row["task"]).ok_or_else(|| conflict("Check the latest undo preview."))?;
            if ctx.discussed.contains(&id) {
                return Err(conflict(
                    "A task has a shared discussion. Keep the work and review it with the team.",
                ));
            }
            let target = index
                .get(&id)
                .ok_or_else(|| conflict("Check the latest undo preview."))?;
            tasks[*target]["bin"] = json!("archive");
        }
        removed.push(row["key"].clone());
    }
    if removed.is_empty() {
        return Err(conflict("No unchanged additions can be undone."));
    }
    let source = index.get(&source_id).ok_or_else(missing)?;
    append_field(
        &mut tasks[*source],
        "planUndos",
        json!({"actor":ctx.actor_slot,"receipt":receipt_id,"removed":removed}),
    )?;
    Ok(board)
}
