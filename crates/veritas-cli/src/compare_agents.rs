//! Compare already recorded fixture or observed replies. This command never
//! grants access to a provider or starts any work.
use std::{
    collections::HashSet, ffi::OsString, fs::OpenOptions, io::Read, os::unix::fs::OpenOptionsExt,
    path::Path,
};

use serde_json::{Value, json};
use uuid::{Uuid, Variant};

const LIMIT: u64 = 1024 * 1024;
const INVALID: &str = "Check the comparison file against the version 1 example.";
const PROFILE: &[&str] = &[
    "provider", "version", "model", "identity", "path", "settings",
];
const CASES: [(&str, &str, &str); 3] = [
    (
        "business",
        "Budget 80 USD. Spent 23 USD. Return only the remaining amount in USD.",
        "57 USD",
    ),
    (
        "writing",
        "Rewrite \"Approval was granted by Jo.\" in active voice. Keep the verb and noun.",
        "Jo granted approval.",
    ),
    (
        "coding",
        "Return only the JavaScript expression for the product of price and count in that order.",
        "price * count",
    ),
];
const METRICS: &[&str] = &["timeMs", "actualCents", "estimateCents", "interventions"];

fn exact(value: &Value, keys: &[&str]) -> bool {
    value.as_object().is_some_and(|fields| {
        fields.len() == keys.len() && keys.iter().all(|field| fields.contains_key(*field))
    })
}

fn label(value: &Value) -> Result<&str, &str> {
    value
        .as_str()
        .map(str::trim)
        .filter(|value| (1..=160).contains(&value.encode_utf16().count()))
        .ok_or(INVALID)
}

fn profile(value: &Value) -> Result<Value, &str> {
    if !exact(value, PROFILE) {
        return Err(INVALID);
    }
    let projected = PROFILE
        .iter()
        .map(|key| Ok((key.to_string(), json!(label(&value[key])?))))
        .collect::<Result<serde_json::Map<_, _>, _>>();
    projected.map(Value::Object)
}

fn case_metrics(value: &Value) -> Result<Value, &str> {
    if !exact(
        value,
        &[
            "profile",
            "attempt",
            "input",
            "output",
            "timeMs",
            "actualCents",
            "estimateCents",
            "interventions",
            "uncertainty",
        ],
    ) {
        return Err(INVALID);
    }
    let attempt = value["attempt"]
        .as_str()
        .filter(|text| text.len() == 36)
        .and_then(|text| Uuid::parse_str(text).ok())
        .filter(|id| {
            (1..=8).contains(&id.get_version_num()) && id.get_variant() == Variant::RFC4122
        })
        .ok_or(INVALID)?;
    if value["output"]
        .as_str()
        .is_none_or(|text| text.encode_utf16().count() > 4096)
    {
        return Err(INVALID);
    }
    let mut metrics = json!({"attempt":attempt,"profile":profile(&value["profile"])?,
        "input":value["input"],"output":value["output"],"uncertainty":label(&value["uncertainty"])?});
    for key in METRICS {
        let field = &value[key];
        if field.is_null() && matches!(*key, "actualCents" | "estimateCents") {
            metrics[key] = Value::Null;
        } else {
            let number = field
                .as_f64()
                .filter(|value| {
                    (0.0..=9_007_199_254_740_991.0).contains(value) && value.fract() == 0.0
                })
                .ok_or(INVALID)?;
            metrics[key] = json!(number as u64);
        }
    }
    Ok(metrics)
}

fn parse(value: &Value) -> Result<(Value, &str, Vec<Value>), &str> {
    if !exact(value, &["kind", "edition", "profile", "results"])
        || value["edition"].as_f64() != Some(1.0)
    {
        return Err(INVALID);
    }
    let kind = value["kind"]
        .as_str()
        .filter(|kind| matches!(*kind, "fixture" | "observed"))
        .ok_or(INVALID)?;
    let results = value["results"]
        .as_array()
        .filter(|results| results.len() == CASES.len())
        .ok_or(INVALID)?;
    Ok((
        profile(&value["profile"])?,
        kind,
        results.iter().map(case_metrics).collect::<Result<_, _>>()?,
    ))
}

fn report(input: &Value) -> Result<Vec<Value>, String> {
    let input = input
        .as_array()
        .filter(|runs| (2..=12).contains(&runs.len()))
        .ok_or(INVALID)?;
    let parsed = input.iter().map(parse).collect::<Result<Vec<_>, _>>()?;
    let mut seen = HashSet::new();
    let mut results = Vec::new();
    for (i, (profile, kind, rows)) in parsed.iter().enumerate() {
        if kind != &parsed[0].1 || parsed[..i].iter().any(|record| &record.0 == profile) {
            return Err("Compare distinct configurations with the same type of evidence.".into());
        }
        let mut checks = Vec::new();
        for ((area, input, expected), row) in CASES.into_iter().zip(rows) {
            if row["profile"] != *profile
                || row["input"] != input
                || !seen.insert(row["attempt"].as_str().ok_or(INVALID)?)
            {
                return Err(format!(
                    "Check the input, configuration and attempt for {area}."
                ));
            }
            let output = row["output"].as_str().ok_or(INVALID)?;
            let passed = if area == "coding" {
                output
                    .split('*')
                    .map(str::trim)
                    .eq(expected.split('*').map(str::trim))
            } else {
                output.trim() == expected
            };
            checks.push(json!({"area":area,"input":input,"expected":expected,"output":output,
                "passed":passed,"attempt":row["attempt"],"timeMs":row["timeMs"],"actualCents":row["actualCents"],
                "estimateCents":row["estimateCents"],"interventions":row["interventions"],"uncertainty":row["uncertainty"]}));
        }
        let complete = checks
            .iter()
            .all(|item| item["passed"] == true && !item["actualCents"].is_null());
        results.push(
            json!({"profile":profile,"kind":kind,"edition":1,"checks":checks,"complete":complete}),
        );
    }
    Ok(results)
}

pub(super) fn run(args: &[OsString]) -> Result<(), String> {
    let [path] = args else {
        return Err("Usage: vk compare-agents FILE".into());
    };
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(Path::new(path))
        .map_err(|_| "Choose a readable JSON file up to 1 MB.")?;
    let metadata = file
        .metadata()
        .map_err(|_| "Choose a readable JSON file up to 1 MB.")?;
    if !metadata.is_file() || metadata.len() > LIMIT {
        return Err("Choose a JSON file up to 1 MB.".into());
    }
    let mut data = Vec::new();
    file.take(LIMIT + 1)
        .read_to_end(&mut data)
        .map_err(|_| "Choose a readable JSON file up to 1 MB.")?;
    if data.len() as u64 > LIMIT {
        return Err("Choose a JSON file up to 1 MB.".into());
    }
    let runs = serde_json::from_slice(&data).map_err(|_| INVALID)?;
    let comparison = report(&runs)?;
    println!(
        "{}",
        serde_json::to_string(&comparison).map_err(|_| "Could not write comparison.")?
    );
    Ok(())
}
