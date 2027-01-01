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
    agents: TaskAgentAuthority<'_>,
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
        let allowed = |engine: &Value| {
            role == "owner"
                && matches!(agents, TaskAgentAuthority::Local(routes) if engine.as_str()
                    .is_some_and(|name| routes.iter().any(|route| route == name) && available(new, task, name)))
        };
        let approved_executor = role == "owner"
            && before.is_none()
            && matches!(agents, TaskAgentAuthority::Connection(grant) if task["id"] == grant.task
                && task["p"] == grant.project && task["executor"] == grant.name);
        if !task["executor"].is_null()
            && before.is_none_or(|before| {
                before["executor"] != task["executor"] || before["p"] != task["p"]
            })
            && !approved_executor
            && !allowed(&task["executor"])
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
            && (stopped(task) || assigned.iter().any(|step| !allowed(&step[1])))
        {
            return Err(invalid("Choose an available step helper."));
        }
    }
    Ok(())
}

fn available(board: &Value, task: &Value, engine: &str) -> bool {
    if !matches!(engine, "Veritas" | "My harness")
        || task["s"] == 3
        || ["block", "bin"]
            .iter()
            .any(|field| task[*field].as_str().is_some_and(|s| !s.is_empty()))
        || !rows(&task["procedure"]["allowed"]).is_empty()
    {
        return false;
    }
    helper_limit(board, task, engine, &[]).is_none()
}

pub(crate) fn helper_limit(
    board: &Value,
    task: &Value,
    engine: &str,
    additions: &[Value],
) -> Option<&'static str> {
    let profile = rows(&board["helperProfiles"])
        .iter()
        .find(|profile| profile["project"] == task["p"] && profile["key"] == engine)?;
    if profile["suspended"] == true {
        return Some("Suspended in this project");
    }
    let limit = profile["maxOpen"].as_u64().unwrap_or(0);
    if limit > 0 && !rows(&board["archived"]).contains(&task["p"]) {
        let open = rows(&board["tasks"])
            .iter()
            .chain(additions)
            .filter(|other| {
                other["id"] != task["id"]
                    && other["p"] == task["p"]
                    && other["s"] != 3
                    && other["bin"].as_str().unwrap_or_default().is_empty()
                    && (other["executor"] == engine
                        || rows(&other["checks"])
                            .iter()
                            .any(|check| check[1] != true && check[2] == engine))
            })
            .count();
        if (open as u64) >= limit {
            return Some("At project workload limit");
        }
    }
    (profile["budgetHold"] == true).then_some("Budget on hold")
}

fn stopped(task: &Value) -> bool {
    !task["procedure"].is_null()
        && rows(&task["events"])
            .iter()
            .rev()
            .find_map(|event| match event[3].as_str() {
                Some("step-failed" | "work-cancelled") => Some(true),
                Some("step-retried" | "work-resumed") => Some(false),
                _ => None,
            })
            == Some(true)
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
