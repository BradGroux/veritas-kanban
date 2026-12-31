use super::*;
use std::collections::{HashMap, HashSet};

pub(super) const FIELDS: [(&str, &str); 20] = [
    ("audience", "Audience"),
    ("problem", "Problem"),
    ("promise", "Promise"),
    ("exclusions", "Exclusions"),
    ("evidence", "Evidence and date"),
    ("baseline", "Baseline"),
    ("limits", "Limits"),
    ("deadline", "Deadline"),
    ("failure", "What would count as failure?"),
    ("question", "Open decision"),
    ("answerer", "Who can answer?"),
    ("cost", "Cost"),
    ("impact", "User impact"),
    ("alternatives", "Alternatives"),
    ("recovery", "Recovery"),
    ("data", "Data ownership"),
    ("load", "Workload"),
    ("dependencies", "Dependencies"),
    ("compatibility", "Compatibility"),
    ("rollback", "Rollback"),
];

fn draft_shape(row: &Value) -> bool {
    if !exact_keys(
        row,
        &[
            "actor",
            "edition",
            "workspace",
            "kind",
            "values",
            "outcomes",
        ],
        &[],
    ) {
        return false;
    }
    if !row["values"].as_object().is_some_and(|values| {
        values.len() == FIELDS.len()
            && FIELDS
                .iter()
                .all(|(name, _)| values.get(*name).is_some_and(|value| short(value, 2000)))
    }) {
        return false;
    }
    row["outcomes"].as_array().is_some_and(|outcomes| {
        (1..=100).contains(&outcomes.len())
            && outcomes.iter().all(|outcome| {
                exact_keys(
                    outcome,
                    &[
                        "id", "checkId", "label", "proof", "verifier", "targets", "proposal",
                        "change",
                    ],
                    &["goalCheck", "since"],
                ) && uuid(&outcome["id"])
                    && uuid(&outcome["checkId"])
                    && outcome.get("goalCheck").is_none_or(uuid)
                    && outcome.get("since").is_none_or(|since| id(since).is_some())
                    && ["label", "proof", "verifier"]
                        .iter()
                        .all(|key| required_text(&outcome[*key], 2000))
                    && ["proposal", "change"]
                        .iter()
                        .all(|key| short(&outcome[*key], 2000))
                    && outcome["targets"].as_array().is_some_and(|ids| {
                        ids.len() <= 100 && ids.iter().all(|target| id(target).is_some())
                    })
            })
    })
}

fn validate_draft(prior: &Value, row: &Value, board: &Value) -> Result<(), BoardError> {
    let invalid = || conflict("Review the latest brief and check your assignment.");
    let old = current(prior);
    if !draft_shape(row)
        || id(&row["edition"]) != Some(old.and_then(|draft| id(&draft["edition"])).unwrap_or(0) + 1)
    {
        return Err(invalid());
    }
    let retired: HashSet<_> = rows(&prior["briefs"])
        .iter()
        .flat_map(|row| rows(&row["outcomes"]))
        .flat_map(|outcome| [text(&outcome["id"]), text(&outcome["checkId"])])
        .collect();
    let mut seen = HashSet::new();
    let goals = super::goals::project(rows(&board["goalEvents"]))?;
    for outcome in rows(&row["outcomes"]) {
        let identity = text(&outcome["id"]);
        let check = text(&outcome["checkId"]);
        let previous = old.and_then(|draft| {
            rows(&draft["outcomes"])
                .iter()
                .find(|outcome| outcome["id"] == identity)
        });
        let same_proof = previous.is_some_and(|prior| {
            prior["proof"] == outcome["proof"] && prior.get("goalCheck") == outcome.get("goalCheck")
        });
        if !seen.insert(identity)
            || !seen.insert(check)
            || (previous.is_none() && retired.contains(identity))
            || (if same_proof {
                previous.is_none_or(|previous| previous["checkId"] != check)
            } else {
                retired.contains(check)
            })
        {
            return Err(invalid());
        }
        let mut targets = HashSet::new();
        for target in rows(&outcome["targets"]) {
            let target = id(target)
                .filter(|target| targets.insert(*target))
                .ok_or_else(invalid)?;
            if !task(board, target).is_some_and(|task| visible_task(board, task)) {
                return Err(invalid());
            }
        }
        if let Some(binding) = outcome["goalCheck"].as_str() {
            let goal = goals
                .iter()
                .find(|goal| goal.checks.iter().any(|check| check.id == binding))
                .ok_or_else(invalid)?;
            let since = if same_proof {
                previous.and_then(|row| id(&row["since"]))
            } else {
                i64::try_from(rows(&board["goalEvents"]).len()).ok()
            };
            if targets.is_empty()
                || targets.iter().any(|id| !goal.tasks.contains(id))
                || id(&outcome["since"]) != since
            {
                return Err(invalid());
            }
        } else if outcome.get("since").is_some() {
            return Err(invalid());
        }
    }
    Ok(())
}

pub(super) fn validate(
    prior: &Value,
    next: &Value,
    board: &Value,
    ctx: &Context<'_>,
) -> Result<(), BoardError> {
    let invalid = || conflict("Review the latest brief and check your assignment.");
    let before = rows(&prior["briefs"]);
    let after = next["briefs"].as_array().ok_or_else(invalid)?;
    if after.len() != before.len() + 1 || !after.starts_with(before) || !visible_task(board, next) {
        return Err(invalid());
    }
    let row = after.last().ok_or_else(invalid)?;
    if id(&row["actor"]) != Some(ctx.actor_slot) || row["workspace"] != ctx.workspace {
        return Err(invalid());
    }
    if kind(row) == "draft" {
        if !ctx.editor() {
            return Err(unauthorized("Only review the assigned brief."));
        }
        return validate_draft(prior, row, board);
    }
    let draft = current(prior).ok_or_else(invalid)?;
    let last = before.last().ok_or_else(invalid)?;
    if draft["workspace"] != ctx.workspace || draft["edition"] != row["edition"] {
        return Err(invalid());
    }
    if kind(row) == "submit" {
        if ctx.editor()
            && kind(last) == "draft"
            && draft["actor"] == ctx.actor_slot
            && exact_keys(row, &["actor", "edition", "workspace", "kind"], &[])
        {
            return Ok(());
        }
        return Err(invalid());
    }
    if kind(last) != "submit"
        || !required_text(&row["reason"], 2000)
        || row
            .get("correction")
            .is_some_and(|value| !required_text(value, 2000))
        || !exact_keys(
            row,
            &["actor", "edition", "workspace", "kind", "reason"],
            &["correction"],
        )
    {
        return Err(invalid());
    }
    if ctx.personal && kind(row) == "self" && ctx.editor() {
        return Ok(());
    }
    if !ctx.personal
        && matches!(kind(row), "accept" | "return")
        && ctx.reviewer(ctx.actor_slot)
        && draft["actor"] != ctx.actor_slot
        && prior["reviewer"] == next["reviewer"]
        && prior["owner"] == next["owner"]
        && assessor(prior) == Some(ctx.actor_slot)
    {
        return Ok(());
    }
    Err(invalid())
}

pub(super) struct OptionRow<'a> {
    pub group: usize,
    pub outcome: &'a Value,
    pub task: Option<&'a Value>,
    pub reason: String,
}

const GROUPS: [&str; 4] = ["Reuse", "Create", "Change", "Needs a decision"];

fn present(value: &Value) -> bool {
    !text(value).is_empty()
}
fn dependencies<'a>(
    task: &'a Value,
    visible: &'a HashMap<i64, &'a Value>,
) -> impl Iterator<Item = i64> + 'a {
    rows(&task["links"]).iter().filter_map(move |link| {
        let id = id(&link["target"])?;
        (link["kind"] == "dependsOn" && visible.get(&id).is_none_or(|target| target["s"] != 3))
            .then_some(id)
    })
}

fn halted(task: &Value) -> Option<&'static str> {
    if task["procedure"].is_null() {
        return None;
    }
    rows(&task["events"])
        .iter()
        .rev()
        .find_map(|event| match event[3].as_str() {
            Some("step-failed") => Some(Some("Retry the failed step on ")),
            Some("work-cancelled") => Some(Some("Resume work on ")),
            Some("step-retried" | "work-resumed") => Some(None),
            _ => None,
        })
        .flatten()
}

fn order(
    start: i64,
    visible: &HashMap<i64, &Value>,
    levels: &mut HashMap<i64, usize>,
) -> Result<String, String> {
    let mut stack = vec![(start, 0usize)];
    let mut path = Vec::new();
    let mut done = HashSet::new();
    let mut visiting = HashSet::new();
    let mut hold = None;
    while let Some(&(id, index)) = stack.last() {
        let task = visible
            .get(&id)
            .ok_or_else(|| "A prerequisite is unavailable.".to_owned())?;
        if index == 0 {
            if !visiting.insert(id) {
                let first = path.iter().position(|item| *item == id).unwrap_or(0);
                let names = path[first..]
                    .iter()
                    .chain(std::iter::once(&id))
                    .map(|id| text(&visible[id]["title"]))
                    .collect::<Vec<_>>();
                return Err(format!("Correct the cycle · {}", names.join(" → ")));
            }
            if hold.is_none() && task["s"] != 3 {
                let title = text(&task["title"]);
                hold = if present(&task["block"]) {
                    Some(format!("Resolve the blocker on {title}."))
                } else if task["bin"] == "backlog" {
                    Some(format!("Move {title} out of the backlog."))
                } else {
                    halted(task).map(|prefix| format!("{prefix}{title}."))
                };
            }
            path.push(id);
        }
        if let Some(link) = rows(&task["links"]).get(index) {
            if let Some(frame) = stack.last_mut() {
                frame.1 += 1;
            }
            if link["kind"] == "dependsOn"
                && let Some(target) = super::id(&link["target"])
                && !done.contains(&target)
                && visible.get(&target).is_none_or(|task| task["s"] != 3)
            {
                stack.push((target, 0));
            }
        } else {
            let level = dependencies(task, visible)
                .filter_map(|target| levels.get(&target))
                .map(|level| level + 1)
                .max()
                .unwrap_or_default();
            levels.insert(id, level);
            done.insert(id);
            visiting.remove(&id);
            path.pop();
            stack.pop();
        }
    }
    if let Some(reason) = hold {
        return Err(reason);
    }
    if visible[&start]["s"] == 3 {
        return Ok("Complete".into());
    }
    let deps = dependencies(visible[&start], visible)
        .map(|id| text(&visible[&id]["title"]))
        .collect::<Vec<_>>();
    if deps.is_empty() {
        Ok("Can start now".into())
    } else {
        Ok(format!("Wait for {}", deps.join(", ")))
    }
}

pub(super) fn preview<'a>(
    board: &'a Value,
    draft: &'a Value,
) -> (Vec<OptionRow<'a>>, Vec<Vec<Value>>) {
    let visible: HashMap<_, _> = rows(&board["tasks"])
        .iter()
        .filter(|task| visible_task(board, task))
        .filter_map(|task| Some((id(&task["id"])?, task)))
        .collect();
    let mut result = [const { Vec::new() }; 4];
    let mut stages: Vec<Vec<Value>> = Vec::new();
    let mut levels = HashMap::new();
    let mut scheduled = HashSet::new();
    let add = |stages: &mut Vec<Vec<Value>>, level: usize, value: Value| {
        if stages.len() <= level {
            stages.resize_with(level + 1, Vec::new);
        }
        stages[level].push(value);
    };
    for outcome in rows(&draft["outcomes"]) {
        if rows(&outcome["targets"]).is_empty() {
            let proposed = present(&outcome["proposal"]);
            let group = if proposed { 1 } else { 3 };
            if proposed {
                add(
                    &mut stages,
                    0,
                    json!({"title":outcome["proposal"],"proposed":true}),
                );
            }
            result[group].push(OptionRow {
                group,
                outcome,
                task: None,
                reason: if proposed {
                    "Proposed task"
                } else {
                    "No linked task"
                }
                .into(),
            });
        }
        for target in rows(&outcome["targets"]).iter().filter_map(id) {
            let task = visible.get(&target).copied();
            let (group, reason) = match order(target, &visible, &mut levels) {
                Ok(reason) => {
                    let mut pending = vec![target];
                    while let Some(id) = pending.pop() {
                        let Some(task) = visible.get(&id) else {
                            continue;
                        };
                        if task["s"] == 3 || !scheduled.insert(id) {
                            continue;
                        }
                        add(
                            &mut stages,
                            levels[&id],
                            json!({"title":task["title"],"proposed":false}),
                        );
                        pending.extend(dependencies(task, &visible));
                    }
                    (if present(&outcome["change"]) { 2 } else { 0 }, reason)
                }
                Err(reason) => (3, reason),
            };
            result[group].push(OptionRow {
                group,
                outcome,
                task,
                reason,
            });
        }
    }
    (result.into_iter().flatten().collect(), stages)
}

pub(super) fn summary(board: &Value, draft: &Value) -> Value {
    let (items, stages) = preview(board, draft);
    let values = &draft["values"];
    let listed: Vec<_> = items
        .into_iter()
        .map(|row| {
            let outcome = row.outcome;
            let number = row
                .task
                .and_then(|task| task["owner"].as_i64())
                .unwrap_or(-1);
            let title = row
                .task
                .map(|task| text(&task["title"]))
                .filter(|title| !title.is_empty())
                .unwrap_or_else(|| {
                    if present(&outcome["proposal"]) {
                        text(&outcome["proposal"])
                    } else {
                        &row.reason
                    }
                });
            let result = if present(&outcome["change"]) {
                &outcome["change"]
            } else {
                &outcome["label"]
            };
            let recovery = if present(&values["rollback"]) {
                Some(&values["rollback"])
            } else if present(&values["recovery"]) {
                Some(&values["recovery"])
            } else {
                None
            };
            json!({"group":GROUPS[row.group],"outcome":outcome["id"],"label":outcome["label"],
            "title":title,"owner":number,"result":result,"reason":row.reason,
            "proof":outcome["proof"],"verifier":outcome["verifier"],"recovery":recovery})
        })
        .collect();
    let baseline = values["baseline"]
        .as_str()
        .filter(|value| !value.is_empty());
    let decision=values["question"].as_str().filter(|value|!value.is_empty()).map(|question|
        json!({"question":question,"answerer":values["answerer"].as_str().filter(|answerer|!answerer.is_empty())}));
    json!({"baseline":baseline,"openDecision":decision,"rows":listed,"stages":stages})
}
