//! Review a single 6.4 SQLite export scope against a destination snapshot.
use std::collections::{HashMap, HashSet};

use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};

use super::*;
mod bundle;
pub use bundle::inspect as inspect_bundle;

mod receipt;
pub use receipt::{
    Observation, TABLES, backup_identity, committed, observed, prepare_record, retry_record,
};

const CHECK: &str = "Check the 6.4 task export.";
const DRAFT: &str = "Check the destination board.";
const MISSING: &str =
    "A prerequisite is missing or deleted. Reconcile the source before importing.";

struct Attachment {
    task: usize,
    metadata: Value,
}

pub struct SelectedFile<'a> {
    pub stored_name: &'a str,
    pub bytes: &'a [u8],
}

pub struct Plan {
    pub data: Value,
    pub workspace: String,
    pub project_count: usize,
    pub source_count: usize,
    pub inventory: String,
    report: Vec<Value>,
    attachments: Vec<Attachment>,
    tasks: HashMap<String, usize>,
    selected: HashSet<String>,
}

pub struct Destination<'a> {
    pub workspace: &'a str,
    pub revision: i64,
    pub version: i64,
    pub name: &'a str,
    pub limit: usize,
}

impl Plan {
    pub fn new_tasks(&self) -> &[Value] {
        let rows = self.data["tasks"].as_array().map_or(&[][..], Vec::as_slice);
        &rows[rows.len().saturating_sub(self.tasks.len())..]
    }

    pub fn verify_inventory(&self, report: &Value) -> Result<String, BoardError> {
        backup_identity(report, &self.workspace, &self.inventory, self.source_count)
    }

    pub fn attach_selected(&mut self, files: &[SelectedFile<'_>]) -> Result<(), BoardError> {
        if files.is_empty() {
            return Ok(());
        }
        let mut names = HashMap::new();
        for entry in &self.attachments {
            let name = entry.metadata["filename"]
                .as_str()
                .ok_or_else(|| invalid("Ambiguous attachment name. Reconcile the backup."))?;
            if names.insert(name, entry).is_some() {
                return Err(invalid("Ambiguous attachment name. Reconcile the backup."));
            }
        }
        let mut size = read_array(&self.data["tasks"], DRAFT)?
            .iter()
            .flat_map(|task| task["sources"].as_array().into_iter().flatten())
            .filter_map(|file| file["bytes"].as_str())
            .map(str::len)
            .fold(0usize, usize::saturating_add);
        let mut approved = Vec::new();
        for file in files {
            let entry = names
                .remove(file.stored_name)
                .filter(|_| !self.selected.contains(file.stored_name))
                .ok_or_else(|| {
                    invalid(
                        "Choose each original stored attachment once, using its stored filename.",
                    )
                })?;
            let metadata = &entry.metadata;
            let rejection = "Only verified attachments up to 256 KiB can move. Retain other files in the backup.";
            let original = metadata["originalName"]
                .as_str()
                .filter(|name| {
                    (1..=512).contains(&name.encode_utf16().count())
                        && !name.contains(['/', '\\', '\0'])
                })
                .ok_or_else(|| invalid(rejection))?;
            if metadata["validationStatus"] != "valid"
                || !(metadata["retentionStatus"].is_null()
                    || matches!(
                        metadata["retentionStatus"].as_str(),
                        Some("active" | "archived")
                    ))
                || metadata["size"].as_u64() != Some(file.bytes.len() as u64)
                || !(1..=262_144).contains(&file.bytes.len())
            {
                return Err(invalid(rejection));
            }
            if digest(&metadata["sha256"]) != Some(sha256(file.bytes).as_str()) {
                return Err(invalid(
                    "Attachment checksum mismatch. Check your original files.",
                ));
            }
            let bytes = STANDARD.encode(file.bytes);
            size = size.saturating_add(bytes.len());
            if size > 2_796_204 {
                return Err(invalid("The board attachment allowance is full."));
            }
            approved.push((
                entry.task,
                file.stored_name.to_owned(),
                json!({"name":original,"bytes":bytes}),
            ));
        }
        for (id, name, source) in approved {
            let task = &mut self.data["tasks"][id];
            if task.get("sources").is_none() {
                task["sources"] = json!([]);
            }
            array_mut(&mut task["sources"], DRAFT)?.push(source);
            self.selected.insert(name);
        }
        Ok(())
    }

    pub fn capacity(&self, destination: &Destination<'_>) -> Value {
        let data = json!({"mutation":"00000000-0000-0000-0000-000000000000",
            "revision":destination.revision,"version":destination.version,"name":destination.name,"data":self.data});
        let bytes = super::personal::json_bytes(&data).len();
        json!({"bytes":bytes,"limit":destination.limit,"fits":bytes <= destination.limit})
    }

    pub fn reconciliation(
        &self,
        destination: &Destination<'_>,
        backup: Option<&str>,
        phase: &str,
        revision: Option<i64>,
    ) -> Value {
        let mut files = HashMap::<_, Vec<_>>::new();
        for entry in &self.attachments {
            let m = &entry.metadata;
            files.entry(entry.task).or_default().push(json!({
                "id":m["id"],"storedName":m["filename"],"name":m["originalName"],"sha256":m["sha256"],
                "disposition":if m["filename"].as_str().is_some_and(|name| self.selected.contains(name)) {"selected"} else {"backup only"},
            }));
        }
        let rows = self
            .report
            .iter()
            .cloned()
            .map(|mut row| {
                if let Some(id) = row["source"].as_str().and_then(|id| self.tasks.get(id)) {
                    let task = &self.data["tasks"][*id];
                    row["disposition"] = json!(if phase == "committed" {
                        "imported"
                    } else {
                        phase
                    });
                    row["dependencies"] = json!(
                        task["links"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .map(|link| format!("VK-{}", link["target"]))
                            .collect::<Vec<_>>()
                    );
                    row["attachments"] = json!(files.remove(id).unwrap_or_default());
                    row["reviewStatus"] = task["block"].clone();
                }
                row
            })
            .collect::<Vec<_>>();
        json!({
            "format":"veritas-64-reconciliation","version":1,"phase":phase,"sourceWorkspace":self.workspace,
            "backupId":backup,"destination":destination.workspace,"baseRevision":destination.revision,
            "committedRevision":revision,"capacity":self.capacity(destination),
            "scope":"Tasks and selected files only. Compare other records with the private bundle inventory.",
            "rows":rows
        })
    }
}

fn text(value: &Value) -> Result<&str, BoardError> {
    pleasant(value).ok_or_else(|| invalid(CHECK))
}

fn source_text(raw: &[u8]) -> Result<&str, BoardError> {
    if raw.len() > MIGRATION_LIMIT {
        return Err(invalid("Use a 6.4 export up to 64 MiB."));
    }
    std::str::from_utf8(raw)
        .map(|value| value.trim_start_matches('\u{feff}'))
        .map_err(|_| invalid("Choose tasks.json from the 6.4 export."))
}

fn checks(task: &Value) -> Result<Vec<Value>, BoardError> {
    let mut result = Vec::new();
    for (group, key, done) in [
        ("subtasks", "title", "completed"),
        ("verificationSteps", "description", "checked"),
    ] {
        for check in optional_list(&task[group])? {
            result.push(json!([
                text(&check[key])?,
                check[done].as_bool().ok_or_else(|| invalid(CHECK))?
            ]));
        }
    }
    Ok(result)
}

fn comments(task: &Value) -> Result<Vec<String>, BoardError> {
    optional_list(&task["comments"])?
        .iter()
        .map(|comment| {
            Ok(format!(
                "{} · {}\n{}",
                text(&comment["timestamp"])?,
                text(&comment["author"])?,
                text(&comment["text"])?
            ))
        })
        .collect()
}

fn omissions(task: &Value, seconds: f64) -> Result<Vec<String>, BoardError> {
    const MAPPED: &[&str] = &[
        "id",
        "title",
        "description",
        "project",
        "type",
        "status",
        "priority",
        "subtasks",
        "verificationSteps",
        "dependencies",
        "blockedBy",
        "timeTracking",
        "comments",
    ];
    let mut result = Vec::new();
    let mut add = |record: &Value, keys: &[&str], prefix: &str| {
        if let Some(object) = record.as_object() {
            result.extend(
                object
                    .keys()
                    .filter(|key| !keys.contains(&key.as_str()))
                    .map(|key| format!("{prefix}{key}")),
            );
        }
    };
    add(task, MAPPED, "");
    for (group, keys) in [
        ("subtasks", &["title", "completed"][..]),
        ("verificationSteps", &["description", "checked"][..]),
        ("comments", &["author", "timestamp", "text"][..]),
    ] {
        for (i, item) in optional_list(&task[group])?.iter().enumerate() {
            add(item, keys, &format!("{group}[{i}]."));
        }
    }
    add(
        &task["dependencies"],
        &["depends_on", "blocks"],
        "dependencies.",
    );
    add(&task["timeTracking"], &["totalSeconds"], "timeTracking.");
    if seconds % 60.0 != 0.0 {
        result.push("timeTracking.totalSeconds".to_string());
    }
    Ok(result)
}

fn project(
    row: &Value,
    board: &mut Value,
    projects: &mut HashMap<Option<String>, usize>,
    names: &mut HashSet<String>,
) -> Result<usize, BoardError> {
    let name = if row["project"].is_null() || row["project"] == "" {
        None
    } else {
        Some(text(&row["project"])?.to_owned())
    };
    if let Some(p) = projects.get(&name) {
        return Ok(*p);
    }
    let label = format!("6.4 · {}", name.as_deref().unwrap_or("Unassigned"));
    if !names.insert(label.to_lowercase()) {
        return Err(invalid("Project name collision. Use a fresh destination."));
    }
    let list = array_mut(&mut board["projects"], DRAFT)?;
    let slot = list.len();
    list.push(json!(label));
    projects.insert(name, slot);
    Ok(slot)
}

struct Mapped {
    task: Value,
    report: Value,
    attachments: Vec<Value>,
    needs: Vec<Value>,
    blocks: Vec<Value>,
}

fn map_task(
    row: &Value,
    task: &Value,
    next: i64,
    p: usize,
    kind: usize,
) -> Result<Mapped, BoardError> {
    let status = text(&task["status"])?;
    let priority = ["critical", "high", "medium", "low"]
        .iter()
        .position(|v| task["priority"] == *v)
        .ok_or_else(|| invalid(CHECK))?;
    let seconds = if task["timeTracking"]["totalSeconds"].is_null() {
        0.0
    } else {
        task["timeTracking"]["totalSeconds"]
            .as_f64()
            .filter(|n| *n >= 0.0 && *n <= MAX_SAFE as f64)
            .ok_or_else(|| invalid(CHECK))?
    };
    let desc = task["description"].as_str().ok_or_else(|| invalid(CHECK))?;
    let comments = comments(task)?;
    let checks = checks(task)?;
    let stage = match status {
        "done" if checks.iter().all(|row| row[1] == true) => 3,
        "in-progress" => 1,
        _ => 0,
    };
    let flag = !matches!(status, "todo" | "in-progress" | "done") || status == "done" && stage != 3;
    let area = match row["storage_state"].as_str() {
        Some("archived") => "archive",
        Some("backlog") => "backlog",
        _ => "",
    };
    let old = text(&task["id"])?;
    let title = text(&task["title"])?;
    let notes = std::iter::once(format!("6.4 · {old} · {status}"))
        .chain((!desc.is_empty()).then(|| desc.to_string()))
        .chain(comments.iter().cloned())
        .collect::<Vec<_>>()
        .join("\n\n");
    let mut mapped = json!({"id":next,"legacyId":old,"p":p,"type":kind,"title":title,"desc":notes,
        "priority":priority,"s":stage,"owner":-1,"reviewer":-1,"date":"",
        "minutes":(seconds / 60.0).floor() as i64,"checks":checks,"events":[],"output":"","bin":area});
    if flag {
        mapped["block"] = json!(format!("Review 6.4 status · {status}"));
    }
    let report = json!({"source":old,"target":format!("VK-{next}"),"title":title,"sourceType":task["type"],
        "sourcePriority":task["priority"],"priority":(["Urgent","High","Normal","Low"][priority]),
        "sourceSeconds":seconds,"minutes":mapped["minutes"],"discardedSeconds":seconds % 60.0,"from":status,
        "to":if flag {"To do · blocked"} else if stage == 3 {"Done"} else if stage == 1 {"In progress"} else {"To do"},
        "area":if area.is_empty() {"board"} else {area},"comments":comments.len(),"checks":checks.len(),
        "backupFields":omissions(task, seconds)?});
    let attachments = optional_list(&task["attachments"])?.to_vec();
    if attachments.iter().any(|value| !value.is_object()) {
        return Err(invalid(CHECK));
    }
    Ok(Mapped {
        task: mapped,
        report,
        attachments,
        needs: optional_list(&task["blockedBy"])?
            .iter()
            .chain(optional_list(&task["dependencies"]["depends_on"])?)
            .cloned()
            .collect(),
        blocks: optional_list(&task["dependencies"]["blocks"])?.to_vec(),
    })
}

pub fn plan(board: &Value, raw: &[u8]) -> Result<Plan, BoardError> {
    let source: Value = serde_json::from_str(source_text(raw)?)
        .map_err(|_| invalid("Choose tasks.json from the 6.4 export."))?;
    let rows = source
        .as_array()
        .filter(|rows| !rows.is_empty())
        .ok_or_else(|| invalid("Choose the nonempty data/sqlite/tasks.json file."))?;
    let mut plan = Plan {
        data: board.clone(),
        workspace: String::new(),
        project_count: 0,
        source_count: rows.len(),
        inventory: sha256(raw),
        report: Vec::new(),
        attachments: Vec::new(),
        tasks: HashMap::new(),
        selected: HashSet::new(),
    };
    let mut next = max_id(board)?;
    let mut projects = HashMap::new();
    let mut names = read_array(&board["projects"], DRAFT)?
        .iter()
        .filter_map(Value::as_str)
        .map(str::to_lowercase)
        .collect();
    let known: HashSet<_> = read_array(&board["tasks"], DRAFT)?
        .iter()
        .filter_map(|task| task["legacyId"].as_str())
        .collect();
    let mut seen = HashSet::new();
    let mut edges = Vec::new();
    for row in rows {
        if !row["task_json"].is_string()
            || !matches!(
                row["storage_state"].as_str(),
                Some("active" | "archived" | "backlog")
            )
        {
            return Err(invalid(
                "Select 6.4 data/sqlite/tasks.json, not a task list or database.",
            ));
        }
        let scope = text(&row["workspace_id"])?;
        if plan.workspace.is_empty() {
            plan.workspace = scope.to_owned();
        }
        if plan.workspace != scope {
            return Err(invalid("Export one workspace at a time."));
        }
        let id = text(&row["id"])?;
        if !legacy_id(id) || !seen.insert(id) {
            return Err(invalid("Invalid or duplicate source ID."));
        }
        if !row["deleted_at"].is_null() {
            plan.report
                .push(json!({"source":id,"disposition":"Deleted · retained only in backup"}));
            continue;
        }
        if known.contains(id) {
            return Err(invalid("Already imported. No tasks changed."));
        }
        let task: Value = serde_json::from_str(text(&row["task_json"])?)
            .map_err(|_| invalid(&format!("Invalid task JSON for {id}")))?;
        if ["id", "title", "status", "type", "priority", "project"]
            .iter()
            .any(|key| task[key] != row[key])
        {
            return Err(invalid(&format!("Source columns disagree for {id}")));
        }
        if !task["deletedAt"].is_null() && task["deletedAt"] != "" && task["deletedAt"] != false {
            return Err(invalid("Resolve inconsistent deletion state in 6.4."));
        }
        let p = project(&task, &mut plan.data, &mut projects, &mut names)?;
        let kind = type_slot(&mut plan.data, text(&task["type"])?)?;
        let mut mapped = map_task(row, &task, fresh_id(&mut next)?, p, kind)?;
        mapped.report["project"] = plan.data["projects"][p].clone();
        mapped.report["type"] = plan.data["types"][kind].clone();
        let data = array_mut(&mut plan.data["tasks"], DRAFT)?;
        let slot = data.len();
        data.push(mapped.task);
        plan.tasks.insert(id.to_owned(), slot);
        edges.push((slot, mapped.needs, mapped.blocks));
        plan.attachments
            .extend(mapped.attachments.into_iter().map(|metadata| Attachment {
                task: slot,
                metadata,
            }));
        plan.report.push(mapped.report);
    }
    for (task, needs, blocks) in edges {
        for (ids, reverse) in [(needs, false), (blocks, true)] {
            for id in ids {
                let other = id
                    .as_str()
                    .and_then(|id| plan.tasks.get(id))
                    .copied()
                    .ok_or_else(|| invalid(MISSING))?;
                let (from, to) = if reverse {
                    (other, task)
                } else {
                    (task, other)
                };
                let target = plan.data["tasks"][to]["id"].clone();
                let row = &mut plan.data["tasks"][from];
                if row.get("links").is_none() {
                    row["links"] = json!([]);
                }
                let links = array_mut(&mut row["links"], CHECK)?;
                if !links.iter().any(|link| link["target"] == target) {
                    links.push(json!({"v":1,"kind":"dependsOn","target":target}));
                }
            }
        }
    }
    crate::board::validate_graph(&plan.data)?;
    plan.project_count = projects.len();
    Ok(plan)
}
