use std::collections::BTreeMap;

use super::*;

const COLLECTIONS: &[&str] = &["Onboarding", "Support", "Release"];

pub fn approved_edition(
    board: &Value,
    task: &Value,
    accounts: &[Value],
    now: i64,
) -> Option<usize> {
    if task["decision"] != "Approved" || readiness_issue(board, task, accounts, now).is_some() {
        return None;
    }
    let events = array(&task["events"]);
    let edition = events.iter().rposition(|event| event[3] == "decision")?;
    let event = &events[edition];
    let slot = index(&event[0])?;
    if !event[1]
        .as_str()
        .is_some_and(|label| label == "Approved" || label.starts_with("Approved · "))
        || !accounts.get(slot).is_some_and(reviewer)
        || index(&task["reviewer"]).is_some_and(|reviewer| reviewer != slot)
        || event[5]["product"] != product_version(task)
        || !same(&event[4], &review_evidence(task))
    {
        return None;
    }
    Some(edition)
}

pub fn current_task<'a>(
    board: &'a Value,
    entry: &Value,
    accounts: &[Value],
    now: i64,
) -> Option<&'a Value> {
    let task = task(board, &entry["task"])?;
    (task["p"] == entry["project"]
        && approved_edition(board, task, accounts, now)? == index(&entry["edition"])?)
    .then_some(task)
}

fn curator(board: &Value, project: usize, accounts: &[Value], actor: &str) -> bool {
    let owner = index(&board["projectInfo"][project]["owner"]);
    account(accounts, actor).is_some_and(|account| {
        editor(account)
            && match owner {
                Some(slot) => accounts.get(slot).is_some_and(|owner| owner["id"] == actor),
                None => account["role"] == "owner",
            }
    })
}

fn entries(history: &[Value], project: &Value, collection: &Value) -> BTreeMap<i64, usize> {
    let mut active = BTreeMap::new();
    for (slot, row) in history.iter().enumerate() {
        if &row["project"] != project || &row["collection"] != collection {
            continue;
        }
        let Some(task) = number(&row["task"]) else {
            continue;
        };
        if row["withdraw"] == true {
            active.remove(&task);
        } else {
            if let Some((slot, prior)) =
                index(&row["replaces"]).and_then(|slot| history.get(slot).map(|row| (slot, row)))
                && let Some(prior) = number(&prior["task"])
                && active.get(&prior) == Some(&slot)
            {
                active.remove(&prior);
            }
            active.insert(task, slot);
        }
    }
    active
}

/// Resolve a gallery slot only while it is the active entry for its task.
pub fn active_gallery_entry(board: &Value, slot: usize) -> Option<&Value> {
    let history = board["gallery"].as_array()?;
    let row = history.get(slot)?;
    let task = number(&row["task"])?;
    (entries(history, &row["project"], &row["collection"]).get(&task) == Some(&slot)).then_some(row)
}

/// Validate the persisted entry without replaying historical authorization.
pub fn valid_entry(entry: &Value) -> bool {
    let fields = [
        "actor",
        "at",
        "audience",
        "collection",
        "edition",
        "project",
        "task",
        "withdraw",
    ];
    allowed_fields(entry, &fields, &["replaces"])
        && fields.iter().all(|key| entry.get(key).is_some())
        && ["at", "edition", "task", "project"]
            .iter()
            .all(|key| index(&entry[key]).is_some())
        && entry["actor"].is_string()
        && entry["withdraw"].is_boolean()
        && entry["collection"]
            .as_str()
            .is_some_and(|value| COLLECTIONS.contains(&value))
        && text(&entry["audience"], 120, false)
        && entry
            .get("replaces")
            .is_none_or(|value| entry["withdraw"] == false && index(value).is_some())
}

pub(super) fn validate(
    old: Option<&Value>,
    board: &Value,
    accounts: &[Value],
    actor: &str,
    now: i64,
) -> Result<(), BoardError> {
    let immutable = "Keep gallery history intact.";
    let (history, Some(entry)) = appended(old, board, "gallery", immutable, immutable)? else {
        return Ok(());
    };
    let denied = "Only the project owner can change this collection.";
    let old = old.ok_or_else(|| invalid(denied))?;
    let project = index(&entry["project"]).ok_or_else(|| invalid(denied))?;
    let task = index(&entry["task"]).ok_or_else(|| invalid(denied))? as i64;
    let withdraw = entry["withdraw"].as_bool().ok_or_else(|| invalid(denied))?;
    let replaces = entry.get("replaces").map(index);
    if !valid_entry(entry)
        || entry["actor"] != actor
        || !curator(old, project, accounts, actor)
        || !curator(board, project, accounts, actor)
    {
        return Err(invalid(denied));
    }
    let active = entries(history, &entry["project"], &entry["collection"]);
    let prior = active.get(&task).and_then(|index| history.get(*index));
    if let Some(slot) = replaces.flatten() {
        let current = history.get(slot).and_then(|old| number(&old["task"]));
        if prior.is_some()
            || current.is_none_or(|old| old == task || active.get(&old) != Some(&slot))
        {
            return Err(invalid(
                "Check which entry to replace. The collection changed.",
            ));
        }
    }
    let same_edition = prior.is_some_and(|prior| {
        prior["edition"] == entry["edition"] && prior["audience"] == entry["audience"]
    });
    if withdraw {
        if !same_edition {
            return Err(invalid("Check the current entry before withdrawing it."));
        }
    } else if same_edition
        || current_task(old, entry, accounts, now).is_none()
        || current_task(board, entry, accounts, now).is_none()
    {
        return Err(invalid("Select a new approved edition or audience."));
    }
    Ok(())
}
