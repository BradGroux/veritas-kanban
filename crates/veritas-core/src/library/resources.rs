use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
};

use regex::Regex;
use serde::Serialize;
use serde_json::{Value, json};
use uuid::Uuid;

use super::{Error, INVALID, array, array_mut, at, length, required, text, uuid};

const LINKS: Error = Error::Invalid("Check Library names and links to references and procedures.");
const MISSING: Error = Error::Invalid("Item unavailable.");
const DUPLICATE: Error = Error::Changed("An active item already uses this name. Rename it first.");
const VERSION: Error = Error::Changed("Keep earlier skill versions unchanged.");

static SKILL_NAME: LazyLock<Regex> =
    LazyLock::new(|| Regex::new("^[a-z0-9]+(-[a-z0-9]+)*$").expect("fixed skill name pattern"));

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct SkillSnapshot {
    pub id: Uuid,
    pub edition: usize,
    pub instructions: String,
}

fn resource(item: &mut Value) -> Result<(), Error> {
    if uuid(&item["id"]).is_none()
        || !matches!(item["kind"].as_str(), Some("Skill" | "Reference"))
        || !length(text(&item["examples"])?, 8_000)
        || !length(text(&item["tests"])?, 8_000)
        || array(item, "references")?
            .iter()
            .any(|id| uuid(id).is_none())
        || array(item, "sops")?.iter().any(|index| at(index).is_none())
        || !item["references"].is_array()
        || !item["sops"].is_array()
    {
        return Err(INVALID);
    }
    for (key, max) in [("name", 120), ("summary", 1024), ("body", 32_000)] {
        item[key] = Value::String(required(&item[key], max)?.to_owned());
    }
    for history in array(item, "versions")? {
        if ["name", "summary", "body", "examples", "tests"]
            .iter()
            .any(|key| !history[*key].is_string())
            || !history["references"].is_array()
            || array(history, "references")?
                .iter()
                .any(|id| uuid(id).is_none())
            || !history["at"]
                .as_i64()
                .is_some_and(|value| value.unsigned_abs() <= 9_007_199_254_740_991)
        {
            return Err(INVALID);
        }
    }
    item.as_object_mut().ok_or(INVALID)?.retain(|key, _| {
        matches!(
            key.as_str(),
            "id" | "kind"
                | "versions"
                | "name"
                | "summary"
                | "body"
                | "examples"
                | "tests"
                | "references"
                | "sops"
        )
    });
    if let Some(versions) = item.get_mut("versions").and_then(Value::as_array_mut) {
        for version in versions {
            version.as_object_mut().ok_or(INVALID)?.retain(|key, _| {
                matches!(
                    key.as_str(),
                    "name" | "summary" | "body" | "examples" | "tests" | "references" | "at"
                )
            });
        }
    }
    Ok(())
}

fn resource_ids(board: &Value) -> impl Iterator<Item = &Value> {
    board["resources"].as_array().into_iter().flatten().chain(
        board["resourceArchive"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|entry| &entry["item"]),
    )
}

pub(super) fn validate(old: &Value, next: &mut Value) -> Result<(), Error> {
    for list in ["templates", "templateArchive"] {
        if let Some(values) = next.get_mut(list).and_then(Value::as_array_mut) {
            for item in values {
                validate_template(item)?;
            }
        }
    }
    if let Some(values) = next.get_mut("resources").and_then(Value::as_array_mut) {
        for item in values {
            resource(item)?;
        }
    }
    if let Some(values) = next
        .get_mut("resourceArchive")
        .and_then(Value::as_array_mut)
    {
        for entry in values {
            if !entry["links"].is_array()
                || array(entry, "links")?.iter().any(|id| uuid(id).is_none())
            {
                return Err(INVALID);
            }
            resource(entry.get_mut("item").ok_or(INVALID)?)?;
            entry
                .as_object_mut()
                .ok_or(INVALID)?
                .retain(|key, _| matches!(key.as_str(), "item" | "links"));
        }
    }

    let items = array(next, "resources")?;
    let reference_ids: HashSet<&str> = items
        .iter()
        .filter(|item| item["kind"] == "Reference")
        .filter_map(|item| item["id"].as_str())
        .collect();
    let procedures = array(next, "sops")?;
    let mut ids = HashSet::new();
    let mut names = HashSet::new();
    for item in items {
        let id = text(&item["id"])?;
        let kind = text(&item["kind"])?;
        let name = text(&item["name"])?;
        if !ids.insert(id) || !names.insert((kind, name.to_lowercase())) {
            return Err(LINKS);
        }
        let sops = array(item, "sops")?;
        let references = array(item, "references")?;
        if kind == "Skill" {
            if !sops.is_empty()
                || !SKILL_NAME.is_match(name)
                || !length(name, 64)
                || name.contains("anthropic")
                || name.contains("claude")
                || text(&item["summary"])?.contains(['<', '>'])
                || references
                    .iter()
                    .any(|ref_id| !reference_ids.contains(ref_id.as_str().unwrap_or_default()))
            {
                return Err(LINKS);
            }
        } else if !references.is_empty()
            || sops
                .iter()
                .any(|index| at(index).is_none_or(|i| i >= procedures.len()))
        {
            return Err(LINKS);
        }
    }
    let earlier: HashMap<_, _> = resource_ids(old)
        .filter(|item| item["kind"] == "Skill")
        .filter_map(|item| uuid(&item["id"]).map(|id| (id, item)))
        .collect();
    for next_item in resource_ids(next).filter(|item| item["kind"] == "Skill") {
        let previous = uuid(&next_item["id"]).and_then(|id| earlier.get(&id).copied());
        let Some(previous) = previous else {
            continue;
        };
        let old_versions = array(previous, "versions")?;
        let versions = array(next_item, "versions")?;
        if !versions.starts_with(old_versions)
            || versions.len().saturating_sub(old_versions.len()) > 1
        {
            return Err(VERSION);
        }
        const EDIT_FIELDS: [&str; 5] = ["name", "summary", "body", "examples", "tests"];
        let changed = EDIT_FIELDS
            .iter()
            .any(|key| previous[*key] != next_item[*key]);
        if versions.len() == old_versions.len() && changed {
            return Err(VERSION);
        }
        if let Some(added) = versions.get(old_versions.len())
            && EDIT_FIELDS
                .into_iter()
                .chain(["references"])
                .any(|key| added[key] != previous[key])
        {
            return Err(VERSION);
        }
    }
    Ok(())
}

fn validate_template(template: &mut Value) -> Result<(), Error> {
    let tuple = template.as_array_mut().ok_or(INVALID)?;
    if tuple.len() < 2 || !tuple[0].is_string() || !tuple[1].is_string() {
        return Err(INVALID);
    }
    for defaults in &mut tuple[2..] {
        for key in ["taskTitle", "description", "days"] {
            text(&defaults[key])?;
        }
        for key in ["projectId", "assignee", "reviewBy"] {
            if !defaults[key]
                .as_i64()
                .is_some_and(|value| (-1..=9_007_199_254_740_991).contains(&value))
            {
                return Err(INVALID);
            }
        }
        at(&defaults["kind"]).ok_or(INVALID)?;
        defaults.as_object_mut().ok_or(INVALID)?.retain(|key, _| {
            matches!(
                key.as_str(),
                "taskTitle"
                    | "projectId"
                    | "kind"
                    | "assignee"
                    | "reviewBy"
                    | "description"
                    | "days"
            )
        });
    }
    Ok(())
}

pub fn archive_resource(board: &mut Value, id: Uuid) -> Result<(), Error> {
    let index = array(board, "resources")?
        .iter()
        .position(|item| uuid(&item["id"]) == Some(id))
        .ok_or(MISSING)?;
    array(board, "resourceArchive")?;
    let items = array_mut(board, "resources")?;
    let removed = items.remove(index);
    let mut incoming = Vec::new();
    for item in items {
        let references = array_mut(item, "references")?;
        let before = references.len();
        references.retain(|reference| uuid(reference) != Some(id));
        if references.len() != before {
            incoming.push(item["id"].clone());
        }
    }
    array_mut(board, "resourceArchive")?.push(json!({"item":removed,"links":incoming}));
    Ok(())
}

pub fn restore_resource(board: &mut Value, id: Uuid) -> Result<(), Error> {
    let index = array(board, "resourceArchive")?
        .iter()
        .position(|entry| uuid(&entry["item"]["id"]) == Some(id))
        .ok_or(MISSING)?;
    let archived = &array(board, "resourceArchive")?[index];
    let item = &archived["item"];
    let name = text(&item["name"])?.to_lowercase();
    if array(board, "resources")?.iter().any(|row| {
        uuid(&row["id"]) == Some(id)
            || (row["kind"] == item["kind"]
                && row["name"]
                    .as_str()
                    .is_some_and(|stored| stored.to_lowercase() == name))
    }) {
        return Err(DUPLICATE);
    }
    let active_ref: HashSet<Uuid> = array(board, "resources")?
        .iter()
        .filter(|row| row["kind"] == "Reference")
        .filter_map(|row| uuid(&row["id"]))
        .collect();
    let prior = array_mut(board, "resourceArchive")?.remove(index);
    let links: HashSet<Uuid> = array(&prior, "links")?.iter().filter_map(uuid).collect();
    let mut item = prior["item"].clone();
    if item["kind"] == "Skill" {
        let wanted: HashSet<Uuid> = array(&item, "references")?
            .iter()
            .filter_map(uuid)
            .collect();
        for saved in array_mut(board, "resourceArchive")? {
            if saved["item"]["kind"] == "Reference"
                && uuid(&saved["item"]["id"]).is_some_and(|reference| wanted.contains(&reference))
            {
                add_link(saved, "links", &item["id"], id)?;
            }
        }
        array_mut(&mut item, "references")?
            .retain(|value| uuid(value).is_some_and(|reference| active_ref.contains(&reference)));
    } else {
        for skill in array_mut(board, "resources")? {
            reconnect(skill, &links, &item["id"], id)?;
        }
        for saved in array_mut(board, "resourceArchive")? {
            reconnect(
                saved.get_mut("item").ok_or(INVALID)?,
                &links,
                &item["id"],
                id,
            )?;
        }
    }
    array_mut(board, "resources")?.push(item);
    Ok(())
}

fn reconnect(
    skill: &mut Value,
    wanted: &HashSet<Uuid>,
    reference: &Value,
    id: Uuid,
) -> Result<(), Error> {
    if skill["kind"] == "Skill" && uuid(&skill["id"]).is_some_and(|id| wanted.contains(&id)) {
        add_link(skill, "references", reference, id)?;
    }
    Ok(())
}

fn add_link(item: &mut Value, field: &str, value: &Value, id: Uuid) -> Result<(), Error> {
    let array = array_mut(item, field)?;
    if !array.iter().any(|item| uuid(item) == Some(id)) {
        array.push(value.clone());
    }
    Ok(())
}

pub fn archive_template(board: &mut Value, index: usize) -> Result<(), Error> {
    if index >= array(board, "templates")?.len() {
        return Err(MISSING);
    }
    array(board, "templateArchive")?;
    let item = array_mut(board, "templates")?.remove(index);
    array_mut(board, "templateArchive")?.push(item);
    Ok(())
}

pub fn restore_template(board: &mut Value, index: usize) -> Result<(), Error> {
    let item = array(board, "templateArchive")?.get(index).ok_or(MISSING)?;
    if array(board, "templates")?
        .iter()
        .any(|template| template[0] == item[0])
    {
        return Err(DUPLICATE);
    }
    let item = array_mut(board, "templateArchive")?.remove(index);
    array_mut(board, "templates")?.push(item);
    Ok(())
}

pub fn template_for_task(board: &Value, index: usize) -> Result<Value, Error> {
    let item = array(board, "templates")?.get(index).ok_or(MISSING)?;
    let title = item[2]["taskTitle"]
        .as_str()
        .filter(|title| !title.is_empty())
        .unwrap_or(text(&item[0])?);
    let project = item[2]["projectId"].as_i64().unwrap_or(-1);
    let available = project >= 0
        && usize::try_from(project)
            .ok()
            .is_some_and(|index| board["projects"].get(index).is_some())
        && !array(board, "archived")?
            .iter()
            .any(|k| k.as_i64() == Some(project));
    Ok(json!({
        "title":title, "checks":text(&item[1])?, "projectId":available.then_some(project),
        "requiresProject":project>=0&&!available,
        "kind":item[2]["kind"].as_i64().unwrap_or(if item[0]=="Fix a bug" {2} else {0}),
        "assignee":item[2]["assignee"].as_i64().unwrap_or(-1),
        "reviewBy":item[2]["reviewBy"].as_i64().unwrap_or(-1),
        "description":item[2]["description"].as_str().unwrap_or_default(),
        "days":item[2]["days"].as_str().unwrap_or_default()
    }))
}

pub fn skill_snapshot(
    board: &Value,
    id: Uuid,
    version: Option<usize>,
) -> Result<SkillSnapshot, Error> {
    let skill = active_skill(board, id)?;
    let versions = array(skill, "versions")?;
    let current = versions.len() + 1;
    let edition = version.unwrap_or(current);
    let selected = if edition == current {
        skill
    } else {
        versions
            .get(edition.checked_sub(1).ok_or(MISSING)?)
            .ok_or(MISSING)?
    };
    Ok(SkillSnapshot {
        id,
        edition,
        instructions: text(&selected["body"])?.to_owned(),
    })
}

pub fn skill_instructions(
    board: &Value,
    id: Uuid,
    version: Option<usize>,
) -> Result<String, Error> {
    Ok(skill_snapshot(board, id, version)?.instructions)
}

/// Preview a previous skill edition without publishing or changing the active skill.
pub fn restore_skill_draft(board: &Value, id: Uuid, version: usize) -> Result<Value, Error> {
    let skill = active_skill(board, id)?;
    let prior = array(skill, "versions")?
        .get(version.checked_sub(1).ok_or(MISSING)?)
        .ok_or(MISSING)?;
    let mut draft = skill.clone();
    for key in ["name", "summary", "body", "examples", "tests", "references"] {
        draft[key] = prior[key].clone();
    }
    Ok(draft)
}

fn active_skill(board: &Value, id: Uuid) -> Result<&Value, Error> {
    array(board, "resources")?
        .iter()
        .find(|item| item["kind"] == "Skill" && uuid(&item["id"]) == Some(id))
        .ok_or(MISSING)
}

pub fn skill_references(board: &Value, id: Uuid) -> Result<Vec<Value>, Error> {
    let skill = active_skill(board, id)?;
    let selected: HashSet<_> = array(skill, "references")?
        .iter()
        .filter_map(uuid)
        .collect();
    Ok(array(board, "resources")?
        .iter()
        .filter(|item| {
            item["kind"] == "Reference"
                && uuid(&item["id"]).is_some_and(|id| selected.contains(&id))
        })
        .cloned()
        .collect())
}

pub fn procedure_references(board: &Value, index: usize) -> Result<Vec<Value>, Error> {
    // Archived references are never offered as an active destination.
    Ok(array(board, "resources")?
        .iter()
        .filter(|item| {
            item["kind"] == "Reference"
                && item["sops"]
                    .as_array()
                    .is_some_and(|links| links.iter().any(|slot| at(slot) == Some(index)))
        })
        .cloned()
        .collect())
}
