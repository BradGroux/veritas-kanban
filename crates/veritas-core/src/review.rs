//! Deterministic independent review rules. Only the authenticated transport
//! chooses the current workspace, reviewer registry and principal. The caller
//! commits all returned round updates together.

mod archive;
pub use archive::valid_archive;
mod exchange;
mod material;
mod panel;
mod responses;
mod rounds;

pub use exchange::{AgentPrincipal, exchange};
pub use material::material;
pub use rounds::{check_completion, command, history_entry, inbox_entry, withdraw_account};

use crate::board::{BoardError, visible_task};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;

const MAX_SAFE: i64 = 9_007_199_254_740_991;

#[derive(Clone, Copy)]
pub struct Context<'a> {
    pub workspace: &'a str,
    pub board: &'a Value,
    pub accounts: &'a [Value],
    pub profiles: &'a [Value],
    pub actor: &'a str,
    pub revision: i64,
    pub now: i64,
}

#[derive(Debug)]
pub struct Update {
    pub reply: Value,
    /// Complete replacement documents. Existing IDs update their row;
    /// a freshly opened round inserts a row with a new sequence.
    pub rounds: Vec<Value>,
}

impl Update {
    fn reply(reply: Value) -> Self {
        Self {
            reply,
            rounds: Vec::new(),
        }
    }
}

impl Context<'_> {
    fn account(&self, identity: &str) -> Option<&Value> {
        self.accounts
            .iter()
            .find(|account| account["id"] == identity)
    }
    fn at_slot(&self, task: &Value, field: &str) -> Option<&str> {
        task[field]
            .as_i64()
            .and_then(|slot| usize::try_from(slot).ok())
            .and_then(|slot| self.accounts.get(slot))
            .and_then(|account| account["id"].as_str())
    }
    fn eligible(&self, identity: &str) -> bool {
        self.account(identity)
            .is_some_and(|account| eligible(text(&account["role"])))
    }
    fn task(&self, task: i64) -> Option<&Value> {
        rows(&self.board["tasks"])
            .iter()
            .find(|row| row["id"] == task)
            .filter(|task| visible_task(self.board, task))
    }
}

fn eligible(role: &str) -> bool {
    matches!(role, "owner" | "admin" | "member" | "reviewer")
}
fn rows(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or(&[])
}
fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}
fn integer(value: &Value) -> Option<i64> {
    value
        .as_i64()
        .filter(|value| (0..=MAX_SAFE).contains(value))
}
fn positive(value: &Value) -> Option<i64> {
    integer(value).filter(|value| *value > 0)
}
fn valid_uuid(value: &str) -> bool {
    value.len() == 36 && Uuid::parse_str(value).is_ok()
}
fn uuid(value: &Value) -> Option<&str> {
    value.as_str().filter(|value| valid_uuid(value))
}
fn normalized(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn expect_keys(input: &Value, required: &[&str], optional: &[&str]) -> bool {
    input.as_object().is_some_and(|fields| {
        required.iter().all(|key| fields.contains_key(*key))
            && fields
                .keys()
                .all(|key| required.contains(&key.as_str()) || optional.contains(&key.as_str()))
    })
}

fn error(status: u16, message: &str) -> BoardError {
    BoardError {
        status,
        message: message.into(),
    }
}
fn invalid(message: &str) -> BoardError {
    error(400, message)
}
fn denied(message: &str) -> BoardError {
    error(403, message)
}
fn conflict(message: &str) -> BoardError {
    error(409, message)
}

fn trim(value: &Value, max: usize) -> Option<&str> {
    value
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty() && value.encode_utf16().count() <= max)
}

fn hash(value: Value) -> String {
    format!("{:x}", Sha256::digest(value.to_string().as_bytes()))
}

fn revision(round: &Value) -> String {
    hash(json!([
        round["id"],
        round["edition"],
        round["question"],
        round["deadline"],
        round["panel"]
    ]))
}

fn new_id(ids: &mut dyn FnMut() -> String) -> Result<String, BoardError> {
    let id = ids();
    if valid_uuid(&id) {
        Ok(id)
    } else {
        Err(error(503, "The review could not be saved. Try again."))
    }
}

fn insert(object: &mut Value, key: &str, value: Value) -> Result<(), BoardError> {
    object
        .as_object_mut()
        .ok_or_else(|| conflict("Review unavailable."))?
        .insert(key.to_owned(), value);
    Ok(())
}

fn add(object: &mut Value, value: Value) -> Result<(), BoardError> {
    object
        .as_array_mut()
        .ok_or_else(|| conflict("Review unavailable."))?
        .push(value);
    Ok(())
}

fn without(value: &Value, omitted: &[&str]) -> Value {
    Value::Object(
        value
            .as_object()
            .into_iter()
            .flat_map(Map::iter)
            .filter(|(key, _)| !omitted.contains(&key.as_str()))
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect(),
    )
}

#[cfg(test)]
mod tests;
