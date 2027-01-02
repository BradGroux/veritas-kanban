use super::*;
use std::collections::{HashMap, HashSet};

pub fn outcome_evidence(
    board: &Value,
    source: &Value,
    ctx: &Context<'_>,
) -> Result<Value, BoardError> {
    let Some(draft) = apply::linked_draft(source, current(source)) else {
        return Ok(json!([]));
    };
    let events = rows(&board["goalEvents"]);
    let positions: HashMap<_, _> = events
        .iter()
        .enumerate()
        .map(|(index, event)| (text(&event["id"]), index))
        .collect();
    let goals = goals::project(events)?;
    let tasks: HashMap<_, _> = rows(&board["tasks"])
        .iter()
        .filter(|task| visible_task(board, task))
        .filter_map(|row| Some((id(&row["id"])?, row)))
        .collect();
    let authors: HashMap<_, _> = ctx
        .accounts
        .iter()
        .map(|author| (text(&author["id"]), author))
        .collect();
    let mut outcomes = Vec::new();
    for outcome in rows(&draft["outcomes"]) {
        let goal = goals.iter().find_map(|goal| {
            goal.checks
                .iter()
                .find(|check| check.id == outcome["goalCheck"])
                .map(|check| (goal, check))
        });
        let mut evidence = Vec::new();
        let mut seen = HashSet::new();
        for target in rows(&outcome["targets"])
            .iter()
            .filter_map(id)
            .filter(|target| seen.insert(*target))
        {
            let Some(task) = tasks.get(&target) else {
                evidence.push(json!({"status":"Waiting","reason":"Task unavailable."}));
                continue;
            };
            let mut base = json!({"id":target,"title":task["title"]});
            let Some((goal, check)) = goal.filter(|(goal, _)| goal.tasks.contains(&target)) else {
                base["status"] = json!("Waiting");
                base["reason"] = json!("Link a current check to this task.");
                evidence.push(base);
                continue;
            };
            let attached = goal
                .history
                .iter()
                .rev()
                .find(|row| (matches!(kind(row), "attach" | "create")) && row["task"] == target)
                .and_then(|row| positions.get(text(&row["id"])).copied())
                .unwrap_or(0);
            let start = attached.max(
                id(&outcome["since"])
                    .and_then(|index| usize::try_from(index).ok())
                    .unwrap_or(usize::MAX),
            );
            base["check"] = json!(check.title);
            base["method"] = json!(check.method);
            let permit = journey::current_permission(task, goal, check, ctx.accounts, ctx.now);
            if let Some(grant) = permit.as_ref().and_then(|permit| permit.get("grant"))
                && positions
                    .get(text(&grant["id"]))
                    .is_some_and(|position| *position >= start)
            {
                base["status"] = json!("Excepted");
                base["grant"] = grant.clone();
                evidence.push(base);
                continue;
            }
            let Some(result) = check
                .results
                .iter()
                .rev()
                .find(|result| result["task"] == target)
            else {
                base["status"] = json!("Waiting");
                base["reason"] = json!("Record a result.");
                evidence.push(base);
                continue;
            };
            let author = authors.get(text(&result["actor"])).copied();
            let reason = if positions
                .get(text(&result["id"]))
                .is_some_and(|position| *position < start)
            {
                Some("Repeat the check for this brief.")
            } else {
                goals::recheck_reason(task, goal, check, result, author)
            };
            base["result"] = result.clone();
            base["author"] = json!(
                author
                    .and_then(|author| author["name"].as_str())
                    .unwrap_or("Former member")
            );
            let status = if let Some(reason) = reason {
                base["reason"] = json!(reason);
                "Stale"
            } else {
                match text(&result["outcome"]) {
                    "Passed" => "Verified",
                    "Failed" => "Failed",
                    _ => "Waiting",
                }
            };
            base["status"] = json!(status);
            evidence.push(base);
        }
        let status = ["Failed", "Stale", "Waiting", "Excepted"]
            .into_iter()
            .find(|status| evidence.iter().any(|item| item["status"] == *status))
            .unwrap_or(if evidence.is_empty() {
                "Waiting"
            } else {
                "Verified"
            });
        outcomes.push(json!({"label":outcome["label"],"status":status,"evidence":evidence}));
    }
    Ok(json!(outcomes))
}

pub fn compare_impact(
    board: &Value,
    source: &Value,
    ctx: &Context<'_>,
) -> Result<Value, BoardError> {
    let Some(draft) = apply::linked_draft(source, current(source)) else {
        return Ok(json!([]));
    };
    let evidence = outcome_evidence(board, source, ctx)?;
    let tasks: HashMap<_, _> = rows(&board["tasks"])
        .iter()
        .filter(|task| visible_task(board, task))
        .filter_map(|row| Some((id(&row["id"])?, row)))
        .collect();
    let mut impacts = Vec::new();
    for (outcome, evidence) in rows(&draft["outcomes"]).iter().zip(rows(&evidence)) {
        let mut actual = Vec::new();
        for item in rows(&evidence["evidence"]) {
            let Some(task) = id(&item["id"]).and_then(|id| tasks.get(&id)).copied() else {
                continue;
            };
            let mut documents: Vec<_> = rows(&task["sources"])
                .iter()
                .map(|file| file["name"].clone())
                .collect();
            if !task["procedure"].is_null() {
                documents.push(json!(format!(
                    "{} · Edition {}",
                    text(&task["procedure"]["name"]),
                    id(&task["procedure"]["version"]).unwrap_or(1)
                )));
            }
            let recorded = rows(&source["planReceipts"]).iter().any(|receipt| {
                receipt["edition"] == draft["edition"]
                    && rows(&receipt["rows"]).iter().any(|row| {
                        row["task"] == task["id"]
                            && row["outcome"] == outcome["id"]
                            && !rows(&source["planUndos"]).iter().any(|undo| {
                                undo["receipt"] == receipt["id"]
                                    && rows(&undo["removed"]).contains(&row["key"])
                            })
                    })
            });
            actual.push(json!({"title":task["title"],"documents":documents,"status":item["status"],"recorded":recorded,
                "decision":task["decision"].as_str().filter(|value|!value.is_empty()).unwrap_or("No decision"),
                "result":task["output"].as_str().filter(|value|!value.is_empty()).unwrap_or("No work product")}));
        }
        let expected = ["change", "proposal", "label"]
            .into_iter()
            .find_map(|field| outcome[field].as_str().filter(|value| !value.is_empty()))
            .unwrap_or_default();
        impacts.push(json!({"label":outcome["label"],"expected":expected,"actual":actual}));
    }
    Ok(json!(impacts))
}

pub fn evidence_trail(board: &Value, task_id: i64, ctx: &Context<'_>) -> Result<Value, BoardError> {
    let Some(task) = task(board, task_id).filter(|task| visible_task(board, task)) else {
        return Ok(json!([]));
    };
    let events = rows(&board["goalEvents"]);
    let goals = goals::project(events)?;
    let versions: Vec<_> = rows(&task["versions"])
        .iter()
        .chain(std::iter::once(&task["output"]))
        .collect();
    let mut entries = HashMap::new();
    for goal in &goals {
        for check in &goal.checks {
            let results: Vec<_> = check
                .results
                .iter()
                .filter(|row| row["task"] == task_id)
                .collect();
            for (index, result) in results.iter().enumerate() {
                let author = ctx
                    .accounts
                    .iter()
                    .find(|account| account["id"] == result["actor"]);
                let artifact = id(&result["product"])
                    .filter(|i| *i > 0)
                    .and_then(|i| usize::try_from(i - 1).ok())
                    .and_then(|index| versions.get(index))
                    .copied();
                let reason = goals::recheck_reason(task, goal, check, result, author);
                let status = if !goal.tasks.contains(&task_id) {
                    "Detached"
                } else if index + 1 != results.len() {
                    "Superseded"
                } else if reason.is_some() {
                    "Stale"
                } else {
                    text(&result["outcome"])
                };
                let mut row = json!({"result":result,"author":author.and_then(|author|author["name"].as_str()).filter(|name|!name.is_empty())
                    .unwrap_or("Former member"),"status":status});
                if let Some(artifact) = artifact {
                    row["artifact"] = artifact.clone();
                }
                if status == "Stale" {
                    row["reason"] = json!(reason);
                }
                entries.insert(text(&result["id"]), row);
            }
        }
    }
    Ok(json!(
        events
            .iter()
            .rev()
            .filter_map(|event| entries.remove(text(&event["id"])))
            .collect::<Vec<_>>()
    ))
}
