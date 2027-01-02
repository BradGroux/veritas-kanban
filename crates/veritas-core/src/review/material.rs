use super::*;

/// Snapshot the material that the reviewer can assess. Adding a reference,
/// response, proof result or revision creates different material.
pub fn material(board: &Value, task: &Value) -> Result<Value, BoardError> {
    let task_id = integer(&task["id"]).ok_or_else(|| invalid("Choose a task."))?;
    let mut checks: Vec<_> = rows(&task["checks"])
        .iter()
        .enumerate()
        .map(|(index, row)| json!({"key":format!("task-{index}"),"title":row[0]}))
        .collect();
    let (goal_checks, goals) = crate::planning::review_goals(board, task_id)?;
    checks.extend(goal_checks);
    let brief = rows(&task["briefs"])
        .iter()
        .rev()
        .find(|row| row["kind"] == "draft");
    for outcome in brief.into_iter().flat_map(|brief| rows(&brief["outcomes"])) {
        checks.push(json!({"key":format!("brief-{}",text(&outcome["id"])),"title":outcome["label"],"proof":outcome["proof"]}));
    }
    let mut edition = json!({"policy":1,"work":crate::planning::review_evidence(task),"checks":checks,"goals":goals});
    if let Some(brief) = brief {
        edition["brief"] = brief.clone();
    }
    if let Some(procedure) = task.get("procedure") {
        edition["procedure"] = procedure.clone();
    }
    let references: Vec<_> = task["procedure"]
        .get("libraryIndex")
        .into_iter()
        .filter(|index| !index.is_null())
        .flat_map(|index| {
            rows(&board["resources"]).iter().filter(move |reference| {
                reference["kind"] == "Reference" && rows(&reference["sops"]).contains(index)
            })
        })
        .collect();
    edition["references"] = json!(references);
    edition["sources"] = json!(rows(&task["sources"]));
    edition["versions"] = json!(rows(&task["versions"]));
    if let Some(gate) = task.get("gate") {
        edition["rules"] = gate.clone();
    }
    if let Some(executor) = task.get("executor") {
        edition["executor"] = executor.clone();
    }
    if let Some(events) = board.get("goalEvents") {
        edition["events"] = json!(
            rows(events)
                .iter()
                .filter(|event| event["task"] == task_id)
                .collect::<Vec<_>>()
        );
    }
    Ok(edition)
}

pub(super) fn public_checks(edition: &Value) -> Value {
    json!(
        rows(&edition["checks"])
            .iter()
            .map(|check| json!({"key":check["key"],"title":check["title"]}))
            .collect::<Vec<_>>()
    )
}
