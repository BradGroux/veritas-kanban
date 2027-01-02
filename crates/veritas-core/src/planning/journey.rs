//! Proof and review gates always bind to the current product and reviewer.
use super::*;

pub fn review_evidence(task: &Value) -> Value {
    let mut value = json!({
        "title":task["title"],"description":text(&task["desc"]),"output":text(&task["output"])
    });
    if !rows(&task["requirements"]).is_empty() {
        value["requirements"] = task["requirements"].clone();
    }
    if !rows(&task["commits"]).is_empty() {
        value["commits"] = task["commits"].clone();
    }
    value["checks"] = task["checks"].clone();
    value["procedure"] = json!(text(&task["procedure"]["name"]));
    value["version"] = json!(if task["procedure"].is_object() {
        id(&task["procedure"]["version"]).unwrap_or(1)
    } else {
        0
    });
    value["owner"] = task["owner"].clone();
    value["reviewer"] = task["reviewer"].clone();
    value["project"] = task["p"].clone();
    value["type"] = task["type"].clone();
    value["blocker"] = json!(text(&task["block"]));
    value
}

fn scope(task: &Value) -> String {
    json!([
        review_evidence(task),
        task["gate"]["proof"],
        task["gate"]["approval"],
        text(&task["executor"]),
        rows(&task["sources"])
    ])
    .to_string()
}

pub(super) fn current_permission(
    task: &Value,
    goal: &goals::Goal,
    check: &goals::Check,
    accounts: &[Value],
    now: i64,
) -> Option<Value> {
    if id(&task["gate"]["proof"]).unwrap_or(0) == 0
        || task["bin"] != ""
        || check.method != "Human review"
    {
        return None;
    }
    let permission = goals::permission(goal, check, id(&task["id"])?)?;
    if permission["product"] != goals::product_version(task)
        || permission["scope"] != scope(task)
        || !accounts
            .iter()
            .any(|account| account["id"] == permission["actor"] && account["role"] == "owner")
    {
        return None;
    }
    if let Some(grant) = permission.get("grant")
        && (id(&grant["expires"]).is_none_or(|expires| expires <= now)
            || !accounts
                .iter()
                .any(|account| account["id"] == grant["actor"] && account["role"] == grant["role"]))
    {
        return None;
    }
    Some(permission)
}

fn software_issue(task: &Value) -> Option<&'static str> {
    if task["procedure"]["starterId"] != "pilot-software" {
        return None;
    }
    let mut lines = text(&task["output"]).split('\n');
    let build = lines
        .next()?
        .strip_prefix("Build ID · ")
        .unwrap_or_default();
    let assertions = lines
        .next()
        .and_then(|line| line.strip_prefix("Actual assertions · "))
        .unwrap_or_default();
    if build.trim().is_empty()
        || !text(&task["output"]).starts_with("Build ID · ")
        || !text(&task["output"]).contains("\nActual assertions · ")
    {
        return Some("Add the build ID to the work product.");
    }
    if assertions.trim().is_empty() {
        return Some("Add the actual assertions to the work product.");
    }
    None
}

pub fn proof_issue_at(board: &Value, task: &Value, accounts: &[Value], now: i64) -> Option<String> {
    if let Some(issue) = software_issue(task) {
        return Some(issue.into());
    }
    if id(&task["gate"]["proof"]).unwrap_or(0) == 0 {
        return None;
    }
    let goals = match goals::project(rows(&board["goalEvents"])) {
        Ok(goals) => goals,
        Err(error) => return Some(error.message),
    };
    let task_id = id(&task["id"])?;
    let goals: Vec<_> = goals
        .iter()
        .filter(|goal| goal.tasks.contains(&task_id))
        .collect();
    if goals.is_empty() || goals.iter().any(|goal| goal.checks.is_empty()) {
        return Some("An editor must add a goal with checks under More → Goals.".into());
    }
    if goals::product_version(task) == 0 {
        return Some("An editor must add a work product on Plan.".into());
    }
    for goal in goals {
        for check in &goal.checks {
            let excepted = current_permission(task, goal, check, accounts, now)
                .is_some_and(|permission| permission.get("grant").is_some());
            let passed = check
                .results
                .iter()
                .rev()
                .find(|result| result["task"] == task_id)
                .is_some_and(|result| {
                    result["outcome"] == "Passed"
                        && goals::recheck_reason(
                            task,
                            goal,
                            check,
                            result,
                            accounts
                                .iter()
                                .find(|account| account["id"] == result["actor"]),
                        )
                        .is_none()
                });
            if !excepted && !passed {
                return Some(format!(
                    "An active editor must record passing evidence for “{}” on this work product.",
                    check.title
                ));
            }
        }
    }
    None
}

fn approval_issue(task: &Value, ctx: &Context<'_>) -> Option<&'static str> {
    if task["gate"]["approval"] != true {
        return None;
    }
    if task["owner"] == task["reviewer"]
        || !id(&task["reviewer"]).is_some_and(|slot| ctx.reviewer(slot))
    {
        return Some("An editor must assign an active reviewer other than the owner.");
    }
    None
}

fn exceptions(
    old: &Value,
    board: &Value,
    event: &Value,
    ctx: &Context<'_>,
) -> Result<(), BoardError> {
    let action = kind(event);
    if !matches!(action, "allow" | "waive" | "revoke") {
        return Ok(());
    }
    if !ctx.manager()
        || ctx
            .actor()
            .is_none_or(|actor| actor["id"] != event["actor"])
        || (action == "allow" && ctx.role() != "owner")
    {
        return Err(invalid(
            "Only the owner can mark a check waivable. Only owners and admins can grant or revoke exceptions.",
        ));
    }
    let target = id(&event["task"]).and_then(|id| task(board, id));
    let previous = id(&event["task"]).and_then(|id| task(old, id));
    let (Some(task), Some(before)) = (target, previous) else {
        return Err(invalid(
            "Save the task rules and work product separately first.",
        ));
    };
    if task["bin"] != ""
        || id(&task["gate"]["proof"]).unwrap_or(0) == 0
        || task["s"] == 3
        || before["s"] != task["s"]
        || scope(before) != scope(task)
        || goals::product_version(task) == 0
    {
        return Err(invalid(
            "Save the task rules and work product separately first.",
        ));
    }
    let history = goals::project(rows(&old["goalEvents"]))?;
    let (check, goal) = history
        .iter()
        .find_map(|goal| {
            goal.checks
                .iter()
                .find(|check| check.id == event["check"])
                .map(|check| (check, goal))
        })
        .filter(|(check, _)| check.method == "Human review")
        .ok_or_else(|| invalid("Only human review checks can be excepted."))?;
    let permission = current_permission(task, goal, check, ctx.accounts, ctx.now);
    if action == "allow" {
        if permission.is_some()
            || event["scope"] != scope(task)
            || event["product"] != goals::product_version(task)
        {
            return Err(invalid(
                "Review the current work product before allowing an exception.",
            ));
        }
    } else if action == "waive"
        && (permission.is_none_or(|permission| permission["id"] != event["permission"])
            || event["role"] != ctx.role()
            || id(&event["expires"])
                .is_none_or(|expires| expires <= ctx.now || expires > ctx.now.saturating_add(DAY))
            || id(&event["at"]).is_none_or(|at| ctx.now.abs_diff(at) > 300_000))
    {
        return Err(invalid(
            "A current permission and an expiry within 24 hours are required.",
        ));
    }
    Ok(())
}

pub(super) fn validate_gates(
    old: &Value,
    board: &Value,
    ctx: &Context<'_>,
) -> Result<(), BoardError> {
    let event = rows(&board["goalEvents"]).get(rows(&old["goalEvents"]).len());
    if let Some(event) = event {
        exceptions(old, board, event, ctx)?;
    }
    let previous: HashMap<_, _> = rows(&old["tasks"])
        .iter()
        .filter_map(|task| Some((id(&task["id"])?, task)))
        .collect();
    for task in rows(&board["tasks"]) {
        let before = id(&task["id"]).and_then(|id| previous.get(&id)).copied();
        let to = id(&task["s"]).unwrap_or(0);
        let from = before.and_then(|before| id(&before["s"])).unwrap_or(0);
        if to >= 2
            && before.is_none_or(|before| from < to || before["output"] != task["output"])
            && let Some(issue) = software_issue(task)
        {
            return Err(invalid(issue));
        }
        if before.is_none_or(|before| before.get("gate").is_none()) && task.get("gate").is_none() {
            continue;
        }
        let gate = &task["gate"];
        let proof = id(&gate["proof"])
            .filter(|proof| *proof <= 3)
            .ok_or_else(|| invalid("Keep the task rules or explicitly change them."))?;
        let approval = gate["approval"]
            .as_bool()
            .ok_or_else(|| invalid("Keep the task rules or explicitly change them."))?;
        if before.is_none_or(|before| {
            before["gate"]["proof"] != gate["proof"]
                || before["gate"]["approval"] != gate["approval"]
        }) {
            if !ctx.manager() {
                return Err(invalid("Only an owner or admin can change task rules."));
            }
            if before.is_none() || from != to || to == 3 {
                return Err(invalid("Change rules separately on an open task."));
            }
        }
        if proof > 0
            && event.is_some_and(|event| kind(event) == "detach" && event["task"] == task["id"])
            && !ctx.manager()
        {
            return Err(invalid(
                "Only an owner or admin can unlink a required goal.",
            ));
        }
        let Some(before) = before else { continue };
        if proof > 0
            && !text(&before["output"]).is_empty()
            && before["output"] != task["output"]
            && rows(&task["versions"]).get(rows(&before["versions"]).len()) != before.get("output")
        {
            return Err(invalid("Keep the earlier work product."));
        }
        if from >= to || (!approval && proof == 0) {
            continue;
        }
        if event.is_some()
            || ["output", "reviewer", "owner"]
                .iter()
                .any(|key| before[*key] != task[*key])
        {
            return Err(invalid(
                "Save work and assignments before advancing the task.",
            ));
        }
        if proof > 0
            && to >= proof
            && let Some(issue) = proof_issue_at(board, task, ctx.accounts, ctx.now)
        {
            return Err(invalid(&issue));
        }
        if approval
            && to >= 2
            && let Some(issue) = approval_issue(task, ctx)
        {
            return Err(invalid(issue));
        }
        if approval && to == 3 {
            if from != 2 {
                return Err(invalid("Send to review for an explicit decision first."));
            }
            let decision = rows(&task["events"])
                .get(rows(&before["events"]).len()..)
                .and_then(|events| events.iter().find(|event| event[3] == "decision"));
            if id(&task["reviewer"]) != Some(ctx.actor_slot)
                || decision.is_none_or(|decision| decision[0] != task["reviewer"])
                || task["decision"] != "Approved"
            {
                return Err(invalid(
                    "The assigned reviewer must explicitly approve this work.",
                ));
            }
        }
    }
    Ok(())
}
