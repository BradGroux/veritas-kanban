use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value;
use sha2::{Digest, Sha256};

use super::*;

static SECTIONS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\r?\n\s*\r?\n").unwrap());

fn sections(task: &Value) -> impl Iterator<Item = &str> {
    SECTIONS
        .split(task["output"].as_str().unwrap_or_default())
        .map(str::trim)
        .filter(|section| !section.is_empty())
}

fn images(task: &Value) -> impl Iterator<Item = &Value> {
    array(&task["sources"]).iter().filter(|file| {
        file["name"].as_str().is_some_and(|name| {
            name.rsplit_once('.').is_some_and(|(_, extension)| {
                ["png", "jpg", "jpeg", "webp"]
                    .iter()
                    .any(|candidate| candidate.eq_ignore_ascii_case(extension))
            })
        })
    })
}

fn valid(note: &Value, kind: &str) -> bool {
    let extra: &[&str] = match kind {
        "comment" => &["index", "original"],
        "mark" => &["index", "original", "hash", "x", "y"],
        "reply" => &["replacement"],
        "resolve" | "reopen" => &[],
        "decision" => &["alternatives", "evidence", "tradeoff", "reconsider"],
        _ => return false,
    };
    let good_shape = allowed_fields(
        note,
        &[
            "id", "actor", "at", "edition", "task", "kind", "body", "previous",
        ],
        extra,
    ) && uuid(&note["id"])
        && uuid(&note["actor"])
        && text(&note["body"], 2000, false)
        && ["at", "edition", "task"]
            .iter()
            .all(|key| index(&note[key]).is_some());
    if !good_shape {
        return false;
    }
    let previous = note.get("previous");
    match kind {
        "comment" | "mark" => {
            previous == Some(&Value::Null)
                && index(&note["index"]).is_some()
                && text(&note["original"], 4000, false)
                && (kind != "mark"
                    || (["x", "y"]
                        .iter()
                        .all(|key| index(&note[key]).is_some_and(|value| value <= 100))
                        && note["hash"].as_str().is_some_and(|hash| {
                            hash.len() == 64
                                && hash.bytes().all(|byte| {
                                    byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)
                                })
                        })))
        }
        "decision" => {
            previous.is_some_and(|value| value.is_null() || uuid(value))
                && extra.iter().all(|field| text(&note[field], 2000, false))
        }
        _ => {
            previous.is_some_and(uuid)
                && (kind != "reply" || text(&note["replacement"], 4000, false))
        }
    }
}

/// Validate an existing note's shape without treating it as a new write.
pub fn valid_note(note: &Value) -> bool {
    note["kind"].as_str().is_some_and(|kind| valid(note, kind))
}

pub(super) fn validate(
    old: Option<&Value>,
    board: &Value,
    accounts: &[Value],
    actor: &str,
) -> Result<(), BoardError> {
    let message = "Keep the earlier notes unchanged.";
    let (prior, Some(note)) = appended(old, board, "workNotes", message, message)? else {
        return Ok(());
    };
    let kind = note["kind"].as_str().unwrap_or_default();
    if !valid(note, kind)
        || note["actor"] != actor
        || prior.iter().any(|row| row["id"] == note["id"])
    {
        return Err(invalid("Check the note and its author."));
    }
    let latest = "Open the latest task before saving a note.";
    let old = old.ok_or_else(|| invalid(latest))?;
    let current = task(old, &note["task"])
        .filter(|task| active(old, task))
        .ok_or_else(|| invalid(latest))?;
    let after = task(board, &note["task"])
        .filter(|task| active(board, task))
        .ok_or_else(|| invalid(latest))?;
    if note["edition"] != product_version(current) || !same(current, after) {
        return Err(invalid(latest));
    }
    let slot = accounts
        .iter()
        .position(|account| account["id"] == actor)
        .ok_or_else(|| invalid("Ask the assigned reviewer or an editor."))?;
    let account = &accounts[slot];
    let assigned = reviewer(account)
        && (current["reviewer"] == slot as i64
            || (current["reviewer"] == -1
                && account["role"] == "owner"
                && !accounts
                    .iter()
                    .enumerate()
                    .any(|(index, account)| index != slot && account["role"] != "removed")));
    let editing = editor(account);
    if !assigned && !editing {
        return Err(invalid("Ask the assigned reviewer or an editor."));
    }
    let previous = note["previous"].as_str();
    let last = previous.and_then(|id| prior.iter().find(|row| row["id"] == id));
    if let Some(previous) = previous
        && (last.is_none_or(|last| last["task"] != note["task"])
            || prior.iter().any(|row| row["previous"] == previous))
    {
        return Err(invalid("Review the newer response first."));
    }
    match kind {
        "decision" => {
            if last.is_some_and(|last| last["kind"] != "decision")
                || (!assigned && current["owner"] != slot as i64 && account["role"] != "owner")
            {
                return Err(invalid(
                    "Ask the owner or assigned reviewer to record this decision.",
                ));
            }
        }
        "comment" => {
            if index(&note["index"]).and_then(|position| sections(current).nth(position))
                != note["original"].as_str()
            {
                return Err(invalid("Select a current section."));
            }
        }
        "mark" => {
            let file = index(&note["index"]).and_then(|position| images(current).nth(position));
            if !file.is_some_and(|file| {
                file["name"] == note["original"]
                    && file["bytes"].as_str().is_some_and(|bytes| {
                        note["hash"] == format!("{:x}", Sha256::digest(bytes.as_bytes()))
                    })
            }) {
                return Err(invalid("Select the current image."));
            }
        }
        "reply" => {
            let allowed = last
                .and_then(|last| last["kind"].as_str())
                .is_some_and(|kind| matches!(kind, "comment" | "mark" | "reply" | "reopen"));
            let replacement = note["replacement"].as_str().unwrap_or_default();
            if !editing
                || !allowed
                || (!sections(current).any(|section| section == replacement)
                    && !images(current).any(|file| file["name"] == replacement))
            {
                return Err(invalid("Choose the replacement on the current edition."));
            }
        }
        _ => {
            let expected = if kind == "resolve" {
                "reply"
            } else {
                "resolve"
            };
            if !assigned || !last.is_some_and(|last| last["kind"] == expected) {
                return Err(invalid(
                    "The assigned reviewer must check the latest response.",
                ));
            }
        }
    }
    Ok(())
}
