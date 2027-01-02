use super::*;
use std::collections::{HashMap, HashSet};

pub(super) fn name(value: &Value) -> Result<&str, BoardError> {
    value
        .as_str()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .ok_or_else(|| invalid("Enter a project or task type name."))
}

pub(super) fn is_date(text: &str) -> bool {
    if text.is_empty() {
        return true;
    }
    let bytes = text.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return false;
    }
    let parse = |start, end| -> Option<u32> {
        let digits: &[u8] = bytes.get(start..end)?;
        digits.iter().try_fold(0, |value, digit| {
            digit
                .is_ascii_digit()
                .then(|| 10 * value + u32::from(*digit - b'0'))
        })
    };
    let (Some(year), Some(month), Some(day)) = (parse(0, 4), parse(5, 7), parse(8, 10)) else {
        return false;
    };
    let days = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) => 29,
        2 => 28,
        _ => return false,
    };
    (1..=days).contains(&day)
}

pub(super) fn date(value: &Value) -> Result<&str, BoardError> {
    value
        .as_str()
        .filter(|date| is_date(date))
        .ok_or_else(|| invalid("Use a date in YYYY-MM-DD format."))
}

pub(super) fn validate(old: Option<&Value>, board: &Value) -> Result<(), BoardError> {
    let projects = rows(&board["projects"]);
    let types = rows(&board["types"]);
    if old.is_some_and(|before| rows(&before["projects"]).len() > projects.len()) {
        return Err(invalid("Archive projects to keep their history."));
    }
    if let Some(order) = board.get("order") {
        let mut seen = HashSet::new();
        if !order.as_array().is_some_and(|order| {
            order.len() == types.len()
                && order
                    .iter()
                    .all(|key| index(key).is_some_and(|i| i < types.len() && seen.insert(i)))
        }) {
            return Err(invalid("Choose each task type once in its display order."));
        }
    }
    if let Some(archived) = board.get("archived") {
        let mut seen = HashSet::new();
        if !archived.as_array().is_some_and(|archived| {
            archived
                .iter()
                .all(|project| index(project).is_some_and(|i| i < projects.len() && seen.insert(i)))
        }) {
            return Err(invalid("Choose a project in this workspace."));
        }
    }
    let prior: HashMap<_, _> = old
        .into_iter()
        .flat_map(|old| rows(&old["tasks"]))
        .filter_map(|row| Some((id(&row["id"])?, row)))
        .collect();
    for task in tasks(board)? {
        if rows(&task["checks"]).iter().any(|step| {
            !step.as_array().is_some_and(|values| {
                matches!(values.len(), 2 | 3)
                    && values[0].is_string()
                    && values[1].is_boolean()
                    && values.get(2).is_none_or(|route| {
                        matches!(route.as_str(), Some("Veritas" | "My harness"))
                    })
            })
        }) {
            return Err(invalid("Check the task checklist."));
        }
        if id(&task["id"])
            .and_then(|id| prior.get(&id))
            .is_none_or(|before| before["date"] != task["date"])
        {
            date(&task["date"])?;
        }
        if !task["costCents"].is_null() && number(&task["costCents"], 0, 99_999_999_999).is_none() {
            return Err(invalid("Enter a task cost between 0 and 999999999.99 USD."));
        }
    }
    Ok(())
}

pub(super) fn archive(
    board: &mut Value,
    project: usize,
    restore: bool,
    now: i64,
) -> Result<(), BoardError> {
    if rows(&board["projects"]).get(project).is_none() {
        return Err(missing("Project unavailable."));
    }
    let item = json!(project);
    let mut current = rows(&board["archived"]).to_vec();
    if restore {
        let archived = current
            .iter()
            .position(|value| *value == item)
            .ok_or_else(|| conflict("Project is not archived."))?;
        current.remove(archived);
    } else {
        if current.contains(&item) {
            return Err(conflict("Project is already archived."));
        }
        for task in tasks_mut(board)?
            .iter_mut()
            .filter(|task| task["p"] == item)
        {
            if let Some(start) = task["started"].as_i64().filter(|start| *start > 0) {
                let minutes = (now.saturating_sub(start) as f64 / 60_000.).round().max(1.);
                task["minutes"] = json!(task["minutes"].as_f64().unwrap_or_default() + minutes);
                task["started"] = Value::Null;
            }
        }
        current.insert(0, item);
    }
    board["archived"] = json!(current);
    Ok(())
}

pub(super) fn edit(board: &mut Value, change: &Value, creating: bool) -> Result<(), BoardError> {
    let title = name(&change["name"])?;
    let list = board["projects"]
        .as_array_mut()
        .ok_or_else(|| invalid("Check your projects."))?;
    if creating {
        list.push(json!(title));
    } else {
        let project = required_index(&change["project"], "Choose a project.")?;
        let name = list
            .get_mut(project)
            .ok_or_else(|| missing("Project unavailable."))?;
        *name = json!(title);
    }
    Ok(())
}
