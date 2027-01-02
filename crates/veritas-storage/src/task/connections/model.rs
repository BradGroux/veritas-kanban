use std::collections::BTreeMap;

use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;
use uuid::Uuid;

use super::{INVALID, MAX_NUMBER, TaskError};

pub(crate) const ACTIONS: &[&str] = &[
    "project.summary",
    "task.create",
    "task.update",
    "brief.review",
    "guide.generate",
    "prd.generate",
    "quorum.request",
];

#[derive(Clone)]
pub struct Owner {
    pub id: Uuid,
    pub session: String,
}

#[derive(Clone)]
pub struct Caller {
    pub owner: Owner,
    pub grant: Uuid,
    pub generation: i64,
    pub test_receipt: Option<String>,
    pub pairing: Option<String>,
    pub confirmed: bool,
    /// Set for a lasting key. The session in `owner` is then empty.
    pub key: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Policy {
    pub caller: String,
    pub project: String,
    pub action: String,
    pub edition: String,
    pub fields: Vec<String>,
    pub expires: i64,
    pub max_requests: i64,
    pub max_concurrent: i64,
    pub max_millis: i64,
    pub max_cents: i64,
    pub approval: bool,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

impl Policy {
    pub fn validate(&self, now: i64) -> Result<(), TaskError> {
        if self.extra.iter().any(|(key, value)| match key.as_str() {
            "source" => {
                !matches!(
                    self.action.as_str(),
                    "task.create" | "task.update" | "workflow.start"
                ) || !super::inbound::validate(value, &self.fields)
            }
            "executor" => {
                self.action != "task.create"
                    || !matches!(value.as_str(), Some("Veritas" | "My harness"))
                    || !self.fields.iter().any(|field| field == "executor")
            }
            "hosted" => value != &Value::Bool(true),
            _ => true,
        }) {
            return Err(TaskError::InvalidInput(
                "Choose an available task agent for direct creation requests.",
            ));
        }
        if super::hosted::is(self) && self.action == "demo.record" {
            return Err(TaskError::InvalidInput(
                "Recording is only for apps on this computer.",
            ));
        }
        if super::hosted::is(self) && self.extra.contains_key("source") {
            return Err(TaskError::InvalidInput(
                "Webhooks are only for apps on this computer.",
            ));
        }
        let fields = &self.fields;
        let has = |key: &str| fields.iter().any(|field| field == key);
        if self.expires <= now {
            return Err(super::conflict("Set a future expiry."));
        }
        if has("executor") && !self.extra.contains_key("executor") {
            return Err(TaskError::InvalidInput(
                "Choose an available task agent for direct creation requests.",
            ));
        }
        // An app on another computer keeps its key for days, not minutes.
        let (longest, most) = if super::hosted::is(self) {
            (super::hosted::LONGEST, 1000)
        } else {
            (900_000, 100)
        };
        let common = self.edition == "1"
            && self.max_cents == 0
            && self.expires <= now + longest
            && (1..=most).contains(&self.max_requests)
            && (1..=MAX_NUMBER).contains(&self.max_concurrent)
            && (1..=MAX_NUMBER).contains(&self.max_millis)
            && !self.caller.trim().is_empty()
            && self.caller.encode_utf16().count() <= 128
            && safe_number(&self.project).is_ok();
        let (valid, error) = match self.action.as_str() {
            "project.summary" => (
                !self.approval
                    && self.max_concurrent == 1
                    && self.max_millis <= 15_000
                    && fields == &["revision"],
                "Share only task counts for one project.",
            ),
            "events.read" => (
                self.approval
                    && fields.len() <= 2
                    && fields
                        .iter()
                        .all(|key| matches!(key.as_str(), "task" | "revision")),
                "Choose task number or revision only.",
            ),
            "demo.record" => (
                self.approval
                    && self.max_concurrent == 1
                    && self.max_millis <= 120_000
                    && fields.len() == 4
                    && ["task", "revision", "scene", "theme"].into_iter().all(has),
                "Enable local recording and review each demo request.",
            ),
            "quorum.request" => (
                self.approval
                    && fields.len() == super::quorum::FIELDS.len()
                    && super::quorum::FIELDS.iter().copied().all(has),
                "Allow only the task, revision and review question.",
            ),
            "prd.generate" => (
                self.approval && super::prd::grant(fields),
                "Allow only the fields for this draft type and review each request.",
            ),
            "guide.generate" => (
                self.approval
                    && fields.len() == super::guide::FIELDS.len()
                    && super::guide::FIELDS.iter().copied().all(has),
                "Allow only the fields for this draft type and review each request.",
            ),
            "brief.review" => (
                self.approval
                    && self.max_concurrent == 1
                    && self.max_millis <= 300_000
                    && fields.len() == 3
                    && ["task", "revision", "edition"].into_iter().all(has),
                "Review each brief before sharing it with a worker.",
            ),
            "task.create" | "task.update" | "workflow.start" => (
                self.approval
                    && has("revision")
                    && if self.action != "task.update" {
                        has("title")
                            && fields.iter().all(|key| {
                                matches!(key.as_str(), "title" | "desc" | "revision" | "executor")
                            })
                    } else {
                        has("task")
                            && (has("title") || has("desc"))
                            && fields.iter().all(|key| {
                                matches!(key.as_str(), "title" | "desc" | "revision" | "task")
                            })
                    },
                "Allow only reviewed task proposals for up to 15 minutes.",
            ),
            _ => {
                return Err(TaskError::Board(
                    503,
                    "This connection action is unavailable.".into(),
                ));
            }
        };
        if common && valid {
            Ok(())
        } else {
            Err(TaskError::InvalidInput(error))
        }
    }
}

pub(super) struct Grant {
    pub id: Uuid,
    pub policy: Policy,
    pub state: String,
    pub generation: i64,
    pub used: i64,
    pub cents: i64,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Proposal {
    pub key: String,
    pub project: String,
    pub action: String,
    pub edition: String,
    pub fields: BTreeMap<String, String>,
}

impl Proposal {
    pub fn validate(&mut self, policy: &Policy) -> Result<(), TaskError> {
        self.key = self.key.trim().to_owned();
        if self.key.is_empty()
            || self.key.encode_utf16().count() > 128
            || self
                .fields
                .values()
                .any(|v| v.encode_utf16().count() > 12000)
        {
            return Err(INVALID);
        }
        if self.action == "quorum.request" {
            super::quorum::normalize(&mut self.fields)?;
        }
        if self.action == "prd.generate" {
            super::prd::normalize(&mut self.fields)?;
        }
        if self.action == "guide.generate" {
            super::guide::normalize(&mut self.fields)?;
        }
        let has = |key: &str| self.fields.contains_key(key);
        let integer = |key: &str| self.fields.get(key).is_some_and(|v| safe_number(v).is_ok());
        let shape = integer("revision")
            && match self.action.as_str() {
                #[cfg(test)]
                super::tests::capacity::ACTION => self.fields.len() == 2 && has("text"),
                "demo.record" => {
                    self.fields.len() == 4
                        && integer("task")
                        && self.fields["task"] != "0"
                        && matches!(
                            self.fields.get("scene").map(String::as_str),
                            Some("review" | "skills")
                        )
                        && matches!(
                            self.fields.get("theme").map(String::as_str),
                            Some("light" | "dark")
                        )
                }
                "project.summary" => self.fields.len() == 1,
                "brief.review" => self.fields.len() == 3 && integer("task") && integer("edition"),
                "quorum.request" => self.fields.len() == 3 && integer("task") && has("question"),
                "task.create" | "workflow.start" | "guide.generate" | "prd.generate" => {
                    has("title")
                }
                "task.update" => integer("task") && (has("title") || has("desc")),
                _ => false,
            };
        if !shape {
            return Err(INVALID);
        }
        if let Some(title) = self.fields.get_mut("title") {
            let trimmed = title.trim();
            if trimmed.is_empty() || trimmed.encode_utf16().count() > 500 {
                return Err(INVALID);
            }
            *title = trimmed.to_owned();
        }
        if self.project != policy.project
            || self.action != policy.action
            || self.edition != policy.edition
            || self.fields.keys().any(|key| !policy.fields.contains(key))
            || self.fields.get("executor").is_some_and(|value| {
                policy.extra.get("executor").and_then(Value::as_str) != Some(value.as_str())
            })
        {
            return Err(super::conflict(
                "Review the project, edition, action and fields.",
            ));
        }
        Ok(())
    }
}

pub(super) fn parse<T: DeserializeOwned>(value: Value) -> Result<T, TaskError> {
    serde_json::from_value(value).map_err(|_| INVALID)
}

pub(super) fn safe_number(value: &str) -> Result<i64, TaskError> {
    value
        .parse::<i64>()
        .ok()
        .filter(|n| (0..=MAX_NUMBER).contains(n) && n.to_string() == value)
        .ok_or(INVALID)
}

pub(super) fn page_before(input: &Value) -> Result<i64, TaskError> {
    input.get("before").map_or(Ok(MAX_NUMBER), |value| {
        value
            .as_i64()
            .filter(|n| (0..=MAX_NUMBER).contains(n))
            .ok_or(INVALID)
    })
}

pub(super) fn fingerprint(
    project: &str,
    action: &str,
    edition: &str,
    fields: &BTreeMap<String, String>,
) -> [u8; 32] {
    use sha2::{Digest, Sha256};
    let mut entries: Vec<_> = fields.iter().collect();
    // JavaScript orders strings by UTF-16 code units.
    entries.sort_by(|(a, _), (b, _)| a.encode_utf16().cmp(b.encode_utf16()));
    Sha256::digest(serde_json::json!([project, action, edition, entries]).to_string()).into()
}
