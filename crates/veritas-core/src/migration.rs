//! Offline data readers. These functions produce checked plans for an explicit
//! destination. They have no filesystem, identity, provider or write access.
use std::collections::HashSet;

use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::board::BoardError;
pub mod issues;
pub mod legacy;
pub mod personal;
pub mod portable;

const MAX_SAFE: i64 = 9_007_199_254_740_991;
pub const MIGRATION_LIMIT: usize = 64 << 20;

fn invalid(message: &str) -> BoardError {
    BoardError {
        status: 400,
        message: message.into(),
    }
}

fn read_array<'a>(value: &'a Value, message: &str) -> Result<&'a [Value], BoardError> {
    value
        .as_array()
        .map(Vec::as_slice)
        .ok_or_else(|| invalid(message))
}

fn array_mut<'a>(value: &'a mut Value, message: &str) -> Result<&'a mut Vec<Value>, BoardError> {
    value.as_array_mut().ok_or_else(|| invalid(message))
}

fn optional_list(value: &Value) -> Result<&[Value], BoardError> {
    if value.is_null() {
        Ok(&[])
    } else {
        read_array(value, "Check the 6.4 task export.")
    }
}

fn pleasant(value: &Value) -> Option<&str> {
    value
        .as_str()
        .filter(|text| !text.trim().is_empty() && !text.contains('\0'))
}

fn index(value: &Value) -> Option<usize> {
    let n = value.as_i64()?;
    (0..=MAX_SAFE)
        .contains(&n)
        .then(|| usize::try_from(n).ok())
        .flatten()
}

fn fresh_id(next: &mut i64) -> Result<i64, BoardError> {
    *next = next
        .checked_add(1)
        .filter(|n| *n <= MAX_SAFE)
        .ok_or_else(|| invalid("Workspace has reached its task ID limit."))?;
    Ok(*next)
}

fn max_id(board: &Value) -> Result<i64, BoardError> {
    let tasks = read_array(&board["tasks"], "Check the destination tasks.")?;
    Ok(tasks
        .iter()
        .filter_map(|task| task["id"].as_i64())
        .max()
        .unwrap_or(0))
}

fn type_slot(board: &mut Value, label: &str) -> Result<usize, BoardError> {
    let types = array_mut(&mut board["types"], "Check the destination types.")?;
    let lower = label.to_lowercase();
    if let Some(index) = types.iter().position(|name| {
        name.as_str()
            .is_some_and(|name| name.to_lowercase() == lower)
    }) {
        return Ok(index);
    }
    let next = types.len();
    types.push(json!(label));
    if let Some(order) = board.get_mut("order") {
        array_mut(order, "Check the destination type order.")?.push(json!(next));
    }
    Ok(next)
}

fn sha256(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

fn digest(value: &Value) -> Option<&str> {
    value.as_str().filter(|value| {
        value.len() == 64
            && value
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    })
}

fn legacy_id(id: &str) -> bool {
    id.strip_prefix("task_").is_some_and(|id| {
        !id.is_empty()
            && id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    })
}

/// Check immutable original identities independently from the trusted or local
/// transfer manifest. Existing tasks cannot gain, lose or replace provenance.
pub fn validate_provenance(old: Option<&Value>, next: &Value) -> Result<(), BoardError> {
    let message = "Task links cannot change.";
    let mut prior = std::collections::HashMap::new();
    if let Some(old) = old {
        for task in read_array(&old["tasks"], message)? {
            prior.insert(task["id"].as_i64(), task);
        }
    }
    let mut legacy = HashSet::new();
    let mut transfers = HashSet::new();
    for task in read_array(&next["tasks"], message)? {
        if let Some(previous) = prior.get(&task["id"].as_i64())
            && ["legacyId", "transferKey"]
                .iter()
                .any(|key| previous.get(key) != task.get(key))
        {
            return Err(invalid(message));
        }
        if let Some(value) = task.get("legacyId") {
            let id = value
                .as_str()
                .filter(|id| legacy_id(id))
                .ok_or_else(|| invalid(message))?;
            if !legacy.insert(id) {
                return Err(invalid("Duplicate task link."));
            }
        }
        if let Some(value) = task.get("transferKey") {
            let key = value.as_str().ok_or_else(|| invalid(message))?;
            let parts: Value = serde_json::from_str(key).map_err(|_| invalid(message))?;
            let ids = read_array(&parts, message)?;
            if ids.len() != 2
                || pleasant(&ids[0]).is_none()
                || index(&ids[1]).is_none()
                || personal::json_bytes(&parts) != key.as_bytes()
            {
                return Err(invalid(message));
            }
            if !transfers.insert(key) {
                return Err(invalid("Duplicate task link."));
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
