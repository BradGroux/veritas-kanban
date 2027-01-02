//! Compare a local draft with its acknowledged and latest editions.
//! A plan is only usable with the same latest edition that was shown.

use super::*;
use std::collections::{HashMap, HashSet};

const PLANNING: &[&str] = &["briefs", "planReceipts", "planUndos"];
const PROTECTED: &[&str] = &["procedure", "importRef", "commits", "legacyId"];
const INDEPENDENT: &[&str] = &[
    "title",
    "desc",
    "date",
    "priority",
    "costCents",
    "points",
    "handoff",
    "type",
    "owner",
    "reviewer",
    "watchers",
    "executor",
    "links",
];
const WORKFLOW: &[&str] = &[
    "decision",
    "step-failed",
    "step-retried",
    "work-cancelled",
    "work-resumed",
];
const EXTRA: &[&str] = &["draft", "taskDraft", "draftSteps", "goalEvents"];

#[derive(Clone, Debug)]
pub struct ConflictChoice {
    pub task: i64,
    pub fields: Vec<String>,
    pub mine: Value,
    pub latest: Value,
    pub overlap: bool,
    pub conflict: bool,
    effect: Effect,
}

#[derive(Clone, Debug)]
enum Effect {
    Create {
        task: Value,
        extras: Vec<(String, Option<Value>)>,
    },
    Goals(Value),
    Edit {
        values: Vec<(String, Option<Value>)>,
        events: Vec<Value>,
    },
}

#[derive(Clone, Debug)]
pub struct ReconcilePlan {
    pub changes: Vec<ConflictChoice>,
    pub remap: Option<(i64, i64)>,
    pub blocked: Option<String>,
    latest: Value,
}

impl ReconcilePlan {
    fn new(latest: &Value) -> Self {
        Self {
            changes: Vec::new(),
            remap: None,
            blocked: None,
            latest: latest.clone(),
        }
    }

    fn block(mut self, message: impl Into<String>) -> Option<Self> {
        self.changes.clear();
        self.remap = None;
        self.blocked = Some(message.into());
        Some(self)
    }
}

fn changed<'a>(a: &'a Value, b: &'a Value) -> Vec<&'a str> {
    let mut visited = HashSet::new();
    a.as_object()
        .into_iter()
        .flat_map(Map::keys)
        .chain(b.as_object().into_iter().flat_map(Map::keys))
        .map(String::as_str)
        .filter(|key| visited.insert(*key) && a.get(*key) != b.get(*key))
        .collect()
}

fn by_id(tasks: &[Value]) -> Option<HashMap<i64, &Value>> {
    let members: HashMap<_, _> = tasks
        .iter()
        .map(|row| Some((id(&row["id"])?, row)))
        .collect::<Option<_>>()?;
    (members.len() == tasks.len()).then_some(members)
}

fn checklist(base: &[Value], mine: &[Value], latest: &[Value]) -> Option<Value> {
    if mine.len() < base.len() || latest.len() < base.len() {
        return None;
    }
    let mut seen = HashSet::new();
    let mut result = latest.to_vec();
    for (index, row) in base.iter().enumerate() {
        if !seen.insert(row[0].as_str()?) || row[0] != mine[index][0] || row[0] != latest[index][0]
        {
            return None;
        }
        if *row != mine[index] {
            if *row != latest[index] && mine[index] != latest[index] {
                return None;
            }
            result[index] = mine[index].clone();
        }
    }
    result.extend_from_slice(&mine[base.len()..]);
    Some(json!(result))
}

fn membership(base: &[Value], mine: &[Value], latest: &[Value]) -> Value {
    let keys = |rows: &[Value]| -> HashSet<String> { rows.iter().map(Value::to_string).collect() };
    let acknowledged = keys(base);
    let proposed = keys(mine);
    let removed: HashSet<_> = acknowledged.difference(&proposed).collect();
    let mut seen = HashSet::new();
    let values: Vec<_> = latest
        .iter()
        .filter(|row| !removed.contains(&row.to_string()))
        .chain(
            mine.iter()
                .filter(|row| !acknowledged.contains(&row.to_string())),
        )
        .filter(|row| seen.insert(row.to_string()))
        .cloned()
        .collect();
    json!(values)
}

fn combine(field: &str, before: &Value, mine: &Value, latest: &Value) -> Option<Value> {
    let before = rows(before);
    let mine = rows(mine);
    let latest = rows(latest);
    match field {
        "checks" => checklist(before, mine, latest),
        "watchers" | "links" => Some(membership(before, mine, latest)),
        "sources" | "requirements" if mine.starts_with(before) && latest.starts_with(before) => {
            let mut append = latest.to_vec();
            append.extend_from_slice(&mine[before.len()..]);
            Some(json!(append))
        }
        _ => None,
    }
}

fn apply_value(object: &mut Value, key: &str, value: Option<&Value>) -> Result<(), BoardError> {
    let object = object
        .as_object_mut()
        .ok_or_else(|| invalid("Check the task and board fields."))?;
    if let Some(value) = value {
        object.insert(key.to_owned(), value.clone());
    } else {
        object.remove(key);
    }
    Ok(())
}

pub fn reconcile(base: &Value, local: &Value, latest: &Value, slot: i64) -> Option<ReconcilePlan> {
    let previous = by_id(base.get("tasks")?.as_array()?)?;
    let current = by_id(latest.get("tasks")?.as_array()?)?;
    let local_tasks = local.get("tasks")?.as_array()?;
    by_id(local_tasks)?;
    let mut plan = ReconcilePlan::new(latest);
    if local_tasks.iter().any(|task| {
        let prior = id(&task["id"]).and_then(|id| previous.get(&id)).copied();
        PLANNING
            .iter()
            .any(|key| prior.map_or(&[][..], |row| rows(&row[key])) != rows(&task[key]))
    }) {
        return plan.block("Download your copy to keep these edits. Reload, then open Preview work in Plan to check the latest edition.");
    }
    let extras: Vec<_> = changed(base, local)
        .into_iter()
        .filter(|field| !matches!(*field, "tasks" | "accounts" | "invites" | "people" | "pins"))
        .collect();
    let slot = usize::try_from(slot).ok()?;
    if extras.iter().any(|field| !EXTRA.contains(field))
        || rows(&local["people"]).get(slot) != rows(&base["people"]).get(slot)
        || local_tasks.len() < previous.len()
    {
        return None;
    }
    let added: Vec<_> = local_tasks
        .iter()
        .filter(|row| id(&row["id"]).is_some_and(|id| !previous.contains_key(&id)))
        .collect();
    if added.len() > 1
        || local_tasks.len() != previous.len() + added.len()
        || (added.is_empty() && extras.iter().any(|key| *key != "goalEvents"))
        || (!added.is_empty()
            && extras
                .iter()
                .any(|key| base.get(key) != latest.get(key) && local.get(key) != latest.get(key)))
    {
        return None;
    }
    if let Some(row) = added.first() {
        if !visible_task(latest, row)
            || !row["importRef"].is_null()
            || !row["legacyId"].is_null()
            || extras.contains(&"goalEvents")
        {
            return None;
        }
        let fresh = current
            .keys()
            .copied()
            .max()
            .unwrap_or(0)
            .checked_add(1)
            .filter(|id| *id <= MAX_SAFE)?;
        plan.remap = Some((id(&row["id"])?, fresh));
        let mut task = (*row).clone();
        task["id"] = json!(fresh);
        plan.changes.push(ConflictChoice {
            task: fresh,
            fields: vec!["title".into()],
            mine: (*row).clone(),
            latest: json!({}),
            overlap: false,
            conflict: true,
            effect: Effect::Create {
                task,
                extras: extras
                    .iter()
                    .map(|key| ((*key).into(), local.get(key).cloned()))
                    .collect(),
            },
        });
    }
    if extras.contains(&"goalEvents") {
        let old = rows(&base["goalEvents"]);
        let next = rows(&local["goalEvents"]);
        if next.len() != old.len() + 1 || !next.starts_with(old) {
            return None;
        }
        let task = id(&next.last()?["task"])?;
        if old != rows(&latest["goalEvents"]) || previous.get(&task) != current.get(&task) {
            return plan.block(
                "Check results changed. Review the latest evidence before recording this result.",
            );
        }
        plan.changes.push(ConflictChoice {
            task,
            fields: vec!["goalEvents".into()],
            mine: local.clone(),
            latest: latest.clone(),
            overlap: false,
            conflict: true,
            effect: Effect::Goals(local["goalEvents"].clone()),
        });
    }
    for mine in local_tasks {
        let task = id(&mine["id"])?;
        let Some(old) = previous.get(&task).copied().filter(|row| *row != mine) else {
            continue;
        };
        let Some(live) = current.get(&task).copied() else {
            return plan.block(format!(
                "VK-{task} is no longer active. Review the archive before editing."
            ));
        };
        let keys = changed(old, mine);
        if old["bin"] != "archive"
            && mine["bin"] == "archive"
            && live["bin"] == "archive"
            && keys
                .iter()
                .all(|field| matches!(*field, "bin" | "archivedAt" | "events"))
        {
            continue;
        }
        if !(visible_task(latest, live) || (old["bin"] == "archive" && old == live))
            || archived(latest, &mine["p"])
        {
            return plan.block(format!(
                "VK-{task} is no longer active. Review the archive before editing."
            ));
        }
        let prior = old["events"].as_array()?;
        let my_events = mine["events"].as_array()?;
        let other = live["events"].as_array()?;
        if !my_events.starts_with(prior) || !other.starts_with(prior) {
            return None;
        }
        let events = &my_events[prior.len()..];
        let keys: Vec<_> = keys.into_iter().filter(|key| *key != "events").collect();
        if keys.iter().any(|key| PROTECTED.contains(key)) {
            return None;
        }
        if keys.contains(&"type")
            && index(&mine["type"]).is_some_and(|kind| {
                rows(&local["types"]).get(kind) != rows(&latest["types"]).get(kind)
            })
        {
            return plan.block("Task types changed. Choose a current type.");
        }
        let remote: Vec<_> = changed(old, live)
            .into_iter()
            .filter(|key| *key != "events")
            .collect();
        let evidence = events.iter().any(|event| {
            event[3]
                .as_str()
                .is_some_and(|kind| WORKFLOW.contains(&kind))
        });
        if keys.contains(&"started")
            && remote
                .iter()
                .any(|key| matches!(*key, "minutes" | "started"))
        {
            return plan.block(
                "The timer changed. Check the latest time before starting or stopping it again.",
            );
        }
        if keys.contains(&"links")
            && rows(&mine["links"]).iter().any(|link| {
                !id(&link["target"])
                    .and_then(|target| current.get(&target))
                    .is_some_and(|target| visible_task(latest, target))
                    && !rows(&old["links"]).contains(link)
            })
        {
            return plan.block("A linked task was archived. Choose an active task.");
        }
        let review_changed = remote.contains(&"decision")
            && !live["decision"].is_null()
            && live["decision"] != "Earlier decision · review updated work";
        if (evidence && (old != live || base.get("goalEvents") != latest.get("goalEvents")))
            || (mine["s"] == 3 && old["s"] != 3 && !remote.is_empty())
            || ((review_changed || (live["s"] == 3 && old["s"] != 3)) && !keys.is_empty())
        {
            return plan.block(format!("VK-{task} changed during review. Check the latest work before making a new decision."));
        }
        if keys.contains(&"requirements")
            && remote
                .iter()
                .any(|key| matches!(*key, "versions" | "output"))
        {
            return plan.block(
                "The work product changed. Review the latest version before confirming delivery.",
            );
        }
        plan.changes.extend(choices(
            task, old, mine, live, keys, &remote, events, evidence,
        ));
    }
    if plan.changes.is_empty() && base["tasks"] == local["tasks"] {
        None
    } else {
        Some(plan)
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "Reconciliation groups selected values and events from three task editions."
)]
fn choices(
    task: i64,
    old: &Value,
    mine: &Value,
    live: &Value,
    keys: Vec<&str>,
    remote: &[&str],
    events: &[Value],
    evidence: bool,
) -> Vec<ConflictChoice> {
    let reopened = old["s"] == 3 && mine["s"] != 3;
    let moved = remote.iter().any(|key| matches!(*key, "s" | "bin" | "p"));
    let mut conflict = reopened
        || (keys.contains(&"bin") && old["events"] != live["events"])
        || (!remote.is_empty() && (keys.iter().any(|key| matches!(*key, "bin" | "s")) || moved));
    let mut values = Vec::new();
    for key in &keys {
        if mine.get(key) == live.get(key) {
            continue;
        }
        let mut value = mine.get(key).cloned();
        if remote.contains(key) {
            if let Some(merged) = combine(key, &old[key], &mine[key], &live[key]) {
                value = Some(merged)
            } else {
                conflict = true
            }
        }
        values.push(((*key).to_owned(), value));
    }
    if keys.contains(&"output")
        && remote
            .iter()
            .any(|key| matches!(*key, "output" | "versions"))
    {
        let previous = values.iter().position(|(key, _)| key == "versions");
        if mine["output"] == live["output"] {
            if let Some(index) = previous {
                values.remove(index);
            }
        } else {
            let mut versions = rows(&live["versions"]).to_vec();
            if live["output"]
                .as_str()
                .is_some_and(|output| !output.is_empty())
            {
                versions.push(live["output"].clone());
            }
            let field = ("versions".into(), Some(json!(versions)));
            if let Some(index) = previous {
                values[index] = field
            } else {
                values.push(field)
            }
            conflict = true;
        }
    }
    let comments: Vec<_> = events
        .iter()
        .filter(|event| event[3] == "comment")
        .cloned()
        .collect();
    if values.is_empty() && comments.is_empty() && !evidence && !keys.is_empty() {
        return Vec::new();
    }
    let split = values.len() > 1
        && values
            .iter()
            .all(|(key, _)| INDEPENDENT.contains(&key.as_str()))
        && events.iter().all(|event| event[1] == "Edited task");
    let groups: Vec<_> = if split {
        values.into_iter().map(|value| vec![value]).collect()
    } else {
        vec![values]
    };
    groups
        .into_iter()
        .map(|values| {
            let overlap = values.iter().any(|(key, _)| remote.contains(&key.as_str()));
            let fields = if values.is_empty() {
                vec!["events".into()]
            } else {
                values.iter().map(|(key, _)| key.clone()).collect()
            };
            let events = if !values.is_empty() || evidence || keys.is_empty() {
                events.to_vec()
            } else {
                comments.clone()
            };
            ConflictChoice {
                task,
                fields,
                mine: mine.clone(),
                latest: live.clone(),
                overlap,
                conflict: if split {
                    reopened || overlap || moved
                } else {
                    conflict
                },
                effect: Effect::Edit { values, events },
            }
        })
        .collect()
}

/// Apply only the choices the caller actually selected. Refuse an intervening
/// revision and leave the original snapshots intact on failure. The caller
/// still runs domain, permission and revision checks inside the write.
pub fn merge_selected(
    latest: &Value,
    plan: &ReconcilePlan,
    selected: &[usize],
) -> Result<Value, BoardError> {
    if let Some(message) = &plan.blocked {
        return Err(conflict(message));
    }
    if latest != &plan.latest {
        return Err(conflict(
            "Work changed. Check the latest version before restoring.",
        ));
    }
    let mut board = latest.clone();
    let mut logged = HashSet::new();
    let mut seen = HashSet::new();
    for &selection in selected {
        if !seen.insert(selection) {
            return Err(invalid("Choose each edit once."));
        }
        let choice = plan
            .changes
            .get(selection)
            .ok_or_else(|| invalid("Choose an available edit."))?;
        match &choice.effect {
            Effect::Create { task, extras } => {
                tasks_mut(&mut board)?.insert(0, task.clone());
                for (key, value) in extras {
                    apply_value(&mut board, key, value.as_ref())?;
                }
            }
            Effect::Goals(events) => board["goalEvents"] = events.clone(),
            Effect::Edit { values, events } => {
                let task = tasks_mut(&mut board)?
                    .iter_mut()
                    .find(|task| task["id"] == choice.task)
                    .ok_or_else(|| missing("Task unavailable."))?;
                for (key, value) in values {
                    apply_value(task, key, value.as_ref())?;
                }
                if logged.insert(choice.task) {
                    task["events"]
                        .as_array_mut()
                        .ok_or_else(|| invalid("Keep earlier activity intact."))?
                        .extend_from_slice(events);
                }
            }
        }
    }
    relationships::validate(Some(latest), &board)?;
    Ok(board)
}
