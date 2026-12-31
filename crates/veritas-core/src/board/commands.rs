use super::*;

pub(super) fn initialize(change: &Value) -> Result<Value, BoardError> {
    let name = project::name(&change["project"])?;
    let kind = change
        .get("type")
        .map(project::name)
        .transpose()?
        .unwrap_or("Work");
    Ok(json!({"projects":[name],"types":[kind],"tasks":[],"messages":[],"templates":[]}))
}

fn next_id(board: &Value) -> Result<i64, BoardError> {
    tasks(board)?
        .iter()
        .filter_map(|row| id(&row["id"]))
        .max()
        .unwrap_or(0)
        .checked_add(1)
        .filter(|id| *id <= MAX_SAFE)
        .ok_or_else(|| invalid("Task IDs exhausted."))
}

fn title(value: &Value) -> Result<&str, BoardError> {
    let value = value
        .as_str()
        .map(str::trim)
        .filter(|text| !text.is_empty() && text.encode_utf16().count() <= 500);
    value.ok_or_else(|| invalid("Enter a task title of 1–500 characters."))
}

fn create(board: &mut Value, change: &Value) -> Result<(), BoardError> {
    let title = title(&change["title"])?;
    let project = required_index(
        &change["project"],
        "Choose an active project and task type.",
    )?;
    let kind = change
        .get("type")
        .map(|kind| required_index(kind, "Choose an active project and task type."))
        .transpose()?
        .unwrap_or(0);
    if !active_project(board, project) || kind >= rows(&board["types"]).len() {
        return Err(invalid("Choose an active project and task type."));
    }
    let id = next_id(board)?;
    let priority = change
        .get("priority")
        .map(|value| number(value, 0, 3).ok_or_else(|| invalid("Invalid priority.")))
        .transpose()?
        .unwrap_or(2);
    let queue = change
        .get("backlog")
        .map(|value| {
            value
                .as_bool()
                .ok_or_else(|| invalid("Choose whether to add the task to Backlog."))
        })
        .transpose()?
        .unwrap_or(false);
    let date = change
        .get("date")
        .map(project::date)
        .transpose()?
        .unwrap_or("");
    let desc = change
        .get("desc")
        .map(|value| {
            value
                .as_str()
                .filter(|_| optional_text(value, 16_000))
                .ok_or_else(|| invalid("Use a description of at most 16000 characters."))
        })
        .transpose()?
        .unwrap_or("");
    let check_rows = match change.get("checks") {
        Some(values) => values
            .as_array()
            .ok_or_else(|| invalid("Enter a label for each check."))?
            .iter()
            .map(|label| {
                label
                    .as_str()
                    .map(str::trim)
                    .filter(|label| !label.is_empty())
                    .map(|label| json!([label, false]))
                    .ok_or_else(|| invalid("Enter a label for each check."))
            })
            .collect::<Result<Vec<_>, _>>()?,
        None => Vec::new(),
    };
    if change.get("workflow").is_some()
        || change.get("prd").is_some()
        || change.get("executor").is_some()
    {
        return Err(conflict(
            "Review the current procedure or task agent first.",
        ));
    }
    tasks_mut(board)?.insert(
        0,
        json!({"id":id,"title":title,"p":project,"type":kind,"priority":priority,
        "date":date,"desc":desc,"checks":check_rows,"bin":if queue{"backlog"}else{""},
        "s":0,"owner":-1,"reviewer":-1,"events":[],"minutes":0,"output":""}),
    );
    Ok(())
}

fn replace(board: &mut Value, change: &Value) -> Result<(), BoardError> {
    let resource = change["resource"]
        .as_str()
        .and_then(fields)
        .ok_or_else(|| invalid("Choose a workspace resource."))?;
    let patch = object(&change["patch"])?;
    if patch.is_empty() || patch.keys().any(|key| !resource.contains(&key.as_str())) {
        return Err(invalid("Choose fields from one resource."));
    }
    let board = board
        .as_object_mut()
        .ok_or_else(|| invalid("Check the task and board fields."))?;
    board.extend(patch.clone());
    Ok(())
}

fn field_edit(task: &mut Value, patch: &Value) -> Result<(), BoardError> {
    if task["s"] == 3 {
        return Err(invalid("Reopen the task before editing."));
    }
    let patch = object(patch)?;
    if patch.is_empty() {
        return Err(invalid("Choose task fields."));
    }
    let mut changed = false;
    let mut affects_decision = false;
    for (field, value) in patch {
        let value = match field.as_str() {
            "title" => json!(title(value)?),
            "desc" if optional_text(value, 16_000) => value.clone(),
            "desc" => return Err(invalid("Use a description of at most 16000 characters.")),
            "date" => json!(project::date(value)?),
            _ => return Err(invalid("Choose task fields.")),
        };
        if task.get(field).unwrap_or(&Value::Null) != &value
            && !(field == "desc" && task[field].is_null() && value == "")
        {
            task[field] = value;
            changed = true;
            affects_decision |= field != "date";
        }
    }
    if !changed {
        return Err(invalid("Task fields are unchanged."));
    }
    if affects_decision
        && task["decision"]
            .as_str()
            .is_some_and(|value| !value.is_empty())
    {
        task["decision"] = json!("Earlier decision · review updated work");
    }
    Ok(())
}

fn move_task(board: &mut Value, row: usize, change: &Value) -> Result<(), BoardError> {
    let project = change
        .get("project")
        .map(|value| required_index(value, "Choose an active destination project."))
        .transpose()?;
    if project.is_some_and(|project| !active_project(board, project)) {
        return Err(invalid("Choose an active destination project."));
    }
    let stage = change
        .get("stage")
        .map(|value| number(value, 0, 3).ok_or_else(|| invalid("Choose a task status.")))
        .transpose()?;
    if project.is_none() && stage.is_none() {
        return Err(invalid("Choose a destination or task status."));
    }
    let task = &mut tasks_mut(board)?[row];
    if let Some(stage) = stage.filter(|stage| task["s"] != *stage) {
        if task["bin"] != "" {
            return Err(conflict("Return the task to the board first."));
        }
        let control = rows(&task["events"]).iter().rev().find(|entry| {
            matches!(
                entry[3].as_str(),
                Some("step-failed" | "step-retried" | "work-cancelled" | "work-resumed")
            )
        });
        if control.is_some_and(|entry| {
            matches!(entry[3].as_str(), Some("step-failed" | "work-cancelled"))
        }) {
            return Err(conflict("Resume the workflow first."));
        }
        if stage == 3 {
            if rows(&task["requirements"])
                .iter()
                .any(|item| item["version"].is_null())
            {
                return Err(conflict("Deliver the pending items in Results first."));
            }
            if task["block"]
                .as_str()
                .is_some_and(|block| !block.is_empty())
            {
                return Err(conflict("Resolve the blocker first."));
            }
            if task["s"] == 2 {
                return Err(conflict("Review the work before completing it."));
            }
            if task["reviewer"].as_i64().is_some_and(|slot| slot >= 0) {
                return Err(conflict("Send this task to the assigned reviewer first."));
            }
            if rows(&task["checks"]).iter().any(|check| check[1] != true) {
                return Err(conflict("Finish the remaining checks first."));
            }
        }
        if task["s"] == 3
            && task["decision"]
                .as_str()
                .is_some_and(|decision| !decision.is_empty())
        {
            task["decision"] = json!("Earlier decision · review updated work");
        }
        task["s"] = json!(stage);
    }
    if let Some(project) = project {
        task["p"] = json!(project)
    }
    Ok(())
}

pub(super) fn apply(
    board: &mut Value,
    change: &Value,
    action: &str,
    people: &[Person],
    now: i64,
) -> Result<(), BoardError> {
    match action {
        "replace" => replace(board, change),
        "create" => create(board, change),
        "archive-project" | "restore-project" => {
            let project = required_index(&change["project"], "Choose a project.")?;
            project::archive(board, project, action == "restore-project", now)
        }
        "create-project" | "rename-project" => {
            project::edit(board, change, action == "create-project")
        }
        "archive" | "restore" | "backlog" | "board" => {
            let task = id(&change["task"]).ok_or_else(|| invalid("Choose a task."))?;
            let project = change
                .get("project")
                .map(|value| required_index(value, "Choose an active destination project."))
                .transpose()?;
            archive::transition(board, task, action, project, change.get("points"))
        }
        "add" | "remove" | "link" | "unlink" => {
            let task = id(&change["task"]).ok_or_else(|| invalid("Choose a task."))?;
            relationships::change_link(
                board,
                task,
                &change["link"],
                matches!(action, "add" | "link"),
            )
        }
        "edit" | "assign" | "move" => {
            let task = id(&change["task"]).ok_or_else(|| invalid("Choose a task."))?;
            let row = visible_index(board, task)?;
            match action {
                "edit" => field_edit(&mut tasks_mut(board)?[row], &change["patch"]),
                "assign" => assignments::set(&mut tasks_mut(board)?[row], &change["patch"], people),
                _ => move_task(board, row, change),
            }
        }
        _ => Err(invalid("Choose a workspace action.")),
    }
}

pub(super) fn validate_completion(
    old: Option<&Value>,
    board: &Value,
    people: &[Person],
    actor: i64,
) -> Result<(), BoardError> {
    let prior: std::collections::HashMap<_, _> = old
        .into_iter()
        .flat_map(|board| rows(&board["tasks"]))
        .filter_map(|task| Some((id(&task["id"])?, task)))
        .collect();
    for task in tasks(board)? {
        let before = id(&task["id"]).and_then(|id| prior.get(&id)).copied();
        if task["s"] != 3 || before.is_some_and(|before| before["s"] == 3) {
            continue;
        }
        if task["block"]
            .as_str()
            .is_some_and(|block| !block.is_empty())
        {
            return Err(invalid("Resolve the blocker first."));
        }
        if rows(&task["checks"]).iter().any(|check| check[1] != true) {
            return Err(invalid("Finish the remaining checks first."));
        }
        if rows(&task["requirements"])
            .iter()
            .any(|item| item["version"].is_null())
        {
            return Err(invalid("Deliver the pending items in Results first."));
        }
        let assigned = before
            .and_then(|row| number(&row["reviewer"], 0, MAX_SAFE))
            .or_else(|| number(&task["reviewer"], 0, MAX_SAFE));
        if task["gate"]["approval"] == true && task["owner"] == task["reviewer"] {
            return Err(invalid(
                "An editor must assign an active reviewer other than the owner.",
            ));
        }
        if before.is_some_and(|row| row["s"] == 2)
            || assigned.is_some()
            || task["gate"]["approval"] == true
        {
            let who = assigned.or_else(|| {
                (task["gate"]["approval"] != true
                    && people
                        .iter()
                        .filter(|person| person.role != "removed")
                        .count()
                        == 1)
                    .then_some(0)
            });
            let allowed = who == Some(actor)
                && usize::try_from(actor)
                    .ok()
                    .and_then(|slot| people.get(slot))
                    .is_some_and(|person| assignments::eligible(&person.role, "reviewer"));
            let previous = before.map_or(0, |row| rows(&row["events"]).len());
            let approval = rows(&task["events"]).get(previous..).is_some_and(|events| {
                events.iter().any(|event| {
                    event[0] == actor
                        && event[3] == "decision"
                        && event[1].as_str().is_some_and(|label| {
                            label == "Approved" || label.starts_with("Approved ·")
                        })
                })
            });
            if !allowed
                || before.is_none_or(|row| row["s"] != 2)
                || !approval
                || task["decision"] != "Approved"
            {
                return Err(invalid("Review the work before completing it."));
            }
        }
    }
    Ok(())
}
