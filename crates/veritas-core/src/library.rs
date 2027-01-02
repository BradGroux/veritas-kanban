//! Library records and the exact editions consumed by tasks and worked examples.
mod automation;
mod procedures;
mod resources;
pub mod trial;

pub(crate) use automation::workflow_label;
pub use automation::{compile_workflow, valid_workflow_record, workflow_edition};
pub use procedures::{
    fill_recipe, import_procedure, procedure_snapshot, recipe_fields, recipe_from, restore_action,
};
pub use resources::{
    SkillSnapshot, archive_resource, archive_template, procedure_references, restore_resource,
    restore_skill_draft, restore_template, skill_instructions, skill_references, skill_snapshot,
    template_for_task,
};

use serde_json::Value;
use std::fmt;

#[derive(Clone, Copy)]
pub struct Actor<'a> {
    pub id: &'a str,
    pub slot: i64,
    pub role: &'a str,
}

#[derive(Debug, Eq, PartialEq)]
pub enum Error {
    Invalid(&'static str),
    Changed(&'static str),
    Denied(&'static str),
    Input(String),
}

impl fmt::Display for Error {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Invalid(text) | Self::Changed(text) | Self::Denied(text) => {
                formatter.write_str(text)
            }
            Self::Input(text) => formatter.write_str(text),
        }
    }
}

impl std::error::Error for Error {}

impl Error {
    pub fn status(&self) -> u16 {
        match self {
            Self::Invalid(_) | Self::Input(_) => 400,
            Self::Changed(_) => 409,
            Self::Denied(_) => 403,
        }
    }
}

const INVALID: Error = Error::Invalid("Check the Library record.");

pub fn validate(old: Option<&Value>, next: &mut Value, actor: Actor<'_>) -> Result<(), Error> {
    let empty = Value::Null;
    let previous = old.unwrap_or(&empty);
    for key in [
        "sops",
        "actions",
        "removedActions",
        "resources",
        "resourceArchive",
        "templates",
        "templateArchive",
        "workflows",
    ] {
        array(next, key)?;
        if matches!(actor.role, "viewer" | "reviewer") && previous.get(key) != next.get(key) {
            return Err(Error::Denied(if key == "workflows" {
                "Workflow editing is unavailable."
            } else {
                "Editing access required."
            }));
        }
    }
    procedures::normalize(next)?;
    resources::validate(previous, next)?;
    automation::validate(previous, next)?;
    procedures::validate(old, next, actor)?;
    Ok(())
}

fn array<'a>(object: &'a Value, key: &str) -> Result<&'a [Value], Error> {
    object.get(key).map_or(Ok(&[]), |value| {
        value.as_array().map(Vec::as_slice).ok_or(INVALID)
    })
}

fn array_mut<'a>(object: &'a mut Value, key: &str) -> Result<&'a mut Vec<Value>, Error> {
    object
        .as_object_mut()
        .ok_or(INVALID)?
        .entry(key.to_owned())
        .or_insert_with(|| Value::Array(Vec::new()))
        .as_array_mut()
        .ok_or(INVALID)
}

fn at(value: &Value) -> Option<usize> {
    usize::try_from(value.as_u64().filter(|n| *n <= 9_007_199_254_740_991)?).ok()
}

fn trim(text: &str) -> &str {
    text.trim_matches(|character: char| {
        (character.is_whitespace() && character != '\u{85}') || character == '\u{feff}'
    })
}

fn length(text: &str, limit: usize) -> bool {
    text.encode_utf16().count() <= limit
}

fn text(value: &Value) -> Result<&str, Error> {
    value.as_str().ok_or(INVALID)
}

fn required(value: &Value, limit: usize) -> Result<&str, Error> {
    let text = trim(text(value)?);
    if text.is_empty() || !length(text, limit) {
        Err(INVALID)
    } else {
        Ok(text)
    }
}

fn uuid(value: &Value) -> Option<uuid::Uuid> {
    let string = value.as_str()?;
    if string.len() != 36 {
        return None;
    }
    let id = uuid::Uuid::parse_str(string).ok()?;
    if id.is_nil()
        || id.is_max()
        || (id.get_variant() == uuid::Variant::RFC4122 && (1..=8).contains(&id.get_version_num()))
    {
        Some(id)
    } else {
        None
    }
}

#[cfg(test)]
mod tests;
