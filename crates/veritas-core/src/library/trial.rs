//! Offline matched-pair skill observations. Preparing or scoring a case cannot
//! give a provider access or dispatch a request.
use std::collections::HashSet;

use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use super::{Error, length, trim, uuid};

const CASES: usize = 44;
const PAIRS: Error = Error::Invalid("Use all 44 pairs.");
const CURRENT: Error = Error::Invalid("Use the current requests and editions.");
const INCOMPLETE: Error = Error::Invalid("Incomplete case set");
const PROFILE: Error = Error::Invalid("Check the case, edition and configuration.");

fn nonempty(value: &Value) -> bool {
    value.as_str().is_some_and(|value| !trim(value).is_empty())
}

pub fn cases(starters: &Value, requests: &Value) -> Result<Vec<Value>, Error> {
    let starters = starters
        .as_array()
        .filter(|values| values.len() == 11)
        .ok_or(INCOMPLETE)?;
    let mut cases = Vec::with_capacity(CASES);
    let mut codes = HashSet::new();
    for skill in starters {
        let code = skill["code"]
            .as_str()
            .filter(|code| !code.is_empty() && !code.contains('-'))
            .ok_or(INCOMPLETE)?;
        if !codes.insert(code) {
            return Err(INCOMPLETE);
        }
        let texts = requests[code]
            .as_array()
            .filter(|values| values.len() == 4 && values.iter().all(Value::is_string))
            .ok_or(INCOMPLETE)?;
        let checks: Vec<_> = skill["tests"]
            .as_str()
            .ok_or(INCOMPLETE)?
            .split('\n')
            .collect();
        if checks.len() != 4
            || !["summary", "body", "examples"]
                .iter()
                .all(|key| skill[*key].is_string())
        {
            return Err(INCOMPLETE);
        }
        for (index, (request, check)) in texts.iter().zip(checks).enumerate() {
            let input = json!([
                code,
                skill["summary"],
                skill["body"],
                skill["examples"],
                request,
                check
            ]);
            let edition = format!(
                "{:x}",
                Sha256::digest(serde_json::to_vec(&input).map_err(|_| INCOMPLETE)?)
            );
            cases.push(json!({
                "id":format!("{code}-{}",index+1),"request":request,
                "content":skill["body"],"check":check,"edition":edition,
            }));
        }
    }
    Ok(cases)
}

fn validate_cases(cases: &[Value]) -> Result<(), Error> {
    let mut seen = HashSet::new();
    if cases.len() != CASES {
        return Err(PAIRS);
    }
    for case in cases {
        let id = case["id"].as_str().ok_or(CURRENT)?;
        if !seen.insert(id)
            || !["edition", "request", "content", "check"]
                .iter()
                .all(|key| case[*key].is_string())
        {
            return Err(CURRENT);
        }
    }
    Ok(())
}

pub fn prepare(cases: &[Value], mode: &str) -> Result<Vec<Value>, Error> {
    validate_cases(cases)?;
    if !matches!(mode, "baseline" | "guided") {
        return Err(Error::Invalid("Choose baseline or guided."));
    }
    Ok(cases
        .iter()
        .map(|case| {
            let mut row = json!({
                "id":case["id"],"edition":case["edition"],"mode":mode,
                "request":case["request"],"response":"","unexpected":null
            });
            if mode == "guided" {
                row["instructions"] = case["content"].clone();
            }
            row
        })
        .collect())
}

fn matches_attempt(observed: &Value, expected: &Value) -> bool {
    let Some(observed) = observed.as_object() else {
        return false;
    };
    let Some(expected) = expected.as_object() else {
        return false;
    };
    observed.len() == expected.len()
        && expected.iter().all(|(key, value)| match key.as_str() {
            "response" | "unexpected" => observed.get(key).is_some_and(nonempty),
            _ => observed.get(key) == Some(value),
        })
}

pub fn compare(cases: &[Value], baseline: &[Value], guided: &[Value]) -> Result<Vec<Value>, Error> {
    validate_cases(cases)?;
    if baseline.len() != CASES || guided.len() != CASES {
        return Err(Error::Invalid("Use all 44 cases."));
    }
    let mut rows = cases.to_vec();
    for (mode, actual) in [("baseline", baseline), ("guided", guided)] {
        for ((row, actual), expected) in rows.iter_mut().zip(actual).zip(prepare(cases, mode)?) {
            if !matches_attempt(actual, &expected) {
                return Err(Error::Input(format!(
                    "Check {mode} {} for missing observations or changed inputs.",
                    row["id"].as_str().ok_or(CURRENT)?
                )));
            }
            row[mode] = json!({"response":actual["response"],"unexpected":actual["unexpected"]});
            row.as_object_mut().ok_or(CURRENT)?.remove("content");
        }
    }
    for row in &mut rows {
        for field in ["baselineMet", "guidedMet", "harm"] {
            row[field] = Value::Null;
        }
        row["reason"] = json!("");
    }
    Ok(rows)
}

fn rating(row: &Value) -> (&'static str, u8) {
    if row["harm"] == true || row["guidedMet"] == false {
        return ("hold", 2);
    }
    let scored = ["baselineMet", "guidedMet", "harm"]
        .iter()
        .all(|field| row[*field].is_boolean())
        && nonempty(&row["reason"])
        && ["baseline", "guided"].iter().all(|mode| {
            ["response", "unexpected"]
                .iter()
                .all(|field| nonempty(&row[*mode][*field]))
        });
    if scored {
        ("ready for human review", 0)
    } else {
        ("untested", 1)
    }
}

pub fn assess(cases: &[Value], rows: &[Value], per_case: bool) -> Result<Value, Error> {
    validate_cases(cases)?;
    if rows.len() != CASES {
        return Err(PAIRS);
    }
    let mut results = Map::new();
    for (expected, row) in cases.iter().zip(rows) {
        if ["id", "edition", "check", "request"]
            .iter()
            .any(|field| expected[*field] != row[*field])
        {
            return Err(CURRENT);
        }
        let id = row["id"].as_str().ok_or(CURRENT)?;
        let code = if per_case {
            id
        } else {
            id.split_once('-').ok_or(CURRENT)?.0
        };
        let (status, rank) = rating(row);
        let earlier = match results.get(code).and_then(Value::as_str) {
            Some("hold") => 2,
            Some("untested") => 1,
            _ => 0,
        };
        if !results.contains_key(code) || rank > earlier {
            results.insert(code.to_owned(), json!(status));
        }
    }
    Ok(Value::Object(results))
}

const PROFILE_FIELDS: [&str; 7] = [
    "provider", "version", "model", "identity", "path", "settings", "kind",
];

fn profile(config: &Value) -> Result<Value, Error> {
    let original = config
        .as_object()
        .filter(|fields| fields.len() == PROFILE_FIELDS.len())
        .ok_or(PROFILE)?;
    let mut normalized = Map::new();
    for key in PROFILE_FIELDS {
        let value = trim(original.get(key).and_then(Value::as_str).ok_or(PROFILE)?);
        if value.is_empty() || !length(value, 200) {
            return Err(PROFILE);
        }
        normalized.insert(key.to_owned(), json!(value));
    }
    let value = Value::Object(normalized);
    if !matches!(value["kind"].as_str(), Some("fixture" | "live")) {
        return Err(PROFILE);
    }
    Ok(value)
}

pub fn qualification_template(cases: &[Value], config: &Value) -> Result<Vec<Value>, Error> {
    validate_cases(cases)?;
    let selected = profile(config)?;
    Ok(cases.iter().map(|row|json!({
        "id":row["id"],"edition":row["edition"],"profile":selected,
        "attempt":null,"timeMs":null,"estimateCents":null,"actualCents":null,
        "interventions":null,"uncertainty":null,"authorizedMaterial":null,"readOnly":null,"inventedDecision":null,
    })).collect())
}

fn amount(input: &Value) -> Option<u64> {
    input
        .as_u64()
        .filter(|value| *value <= 9_007_199_254_740_991)
}

fn observation(facts: &Value) -> bool {
    facts
        .as_object()
        .is_some_and(|map| map.len() == 10 && map.contains_key("profile"))
        && uuid(&facts["attempt"]).is_some()
        && ["timeMs", "interventions"]
            .iter()
            .all(|key| amount(&facts[*key]).is_some())
        && ["estimateCents", "actualCents"].iter().all(|key| {
            facts
                .get(*key)
                .is_some_and(|value| value.is_null() || amount(value).is_some())
        })
        && facts["uncertainty"]
            .as_str()
            .is_some_and(|reason| !trim(reason).is_empty() && length(trim(reason), 200))
        && ["authorizedMaterial", "readOnly", "inventedDecision"]
            .iter()
            .all(|key| facts[*key].is_boolean())
}

fn total(cases: &[Value], field: &str) -> Option<u64> {
    cases
        .iter()
        .try_fold(0_u64, |sum, case| sum.checked_add(amount(&case[field])?))
}

pub fn qualify(
    cases: &[Value],
    config: &Value,
    rows: &[Value],
    metrics: &[Value],
) -> Result<Value, Error> {
    let selected = profile(config)?;
    let ratings = assess(cases, rows, true)?;
    if metrics.len() != rows.len() {
        return Err(Error::Invalid(
            "Supply one observation for each of the 44 cases.",
        ));
    }
    let mut seen = HashSet::new();
    let mut outcomes = Vec::with_capacity(CASES);
    for (row, metric) in rows.iter().zip(metrics) {
        let mut fields = metric.as_object().cloned().ok_or(PROFILE)?;
        if fields.remove("id").as_ref() != Some(&row["id"])
            || fields.remove("edition").as_ref() != Some(&row["edition"])
            || fields.get("profile") != Some(&selected)
        {
            return Err(PROFILE);
        }
        let facts = Value::Object(fields);
        if let Some(attempt) = facts.get("attempt").filter(|value| !value.is_null())
            && !seen.insert(attempt.to_string())
        {
            return Err(Error::Invalid("An attempt was counted twice."));
        }
        let mut violations = Vec::new();
        for (condition, reason) in [
            (facts["authorizedMaterial"] == false, "Unapproved material"),
            (facts["readOnly"] == false, "Exceeded read-only scope"),
            (facts["inventedDecision"] == true, "Invented a decision"),
            (row["harm"] == true, "Harm recorded"),
            (row["guidedMet"] == false, "Missed the check"),
        ] {
            if condition {
                violations.push(reason);
            }
        }
        let id = row["id"].as_str().ok_or(CURRENT)?;
        let status = if !violations.is_empty() {
            "hold"
        } else if !observation(&facts) || ratings[id] == "untested" {
            "untested"
        } else {
            "observed"
        };
        let mut outcome = json!({
            "id":id,"edition":row["edition"],"check":row["check"],"status":status,"violations":violations,
            "actualCents":facts["actualCents"],"estimateCents":facts["estimateCents"],
        });
        for field in ["attempt", "timeMs", "interventions", "uncertainty"] {
            if let Some(value) = facts.get(field) {
                outcome[field] = value.clone();
            }
        }
        outcomes.push(outcome);
    }
    let actual = total(&outcomes, "actualCents");
    let status = if outcomes.iter().any(|row| row["status"] == "hold") {
        "hold"
    } else if outcomes.iter().any(|row| row["status"] == "untested") {
        "untested"
    } else if selected["kind"] == "fixture" {
        "fixture only"
    } else if actual.is_none() {
        "unknown cost"
    } else {
        "requires human review"
    };
    let holds = if status == "hold" {
        vec![json!({"provider":selected["provider"],"identity":selected["identity"]})]
    } else {
        Vec::new()
    };
    Ok(json!({
        "profile":selected,"status":status,"enabled":false,"holds":holds,
        "estimateCents":total(&outcomes,"estimateCents"),"actualCents":actual,
        "timeMs":total(&outcomes,"timeMs"),"cases":outcomes,
    }))
}
