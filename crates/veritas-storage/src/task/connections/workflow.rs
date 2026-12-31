//! A Caller may propose one task from the exact owner-pinned SOP edition.

use super::*;

const CHANGE: &str = "The procedure changed. Review a new connection.";

fn selected(board: &Value, index: usize) -> Option<(&Value, Value)> {
    let sop = board["sops"].get(index)?;
    if sop["agent"].as_bool() == Some(true)
        || ["tools", "allowed"]
            .into_iter()
            .any(|key| sop[key].as_array().is_some_and(|items| !items.is_empty()))
    {
        return None;
    }
    let steps = sop["steps"]
        .as_array()?
        .iter()
        .map(Value::as_str)
        .collect::<Option<Vec<_>>>()?;
    if steps.is_empty()
        || steps.iter().any(|step| {
            ["{{text:", "{{date:", "{{number:"]
                .into_iter()
                .any(|marker| step.contains(marker))
        })
    {
        return None;
    }
    let kind = sop["kind"].as_u64().unwrap_or(0);
    board["types"].get(usize::try_from(kind).ok()?)?.as_str()?;
    let mut snapshot = veritas_core::library::procedure_snapshot(board, index).ok()?;
    snapshot["allowed"] = json!([]);
    Some((sop, snapshot))
}

pub(super) fn eligible(board: &Value) -> bool {
    board["sops"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
        .any(|(index, sop)| {
            sop["version"].as_i64().is_some_and(|version| version > 0)
                && selected(board, index).is_some()
        })
}

pub(super) fn pin(tx: &Connection, board: &Value, input: &Value) -> Result<Value, TaskError> {
    let index = input["workflow"]
        .as_u64()
        .and_then(|v| usize::try_from(v).ok())
        .ok_or(INVALID)?;
    let (sop, _) = selected(board, index)
        .ok_or_else(|| conflict("Review the current published procedure first."))?;
    if sop["version"] != input["workflowVersion"]
        || sop["name"] != input["workflowName"]
        || input["revision"] != revision(tx)?
    {
        return Err(conflict("Review the current published procedure first."));
    }
    Ok(
        json!({"index":index,"name":sop["name"],"version":sop["version"],"hash":local_worker::hash(sop)}),
    )
}

pub(super) fn current(board: &Value, grant: &Grant) -> Option<Value> {
    let pin = grant.policy.extra.get("workflow")?;
    let index = usize::try_from(pin["index"].as_u64()?).ok()?;
    let (sop, snapshot) = selected(board, index)?;
    (pin["hash"] == local_worker::hash(sop)).then_some(snapshot)
}

pub(super) fn check(board: &Value, grant: &Grant) -> Result<(), TaskError> {
    if grant.policy.action == "workflow.start" && current(board, grant).is_none() {
        return Err(conflict(CHANGE));
    }
    Ok(())
}

pub(super) fn save(
    tx: &Transaction<'_>,
    grant: &Grant,
    actor: Uuid,
    job: Uuid,
    item: &Value,
    board: Value,
) -> Result<Value, TaskError> {
    let procedure = current(&board, grant).ok_or_else(|| conflict(CHANGE))?;
    let steps = procedure["steps"].as_array().ok_or(INVALID)?;
    let checks = steps
        .iter()
        .map(|step| json!([step, false]))
        .collect::<Vec<_>>();
    let kind = procedure["kind"].as_i64().unwrap_or_default();
    new_task_save(
        tx,
        actor,
        job,
        item,
        board,
        &json!({"type":kind,"checks":checks,"procedure":procedure}),
    )
}

pub(super) fn new_task_save(
    tx: &Transaction<'_>,
    actor: Uuid,
    job: Uuid,
    item: &Value,
    mut board: Value,
    fields: &Value,
) -> Result<Value, TaskError> {
    let index = board["tasks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|task| task["id"].as_i64())
        .max()
        .unwrap_or(0)
        .checked_add(1)
        .filter(|id| *id <= MAX_NUMBER)
        .ok_or(TaskError::InvalidInput("Task IDs exhausted."))?;
    let mut task = json!({"id":index,"title":item["title"],"p":item["project"],"type":0,
        "priority":2,"date":"","desc":item["desc"],"checks":[],"bin":"","s":0,
        "owner":-1,"reviewer":-1,"events":[],"minutes":0,"output":""});
    task.as_object_mut()
        .ok_or(INVALID)?
        .extend(fields.as_object().ok_or(INVALID)?.clone());
    board["tasks"]
        .as_array_mut()
        .ok_or(INVALID)?
        .insert(0, task);
    let (name, prefs) = tx.query_row(
        "SELECT name,prefs FROM preview_accounts WHERE id=?1",
        [actor.to_string()],
        |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
    )?;
    let prefs: Value = serde_json::from_str(&prefs).map_err(|_| crate::Error::InvalidIdentity)?;
    let board = board.as_object_mut().ok_or(INVALID)?;
    for (key, value) in prefs.as_object().ok_or(INVALID)? {
        board.insert(key.clone(), value.clone());
    }
    Ok(
        json!({"revision":item["revision"],"version":item["version"],"mutation":job,"name":name,"data":board}),
    )
}
