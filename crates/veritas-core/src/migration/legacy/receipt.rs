use super::*;
use crate::migration::personal::json_bytes;

pub const TABLES: [&str; 40] = [
    "workspaces",
    "users",
    "workspace_memberships",
    "workspace_invitations",
    "app_config_documents",
    "tasks",
    "task_attachments",
    "task_deliverables",
    "managed_list_items",
    "task_templates",
    "prompt_templates",
    "prompt_versions",
    "prompt_usage",
    "activity_events",
    "status_history",
    "telemetry_events",
    "decision_records",
    "governance_decision_traces",
    "feedback_records",
    "scoring_profiles",
    "scoring_evaluations",
    "drift_alerts",
    "drift_baselines",
    "audit_entries",
    "agent_policies",
    "tool_policies",
    "workflow_definitions",
    "workflow_acls",
    "workflow_audit_events",
    "workflow_runs",
    "chat_sessions",
    "chat_messages",
    "squad_messages",
    "notifications",
    "thread_subscriptions",
    "scheduled_deliverables",
    "scheduled_deliverable_runs",
    "work_products",
    "work_product_versions",
    "work_product_artifacts",
];

pub fn backup_identity(
    report: &Value,
    workspace: &str,
    task_hash: &str,
    count: usize,
) -> Result<String, BoardError> {
    let rows = report["inventory"]
        .as_object()
        .filter(|rows| rows.len() == TABLES.len())
        .ok_or_else(|| {
            invalid("Choose the complete rehearsal.json report from the 6.4 backup check.")
        })?;
    let missing = "Run the 6.4 backup check again. The table inventory is incomplete.";
    let entries = TABLES
        .into_iter()
        .map(|name| {
            let row = rows.get(name).ok_or_else(|| invalid(missing))?;
            let count = index(&row["rows"]).ok_or_else(|| invalid(missing))?;
            let hash = digest(&row["sha256"]).ok_or_else(|| invalid(missing))?;
            Ok(json!([name, count, hash]))
        })
        .collect::<Result<Vec<_>, BoardError>>()?;
    if report["workspace"] != workspace
        || rows["tasks"]["sha256"] != task_hash
        || index(&rows["tasks"]["rows"]) != Some(count)
    {
        return Err(invalid(
            "Choose tasks.json and rehearsal.json from the same 6.4 export.",
        ));
    }
    Ok(sha256(&json_bytes(&json!(entries))))
}

pub fn prepare_record(
    plan: &Plan,
    destination: &Destination<'_>,
    backup: &str,
    owner: &str,
    mutation: uuid::Uuid,
    created: i64,
) -> Result<Value, BoardError> {
    if digest(&json!(backup)).is_none() {
        return Err(invalid("Check the original backup before continuing."));
    }
    let report = plan.reconciliation(destination, Some(backup), "unconfirmed", None);
    if plan.tasks.is_empty() || report["capacity"]["fits"] != true {
        return Err(invalid(
            "Check the destination capacity and selected tasks.",
        ));
    }
    let mut binding = json!([
        plan.inventory,
        backup,
        plan.workspace,
        destination.workspace,
        owner,
        destination.revision,
        destination.version,
        destination.name,
        plan.data
    ]);
    binding.sort_all_objects();
    let selection = sha256(&json_bytes(&binding));
    let rows: Vec<_> = report["rows"].as_array().into_iter().flatten().map(|row| {
        let mut item = json!({"source":row["source"],"disposition":row["disposition"]});
        if let Some(target) = row.get("target") {
            item["target"] = target.clone();
            item["disposition"] = json!("pending");
            item["backupFields"] = row["backupFields"].clone();
            item["files"] = json!(row["attachments"].as_array().into_iter().flatten()
                .map(|file| json!({"sha256":file["sha256"],"disposition":file["disposition"]})).collect::<Vec<_>>());
        }
        item
    }).collect();
    Ok(
        json!({"owner":owner,"backupId":backup,"source":plan.workspace,"destination":destination.workspace,
        "mutation":mutation,"inventory":plan.inventory,"selection":selection,"baseRevision":destination.revision,
        "accountVersion":destination.version,"created":created,"phase":"unconfirmed",
        "backup":"Owner confirmed backup check. Restore unverified.",
        "preserved":["Accounts","Access","Preferences","6.4 originals"],
        "pending":["Compare imported rows and files","Verify a separate restore"],"rows":rows}),
    )
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Observation {
    Committed,
    Retry,
    Review,
}

/// The durable receipt is authoritative only when its original IDs still
/// resolve and every selected attachment checksum is present at that task.
pub fn observed(record: &Value, state: &Value, receipt: Option<&Value>) -> Observation {
    use Observation::*;
    let actor = index(&state["slot"]).and_then(|slot| state["accounts"].get(slot));
    if record["destination"] != state["workspace"]
        || actor.is_none_or(|actor| actor["id"] != record["owner"] || actor["role"] != "owner")
    {
        return Review;
    }
    let (Some(rows), Some(tasks), Some(base), Some(current)) = (
        record["rows"].as_array(),
        state["shared"]["tasks"].as_array(),
        record["baseRevision"].as_i64(),
        state["revision"].as_i64(),
    ) else {
        return Review;
    };
    let targeted = rows
        .iter()
        .filter(|row| row.get("target").is_some())
        .collect::<Vec<_>>();
    if targeted.is_empty() {
        return Review;
    }
    if receipt
        .and_then(|receipt| receipt["revision"].as_i64())
        .is_some_and(|revision| Some(revision) == base.checked_add(1) && revision <= current)
    {
        let mapped: HashMap<_, _> = tasks
            .iter()
            .filter_map(|t| Some((t["legacyId"].as_str()?, t)))
            .collect();
        if targeted.iter().all(|row| {
            row["source"]
                .as_str()
                .and_then(|source| mapped.get(source))
                .is_some_and(|t| {
                    row["target"] == format!("VK-{}", t["id"]) && selected_files_match(row, t)
                })
        }) {
            return Committed;
        }
    }
    if receipt.is_none()
        && record["phase"] == "unconfirmed"
        && current == base
        && record["accountVersion"] == state["version"]
    {
        let known: HashSet<_> = tasks
            .iter()
            .filter_map(|t| t["legacyId"].as_str())
            .collect();
        let ids: HashSet<_> = tasks.iter().map(|t| format!("VK-{}", t["id"])).collect();
        if targeted.iter().all(|row| {
            row["source"].as_str().is_some_and(|id| !known.contains(id))
                && row["target"].as_str().is_some_and(|id| !ids.contains(id))
        }) {
            return Retry;
        }
    }
    Review
}

fn selected_files_match(row: &Value, task: &Value) -> bool {
    let mut hashes: Vec<_> = task["sources"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|source| STANDARD.decode(source["bytes"].as_str()?).ok())
        .map(|bytes| sha256(&bytes))
        .collect();
    row["files"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|file| file["disposition"] == "selected")
        .all(|file| {
            let position = hashes
                .iter()
                .position(|hash| Some(hash.as_str()) == digest(&file["sha256"]));
            if let Some(position) = position {
                hashes.swap_remove(position);
            }
            position.is_some()
        })
}

pub fn committed(record: &Value, revision: i64) -> Value {
    let mut result = record.clone();
    result["phase"] = json!("committed");
    result["committedRevision"] = json!(revision);
    if let Some(rows) = result["rows"].as_array_mut() {
        for row in rows.iter_mut().filter(|row| row.get("target").is_some()) {
            row["disposition"] = json!("imported");
        }
    }
    result
}

pub fn retry_record<'a>(
    entries: &'a [Value],
    candidate: &Value,
) -> Result<Option<&'a Value>, BoardError> {
    let arrays = |value: &Value| -> Vec<String> {
        value["rows"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|row| row.get("target").is_some())
            .filter_map(|row| row["source"].as_str().map(str::to_owned))
            .collect()
    };
    let sources: HashSet<_> = arrays(candidate).into_iter().collect();
    let mut matches = entries.iter().filter(|entry| {
        entry["phase"] == "unconfirmed"
            && ["owner", "destination", "source"]
                .iter()
                .all(|key| entry[key] == candidate[key])
            && arrays(entry).iter().any(|source| sources.contains(source))
    });
    let Some(prior) = matches.next() else {
        return Ok(None);
    };
    if matches.next().is_some()
        || ["backupId", "inventory", "selection"]
            .iter()
            .any(|key| prior[key] != candidate[key])
    {
        return Err(invalid(
            "An earlier import covers these tasks. Check its receipt and compare the original files and destination before starting again.",
        ));
    }
    Ok(Some(prior))
}
