//! Export only the content selected for transfer. Runtime state, files and
//! credentials do not enter the format and are never read from the input.
use std::collections::{HashMap, HashSet};

use jiff::civil::Date;

use super::*;

const FORMAT: &str = "veritas-work-transfer";
const INTACT: &str = "Choose an intact VERITAS work transfer.";
const DESTINATION: &str = "Check the destination board.";

pub struct Transfer {
    pub data: Value,
    pub pairs: Vec<(i64, i64)>,
}

pub fn export(
    board: &Value,
    source: &str,
    projects: &[usize],
    description: bool,
) -> Result<Value, BoardError> {
    let names = read_array(&board["projects"], INTACT)?;
    let types = read_array(&board["types"], INTACT)?;
    let chosen = projects
        .iter()
        .map(|p| {
            names
                .get(*p)
                .and_then(pleasant)
                .ok_or_else(|| invalid("Choose a project."))
        })
        .collect::<Result<Vec<_>, _>>()?;
    if chosen.is_empty() {
        return Err(invalid("Choose a project."));
    }
    let entries = read_array(&board["tasks"], INTACT)?
        .iter()
        .filter(|task| index(&task["p"]).is_some_and(|p| projects.contains(&p)))
        .cloned()
        .collect::<Vec<_>>();
    crate::board::validate_graph(&json!({"tasks":entries}))
        .map_err(|_| invalid("Include every project referenced by the selected tasks."))?;
    let tasks = entries
        .iter()
        .map(|task| {
            let project = index(&task["p"])
                .and_then(|p| projects.iter().position(|n| *n == p))
                .ok_or_else(|| invalid(INTACT))?;
            let kind = index(&task["type"])
                .and_then(|kind| types.get(kind))
                .and_then(pleasant)
                .ok_or_else(|| invalid(INTACT))?;
            let checks = read_array(&task["checks"], INTACT)?
                .iter()
                .map(|check| json!([check[0], check[1]]))
                .collect::<Vec<_>>();
            let links = task["links"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|link| json!({"v":1,"kind":link["kind"],"target":link["target"]}))
                .collect::<Vec<_>>();
            let detail = if description {
                task["desc"].as_str().unwrap_or("")
            } else {
                ""
            };
            Ok(
                json!({"id":task["id"],"project":project,"title":task["title"],"type":kind,
            "priority":task["priority"].as_i64().unwrap_or(2),"date":task["date"],
            "area":task["bin"],"stage":task["s"],"checks":checks,"parent":task["parent"],
            "links":links,"description":detail}),
            )
        })
        .collect::<Result<Vec<_>, BoardError>>()?;
    Ok(json!({"format":FORMAT,"version":1,"source":source,"projects":chosen,"tasks":tasks}))
}

pub fn read(raw: &[u8]) -> Result<Value, BoardError> {
    if raw.len() > MIGRATION_LIMIT {
        return Err(invalid("Choose a file up to 64 MiB."));
    }
    serde_json::from_slice(raw).map_err(|_| invalid(INTACT))
}

pub fn plan(board: &Value, file: &Value, destination: &str) -> Result<Transfer, BoardError> {
    if file["format"] != FORMAT || file["version"] != 1 {
        return Err(invalid(INTACT));
    }
    let source = pleasant(&file["source"]).ok_or_else(|| invalid(INTACT))?;
    if source == destination {
        return Err(invalid("This transfer came from the current board."));
    }
    let project_names = read_array(&file["projects"], INTACT)?;
    if project_names.is_empty() {
        return Err(invalid(INTACT));
    }
    let mut data = board.clone();
    let projects = array_mut(&mut data["projects"], DESTINATION)?;
    let base = projects.len();
    let mut known: HashSet<_> = projects
        .iter()
        .filter_map(Value::as_str)
        .map(str::to_lowercase)
        .collect();
    for value in project_names {
        let name = pleasant(value).ok_or_else(|| invalid(INTACT))?;
        let label = format!("Imported · {name}");
        if !known.insert(label.to_lowercase()) {
            return Err(invalid(
                "Project already exists. Compare the existing work before continuing.",
            ));
        }
        projects.push(json!(label));
    }
    let tasks = read_array(&file["tasks"], INTACT)?;
    let mut next = max_id(board)?;
    let mut ids = HashMap::new();
    let known: HashSet<_> = read_array(&board["tasks"], DESTINATION)?
        .iter()
        .filter_map(|t| t["transferKey"].as_str())
        .collect();
    let mut pairs = Vec::new();
    for task in tasks {
        let id = task["id"]
            .as_i64()
            .filter(|id| (0..=MAX_SAFE).contains(id))
            .ok_or_else(|| invalid(INTACT))?;
        let key = json!([source, id]).to_string();
        if known.contains(key.as_str()) {
            return Err(invalid("Previously imported task. No changes were made."));
        }
        let target = fresh_id(&mut next)?;
        if ids.insert(id, target).is_some() {
            return Err(invalid("Duplicate task ID."));
        }
        pairs.push((id, target));
    }
    crate::board::validate_graph(file)?;
    for task in tasks {
        let id = task["id"].as_i64().ok_or_else(|| invalid(INTACT))?;
        let title = pleasant(&task["title"]).ok_or_else(|| invalid(INTACT))?;
        let kind = type_slot(
            &mut data,
            pleasant(&task["type"]).ok_or_else(|| invalid(INTACT))?,
        )?;
        let desc = task["description"]
            .as_str()
            .ok_or_else(|| invalid(INTACT))?;
        let date = task["date"]
            .as_str()
            .filter(|date| {
                date.is_empty()
                    || date.len() == 10
                        && !date.starts_with("0000")
                        && date
                            .parse::<Date>()
                            .is_ok_and(|parsed| parsed.to_string() == *date)
            })
            .ok_or_else(|| invalid(INTACT))?;
        let area = task["area"]
            .as_str()
            .filter(|area| matches!(*area, "" | "archive" | "backlog"))
            .ok_or_else(|| invalid(INTACT))?;
        let stage = task["stage"]
            .as_i64()
            .filter(|stage| (0..=3).contains(stage))
            .ok_or_else(|| invalid(INTACT))?;
        let p = index(&task["project"])
            .filter(|p| *p < project_names.len())
            .ok_or_else(|| invalid(INTACT))?;
        let priority = if task["priority"].is_null() {
            2
        } else {
            task["priority"]
                .as_i64()
                .filter(|p| (0..=3).contains(p))
                .ok_or_else(|| invalid("Invalid priority."))?
        };
        let checks = read_array(&task["checks"], INTACT)?
            .iter()
            .map(|check| {
                if !check.is_array() || !check[1].is_boolean() {
                    return Err(invalid(INTACT));
                }
                Ok(json!([
                    pleasant(&check[0]).ok_or_else(|| invalid(INTACT))?,
                    check[1]
                ]))
            })
            .collect::<Result<Vec<_>, BoardError>>()?;
        let remap = |id: &Value| {
            id.as_i64()
                .and_then(|id| ids.get(&id))
                .copied()
                .ok_or_else(|| invalid(INTACT))
        };
        let links = read_array(&task["links"], INTACT)?
            .iter()
            .map(|link| Ok(json!({"v":1,"kind":link["kind"],"target":remap(&link["target"])?})))
            .collect::<Result<Vec<_>, BoardError>>()?;
        let mut row = json!({"id":remap(&task["id"])?,"transferKey":json!([source,id]).to_string(),
            "p":base+p,"title":title,"desc":desc,"type":kind,"priority":priority,"date":date,"bin":area,
            "checks":checks,"s":if stage == 2 {0} else {stage},"owner":-1,"reviewer":-1,
            "events":[],"minutes":0,"output":"","links":links});
        if !task["parent"].is_null() {
            row["parent"] = json!(remap(&task["parent"])?);
        }
        array_mut(&mut data["tasks"], DESTINATION)?.push(row);
    }
    crate::board::validate_graph(&data)?;
    Ok(Transfer { data, pairs })
}
