use super::*;
use std::collections::{HashMap, HashSet};

pub(super) fn eligible(role: &str, field: &str) -> bool {
    matches!(role, "owner" | "admin" | "member")
        || (role == "reviewer" && matches!(field, "reviewer" | "watchers"))
        || (role == "viewer" && field == "watchers")
}

pub(super) fn read(task: &Value, people: &[Person]) -> Result<Value, BoardError> {
    let account = |field| {
        index(&task[field])
            .and_then(|slot| people.get(slot))
            .map(|person| &person.id)
    };
    let members: Vec<_> = people
        .iter()
        .filter(|person| person.role != "removed")
        .map(|person| json!({"id":person.id,"username":person.username,"role":person.role}))
        .collect();
    Ok(
        json!({"owner":account("owner"),"reviewer":account("reviewer"),
        "watchers":rows(&task["watchers"]),"executor":task["executor"],"members":members}),
    )
}

pub(super) fn set(task: &mut Value, patch: &Value, people: &[Person]) -> Result<(), BoardError> {
    let patch = object(patch)?;
    if patch.is_empty()
        || patch
            .keys()
            .any(|field| !matches!(field.as_str(), "owner" | "reviewer" | "watchers"))
    {
        return Err(invalid("Choose assignment fields."));
    }
    let mut changed = false;
    for (field, value) in patch {
        let replacement = if field == "watchers" {
            if !value.is_array() {
                return Err(invalid("Watchers must be distinct workspace members."));
            }
            value.clone()
        } else if value.is_null() {
            json!(-1)
        } else {
            let slot = people
                .iter()
                .position(|person| {
                    Some(person.id.as_str()) == value.as_str() && person.role != "removed"
                })
                .ok_or_else(|| invalid("Choose an active workspace member."))?;
            json!(slot)
        };
        if field == "watchers" && rows(&task[field]) == rows(&replacement) {
            continue;
        }
        if task[field] != replacement {
            task[field] = replacement;
            changed = true;
        }
    }
    if !changed {
        return Err(invalid("Assignments are unchanged."));
    }
    Ok(())
}

pub(super) fn validate(
    old: Option<&Value>,
    new: &Value,
    people: &[Person],
    role: &str,
) -> Result<(), BoardError> {
    validate_connection(old, new, people, role, None)
}

pub(super) fn validate_connection(
    old: Option<&Value>,
    new: &Value,
    people: &[Person],
    role: &str,
    connection: Option<super::ConnectionExecutor<'_>>,
) -> Result<(), BoardError> {
    profiles(old, new, people, role)?;
    let previous: HashMap<_, _> = old
        .into_iter()
        .flat_map(|old| rows(&old["tasks"]))
        .filter_map(|task| Some((id(&task["id"])?, task)))
        .collect();
    let people_by_id: HashMap<_, _> = people
        .iter()
        .map(|person| (person.id.as_str(), person))
        .collect();
    for task in tasks(new)? {
        let before = id(&task["id"]).and_then(|id| previous.get(&id)).copied();
        for field in ["owner", "reviewer"] {
            if task[field] == -1 || before.is_some_and(|prior| prior[field] == task[field]) {
                continue;
            }
            if !index(&task[field])
                .and_then(|slot| people.get(slot))
                .is_some_and(|person| eligible(&person.role, field))
            {
                return Err(invalid(if field == "owner" {
                    "Choose an eligible workspace owner."
                } else {
                    "Choose an eligible workspace reviewer."
                }));
            }
        }
        if task.get("watchers").is_some_and(|value| !value.is_array()) {
            return Err(invalid("Watchers must be distinct workspace members."));
        }
        let mut watchers = HashSet::new();
        for watcher in rows(&task["watchers"]) {
            let id = watcher
                .as_str()
                .filter(|id| watchers.insert(*id))
                .ok_or_else(|| invalid("Watchers must be distinct workspace members."))?;
            let person = people_by_id
                .get(id)
                .ok_or_else(|| invalid("Choose an active workspace member to watch this task."))?;
            let held = before.is_some_and(|before| rows(&before["watchers"]).contains(watcher));
            if !held && !eligible(&person.role, "watchers") {
                return Err(invalid(
                    "Choose an active workspace member to watch this task.",
                ));
            }
        }
        if task.get("executor") == Some(&Value::Null)
            && role != "owner"
            && before.is_some_and(|row| row["executor"].as_str().is_some_and(|key| !key.is_empty()))
        {
            return Err(denied("Only the owner can clear the task agent."));
        }
        let approved_executor = connection.is_some_and(|grant| {
            role == "owner"
                && before.is_none()
                && task["id"] == grant.task
                && task["p"] == grant.project
                && task["executor"] == grant.name
        });
        if !task["executor"].is_null()
            && before.is_none_or(|before| {
                before["executor"] != task["executor"] || before["p"] != task["p"]
            })
            && !approved_executor
        {
            return Err(invalid("Choose an available task agent."));
        }
        let routes = |task: &Value| -> Vec<Value> {
            rows(&task["checks"])
                .iter()
                .filter(|check| !check[2].is_null())
                .map(|check| json!([check[0], check[2]]))
                .collect()
        };
        let assigned = routes(task);
        if !assigned.is_empty()
            && before.is_none_or(|prior| prior["p"] != task["p"] || routes(prior) != assigned)
        {
            return Err(invalid("Choose an available step helper."));
        }
    }
    Ok(())
}

fn profiles(
    old: Option<&Value>,
    board: &Value,
    people: &[Person],
    role: &str,
) -> Result<(), BoardError> {
    let bad = || invalid("Choose a valid project, helper and task types.");
    let before = old.map_or(&[][..], |v| rows(&v["helperProfiles"]));
    let after = match board.get("helperProfiles") {
        None => &[][..],
        Some(value) => value
            .as_array()
            .filter(|rows| rows.len() <= 2000)
            .ok_or_else(bad)?
            .as_slice(),
    };
    if before == after {
        return Ok(());
    }
    if !matches!(role, "owner" | "admin") {
        return Err(invalid("Only an owner or admin can edit helper profiles."));
    }
    let adapter = |row: &&Value| matches!(row["key"].as_str(), Some("Veritas" | "My harness"));
    let mut pairs = HashSet::new();
    let accounts = people.iter().map(|p| p.id.as_str()).collect::<HashSet<_>>();
    for row in after {
        let project = index(&row["project"])
            .filter(|id| *id < rows(&board["projects"]).len())
            .ok_or_else(bad)?;
        let key = row["key"]
            .as_str()
            .filter(|v| !v.is_empty() && v.encode_utf16().count() <= 64)
            .ok_or_else(bad)?;
        let types = row["types"]
            .as_array()
            .filter(|v| v.len() <= 256)
            .ok_or_else(bad)?;
        let mut seen = HashSet::new();
        if row.as_object().is_none_or(|v| v.len() != 7)
            || !pairs.insert((project, key))
            || (!adapter(&row) && !accounts.contains(key))
            || types.iter().any(|v| {
                index(v).is_none_or(|id| id >= rows(&board["types"]).len() || !seen.insert(id))
            })
            || number(&row["maxOpen"], 0, 999).is_none()
            || !row["suspended"].is_boolean()
            || !row["budgetHold"].is_boolean()
            || row["limits"]
                .as_str()
                .is_none_or(|v| v.encode_utf16().count() > 300)
        {
            return Err(bad());
        }
    }
    if role != "owner"
        && !before
            .iter()
            .filter(adapter)
            .eq(after.iter().filter(adapter))
    {
        return Err(invalid("Only the owner can edit agent profiles."));
    }
    Ok(())
}
