//! Compare already verified archives and their operator dispositions.
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};
use veritas_core::migration::personal::{digest_json, json_bytes};

const ANCHORS: &str =
    "Choose verified native backups for the same workspace and matching prior trees.";
const INVENTORY: &str = "Recreate the archive inventory with the current native binary.";
const RECORD_ID: &str = "The archive inventory has an invalid record identity.";
const IMMUTABLE: &str =
    "The later archive rewrites or omits an earlier journal, mutation receipt or audit record.";
const PLAN: &str = "Dispositions must match this exact rollback plan.";
const EVIDENCE: &str =
    "Every disposition must match one changed record and include private evidence.";
const SAFEGUARDS: &str = "Supply verified evidence for each safeguard.";
const GATES: [&str; 3] = ["priorRestore", "revocations", "externalEffects"];

fn digest(value: &Value) -> Option<&str> {
    value.as_str().filter(|text| {
        text.len() == 64
            && text
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    })
}

// JS Map and strict equality distinguish a missing value from null and compare
// JSON numbers as doubles. Objects used as keys retain their reference identity.
#[derive(Clone, Copy, Eq, Hash, PartialEq)]
enum Key<'a> {
    Undefined,
    Null,
    Bool(bool),
    Number(u64),
    String(&'a str),
    Object(*const Value),
}

fn key(value: Option<&Value>) -> Key<'_> {
    match value {
        None => Key::Undefined,
        Some(Value::Null) => Key::Null,
        Some(Value::Bool(value)) => Key::Bool(*value),
        Some(Value::Number(value)) => {
            let number = value.as_f64().expect("JSON number is finite");
            Key::Number(if number == 0.0 { 0 } else { number.to_bits() })
        }
        Some(Value::String(value)) => Key::String(value),
        Some(value) => Key::Object(value),
    }
}

fn same(left: Option<&Value>, right: Option<&Value>) -> bool {
    match (left, right) {
        (Some(left), Some(right)) => json_bytes(left) == json_bytes(right),
        (None, None) => true,
        _ => false,
    }
}

fn sorted_names<'a>(keys: impl Iterator<Item = &'a str>) -> Vec<&'a str> {
    let mut keys: Vec<_> = keys.collect();
    keys.sort_unstable_by(|left, right| left.encode_utf16().cmp(right.encode_utf16()));
    keys.dedup();
    keys
}

struct Row<'a> {
    digest: &'a str,
    fields: Option<&'a Value>,
}

impl Row<'_> {
    fn json(&self) -> Value {
        let mut row = json!({"digest":self.digest});
        if let Some(fields) = self.fields {
            row["fields"] = fields.clone();
        }
        row
    }
}

fn rows(table: &Value) -> Result<HashMap<String, Row<'_>>, String> {
    let columns = table["columns"].as_array().ok_or(INVENTORY)?;
    let primary_key = table["primaryKey"].as_array().ok_or(INVENTORY)?;
    let records = table["records"].as_array().ok_or(INVENTORY)?;
    if !primary_key.iter().all(|column| {
        columns
            .iter()
            .any(|item| key(Some(column)) == key(Some(item)))
    }) {
        return Err(INVENTORY.into());
    }
    let mut output = HashMap::new();
    for (ordinal, record) in records.iter().enumerate() {
        let id = if primary_key.is_empty() {
            if record.get("recordKey") != Some(&Value::Null) {
                return Err(RECORD_ID.into());
            }
            ordinal.to_string()
        } else {
            record["recordKey"]
                .as_str()
                .filter(|text| !text.is_empty())
                .ok_or(RECORD_ID)?
                .to_owned()
        };
        let row = Row {
            digest: digest(&record["sha256"]).ok_or(RECORD_ID)?,
            fields: record.get("keys"),
        };
        if output.insert(id, row).is_some() {
            return Err("The archive inventory repeats a record identity.".into());
        }
    }
    Ok(output)
}

fn risk(table: &str, fields: Option<&Value>) -> &'static str {
    match table {
        "preview_accounts"
        | "preview_identity_audit"
        | "preview_team"
        | "preview_reserved_names"
        | "native_workers"
        | "native_worker_control"
        | "native_provider_models"
        | "preview_connection_control"
        | "preview_connection_grants" => "access",
        "native_job_events"
        | "native_job_attempts"
        | "native_job_handoffs"
        | "native_jobs"
        | "native_provider_usage"
        | "native_provider_transfers"
        | "preview_clip_jobs"
        | "preview_connection_jobs"
        | "preview_workflow_runs" => "effect",
        _ if fields.is_some_and(|fields| {
            matches!(fields["field"].as_str(), Some("recurring" | "workflows"))
                || (table == "preview_record_fields"
                    && matches!(fields["name"].as_str(), Some("recurring" | "workflows")))
        }) =>
        {
            "effect"
        }
        _ => "work",
    }
}

fn list_changes(from: &Value, to: &Value) -> Result<Vec<Value>, String> {
    let from = from.as_object().ok_or(INVENTORY)?;
    let to = to.as_object().ok_or(INVENTORY)?;
    if from.len() != to.len() || !from.keys().all(|name| to.contains_key(name)) {
        return Err("Archive table sets differ.".into());
    }
    let mut changes = Vec::new();
    for table in sorted_names(from.keys().map(String::as_str)) {
        let before = &from[table];
        let after = &to[table];
        let left = rows(before)?;
        let right = rows(after)?;
        if !same(before.get("columns"), after.get("columns"))
            || !same(before.get("primaryKey"), after.get("primaryKey"))
        {
            return Err("Archive table shapes differ.".into());
        }
        for id in sorted_names(left.keys().chain(right.keys()).map(String::as_str)) {
            let before = left.get(id);
            let after = right.get(id);
            if before.map(|row| row.digest) == after.map(|row| row.digest) {
                continue;
            }
            if before.is_some()
                && matches!(
                    table,
                    "preview_journal" | "preview_mutations" | "preview_identity_audit"
                )
            {
                return Err(IMMUTABLE.into());
            }
            let fields = after
                .and_then(|row| row.fields)
                .filter(|fields| !fields.is_null())
                .or_else(|| before.and_then(|row| row.fields));
            let operation = match (before, after) {
                (None, _) => "added",
                (_, None) => "removed",
                _ => "changed",
            };
            let entry = json!({"table":table,"key":id,"operation":operation,
                "review":risk(table,fields),"before":before.map(Row::json),"after":after.map(Row::json)});
            let mut change = json!({"id":digest_json(&entry)});
            if let Value::Object(entry) = entry {
                change
                    .as_object_mut()
                    .expect("change is an object")
                    .extend(entry);
            }
            changes.push(change);
        }
    }
    Ok(changes)
}

fn board_changes(before: &Value, after: &Value) -> Result<Value, String> {
    let left = before["collections"].as_object().ok_or(INVENTORY)?;
    let right = after["collections"].as_object().ok_or(INVENTORY)?;
    let collections = sorted_names(left.keys().chain(right.keys()).map(String::as_str))
        .into_iter()
        .filter_map(|name| {
            let previous = left
                .get(name)
                .and_then(|item| item.get("sha256"))
                .unwrap_or(&Value::Null);
            let current = right
                .get(name)
                .and_then(|item| item.get("sha256"))
                .unwrap_or(&Value::Null);
            (key(Some(previous)) != key(Some(current)))
                .then(|| json!({"name":name,"before":previous,"after":current}))
        })
        .collect::<Vec<_>>();

    let before = before["tasks"].as_array().ok_or(INVENTORY)?;
    let after = after["tasks"].as_array().ok_or(INVENTORY)?;
    let mut ids = HashSet::new();
    let order = before.iter().chain(after).filter_map(|task| {
        let id = key(task.get("id"));
        ids.insert(id).then_some((id, task.get("id")))
    });
    let left: HashMap<_, _> = before
        .iter()
        .map(|task| (key(task.get("id")), task))
        .collect();
    let right: HashMap<_, _> = after
        .iter()
        .map(|task| (key(task.get("id")), task))
        .collect();
    let tasks = order
        .filter_map(|(key_id, id)| {
            let prior = left.get(&key_id).copied();
            let current = right.get(&key_id).copied();
            if key(prior.and_then(|task| task.get("sha256")))
                == key(current.and_then(|task| task.get("sha256")))
            {
                return None;
            }
            let mut change = Map::new();
            if let Some(id) = id {
                change.insert("id".to_owned(), id.clone());
            }
            change.insert("before".to_owned(), prior.cloned().unwrap_or(Value::Null));
            change.insert("after".to_owned(), current.cloned().unwrap_or(Value::Null));
            Some(Value::Object(change))
        })
        .collect::<Vec<_>>();
    Ok(json!({"collections":collections,"tasks":tasks}))
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(value) => *value,
        Value::Number(value) => value.as_f64().is_some_and(|n| n != 0.0),
        Value::String(value) => !value.is_empty(),
        _ => true,
    }
}

fn js_whitespace(c: char) -> bool {
    matches!(c, '\u{0009}'..='\u{000d}' | ' ' | '\u{00a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}'
        | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

fn evidence(value: &Value) -> Option<&str> {
    value.as_str().filter(|text| {
        !text.trim_matches(js_whitespace).is_empty() && text.encode_utf16().count() <= 1024
    })
}

fn allowed_outcome(review: &Value, outcome: &Value) -> bool {
    matches!(
        (review.as_str(), outcome.as_str()),
        (Some("work"), Some("verified-transfer" | "reviewed-archive"))
            | (Some("access"), Some("verified-access"))
            | (
                Some("effect"),
                Some("verified-outcome" | "confirmed-no-effect" | "retained-paused")
            )
    )
}

pub(super) fn reconciliation(
    baseline: &Value,
    post: &Value,
    prior_trees: &[Value],
    decisions: Option<&Value>,
) -> Result<Value, String> {
    let previous = &baseline["inventory"];
    let current = &post["inventory"];
    let before = &previous["verified"];
    let after = &current["verified"];
    let native = |archive: &Value| {
        archive["format"]
            .as_str()
            .is_some_and(|format| format.starts_with("veritas-native-"))
    };
    // Native inventories supply numeric revisions from the verified database.
    let ordered = before["revision"]
        .as_f64()
        .zip(after["revision"].as_f64())
        .is_some_and(|(before, after)| before <= after);
    if previous["inventoryVersion"].as_f64() != Some(2.0)
        || current["inventoryVersion"].as_f64() != Some(2.0)
        || !native(before)
        || !native(after)
        || key(before.get("workspace")) != key(after.get("workspace"))
        || !ordered
        || !same(
            previous.get("originalImport"),
            current.get("originalImport"),
        )
        || digest(&baseline["archiveSha256"]).is_none()
        || digest(&post["archiveSha256"]).is_none()
        || prior_trees.is_empty()
    {
        return Err(ANCHORS.into());
    }
    let mut changes = list_changes(&previous["records"], &current["records"])?;
    let board = board_changes(&previous["board"], &current["board"])?;
    let mut anchors = Map::new();
    if let Some(workspace) = after.get("workspace") {
        anchors.insert("workspace".to_owned(), workspace.clone());
    }
    anchors.insert(
        "baseline".to_owned(),
        json!({"archiveSha256":baseline["archiveSha256"],"revision":before["revision"]}),
    );
    anchors.insert(
        "postCutover".to_owned(),
        json!({"archiveSha256":post["archiveSha256"],"revision":after["revision"]}),
    );
    anchors.insert("priorTrees".to_owned(), json!(prior_trees));
    let ids: Vec<_> = changes.iter().map(|change| &change["id"]).collect();
    let plan = digest_json(&json!({"version":1,"anchors":anchors,"changes":ids}));

    let mut resolutions = HashMap::new();
    let mut safeguards = Map::new();
    if let Some(decisions) = decisions.filter(|value| truthy(value)) {
        if decisions["plan"].as_str() != Some(&plan) || !truthy(&decisions["safeguards"]) {
            return Err(PLAN.into());
        }
        let entries = decisions["decisions"].as_array().ok_or(PLAN)?;
        let by_id: HashMap<_, _> = changes
            .iter()
            .map(|change| {
                (
                    change["id"].as_str().expect("generated ID"),
                    &change["review"],
                )
            })
            .collect();
        for entry in entries {
            let id = entry["id"].as_str().ok_or(EVIDENCE)?;
            let review = by_id.get(id).ok_or(EVIDENCE)?;
            let outcome = &entry["outcome"];
            let note = evidence(&entry["evidence"])
                .filter(|_| allowed_outcome(review, outcome))
                .ok_or(EVIDENCE)?;
            if resolutions
                .insert(id, json!({"outcome":outcome,"evidence":note}))
                .is_some()
            {
                return Err(EVIDENCE.into());
            }
        }
    }
    let mut outstanding = Vec::new();
    for gate in GATES {
        let supplied = decisions
            .and_then(|value| value["safeguards"].get(gate))
            .filter(|value| !value.is_null());
        let value = if let Some(value) = supplied {
            let note = evidence(&value["evidence"])
                .filter(|_| value["result"] == "verified")
                .ok_or(SAFEGUARDS)?;
            json!({"result":"verified","evidence":note})
        } else {
            outstanding.push(gate);
            Value::Null
        };
        safeguards.insert(gate.to_owned(), value);
    }
    let unreviewed = changes.len() - resolutions.len();
    for change in &mut changes {
        let id = change["id"].as_str().expect("generated ID");
        change["disposition"] = resolutions.remove(id).unwrap_or(Value::Null);
    }
    Ok(
        json!({"format":"veritas-rollback-reconciliation","version":1,"plan":plan,"anchors":anchors,
        "status":if unreviewed > 0 || !outstanding.is_empty() { "blocked" } else { "evidence-complete" },
        "differences":changes.len(),"unreviewed":unreviewed,"outstanding":outstanding,
        "safeguards":safeguards,"board":board,"changes":changes}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hash(digit: &str) -> String {
        digit.repeat(64)
    }

    fn row(record_key: Value, digit: &str, fields: Option<Value>) -> Value {
        let mut row = json!({"recordKey":record_key,"sha256":hash(digit)});
        if let Some(fields) = fields {
            row["keys"] = fields;
        }
        row
    }

    fn table(primary_key: Value, records: Vec<Value>) -> Value {
        json!({"columns":["id","data"],"primaryKey":primary_key,"records":records})
    }

    fn task(id: u32, digit: &str) -> Value {
        json!({"id":id,"sha256":hash(digit),"attachments":[]})
    }

    fn archive(
        revision: u32,
        digit: &str,
        records: Value,
        tasks: Value,
        collections: Value,
    ) -> Value {
        json!({"archiveSha256":hash(digit),"inventory":{"inventoryVersion":2,
            "verified":{"workspace":"fixture","format":"veritas-native-7.1","revision":revision},
            "originalImport":{"origin":"fixture","edition":2},"records":records,
            "board":{"collections":collections,"tasks":tasks}}})
    }

    fn fixtures() -> (Value, Value, [Value; 1]) {
        let previous = archive(
            3,
            "a",
            json!({
                "preview_record_fields":table(json!(["id"]),vec![row(json!("recurring"),"5",Some(json!({"name":"recurring"})))]),
                "preview_clip_history":table(json!([]),vec![row(Value::Null,"4",None)]),
                "preview_team":table(json!(["id"]),vec![row(json!("team"),"2",Some(json!({"slot":0})))]),
                "tasks":table(json!(["id"]),vec![row(json!("\u{e000}"),"1",None),row(json!("\u{10000}"),"3",Some(json!({"field":"workflows"})))]),
            }),
            json!([task(14, "1"), task(2, "2")]),
            json!({"\u{e000}":{"sha256":hash("1")},"\u{10000}":{"sha256":hash("2")}}),
        );
        let post = archive(
            7,
            "b",
            json!({
                "tasks":table(json!(["id"]),vec![row(json!("\u{e000}"),"2",None),row(json!("\u{10000}"),"e",Some(Value::Null))]),
                "preview_team":table(json!(["id"]),vec![row(json!("team"),"3",Some(json!({"slot":0})))]),
                "preview_record_fields":table(json!(["id"]),vec![row(json!("recurring"),"6",Some(json!({"name":"recurring","10":"ten","2":"two","fraction":1e-7})))]),
                "preview_clip_history":table(json!([]),vec![row(Value::Null,"4",None),row(Value::Null,"4",None)]),
            }),
            json!([task(2, "3"), task(30, "4")]),
            json!({"\u{e000}":{"sha256":hash("3")},"\u{10000}":{"sha256":hash("4")}}),
        );
        (
            previous,
            post,
            [json!({"matchedFiles":3,"sha256":hash("f")})],
        )
    }

    #[test]
    fn matches_javascript_change_order_and_plan_hash() {
        let (previous, post, trees) = fixtures();
        let report = reconciliation(&previous, &post, &trees, None).unwrap();
        // These are the JavaScript reconciliation result and plan digests for the same fixture.
        assert_eq!(
            report["plan"],
            "23c73f6e6eea6a7cc14095bd989361b945580e21c99e85b2e00f6368e40d7cbe"
        );
        assert_eq!(
            digest_json(&report),
            "705f856af20ad854cf638e27a35e8a4a47beb04c8c245d4c2e57e506162d0445"
        );
        assert_eq!(report["board"]["tasks"][0]["id"], 14);
        assert_eq!(report["board"]["tasks"][2]["id"], 30);
        assert_eq!(report["changes"][0]["key"], "1");
        assert_eq!(report["changes"][3]["key"], "\u{10000}");
        assert!(report["changes"][4]["before"].get("fields").is_none());
    }

    #[test]
    fn keeps_rollback_blocked_until_each_change_and_safeguard_is_accounted_for() {
        let (previous, post, trees) = fixtures();
        let draft = reconciliation(&previous, &post, &trees, Some(&Value::Null)).unwrap();
        assert_eq!(draft["status"], "blocked");
        let entries = draft["changes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|change| {
                let outcome = match change["review"].as_str().unwrap() {
                    "access" => "verified-access",
                    "effect" => "retained-paused",
                    _ => "reviewed-archive",
                };
                json!({"id":change["id"],"outcome":outcome,"evidence":"Private ledger"})
            })
            .collect::<Vec<_>>();
        let mut decisions = json!({"plan":draft["plan"],"decisions":entries,"safeguards":{}});
        for gate in GATES {
            decisions["safeguards"][gate] =
                json!({"result":"verified","evidence":"Independent review"});
        }
        let report = reconciliation(&previous, &post, &trees, Some(&decisions)).unwrap();
        assert_eq!(report["status"], "evidence-complete");
        assert_eq!(
            report["changes"][2]["disposition"]["outcome"],
            "verified-access"
        );

        let mut altered = decisions.clone();
        altered["safeguards"]["revocations"] = Value::Null;
        let report = reconciliation(&previous, &post, &trees, Some(&altered)).unwrap();
        assert_eq!(report["outstanding"], json!(["revocations"]));
        assert_eq!(report["status"], "blocked");
        altered["safeguards"]["revocations"] = json!({"result":"verified","evidence":"\u{feff}"});
        assert_eq!(
            reconciliation(&previous, &post, &trees, Some(&altered)),
            Err(SAFEGUARDS.into())
        );

        let mut altered = decisions.clone();
        altered["decisions"]
            .as_array_mut()
            .unwrap()
            .push(entries[0].clone());
        assert_eq!(
            reconciliation(&previous, &post, &trees, Some(&altered)),
            Err(EVIDENCE.into())
        );
        altered["decisions"] = json!(entries);
        altered["decisions"][0]["outcome"] = json!("verified-outcome");
        assert_eq!(
            reconciliation(&previous, &post, &trees, Some(&altered)),
            Err(EVIDENCE.into())
        );
        altered["decisions"][0]["outcome"] = json!("reviewed-archive");
        altered["decisions"][0]["evidence"] = json!("𐀀".repeat(513));
        assert_eq!(
            reconciliation(&previous, &post, &trees, Some(&altered)),
            Err(EVIDENCE.into())
        );
        assert_eq!(
            reconciliation(
                &previous,
                &post,
                &[json!({"matchedFiles":4,"sha256":hash("f")})],
                Some(&decisions)
            ),
            Err(PLAN.into())
        );
    }

    #[test]
    fn rejects_rewritten_history_and_different_archive_coverage() {
        let (mut previous, mut post, trees) = fixtures();
        let history = table(json!(["id"]), vec![row(json!("receipt"), "1", None)]);
        previous["inventory"]["records"]["preview_journal"] = history.clone();
        assert_eq!(
            reconciliation(&previous, &post, &trees, None),
            Err("Archive table sets differ.".into())
        );
        post["inventory"]["records"]["preview_journal"] = history;
        post["inventory"]["records"]["preview_journal"]["records"][0]["sha256"] = json!(hash("2"));
        assert_eq!(
            reconciliation(&previous, &post, &trees, None),
            Err(IMMUTABLE.into())
        );
        post["inventory"]["verified"]["revision"] = json!(2);
        assert_eq!(
            reconciliation(&previous, &post, &trees, None),
            Err(ANCHORS.into())
        );
    }
}
