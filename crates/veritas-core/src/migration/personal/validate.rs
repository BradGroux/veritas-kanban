use super::*;

pub(super) fn safe_keys(value: &Value) -> bool {
    match value {
        Value::Object(fields) => fields.iter().all(|(key, value)| {
            !matches!(key.as_str(), "__proto__" | "prototype" | "constructor") && safe_keys(value)
        }),
        Value::Array(items) => items.iter().all(safe_keys),
        _ => true,
    }
}

fn list(value: &Value, item: impl Fn(&Value) -> bool) -> bool {
    value.as_array().is_some_and(|rows| rows.iter().all(item))
}

fn optional(value: &Value, key: &str, item: impl Fn(&Value) -> bool) -> bool {
    value.get(key).is_none_or(|rows| list(rows, item))
}

fn slot(value: &Value) -> bool {
    *value == -1 || index(value).is_some()
}
fn strings(value: &Value, keys: &[&str]) -> bool {
    keys.iter().all(|key| value[key].is_string())
}
fn uuid(value: &Value) -> bool {
    value
        .as_str()
        .is_some_and(|id| id.len() == 36 && Uuid::parse_str(id).is_ok())
}

fn template(row: &Value) -> bool {
    let defaults = &row[2];
    row.as_array().is_some_and(|row| matches!(row.len(), 2 | 3))
        && row[0].is_string()
        && row[1].is_string()
        && (row[2].is_null() && row.as_array().is_some_and(|row| row.len() == 2)
            || strings(defaults, &["taskTitle", "description", "days"])
                && index(&defaults["kind"]).is_some()
                && ["projectId", "assignee", "reviewBy"]
                    .iter()
                    .all(|key| slot(&defaults[key])))
}

fn action(row: &Value) -> bool {
    strings(row, &["name", "usage"])
        && ["inputs", "output", "limits", "failure"]
            .iter()
            .all(|key| row.get(key).is_none_or(Value::is_string))
        && row.get("effect").is_none_or(|v| {
            matches!(
                v.as_str(),
                Some("Read only" | "Create or update" | "Send or publish" | "Delete")
            )
        })
        && row.get("approval").is_none_or(|v| {
            *v == "Ask before each use"
                || *v == "No approval for reads" && row["effect"] == "Read only"
        })
}

fn edition(row: &Value) -> bool {
    row["name"].is_string()
        && list(&row["steps"], Value::is_string)
        && optional(row, "tools", |v| index(v).is_some())
        && optional(row, "allowed", action)
        && optional(row, "missingActions", Value::is_string)
        && ["version", "kind"]
            .iter()
            .all(|key| row.get(key).is_none_or(|v| index(v).is_some()))
        && row.get("owner").is_none_or(slot)
}

fn procedure(row: &Value) -> bool {
    edition(row) && optional(row, "history", edition)
}

fn resource_content(row: &Value) -> bool {
    strings(row, &["name", "summary", "body", "examples", "tests"])
        && list(&row["references"], uuid)
}

fn resource(row: &Value) -> bool {
    resource_content(row)
        && uuid(&row["id"])
        && matches!(row["kind"].as_str(), Some("Skill" | "Reference"))
        && list(&row["sops"], |v| index(v).is_some())
        && optional(row, "versions", |v| {
            resource_content(v)
                && v["at"]
                    .as_i64()
                    .is_some_and(|at| (-MAX_SAFE..=MAX_SAFE).contains(&at))
        })
}

fn library(board: &Value) -> bool {
    list(&board["templates"], template)
        && ["templateArchive", "checklistDrafts"]
            .iter()
            .all(|key| optional(board, key, template))
        && optional(board, "actions", action)
        && optional(board, "removedActions", |i| {
            index(i).is_some_and(|i| !board["actions"][i].is_null())
        })
        && optional(board, "sops", procedure)
        && optional(board, "procedureDrafts", |v| {
            procedure(v)
                && (v["base"].is_null()
                    || index(&v["base"]["index"]).is_some()
                        && index(&v["base"]["version"]).is_some())
        })
        && optional(board, "resources", resource)
        && optional(board, "resourceArchive", |v| {
            resource(&v["item"]) && list(&v["links"], uuid)
        })
        && optional(board, "workflows", crate::library::valid_workflow_record)
}

fn attachment(file: &Value) -> bool {
    file["name"].is_string()
        && file["bytes"].as_str().is_some_and(|raw| {
            STANDARD
                .decode(raw)
                .is_ok_and(|bytes| STANDARD.encode(bytes) == raw)
        })
}

pub(super) fn state(state: &Value) -> Result<(), BoardError> {
    let board = &state["shared"];
    let owner = &state["accounts"][0];
    let required = ["tasks", "messages", "views", "alerts"];
    if state["personal"] != true
        || state["slot"] != 0
        || state["version"] != 0
        || !state["accounts"]
            .as_array()
            .is_some_and(|accounts| accounts.len() == 1)
        || owner["role"] != "owner"
        || !strings(owner, &["id", "name"])
        || !state["workspace"].is_string()
        || index(&state["revision"]).is_none_or(|r| r == 0)
        || !["invites", "engines"]
            .iter()
            .all(|key| state[key].as_array().is_some_and(Vec::is_empty))
        || !required.iter().all(|key| board[key].is_array())
        || !["projects", "types"]
            .iter()
            .all(|key| list(&board[key], Value::is_string))
        || !library(board)
        || !optional(board, "projectInfo", |row| {
            row.get("color").is_none_or(|color| {
                matches!(
                    color.as_str(),
                    Some(
                        "Blue"
                            | "Purple"
                            | "Green"
                            | "Amber"
                            | "Rose"
                            | "Cyan"
                            | "Indigo"
                            | "Coral"
                            | "Teal"
                            | "Lime"
                            | "Gold"
                            | "Slate"
                    )
                )
            })
        })
    {
        return Err(invalid(INVALID));
    }
    let mut schedules = HashSet::new();
    if !board.get("recurring").is_none_or(|rules| {
        rules.as_array().is_some_and(|rules| rules.len() <= 50)
            && list(rules, |rule| {
                schedule(rule)
                    && rule["actor"] == 0
                    && rule["paused"].is_boolean()
                    && index(&rule["project"]).is_some_and(|p| board["projects"].get(p).is_some())
                    && optional(rule, "include", |p| {
                        index(p).is_some_and(|p| board["projects"].get(p).is_some())
                    })
            })
    }) {
        return Err(invalid(INVALID));
    }
    for rule in board["recurring"].as_array().into_iter().flatten() {
        if !schedules.insert(rule["id"].as_str().unwrap_or("")) {
            return Err(invalid(INVALID));
        }
    }
    let task = |task: &Value| {
        index(&task["id"]).is_some()
            && task["title"].is_string()
            && [("p", "projects"), ("type", "types")]
                .iter()
                .all(|(field, table)| {
                    index(&task[field]).is_some_and(|id| board[table].get(id).is_some())
                })
            && index(&task["s"]).is_some_and(|i| i <= 3)
            && task.get("procedure").is_none_or(procedure)
            && list(&task["events"], |e| {
                e.is_array()
                    && e[0]
                        .as_i64()
                        .is_some_and(|actor| (-MAX_SAFE..=MAX_SAFE).contains(&actor))
                    && e[1].is_string()
                    && e[2].is_string()
            })
            && optional(task, "sources", attachment)
            && list(&task["checks"], |item| {
                item.as_array()
                    .is_some_and(|item| matches!(item.len(), 2 | 3))
                    && item[0].is_string()
                    && item[1].is_boolean()
                    && (item.get(2).is_none_or(Value::is_string))
            })
    };
    if !list(&board["tasks"], task)
        || crate::board::validate_graph(board).is_err()
        || !state["journal"].as_array().is_some_and(|rows| {
            rows.iter().enumerate().all(|(i, row)| {
                index(&row["seq"]) == Some(i + 1)
                    && row["revision"]
                        .as_i64()
                        .is_some_and(|rev| rev <= state["revision"].as_i64().unwrap_or(0))
            })
        })
        || !board.get("workNotes").is_none_or(|rows| {
            rows.as_array().is_some_and(|items| {
                items.len() <= 5000 && items.iter().all(crate::delivery::valid_note)
            })
        })
        || !board.get("gallery").is_none_or(|rows| {
            rows.as_array().is_some_and(|items| {
                items.len() <= 5000 && items.iter().all(crate::delivery::valid_entry)
            })
        })
        || !crate::delivery::valid_history(board.get("deliveries"))
    {
        return Err(invalid(INVALID));
    }
    Ok(())
}

pub(super) fn guide(value: &Value, digest: &str) -> bool {
    if value.is_null() {
        return true;
    }
    let text = |value: &Value, max| {
        pleasant(value).is_some_and(|value| value.encode_utf16().count() <= max)
    };
    let Some(steps) = value["steps"]
        .as_array()
        .filter(|steps| (1..=100).contains(&steps.len()))
    else {
        return false;
    };
    if value["version"] != 1
        || value["video"] != digest
        || !text(&value["title"], 240)
        || !text(&value["audience"], 240)
    {
        return false;
    }
    let mut times = Vec::new();
    for step in steps {
        let Some(at) = step["time"]
            .as_f64()
            .filter(|at| (0.0..86_400.0).contains(at) && !times.contains(at))
        else {
            return false;
        };
        if !["title", "action", "outcome"]
            .iter()
            .all(|key| text(&step[key], 500))
            || step["note"]
                .as_str()
                .is_none_or(|note| note.encode_utf16().count() > 2000)
        {
            return false;
        }
        times.push(at);
    }
    value
        .get("start")
        .is_none_or(|start| start.as_f64().is_some_and(|time| times.contains(&time)))
}

fn schedule(rule: &Value) -> bool {
    const DATE_MAX: usize = 8_639_999_999_999_999;
    let ranged = |value: &Value, min, max| index(value).is_some_and(|n| (min..=max).contains(&n));
    let limits = |key: &str, min, max| rule.get(key).is_none_or(|value| ranged(value, min, max));
    let receipt = |value: &Value| {
        ranged(&value["due"], 0, DATE_MAX)
            && value["result"]
                .as_str()
                .is_some_and(|message| message.encode_utf16().count() <= 160)
    };
    let Some(kind) = rule["kind"].as_str() else {
        return false;
    };
    let issue_kind = match kind {
        "queue" => {
            ranged(&rule["stage"], 0, 2)
                && ranged(&rule["threshold"], 1, 999)
                && rule["triggered"].is_boolean()
        }
        "task" | "report" | "update" | "checks" => {
            ranged(&rule["next"], 0, DATE_MAX)
                && matches!(
                    rule["frequency"].as_str(),
                    Some("hourly" | "daily" | "weekly")
                )
        }
        _ => false,
    };
    let updates = if kind == "update" {
        let mut projects = HashSet::new();
        matches!(rule["days"].as_i64(), Some(1 | 7 | 30))
            && matches!(
                rule["audience"].as_str(),
                Some("Project owners" | "Leadership" | "External readers")
            )
            && rule.get("include").is_none_or(|rows| {
                rows.as_array().is_some_and(|rows| {
                    rows.iter().all(|item| {
                        index(item).is_some_and(|id| {
                            Some(id) != index(&rule["project"]) && projects.insert(id)
                        })
                    })
                })
            })
    } else {
        ["days", "audience", "include"]
            .iter()
            .all(|key| rule.get(key).is_none())
    };
    issue_kind
        && updates
        && uuid(&rule["id"])
        && pleasant(&rule["title"]).is_some_and(|title| title.encode_utf16().count() <= 120)
        && rule.get("executor").is_none_or(|value| {
            kind == "task" && matches!(value.as_str(), Some("Veritas" | "My harness"))
        })
        && limits("last", 0, DATE_MAX)
        && limits("until", 1, DATE_MAX)
        && limits("budget", 0, 10_000)
        && limits("anchor", 0, 86_399_999)
        && rule.get("zone").is_none_or(|zone| {
            zone.as_str().is_some_and(|zone| {
                !zone.is_empty()
                    && zone.encode_utf16().count() <= 80
                    && jiff::tz::TimeZone::get(zone).is_ok()
            })
        })
        && rule
            .get("missed")
            .is_none_or(|value| matches!(value.as_str(), Some("skip" | "once")))
        && rule
            .get("overlap")
            .is_none_or(|value| matches!(value.as_str(), Some("skip" | "allow")))
        && rule.get("pending").is_none_or(|items| {
            items.as_array().is_some_and(|items| {
                items.len() <= 10_000
                    && items.iter().all(|value| {
                        value
                            .as_i64()
                            .is_some_and(|value| (-MAX_SAFE..=MAX_SAFE).contains(&value))
                    })
            })
        })
        && rule.get("history").is_none_or(|rows| {
            rows.as_array()
                .is_some_and(|rows| rows.len() <= 29 && rows.iter().all(receipt))
        })
        && rule.get("receipt").is_none_or(receipt)
}
