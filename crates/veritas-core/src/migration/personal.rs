//! Complete personal backup verification for JSON and the VKB2 container.
use std::collections::HashSet;

use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use uuid::Uuid;

use super::*;
mod validate;

const LIMIT: usize = 128 << 20;
const INDEX_LIMIT: usize = 1 << 20;
const INVALID: &str = "Invalid personal backup. Use an intact VERITAS 7 personal backup file.";
const MEDIA: &str = "Invalid recording backup for this board.";

pub struct Recording<'a> {
    pub index: Value,
    pub bytes: &'a [u8],
}

pub struct Backup<'a> {
    pub created: String,
    pub state: Value,
    pub recordings: Vec<Recording<'a>>,
    pub sha256: String,
}

pub fn digest_json(value: &Value) -> String {
    sha256(&json_bytes(value))
}

fn numeric_key(text: &str) -> Option<u32> {
    let number = text.parse::<u32>().ok()?;
    (number < u32::MAX && number.to_string() == text).then_some(number)
}

/// Equivalent to JSON.stringify on parsed JSON, including ECMAScript's
/// compact number formatting and numeric object key order.
pub fn json_bytes(value: &Value) -> Vec<u8> {
    fn encode(value: &Value, out: &mut Vec<u8>) {
        match value {
            Value::Object(object) => {
                out.push(b'{');
                let mut numbers = object
                    .keys()
                    .filter_map(|k| numeric_key(k).map(|n| (n, k)))
                    .collect::<Vec<_>>();
                numbers.sort_by_key(|(n, _)| *n);
                let keys = numbers
                    .into_iter()
                    .map(|(_, key)| key)
                    .chain(object.keys().filter(|key| numeric_key(key).is_none()));
                for (i, key) in keys.enumerate() {
                    if i != 0 {
                        out.push(b',');
                    }
                    serde_json::to_writer(&mut *out, key)
                        .expect("JSON string serialization into memory");
                    out.push(b':');
                    encode(&object[key], out);
                }
                out.push(b'}');
            }
            Value::Array(values) => {
                out.push(b'[');
                for (i, item) in values.iter().enumerate() {
                    if i != 0 {
                        out.push(b',');
                    }
                    encode(item, out);
                }
                out.push(b']');
            }
            Value::Number(number) => {
                let number = number.as_f64().expect("finite JSON number");
                out.extend(ryu_js::Buffer::new().format_finite(number).as_bytes());
            }
            _ => serde_json::to_writer(out, value).expect("JSON serialization into memory"),
        }
    }
    let mut bytes = Vec::new();
    encode(value, &mut bytes);
    bytes
}

fn unpack<'a>(
    raw: &'a [u8],
    limit: usize,
    message: &str,
) -> Result<(&'a [u8], &'a [u8]), BoardError> {
    let header: [u8; 4] = raw
        .get(..4)
        .and_then(|header| header.try_into().ok())
        .ok_or_else(|| invalid(message))?;
    let len = u32::from_be_bytes(header) as usize;
    if len > limit || len > raw.len() - 4 {
        return Err(invalid(message));
    }
    Ok(raw[4..].split_at(len))
}

fn read_recordings<'a>(
    raw: &'a [u8],
    summary: &Value,
    state: &Value,
) -> Result<Vec<Recording<'a>>, BoardError> {
    let (raw_index, mut media) = unpack(raw, INDEX_LIMIT, MEDIA)?;
    let index_value: Value = serde_json::from_slice(raw_index).map_err(|_| invalid(MEDIA))?;
    let files = read_array(&index_value["files"], MEDIA)?;
    if files.is_empty()
        || index_value["version"] != 1
        || index_value["boardId"] != state["workspace"]
        || index(&summary["count"]) != Some(files.len())
        || digest(&summary["sha256"]) != Some(sha256(raw_index).as_str())
        || !validate::safe_keys(&index_value)
    {
        return Err(invalid(MEDIA));
    }
    let tasks: HashSet<_> = state["shared"]["tasks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|task| task["id"].as_i64())
        .collect();
    let mut seen = HashSet::new();
    let mut recordings = Vec::new();
    for file in files {
        let id = digest(&file["id"])
            .filter(|id| seen.insert(*id))
            .ok_or_else(|| invalid(MEDIA))?;
        let size = index(&file["size"])
            .filter(|size| *size > 0 && *size <= media.len())
            .ok_or_else(|| invalid(MEDIA))?;
        let mut task_ids = HashSet::new();
        let uses = read_array(&file["tasks"], MEDIA)?;
        if uses.is_empty()
            || !matches!(file["type"].as_str(), Some("video/webm" | "video/mp4"))
            || !uses.iter().all(|task| {
                task.as_i64().is_some_and(|task| {
                    tasks.contains(&task)
                        && task_ids.insert(task)
                        && validate::guide(&file["guides"][task.to_string()], id)
                })
            })
        {
            return Err(invalid(MEDIA));
        }
        let (bytes, rest) = media.split_at(size);
        if sha256(bytes) != id {
            return Err(invalid(MEDIA));
        }
        media = rest;
        recordings.push(Recording {
            index: file.clone(),
            bytes,
        });
    }
    if !media.is_empty() {
        return Err(invalid(MEDIA));
    }
    Ok(recordings)
}

pub fn read(raw: &[u8]) -> Result<Backup<'_>, BoardError> {
    let (document, media) = if let Some(container) = raw.strip_prefix(b"VKB2") {
        let (document, media) = unpack(container, LIMIT, INVALID)?;
        if media.len() < 4 {
            return Err(invalid(INVALID));
        }
        (document, Some(media))
    } else {
        if raw.len() > LIMIT {
            return Err(invalid("Choose a personal backup up to 128 MiB."));
        }
        (raw, None)
    };
    let mut data: Value = serde_json::from_slice(
        document
            .strip_prefix(&[0xef, 0xbb, 0xbf])
            .unwrap_or(document),
    )
    .map_err(|_| invalid(INVALID))?;
    if data["manifest"]["format"] == "veritas-personal-copy" {
        return Err(invalid(
            "This is a partial copy. Download a personal backup from the original board.",
        ));
    }
    let checksum = digest(&data["sha256"])
        .ok_or_else(|| invalid(INVALID))?
        .to_owned();
    let created = data["created"]
        .as_str()
        .filter(|created| created.parse::<jiff::Timestamp>().is_ok())
        .ok_or_else(|| invalid(INVALID))?
        .to_owned();
    if data["format"] != "veritas-personal-backup"
        || data["version"] != if media.is_some() { 2 } else { 1 }
        || !validate::safe_keys(&data)
    {
        return Err(invalid(INVALID));
    }
    data.as_object_mut()
        .ok_or_else(|| invalid(INVALID))?
        .shift_remove("sha256");
    if sha256(&json_bytes(&data)) != checksum {
        return Err(invalid(INVALID));
    }
    validate::state(&data["state"])?;
    let recordings = match media {
        Some(media) => read_recordings(media, &data["recordings"], &data["state"])?,
        None if data["recordings"].is_null() => Vec::new(),
        None => return Err(invalid(INVALID)),
    };
    let state = data
        .as_object_mut()
        .ok_or_else(|| invalid(INVALID))?
        .shift_remove("state")
        .ok_or_else(|| invalid(INVALID))?;
    Ok(Backup {
        created,
        state,
        recordings,
        sha256: checksum,
    })
}

impl Backup<'_> {
    /// Compute a replacement for a verified, fresh destination. The caller
    /// must compare the current workspace and revision again in its final
    /// transaction and stage media under the unique replacement workspace.
    pub fn restore(
        &self,
        current: &Value,
        expected_workspace: &str,
        expected_revision: i64,
        new_workspace: Uuid,
        now: i64,
    ) -> Result<Value, BoardError> {
        if current["workspace"] != expected_workspace || current["revision"] != expected_revision {
            return Err(invalid("The board changed. Reload and try again."));
        }
        let occupied = |value: &Value| value.as_array().is_some_and(|items| !items.is_empty());
        if current["personal"] != true
            || current["revision"] != 1
            || occupied(&current["shared"]["tasks"])
            || occupied(&current["journal"])
            || !current["restoredAt"].is_null()
            || self.state["workspace"] == new_workspace.to_string()
            || current["workspace"] == new_workspace.to_string()
        {
            return Err(invalid(
                "Use a fresh personal board. Existing data will be preserved.",
            ));
        }
        let mut replacement = self.state.clone();
        replacement["workspace"] = json!(new_workspace);
        replacement["restoredAt"] = json!(now);
        crate::settings::pause(&mut replacement["shared"], None);
        Ok(replacement)
    }
}
