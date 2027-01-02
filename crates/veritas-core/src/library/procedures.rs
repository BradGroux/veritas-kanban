use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
};

use regex::Regex;
use serde_json::{Value, json};

use super::{Actor, Error, INVALID, array, array_mut, at, length, text, trim};

const BAD_IMPORT: Error = Error::Invalid("Choose a valid Veritas playbook JSON file up to 1 MB.");
const MISSING: Error = Error::Invalid("Choose an active procedure.");
const CHANGED: Error = Error::Invalid("Preview the current procedure before starting a task.");
const OMITTED: &str = "Unavailable actions omitted · ";

fn default_actions() -> Vec<Value> {
    vec![
        json!({"name":"Project records","usage":"Read the chosen project’s task titles and status."}),
        json!({"name":"Knowledge base","usage":"Look up a policy by reference when a requirement is unclear."}),
        json!({"name":"Checklist validator","usage":"Check required fields before returning the report."}),
    ]
}

fn starters() -> Vec<Value> {
    vec![
        json!({"name":"Release a patch","owner":0,"kind":2,"purpose":"Ship a verified fix and keep a rollback path.","steps":[
            "Run the regression test on the release build.",
            "Record the previous version and rollback command.",
            "Deploy the patch and check the affected workflow.",
            "Record the version and verification result.",
        ]}),
        json!({"name":"Review launch pricing","owner":0,"kind":0,"purpose":"Make sure customers pay the price shown on the launch page.","steps":[
            "Get the approved rates from finance.",
            "Compare monthly and annual rates on staging.",
            "Test both totals at checkout.",
            "Record the results for the launch owner.",
        ]}),
        json!({
            "agent":true,"name":"Check a release brief","owner":0,"kind":2,
            "trigger":"A release owner requests a readiness check.",
            "scope":"Read the chosen project and supplied brief. Never edit tasks or publish.",
            "purpose":"Identify missing verification evidence before review.",
            "success":"Every release requirement has a source or is flagged for review.",
            "inputs":"Project ID, release version, brief and required checks.",
            "tools":[0,1],
            "steps":[
                "Read the brief and match each requirement to a project record.",
                "  IF an item is unclear THEN look up the cited policy.",
                "  IF the source is unavailable THEN mark the item unresolved.",
                "Return the findings to the release owner.",
            ],
            "limits":"Read only. Omit customer data and never infer an approval.",
            "exceptions":"Retry a timed-out read once. Stop immediately on access denial.",
            "escalation":"Return unresolved checks to the release owner before sign-off.",
            "records":"Log action → observation → feedback for each requirement in the project record. Keep for 30 days.",
            "schema":"{\n  \"type\": \"object\",\n  \"properties\": {\n    \"version\": {\n      \"type\": \"string\"\n    },\n    \"unresolved\": {\n      \"type\": \"array\",\n      \"items\": {\n        \"type\": \"string\"\n      }\n    }\n  },\n  \"required\": [\n    \"version\",\n    \"unresolved\"\n  ],\n  \"additionalProperties\": false\n}"
        }),
    ]
}

fn normalize_tool(tool: &mut Value) -> Result<(), Error> {
    text(&tool["name"])?;
    text(&tool["usage"])?;
    for key in ["inputs", "output", "limits", "failure"] {
        if let Some(value) = tool.get(key)
            && !length(text(value)?, 4000)
        {
            return Err(INVALID);
        }
    }
    if tool.get("effect").is_some()
        && !matches!(
            tool["effect"].as_str(),
            Some("Read only" | "Create or update" | "Send or publish" | "Delete")
        )
        || tool.get("approval").is_some()
            && !matches!(
                tool["approval"].as_str(),
                Some("Ask before each use" | "No approval for reads")
            )
    {
        return Err(INVALID);
    }
    if (tool.get("runner").is_some() && tool["runner"] != "checklist.open")
        || ((tool.get("runner").is_some() || tool["approval"] == "No approval for reads")
            && tool["effect"] != "Read only")
    {
        return Err(Error::Invalid(
            "The checklist worker requires a read-only action.",
        ));
    }
    tool.as_object_mut().ok_or(INVALID)?.retain(|key, _| {
        matches!(
            key.as_str(),
            "name"
                | "usage"
                | "effect"
                | "approval"
                | "runner"
                | "inputs"
                | "output"
                | "limits"
                | "failure"
        )
    });
    Ok(())
}

fn normalize_snapshot(snapshot: &mut Value) -> Result<(), Error> {
    text(&snapshot["name"])?;
    if !snapshot["steps"].is_array()
        || array(snapshot, "steps")?
            .iter()
            .any(|step| !step.is_string())
        || array(snapshot, "tools")?
            .iter()
            .any(|slot| at(slot).is_none())
        || ["kind", "version"]
            .iter()
            .any(|key| snapshot.get(*key).is_some_and(|value| at(value).is_none()))
        || snapshot.get("owner").is_some_and(|value| {
            !value
                .as_i64()
                .is_some_and(|slot| (-1..=9_007_199_254_740_991).contains(&slot))
        })
    {
        return Err(INVALID);
    }
    let missing = array(snapshot, "missingActions")?;
    if missing.len() > 100
        || missing
            .iter()
            .any(|name| name.as_str().is_none_or(|name| trim(name).is_empty()))
    {
        return Err(INVALID);
    }
    if let Some(allowed) = snapshot.get_mut("allowed") {
        for action in allowed.as_array_mut().ok_or(INVALID)? {
            normalize_tool(action)?;
        }
    }
    Ok(())
}

pub(super) fn normalize(board: &mut Value) -> Result<(), Error> {
    if let Some(actions) = board.get_mut("actions") {
        for action in actions.as_array_mut().ok_or(INVALID)? {
            normalize_tool(action)?;
        }
    }
    if let Some(sops) = board.get_mut("sops") {
        for sop in sops.as_array_mut().ok_or(INVALID)? {
            normalize_snapshot(sop)?;
            if let Some(history) = sop.get_mut("history") {
                for edition in history.as_array_mut().ok_or(INVALID)? {
                    normalize_snapshot(edition)?;
                }
            }
        }
    }
    if let Some(tasks) = board.get_mut("tasks") {
        for task in tasks.as_array_mut().ok_or(INVALID)? {
            if let Some(snapshot) = task.get_mut("procedure") {
                normalize_snapshot(snapshot)?;
            }
        }
    }
    Ok(())
}

fn edition(procedure: &Value) -> Result<Value, Error> {
    let mut next = procedure.as_object().cloned().ok_or(INVALID)?;
    next.remove("history");
    Ok(Value::Object(next))
}

fn missing_actions(procedure: &Value) -> Result<Vec<String>, Error> {
    let entries = array(procedure, "missingActions")?;
    if !entries.is_empty() {
        return entries
            .iter()
            .map(|value| text(value).map(str::to_owned))
            .collect();
    }
    Ok(procedure["limits"]
        .as_str()
        .unwrap_or_default()
        .split('\n')
        .filter_map(|line| line.strip_prefix(OMITTED).map(str::to_owned))
        .collect())
}

fn tool_slots(procedure: &Value) -> Result<Vec<usize>, Error> {
    array(procedure, "tools")?
        .iter()
        .map(|value| at(value).ok_or(INVALID))
        .collect()
}

fn procedure_problem(
    procedure: &Value,
    actions: &[Value],
    removed: &HashSet<usize>,
) -> Result<(), Error> {
    if procedure.is_null() || procedure["retired"] == true {
        return Err(MISSING);
    }
    if !missing_actions(procedure)?.is_empty() {
        return Err(Error::Invalid(
            "Edit this SOP to review the missing actions before starting work.",
        ));
    }
    if tool_slots(procedure)?
        .iter()
        .enumerate()
        .any(|(index, slot)| {
            removed.contains(slot)
                || actions.get(*slot).is_none()
                || (procedure.get("allowed").is_some()
                    && procedure["allowed"].get(index) != actions.get(*slot))
        })
    {
        return Err(Error::Invalid(
            "An action changed or was removed. Review the SOP and publish a new edition first.",
        ));
    }
    Ok(())
}

fn removed_slots(board: &Value) -> Result<HashSet<usize>, Error> {
    let entries = array(board, "removedActions")?;
    let result = entries
        .iter()
        .map(|item| at(item).ok_or(INVALID))
        .collect::<Result<HashSet<_>, _>>()?;
    if result.len() != entries.len() {
        return Err(Error::Invalid(
            "Check action records and duplicate active names.",
        ));
    }
    Ok(result)
}

pub(super) fn validate(old: Option<&Value>, board: &Value, actor: Actor<'_>) -> Result<(), Error> {
    let empty = Value::Null;
    let previous = old.unwrap_or(&empty);
    let defaults = if old.is_some() && previous.get("sops").is_none() {
        starters()
    } else {
        Vec::new()
    };
    let old_actions = array(previous, "actions")?;
    let actions = array(board, "actions")?;
    if !actions.starts_with(old_actions) {
        return Err(Error::Invalid(
            "Keep existing actions unchanged for published procedures.",
        ));
    }
    let removed = removed_slots(board)?;
    let restored = removed_slots(previous)?;
    if removed.iter().any(|slot| actions.get(*slot).is_none())
        || restored
            .difference(&removed)
            .any(|index| duplicate_action(actions, &removed, *index))
    {
        return Err(Error::Invalid(
            "Check action records and duplicate active names.",
        ));
    }

    let prior = array(previous, "sops")?;
    let list = array(board, "sops")?;
    if list.len() < prior.len() {
        return Err(Error::Invalid("Retire a procedure to keep its history."));
    }
    for (index, next) in list.iter().enumerate() {
        let before = prior.get(index).or_else(|| {
            (at(&next["version"]) == Some(2))
                .then(|| defaults.get(index))
                .flatten()
        });
        if before == Some(next) {
            continue;
        }
        let next_history = array(next, "history")?;
        if previous.get("sops").is_none()
            && at(&next["version"]).unwrap_or(0) == 0
            && next["author"].is_null()
            && next_history.is_empty()
        {
            continue;
        }
        let mut history = Vec::new();
        let version = if let Some(previous) = before {
            history.extend_from_slice(array(previous, "history")?);
            history.push(edition(previous)?);
            at(&previous["version"]).unwrap_or(1).saturating_add(1)
        } else {
            1
        };
        if next_history != history || at(&next["version"]) != Some(version) {
            return Err(Error::Invalid(
                "Publish the next version without changing earlier versions.",
            ));
        }
        if next["author"].as_str() != Some(actor.id)
            || next["change"]
                .as_str()
                .is_none_or(|value| trim(value).is_empty())
        {
            return Err(Error::Invalid("Record the publisher and change summary."));
        }
        let steps = steps(next)?;
        if trim(text(&next["name"])?).is_empty() || !steps.iter().any(|line| !trim(line).is_empty())
        {
            return Err(Error::Invalid("Enter a procedure name and step."));
        }
        let retired = next["retired"] == true;
        if !retired && next["agent"] != true && steps.iter().any(|line| recipe_step(line)) {
            recipe_fields(&steps)?;
        }
        if retired && before.is_none_or(|value| value["retired"] == true) {
            return Err(Error::Invalid("Retire an active procedure."));
        }
        let slots = tool_slots(next)?;
        let allowed = array(next, "allowed")?;
        if slots.len() != allowed.len()
            || slots.iter().enumerate().any(|(i, slot)| {
                (!retired && removed.contains(slot)) || actions.get(*slot) != allowed.get(i)
            })
        {
            return Err(Error::Invalid(
                "Review the allowed actions before publishing.",
            ));
        }
    }

    // The Node schema checks both current and historical action slots.
    for item in list
        .iter()
        .flat_map(|row| std::iter::once(row).chain(row["history"].as_array().into_iter().flatten()))
    {
        if tool_slots(item)?
            .iter()
            .any(|slot| actions.get(*slot).is_none())
        {
            return Err(INVALID);
        }
    }
    let old_tasks: HashMap<_, _> = array(previous, "tasks")?
        .iter()
        .filter_map(|task| at(&task["id"]).map(|id| (id, task)))
        .collect();
    for task in array(board, "tasks")? {
        let earlier = old_tasks.get(&at(&task["id"]).ok_or(INVALID)?).copied();
        validate_manual_transition(earlier, task, actor.slot)?;
        if let Some(earlier) = earlier {
            if task.get("procedure") != earlier.get("procedure") {
                return Err(Error::Invalid(
                    "The original procedure is fixed for this task.",
                ));
            }
            continue;
        }
        let Some(index) = task["procedure"]
            .get("libraryIndex")
            .filter(|value| !value.is_null())
        else {
            continue;
        };
        let index = at(index).ok_or(CHANGED)?;
        let current = list.get(index).ok_or(MISSING)?;
        procedure_problem(current, actions, &removed)?;
        let snap = &task["procedure"];
        let mut record = snap.as_object().cloned().ok_or(CHANGED)?;
        for key in ["libraryIndex", "ownerName", "allowed"] {
            record.remove(key);
        }
        let mut original = edition(current)?.as_object().cloned().ok_or(CHANGED)?;
        original.remove("allowed");
        original.remove("ownerName");
        let allowed: Vec<_> = tool_slots(current)?
            .iter()
            .filter_map(|slot| actions.get(*slot).cloned())
            .collect();
        if record != original || snap.get("allowed") != Some(&Value::Array(allowed)) {
            return Err(CHANGED);
        }
    }
    Ok(())
}

fn duplicate_action(actions: &[Value], removed: &HashSet<usize>, index: usize) -> bool {
    actions
        .get(index)
        .and_then(|action| action["name"].as_str())
        .is_some_and(|name| {
            actions.iter().enumerate().any(|(slot, item)| {
                slot != index
                    && !removed.contains(&slot)
                    && item["name"]
                        .as_str()
                        .is_some_and(|next| next.to_lowercase() == name.to_lowercase())
            })
        })
}

pub fn restore_action(board: &mut Value, index: usize) -> Result<(), Error> {
    let removed = removed_slots(board)?;
    let actions = array(board, "actions")?;
    if actions.get(index).is_none() || !removed.contains(&index) {
        return Err(Error::Invalid("Archived action unavailable."));
    }
    if duplicate_action(actions, &removed, index) {
        return Err(Error::Changed(
            "An active item already uses this name. Rename it first.",
        ));
    }
    array_mut(board, "removedActions")?.retain(|value| at(value) != Some(index));
    Ok(())
}

pub fn procedure_snapshot(board: &Value, index: usize) -> Result<Value, Error> {
    let defaults = starters();
    let list = if board.get("sops").is_some() {
        array(board, "sops")?
    } else {
        &defaults
    };
    let default_tools = default_actions();
    let actions = if board.get("actions").is_some() {
        array(board, "actions")?
    } else {
        &default_tools
    };
    let current = list.get(index).ok_or(MISSING)?;
    procedure_problem(current, actions, &removed_slots(board)?)?;
    let mut snapshot = edition(current)?;
    snapshot["libraryIndex"] = json!(index);
    if let Some(name) = at(&current["owner"]).and_then(|slot| board["people"].get(slot)) {
        snapshot["ownerName"] = name.clone();
    }
    snapshot["allowed"] = json!(
        tool_slots(current)?
            .iter()
            .map(|slot| actions[*slot].clone())
            .collect::<Vec<_>>()
    );
    Ok(snapshot)
}

fn steps(procedure: &Value) -> Result<Vec<String>, Error> {
    array(procedure, "steps")?
        .iter()
        .map(|line| text(line).map(str::to_owned))
        .collect()
}

pub fn import_procedure(board: &Value, source: &[u8]) -> Result<Value, Error> {
    if source.len() > 1024 * 1024 {
        return Err(BAD_IMPORT);
    }
    let source = source.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(source);
    let package: Value = serde_json::from_slice(source).map_err(|_| BAD_IMPORT)?;
    let procedure = &package["procedure"];
    if package["format"] != "veritas-playbook"
        || at(&package["version"]) != Some(1)
        || procedure["name"]
            .as_str()
            .is_none_or(|name| trim(name).is_empty())
        || !procedure["steps"].is_array()
    {
        return Err(BAD_IMPORT);
    }
    let lines = steps(procedure).map_err(|_| BAD_IMPORT)?;
    if lines.is_empty() || lines.iter().any(|step| trim(step).is_empty()) {
        return Err(BAD_IMPORT);
    }
    let kind = array(board, "types")?
        .iter()
        .position(|value| *value == package["type"])
        .unwrap_or(0);
    let mut draft = json!({"name":procedure["name"],"agent":procedure["agent"]==true,"steps":lines,"kind":kind,"owner":-1,"tools":[]});
    if procedure["starterId"].is_string()
        && procedure["starterVersion"]
            .as_i64()
            .is_some_and(|n| n.unsigned_abs() <= 9_007_199_254_740_991)
    {
        draft["starterId"] = procedure["starterId"].clone();
        draft["starterVersion"] = procedure["starterVersion"].clone();
    }
    for key in [
        "proof",
        "approver",
        "effective",
        "reviewDate",
        "purpose",
        "scope",
        "roles",
        "inputs",
        "definitions",
        "references",
        "success",
        "exceptions",
        "escalation",
        "records",
        "change",
        "trigger",
        "limits",
        "schema",
    ] {
        if procedure[key].is_string() {
            draft[key] = procedure[key].clone();
        }
    }

    let default_tools = default_actions();
    let catalog = if board.get("actions").is_some() {
        array(board, "actions")?
    } else {
        &default_tools
    };
    let removed = removed_slots(board)?;
    let mut missing = missing_actions(procedure).map_err(|_| BAD_IMPORT)?;
    let mut available = Vec::new();
    for original in array(procedure, "allowed").map_err(|_| BAD_IMPORT)? {
        let name = text(&original["name"]).map_err(|_| BAD_IMPORT)?;
        text(&original["usage"]).map_err(|_| BAD_IMPORT)?;
        if catalog
            .iter()
            .enumerate()
            .any(|(slot, action)| !removed.contains(&slot) && action == original)
        {
            available.push(name);
        } else {
            missing.push(name.to_owned());
        }
    }
    let mut seen = HashSet::new();
    missing.retain(|value| seen.insert(value.clone()));
    if missing.len() > 100 || missing.iter().any(|value| trim(value).is_empty()) {
        return Err(BAD_IMPORT);
    }
    if !missing.is_empty() {
        let mut limits = draft["limits"]
            .as_str()
            .unwrap_or_default()
            .split('\n')
            .filter(|line| !line.starts_with(OMITTED))
            .collect::<Vec<_>>()
            .join("\n");
        if !limits.is_empty() {
            limits.push('\n');
        }
        limits.push_str(OMITTED);
        limits.push_str(&missing.join(", "));
        draft["limits"] = json!(limits);
        draft["missingActions"] = json!(missing);
    }
    Ok(json!({"draft":draft,"availableActions":available}))
}

static RECIPE_MARKER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\{\{(?:text|date|number):").expect("fixed markers"));
static RECIPE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\{\{([a-z]+):([A-Za-z][A-Za-z0-9 ]{0,39})\}\}").expect("fixed recipe syntax")
});
static NUMBER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^-?[0-9]+(?:\.[0-9]+)?$").expect("fixed numeric syntax"));

fn recipe_step(text: &str) -> bool {
    RECIPE_MARKER.is_match(text)
}

pub fn recipe_from(task: &Value) -> Option<Vec<String>> {
    let entries = task["checks"].as_array()?;
    if task["bin"].as_str().is_some_and(|bin| !bin.is_empty())
        || task["s"] != 3
        || !(1..=100).contains(&entries.len())
        || entries.iter().any(|line| line[1] != true)
    {
        return None;
    }
    const OPERATIONS: [&str; 11] = [
        "Plan", "Compare", "Check", "Confirm", "Draft", "Prepare", "Review", "Record", "Report",
        "Test", "Verify",
    ];
    entries
        .iter()
        .enumerate()
        .map(|(index, line)| {
            let first = trim(line[0].as_str()?)
                .split_whitespace()
                .next()
                .unwrap_or_default();
            let operation = OPERATIONS
                .iter()
                .find(|word| word.eq_ignore_ascii_case(first))
                .unwrap_or(&"Check");
            Some(format!("{operation} {{{{text:Item {}}}}}", index + 1))
        })
        .collect()
}

pub fn recipe_fields(lines: &[String]) -> Result<Vec<(String, String)>, Error> {
    let mut ordered: Vec<(String, String)> = Vec::new();
    for line in lines {
        for found in RECIPE.captures_iter(line) {
            let kind = &found[1];
            let name = &found[2];
            if name != trim(name) || !matches!(kind, "text" | "number" | "date") {
                return Err(Error::Invalid(
                    "Give each input one name and one type. Use text, number or date.",
                ));
            }
            if let Some(previous) = ordered.iter().find(|(field, _)| field == name) {
                if previous.1 != kind {
                    return Err(Error::Invalid(
                        "Give each input one name and one type. Use text, number or date.",
                    ));
                }
            } else {
                ordered.push((name.to_owned(), kind.to_owned()));
            }
        }
        let literal = RECIPE.replace_all(line, "");
        if literal.contains("{{") || literal.contains("}}") {
            return Err(Error::Invalid(
                "Check the input format. For example, {{date:Deadline}}.",
            ));
        }
    }
    if ordered.len() > 100 {
        return Err(Error::Invalid("Use up to 100 inputs."));
    }
    Ok(ordered)
}

fn iso_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 10
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes
            .iter()
            .enumerate()
            .any(|(i, c)| i != 4 && i != 7 && !c.is_ascii_digit())
    {
        return false;
    }
    let year = value[..4].parse::<u32>().unwrap_or(0);
    let month = value[5..7].parse::<u32>().unwrap_or(0);
    let day = value[8..10].parse::<u32>().unwrap_or(0);
    let max = match month {
        4 | 6 | 9 | 11 => 30,
        2 if year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400)) => {
            29
        }
        2 => 28,
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        _ => 0,
    };
    (1..=max).contains(&day)
}

pub fn fill_recipe(
    lines: &[String],
    values: &HashMap<String, String>,
) -> Result<Vec<String>, Error> {
    for (name, kind) in recipe_fields(lines)? {
        let value = values.get(&name).map(|text| trim(text)).unwrap_or_default();
        if value.is_empty()
            || !length(value, 180)
            || value.contains(['\r', '\n'])
            || value.contains("{{")
            || value.contains("}}")
            || (kind == "number"
                && (!NUMBER.is_match(value) || !value.parse::<f64>().is_ok_and(f64::is_finite)))
            || (kind == "date" && !iso_date(value))
        {
            return Err(Error::Input(format!("Check {name}.")));
        }
    }
    Ok(lines
        .iter()
        .map(|line| {
            RECIPE
                .replace_all(line, |capture: &regex::Captures<'_>| {
                    trim(&values[&capture[2]]).to_owned()
                })
                .into_owned()
        })
        .collect())
}

const WORKFLOW_EVENTS: [&str; 4] = [
    "step-failed",
    "step-retried",
    "work-cancelled",
    "work-resumed",
];

fn workflow_kind(event: &Value) -> Option<&str> {
    event[3]
        .as_str()
        .filter(|kind| WORKFLOW_EVENTS.contains(kind))
}

fn stopped(task: &Value) -> Option<&str> {
    task.get("procedure")?;
    task["events"]
        .as_array()?
        .iter()
        .rev()
        .find_map(workflow_kind)
        .filter(|event| matches!(*event, "step-failed" | "work-cancelled"))
}

fn validate_manual_transition(
    before: Option<&Value>,
    next: &Value,
    slot: i64,
) -> Result<(), Error> {
    let empty = Value::Null;
    let earlier = before.unwrap_or(&empty);
    let prior = array(earlier, "events")?;
    let events = array(next, "events")?;
    let added = events.get(prior.len()..).unwrap_or_default();
    let controls: Vec<_> = added
        .iter()
        .filter_map(|event| workflow_kind(event).map(|kind| (event, kind)))
        .collect();
    if earlier.get("procedure").is_none() && controls.is_empty() {
        return Ok(());
    }
    if prior
        .iter()
        .enumerate()
        .any(|(index, event)| workflow_kind(event).is_some() && events.get(index) != Some(event))
    {
        return Err(Error::Invalid("Keep workflow history intact."));
    }
    let halted = stopped(earlier);
    if controls.is_empty() && halted.is_none() {
        return Ok(());
    }
    if earlier.get("procedure").is_none()
        || next["s"] != earlier["s"]
        || next["checks"] != earlier["checks"]
    {
        return Err(Error::Invalid(
            "Resume the workflow before changing its steps or status.",
        ));
    }
    let Some((event, kind)) = controls.first() else {
        if next.get("block") != earlier.get("block") {
            return Err(Error::Invalid("Resume the workflow to clear the blocker."));
        }
        return Ok(());
    };
    let rejected = Error::Invalid("This workflow changed. Check its current step.");
    if added.len() != 1
        || event[0].as_i64() != Some(slot)
        || next["bin"].as_str().is_some_and(|bin| !bin.is_empty())
        || earlier["bin"].as_str().is_some_and(|bin| !bin.is_empty())
        || earlier["s"] == 3
    {
        return Err(rejected);
    }
    let checks = array(earlier, "checks")?;
    let first = checks.iter().enumerate().find(|(_, line)| line[1] != true);
    let allowed = match halted {
        Some("step-failed") => *kind == "step-retried",
        Some("work-cancelled") => *kind == "work-resumed",
        _ => {
            earlier["block"].as_str().is_none_or(str::is_empty)
                && (*kind == "work-cancelled"
                    || (*kind == "step-failed" && earlier["s"] == 1 && first.is_some()))
        }
    };
    if !allowed {
        return Err(rejected);
    }
    let label = first.map_or("Review".to_owned(), |(index, line)| {
        format!(
            "Step {} · {}",
            index + 1,
            line[0].as_str().unwrap_or_default()
        )
    });
    let next_block = next["block"].as_str().unwrap_or_default();
    let note = next_block
        .split_once(" · ")
        .map_or("", |(_, reason)| trim(reason));
    let expected_block = match *kind {
        "step-failed" if !note.is_empty() => format!("Step failed · {note}"),
        "work-cancelled" if !note.is_empty() => format!("Workflow cancelled · {note}"),
        "step-retried" | "work-resumed" => String::new(),
        _ => return Err(rejected),
    };
    let label_prefix = if !expected_block.is_empty() {
        expected_block.as_str()
    } else if *kind == "work-resumed" {
        "Workflow resumed"
    } else {
        "Step retried"
    };
    if next["block"].as_str() != Some(&expected_block)
        || event[1].as_str() != Some(&format!("{label_prefix} — {label}"))
    {
        return Err(rejected);
    }
    Ok(())
}
