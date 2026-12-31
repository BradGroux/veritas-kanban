//! Inventory all 40 tables before planning an import. The caller is responsible
//! for opening an isolated directory and rejecting links and extra files.
use super::*;

pub fn inspect(
    manifest: &[u8],
    mut read_table: impl FnMut(&str) -> Result<Vec<u8>, BoardError>,
) -> Result<Value, BoardError> {
    let parse = |raw: &[u8]| {
        serde_json::from_slice::<Value>(raw.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(raw))
            .map_err(|_| invalid("Invalid UTF-8 JSON in backup."))
    };
    let manifest = parse(manifest)?;
    let expected = "Expected a complete 6.4 format 3 export.";
    if manifest["formatVersion"] != 3
        || !matches!(
            manifest["scope"]["type"].as_str(),
            Some("database" | "workspace")
        )
        || manifest["tables"]
            .as_object()
            .is_none_or(|entries| entries.len() != TABLES.len())
    {
        return Err(invalid(expected));
    }
    let scope =
        (manifest["scope"]["type"] == "workspace").then(|| &manifest["scope"]["workspaceId"]);
    let mut inventory = serde_json::Map::new();
    let mut draft = None;
    for name in TABLES {
        let raw = read_table(name)?;
        let data = parse(&raw)?;
        let rows = data
            .as_array()
            .filter(|rows| index(&manifest["tables"][name]) == Some(rows.len()))
            .ok_or_else(|| invalid(&format!("Row count mismatch for {name}")))?;
        let mut records = Vec::new();
        for (i, row) in rows.iter().enumerate() {
            let Some(fields) = row.as_object() else {
                return Err(invalid(&format!("Invalid record in {name}")));
            };
            if scope.is_some_and(|scope| {
                row.get("workspace_id").is_some_and(|id| id != scope)
                    || name == "workspaces" && row["id"] != *scope
            }) {
                return Err(invalid(&format!("Workspace mismatch in {name}")));
            }
            let mut entry = json!({"index":i,"fields":fields.keys().collect::<Vec<_>>(),"disposition":"archive and reconcile"});
            if name == "tasks" {
                let input = row["task_json"].as_str().ok_or_else(|| invalid(CHECK))?;
                let task = parse(input.as_bytes())?;
                let keys = task.as_object().ok_or_else(|| invalid(CHECK))?;
                entry["source"] = row["id"].clone();
                entry["disposition"] = json!(if row["deleted_at"].is_null() {
                    "see task mapping"
                } else {
                    "deleted, archive only"
                });
                entry["taskFields"] = json!(keys.keys().collect::<Vec<_>>());
            }
            records.push(entry);
        }
        inventory.insert(
            name.to_owned(),
            json!({"rows":rows.len(),"sha256":sha256(&raw),"records":records}),
        );
        if name == "tasks" && !rows.is_empty() {
            let migration = plan(&json!({"projects":[],"types":[],"tasks":[]}), &raw)?;
            if scope.is_some_and(|scope| *scope != migration.workspace) {
                return Err(invalid("Workspace mismatch."));
            }
            draft = Some(migration);
        }
    }
    let estimated = draft.as_ref().map(|plan| {
        plan.capacity(&Destination {
            workspace: "",
            revision: 1,
            version: 0,
            name: "You",
            limit: 8 << 20,
        })
    });
    Ok(
        json!({"attachmentRows":inventory["task_attachments"]["rows"],"inventory":inventory,
            "estimatedEmptyBoardSave":estimated,"workspaceExclusions":if scope.is_some() {
                vec!["app_config_documents","managed_list_items","task_templates","prompt_templates","prompt_versions","prompt_usage"]
            } else { Vec::new() },
            "attachmentMetadata":draft.as_ref().map_or(0,|draft| draft.attachments.len()),
            "filesVerified":false,"workspace":draft.as_ref().map(|draft| draft.workspace.as_str()),
            "projects":draft.as_ref().map_or(0,|draft| draft.project_count),
            "tasks":draft.as_ref().map_or(0,|draft| draft.tasks.len()),
            "report":draft.map_or_else(Vec::new,|draft| draft.report)
        }),
    )
}
