//! A tutorial draft uses only the five facts and audience the Caller supplied.

use super::*;

const SECTIONS: &[(&str, &str, &str)] = &[
    ("setup", "Setup", ""),
    ("step", "Step", ""),
    ("check", "Check", "Expected result — "),
    ("failure", "Failure", "If this happens — "),
    ("recovery", "Recovery", ""),
];

pub(super) const FIELDS: &[&str] = &[
    "title", "revision", "audience", "setup", "step", "check", "failure", "recovery",
];

pub(super) fn normalize(
    fields: &mut std::collections::BTreeMap<String, String>,
) -> Result<(), TaskError> {
    if fields.len() != FIELDS.len() {
        return Err(INVALID);
    }
    for key in FIELDS {
        let value = fields.get_mut(*key).ok_or(INVALID)?;
        let text = if *key == "revision" {
            value.as_str()
        } else {
            value.trim()
        };
        let limit = match *key {
            "audience" => 200,
            "title" => 500,
            _ => 600,
        };
        if text.is_empty() || text.encode_utf16().count() > limit {
            return Err(INVALID);
        }
        *value = text.to_owned();
    }
    Ok(())
}

pub(super) fn preview(fields: &Value) -> Value {
    let audience = fields["audience"].as_str().unwrap_or_default();
    let sections = SECTIONS
        .iter()
        .map(|(key, title, prefix)| {
            json!({
                "title":title,"text":format!("{prefix}{}",fields[*key].as_str().unwrap_or_default())
            })
        })
        .collect::<Vec<_>>();
    let mut blocks = vec![format!("Tutorial for {audience}")];
    blocks.extend(sections.iter().map(|section| {
        format!(
            "{}\n{}",
            section["title"].as_str().unwrap_or_default(),
            section["text"].as_str().unwrap_or_default()
        )
    }));
    json!({"text":blocks.join("\n\n"),"audience":audience,"sections":sections})
}
