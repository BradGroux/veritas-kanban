//! Append-only work notes, gallery editions, and delivery records.

mod gallery;
mod manual;
mod notes;

use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::Value;

use crate::{
    board::BoardError,
    planning::{product_version, review_evidence},
};

pub use gallery::{active_gallery_entry, approved_edition, current_task, valid_entry};
pub use manual::{received, snapshot, valid_history};
pub use notes::valid_note;

const MAX_SAFE: i64 = 9_007_199_254_740_991;
const MAX_RECORDS: usize = 5_000;

pub fn validate(
    old: Option<&Value>,
    board: &Value,
    accounts: &[Value],
    actor: &str,
) -> Result<(), BoardError> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .try_into()
        .unwrap_or(i64::MAX);
    validate_at(old, board, accounts, actor, now)
}

pub fn validate_at(
    old: Option<&Value>,
    board: &Value,
    accounts: &[Value],
    actor: &str,
    now: i64,
) -> Result<(), BoardError> {
    notes::validate(old, board, accounts, actor)?;
    gallery::validate(old, board, accounts, actor, now)?;
    manual::validate(old, board, accounts, actor, now)
}

/// A draft edit or reopened task loses the earlier decision. Its recorded
/// approval stays in the task history for later comparison.
pub fn invalidate_decisions(old: Option<&Value>, board: &mut Value) {
    use std::collections::BTreeMap;

    let prior: BTreeMap<_, _> = old
        .into_iter()
        .flat_map(|board| array(&board["tasks"]))
        .filter_map(|task| Some((task["id"].as_i64()?, task)))
        .collect();
    let Some(tasks) = board.get_mut("tasks").and_then(Value::as_array_mut) else {
        return;
    };
    for task in tasks {
        let Some(before) = task["id"].as_i64().and_then(|id| prior.get(&id)) else {
            continue;
        };
        if matches!(
            task["decision"].as_str(),
            Some("Approved" | "Changes requested")
        ) && task["decision"] == before["decision"]
            && task["s"] != 3
            && (before["s"] == 3 || !same(&review_evidence(before), &review_evidence(task)))
        {
            task["decision"] = Value::String("Earlier decision · review updated work".into());
        }
    }
}

fn invalid(message: impl Into<String>) -> BoardError {
    BoardError {
        status: 400,
        message: message.into(),
    }
}

fn array(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or(&[])
}

/// The browser binds decisions and append-only rows to their serialized fields.
fn same(first: &Value, second: &Value) -> bool {
    match (first, second) {
        (Value::Object(a), Value::Object(b)) => {
            a.len() == b.len()
                && a.iter()
                    .zip(b)
                    .all(|((key, v), (other, w))| key == other && same(v, w))
        }
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(v, w)| same(v, w))
        }
        _ => first == second,
    }
}

fn text(value: &Value, max: usize, blank: bool) -> bool {
    value.as_str().is_some_and(|text| {
        text.encode_utf16().count() <= max && (blank || !text.trim().is_empty())
    })
}

fn number(value: &Value) -> Option<i64> {
    value
        .as_i64()
        .filter(|n| (-MAX_SAFE..=MAX_SAFE).contains(n))
}

fn index(value: &Value) -> Option<usize> {
    number(value).and_then(|number| usize::try_from(number).ok())
}

fn uuid(value: &Value) -> bool {
    value.as_str().is_some_and(|text| {
        text.len() == 36
            && text.bytes().enumerate().all(|(offset, byte)| {
                if matches!(offset, 8 | 13 | 18 | 23) {
                    byte == b'-'
                } else {
                    byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)
                }
            })
    })
}

fn history<'a>(
    board: Option<&'a Value>,
    key: &str,
    message: &str,
) -> Result<&'a [Value], BoardError> {
    match board.and_then(|value| value.get(key)) {
        None => Ok(&[]),
        Some(value) => value
            .as_array()
            .map(Vec::as_slice)
            .ok_or_else(|| invalid(message)),
    }
}

fn appended<'a>(
    old: Option<&'a Value>,
    board: &'a Value,
    key: &str,
    immutable: &str,
    capped: &str,
) -> Result<(&'a [Value], Option<&'a Value>), BoardError> {
    let before = history(old, key, immutable)?;
    let after = history(Some(board), key, immutable)?;
    if after.len() < before.len()
        || after.len() > before.len() + 1
        || !before
            .iter()
            .zip(after)
            .all(|(before, after)| same(before, after))
    {
        return Err(invalid(immutable));
    }
    if after.len() > MAX_RECORDS {
        return Err(invalid(capped));
    }
    Ok((before, after.get(before.len())))
}

fn allowed_fields(value: &Value, common: &[&str], extra: &[&str]) -> bool {
    value.as_object().is_some_and(|map| {
        map.keys()
            .all(|key| common.contains(&key.as_str()) || extra.contains(&key.as_str()))
    })
}

fn account<'a>(accounts: &'a [Value], actor: &str) -> Option<&'a Value> {
    accounts.iter().find(|account| account["id"] == actor)
}

fn editor(account: &Value) -> bool {
    matches!(account["role"].as_str(), Some("owner" | "admin" | "member"))
}

fn reviewer(account: &Value) -> bool {
    editor(account) || account["role"] == "reviewer"
}

fn task<'a>(board: &'a Value, id: &Value) -> Option<&'a Value> {
    array(&board["tasks"]).iter().find(|task| &task["id"] == id)
}

fn active(board: &Value, task: &Value) -> bool {
    crate::board::visible_task(board, task) && task["bin"].as_str().is_none_or(str::is_empty)
}

fn readiness_issue(board: &Value, task: &Value, accounts: &[Value], now: i64) -> Option<String> {
    if !active(board, task)
        || task["s"] != 3
        || task["block"].as_str().is_some_and(|text| !text.is_empty())
    {
        return Some("Finish the task first.".into());
    }
    if product_version(task) == 0 {
        return Some("Add a work product.".into());
    }
    if array(&task["checks"])
        .iter()
        .any(|step| !step[1].as_bool().unwrap_or(false))
    {
        return Some("Finish the checklist.".into());
    }
    let approval = task["gate"]["approval"] == true;
    if task["decision"] == "Changes requested" || (approval && task["decision"] != "Approved") {
        return Some("Review the latest work.".into());
    }
    if approval
        && (task["owner"] == task["reviewer"]
            || !index(&task["reviewer"])
                .and_then(|slot| accounts.get(slot))
                .is_some_and(reviewer))
    {
        return Some("An editor must assign an active reviewer other than the owner.".into());
    }
    crate::planning::proof_issue_at(board, task, accounts, now)
}

#[cfg(test)]
mod tests;
