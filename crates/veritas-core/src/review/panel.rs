use super::*;
use std::collections::{HashMap, HashSet};

fn key(value: &Value) -> Option<&str> {
    value.as_str().filter(|key| {
        (1..=120).contains(&key.len())
            && key.bytes().enumerate().all(|(i, byte)| {
                byte.is_ascii_lowercase()
                    || byte.is_ascii_digit()
                    || (i > 0 && b"._:-".contains(&byte))
            })
    })
}

fn profile(input: &Value) -> Option<Value> {
    if !expect_keys(
        input,
        &[
            "id",
            "identity",
            "provider",
            "model",
            "operator",
            "path",
            "version",
            "role",
            "qualified",
        ],
        &["estimateCents"],
    ) || input["role"] != "reviewer"
        || input["qualified"] != true
    {
        return None;
    }
    let model = if input["model"].is_null() {
        Value::Null
    } else {
        json!(trim(&input["model"], 160)?)
    };
    let operator = if input["operator"].is_null() {
        Value::Null
    } else {
        json!(key(&input["operator"])?)
    };
    let mut parsed = json!({"id":key(&input["id"])?,"identity":key(&input["identity"])?,
        "provider":trim(&input["provider"],160)?,"model":model,"operator":operator,"path":trim(&input["path"],160)?,
        "version":trim(&input["version"],160)?,"role":"reviewer","qualified":true});
    if let Some(cost) = input.get("estimateCents") {
        parsed["estimateCents"] = json!(integer(cost)?);
    }
    Some(parsed)
}

pub(super) fn candidates(registry: &[Value], excluded: &HashSet<&str>) -> Vec<Value> {
    let profiles: Vec<_> = registry.iter().filter_map(profile).collect();
    let mut counts = HashMap::<String, usize>::new();
    for item in &profiles {
        *counts.entry(text(&item["id"]).to_owned()).or_default() += 1;
    }
    profiles
        .into_iter()
        .filter(|candidate| {
            !excluded.contains(text(&candidate["identity"]))
                && candidate["operator"]
                    .as_str()
                    .is_none_or(|operator| !excluded.contains(operator))
                && counts.get(text(&candidate["id"])) == Some(&1)
        })
        .collect()
}

pub(super) fn create(input: &Value, available: &[Value]) -> Result<Value, BoardError> {
    let invalid = || invalid("Check the agent review panel.");
    if !expect_keys(
        input,
        &["minimum", "required", "diversity", "ids"],
        &["omitResult"],
    ) || input.get("omitResult").is_some_and(|omit| omit != true)
    {
        return Err(invalid());
    }
    let ids = input["ids"]
        .as_array()
        .filter(|ids| (1..=12).contains(&ids.len()) && ids.iter().all(|id| key(id).is_some()))
        .ok_or_else(invalid)?;
    let min = positive(&input["minimum"])
        .filter(|minimum| *minimum <= 12)
        .ok_or_else(invalid)?;
    let required = input["required"]
        .as_array()
        .filter(|ids| ids.len() <= 12 && ids.iter().all(|id| key(id).is_some()))
        .ok_or_else(invalid)?;
    let diversity = text(&input["diversity"]);
    if !matches!(diversity, "identity" | "operator" | "model" | "both") {
        return Err(invalid());
    }
    let profiles = ids
        .iter()
        .map(|id| available.iter().find(|candidate| candidate["id"] == *id))
        .collect::<Option<Vec<_>>>()
        .ok_or_else(|| conflict("Select current qualified reviewers."))?;
    if min > i64::try_from(ids.len()).unwrap_or_default()
        || required.iter().map(text).collect::<HashSet<_>>().len() != required.len()
        || required.iter().any(|id| !ids.contains(id))
    {
        return Err(conflict("Check the required reviewers and minimum count."));
    }
    for attribute in ["identity", "operator", "model"] {
        if attribute != "identity" && diversity != attribute && diversity != "both" {
            continue;
        }
        let attributes: HashSet<_> = profiles
            .iter()
            .filter_map(|profile| profile[attribute].as_str().map(str::to_lowercase))
            .collect();
        if attributes.len() != ids.len() {
            return Err(error(
                409,
                &format!("Choose reviewers with a distinct, known {attribute}."),
            ));
        }
    }
    let mut panel = json!({});
    if input["omitResult"] == true {
        panel["omitResult"] = json!(true);
    }
    panel["minimum"] = json!(min);
    panel["required"] = json!(required);
    panel["diversity"] = json!(diversity);
    panel["profiles"] = json!(profiles);
    Ok(panel)
}

pub(super) fn independent(panel: &Value, seats: &[Value]) -> bool {
    let people: HashSet<_> = seats.iter().map(text).collect();
    rows(&panel["profiles"]).iter().all(|profile| {
        !people.contains(text(&profile["identity"]))
            && profile["operator"]
                .as_str()
                .is_none_or(|operator| !people.contains(operator))
    })
}

pub(super) fn current(panel: &Value, available: &[Value]) -> bool {
    rows(&panel["profiles"])
        .iter()
        .all(|profile| available.contains(profile))
}

pub(super) fn progress(round: &Value) -> Option<Value> {
    let panel = round.get("panel")?;
    let mut received = HashSet::new();
    let mut abstentions = 0;
    for profile in rows(&panel["profiles"]) {
        let id = text(&profile["id"]);
        let body = rows(&round["agentReplies"][id]["body"]);
        if body.is_empty() {
            continue;
        }
        if body.iter().any(|finding| finding["finding"] == "abstain") {
            abstentions += 1;
        } else {
            received.insert(id);
        }
    }
    let missing: Vec<_> = rows(&panel["required"])
        .iter()
        .filter(|id| !received.contains(text(id)))
        .collect();
    let minimum = positive(&panel["minimum"])
        .and_then(|minimum| usize::try_from(minimum).ok())
        .unwrap_or(usize::MAX);
    Some(
        json!({"received":received.len(),"abstentions":abstentions,"missing":missing,
        "met":missing.is_empty()&&received.len()>=minimum}),
    )
}
