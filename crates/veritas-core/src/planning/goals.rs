use super::*;
use std::collections::{HashMap, HashSet};

const BAD_LOG: &str = "Review the current goal and check before saving.";
const METHODS: [&str; 4] = ["Human review", "Test", "Artifact", "Other"];
const REFERENCES: [&str; 4] = ["Commit", "Pull request", "Test", "Build"];

pub(super) struct Goal {
    pub title: String,
    pub revision: i64,
    pub tasks: HashSet<i64>,
    pub history: Vec<Value>,
    pub checks: Vec<Check>,
    check_positions: HashMap<String, usize>,
}

pub(super) struct Check {
    pub id: String,
    pub title: String,
    pub method: String,
    pub edition: i64,
    pub results: Vec<Value>,
}

pub fn product_version(task: &Value) -> i64 {
    if text(&task["output"]).trim().is_empty() {
        0
    } else {
        i64::try_from(rows(&task["versions"]).len()).unwrap_or(MAX_SAFE - 1) + 1
    }
}

fn reference(value: &Value) -> bool {
    let Some(url) = value
        .as_str()
        .filter(|url| url.encode_utf16().count() <= 2048)
    else {
        return false;
    };
    let Some((scheme, remainder)) = url.split_once("://") else {
        return false;
    };
    if !(scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https")) {
        return false;
    }
    let host = remainder.split(['/', '?', '#']).next().unwrap_or_default();
    if host.is_empty()
        || host.bytes().any(|byte| {
            byte.is_ascii_whitespace() || byte.is_ascii_control() || b"@\\%<>".contains(&byte)
        })
    {
        return false;
    }
    let (name, port) = if let Some(literal) = host.strip_prefix('[') {
        let Some((address, tail)) = literal.split_once(']') else {
            return false;
        };
        if address.parse::<std::net::Ipv6Addr>().is_err() {
            return false;
        }
        (
            address,
            tail.strip_prefix(':')
                .or_else(|| tail.is_empty().then_some("")),
        )
    } else if let Some((name, port)) = host.split_once(':') {
        (name, Some(port))
    } else {
        (host, Some(""))
    };
    !name.is_empty() && port.is_some_and(|port| port.is_empty() || port.parse::<u16>().is_ok())
}

fn allowed_fields(event: &Value, action: &str) -> bool {
    let fields: &[&str] = match action {
        "create" => &["title"],
        "revise" => &["goal", "title"],
        "attach" | "detach" => &["goal"],
        "add" => &["goal", "title", "method"],
        "edit" => &["goal", "check", "title", "method"],
        "allow" => &["goal", "check", "revision", "edition", "product", "scope"],
        "waive" => &["goal", "check", "permission", "note", "expires", "role"],
        "revoke" => &["goal", "check", "permission"],
        "record" => &["goal", "check", "outcome", "note", "revision", "edition"],
        _ => return false,
    };
    let mut required = vec!["id", "kind", "actor", "at", "task"];
    required.extend_from_slice(fields);
    let optional: &[&str] = if action == "record" {
        &["run", "source", "references", "product"]
    } else {
        &[]
    };
    exact_keys(event, &required, optional)
        && event
            .get("title")
            .is_none_or(|title| required_text(title, 1000))
        && event
            .get("method")
            .is_none_or(|method| METHODS.contains(&text(method)))
        && event.get("run").is_none_or(|run| {
            let run = text(run);
            run.len() == 64
                && run
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        })
        && event
            .get("source")
            .is_none_or(|source| id(source).is_some())
        && event
            .get("product")
            .is_none_or(|product| id(product).is_some())
        && event.get("references").is_none_or(|value| {
            value.as_object().is_some_and(|refs| {
                !refs.is_empty()
                    && refs
                        .iter()
                        .all(|(kind, url)| REFERENCES.contains(&kind.as_str()) && reference(url))
            })
        })
}

pub(super) fn project(events: &[Value]) -> Result<Vec<Goal>, BoardError> {
    let mut goals: Vec<Goal> = Vec::new();
    let mut goal_positions = HashMap::new();
    let mut seen = HashSet::new();
    let mut attempts: HashMap<(i64, &str), usize> = HashMap::new();
    let bad = || invalid(BAD_LOG);
    for event in events {
        let action = kind(event);
        let task = id(&event["task"]).ok_or_else(bad)?;
        let at = id(&event["at"])
            .filter(|at| *at <= 8_640_000_000_000_000)
            .ok_or_else(bad)?;
        let identity = text(&event["id"]);
        if !allowed_fields(event, action)
            || !uuid(&event["id"])
            || !uuid(&event["actor"])
            || !seen.insert(identity)
        {
            return Err(bad());
        }
        if action == "create" {
            goal_positions.insert(identity, goals.len());
            goals.push(Goal {
                title: text(&event["title"]).into(),
                revision: 1,
                tasks: HashSet::from([task]),
                history: vec![event.clone()],
                checks: Vec::new(),
                check_positions: HashMap::new(),
            });
            continue;
        }
        let Some(&position) = goal_positions.get(text(&event["goal"])) else {
            return Err(bad());
        };
        let goal: &mut Goal = &mut goals[position];
        if goal.tasks.contains(&task) == (action == "attach") {
            return Err(bad());
        }
        let check = goal.check_positions.get(text(&event["check"])).copied();
        match action {
            "attach" => {
                goal.tasks.insert(task);
            }
            "detach" => {
                if goal.tasks.len() == 1 {
                    return Err(bad());
                }
                goal.tasks.remove(&task);
            }
            "revise" => {
                let title = text(&event["title"]);
                if title == goal.title {
                    return Err(bad());
                }
                goal.title = title.into();
                goal.revision += 1;
            }
            "add" => {
                goal.check_positions
                    .insert(identity.to_owned(), goal.checks.len());
                goal.checks.push(Check {
                    id: identity.into(),
                    title: text(&event["title"]).into(),
                    method: text(&event["method"]).into(),
                    edition: 1,
                    results: Vec::new(),
                });
            }
            "edit" => {
                let check = &mut goal.checks[check.ok_or_else(bad)?];
                let title = text(&event["title"]);
                let method = text(&event["method"]);
                if check.title == title && check.method == method {
                    return Err(bad());
                }
                check.title = title.into();
                check.method = method.into();
                check.edition += 1;
            }
            "allow" | "waive" | "revoke" => {
                let check = &goal.checks[check.ok_or_else(bad)?];
                if check.method != "Human review" {
                    return Err(bad());
                }
                if action == "allow" {
                    if event["revision"] != goal.revision
                        || event["edition"] != check.edition
                        || id(&event["product"]).is_none_or(|version| version < 1)
                        || !event["scope"].is_string()
                    {
                        return Err(bad());
                    }
                } else {
                    let permit = permission(goal, check, task)
                        .filter(|permit| permit["id"] == event["permission"])
                        .ok_or_else(bad)?;
                    if action == "waive"
                        && (permit.get("grant").is_some()
                            || !required_text(&event["note"], 1000)
                            || !matches!(text(&event["role"]), "admin" | "owner")
                            || id(&event["expires"]).is_none_or(|expires| {
                                expires <= at || expires > at.saturating_add(DAY)
                            }))
                    {
                        return Err(bad());
                    }
                }
            }
            "record" => {
                let check = &mut goal.checks[check.ok_or_else(bad)?];
                if !matches!(text(&event["outcome"]), "Passed" | "Failed" | "Cancelled")
                    || !required_text(&event["note"], 4000)
                    || event["revision"] != goal.revision
                    || event["edition"] != check.edition
                {
                    return Err(bad());
                }
                let attempt = attempts.entry((task, text(&event["check"]))).or_default();
                *attempt += 1;
                let mut result = event.clone();
                result["attempt"] = json!(attempt);
                result["objective"] = json!(goal.title);
                result["title"] = json!(check.title);
                result["method"] = json!(check.method);
                check.results.push(result);
            }
            _ => return Err(bad()),
        }
        goal.history.push(event.clone());
    }
    Ok(goals)
}

pub(super) fn permission(goal: &Goal, check: &Check, task: i64) -> Option<Value> {
    let mut permit = None;
    for row in &goal.history {
        if kind(row) == "revise"
            || (kind(row) == "edit" && row["check"] == check.id)
            || (kind(row) == "detach" && row["task"] == task)
        {
            permit = None;
        }
        if row["task"] != task || row["check"] != check.id {
            continue;
        }
        match kind(row) {
            "allow" => permit = Some(row.clone()),
            "waive" => {
                if let Some(permit) = &mut permit {
                    permit["grant"] = row.clone();
                }
            }
            "revoke" | "record" => permit = None,
            _ => {}
        }
    }
    permit
}

pub(super) fn recheck_reason(
    task: &Value,
    goal: &Goal,
    check: &Check,
    result: &Value,
    author: Option<&Value>,
) -> Option<&'static str> {
    if result["task"] != task["id"] {
        return Some("This result belongs to another task.");
    }
    if id(&result["source"])
        .and_then(|id| usize::try_from(id).ok())
        .is_some_and(|id| rows(&task["sources"]).get(id).is_none())
    {
        return Some(
            "The missing attachment cannot verify this result. Repeat the check and record new evidence.",
        );
    }
    if result["revision"] != goal.revision {
        return Some("The goal changed. Check the revised goal.");
    }
    if result["edition"] != check.edition {
        return Some("The check changed. Use its latest instructions.");
    }
    let product = id(&result["product"]).unwrap_or(0);
    if id(&task["gate"]["proof"]).unwrap_or(0) > 0 && product == 0 {
        return Some("This check needs a result on the current work product.");
    }
    if product != product_version(task) {
        return Some("The work product changed. Check the latest version.");
    }
    if !author.is_some_and(|author| crate::access::allowed(text(&author["role"]), "edit")) {
        return Some(
            "The recorder no longer has editing access. An editor must repeat this check.",
        );
    }
    None
}

pub(super) fn validate_history(
    old: &Value,
    board: &Value,
    ctx: &Context<'_>,
) -> Result<(), BoardError> {
    let before = rows(&old["goalEvents"]);
    let after = rows(&board["goalEvents"]);
    if board
        .get("goalEvents")
        .is_some_and(|value| !value.is_array())
        || after.len() > before.len() + 1
        || !after.starts_with(before)
    {
        return Err(invalid("Keep prior goal evidence unchanged."));
    }
    if before.iter().any(|event| event.get("source").is_some()) {
        let prior: HashMap<_, _> = rows(&old["tasks"])
            .iter()
            .filter_map(|task| Some((id(&task["id"])?, task)))
            .collect();
        let current: HashMap<_, _> = rows(&board["tasks"])
            .iter()
            .filter_map(|task| Some((id(&task["id"])?, task)))
            .collect();
        for event in before {
            let Some(source) = id(&event["source"]).and_then(|id| usize::try_from(id).ok()) else {
                continue;
            };
            let Some(task) = id(&event["task"]) else {
                continue;
            };
            let previous = prior
                .get(&task)
                .and_then(|task| rows(&task["sources"]).get(source));
            let next = current
                .get(&task)
                .and_then(|task| rows(&task["sources"]).get(source));
            if ["name", "bytes"].iter().any(|key| {
                previous.and_then(|file| file.get(key)) != next.and_then(|file| file.get(key))
            }) {
                return Err(invalid("Keep the exact file cited by the check."));
            }
        }
    }
    if before.len() == after.len() {
        return Ok(());
    }
    let next = after.last().ok_or_else(|| invalid(BAD_LOG))?;
    if !ctx.editor() || ctx.actor().is_none_or(|actor| actor["id"] != next["actor"]) {
        return Err(invalid(BAD_LOG));
    }
    project(after)?;
    let target = id(&next["task"])
        .and_then(|id| task(board, id))
        .filter(|task| visible_task(board, task))
        .ok_or_else(|| invalid("Choose an active task for this goal."))?;
    if let Some(index) = id(&next["source"]).and_then(|id| usize::try_from(id).ok())
        && rows(&target["sources"]).get(index).is_none()
    {
        return Err(invalid("Choose a file attached to this task."));
    }
    if kind(next) == "record" && id(&next["product"]).unwrap_or(0) != product_version(target) {
        return Err(invalid(
            "Review the current work product before recording evidence.",
        ));
    }
    Ok(())
}

/// Retire exceptions granted by a demoted or removed actor. The caller
/// commits the updated board with the authority change. A later promotion
/// cannot reactivate these grants because the revoke events remain in history.
pub fn revoke_grants(
    board: &mut Value,
    admin: &str,
    actor: &str,
    now: i64,
) -> Result<(), BoardError> {
    let events = rows(&board["goalEvents"]);
    if !events
        .iter()
        .any(|event| kind(event) == "waive" && event["actor"] == actor)
    {
        return Ok(());
    }
    if !uuid(&json!(admin)) || !uuid(&json!(actor)) || !(0..=8_640_000_000_000_000).contains(&now) {
        return Err(invalid(BAD_LOG));
    }
    let goals = project(events)?;
    let mut revocations = Vec::new();
    for goal in &goals {
        let goal_id = &goal.history[0]["id"];
        let task_order: HashMap<_, _> = goal
            .history
            .iter()
            .enumerate()
            .filter(|(_, entry)| matches!(kind(entry), "create" | "attach"))
            .filter_map(|(position, entry)| Some((id(&entry["task"])?, position)))
            .collect();
        let mut tasks: Vec<_> = goal.tasks.iter().copied().collect();
        tasks.sort_by_key(|id| task_order.get(id).copied().unwrap_or(usize::MAX));
        for check in &goal.checks {
            for &task in &tasks {
                if let Some(permission) =
                    permission(goal, check, task).filter(|permit| permit["grant"]["actor"] == actor)
                {
                    revocations.push(json!({
                        "id":uuid::Uuid::new_v4().to_string(),"actor":admin,"at":now,"kind":"revoke",
                        "task":task,"goal":goal_id,"check":check.id,"permission":permission["id"],
                    }));
                }
            }
        }
    }
    if !revocations.is_empty() {
        board["goalEvents"]
            .as_array_mut()
            .ok_or_else(|| invalid(BAD_LOG))?
            .extend(revocations);
    }
    Ok(())
}

/// Checks attached to this task and their immutable evidence, in creation
/// order. An independent review pins this projection when a round opens.
pub fn review_goals(board: &Value, task: i64) -> Result<(Vec<Value>, Vec<Value>), BoardError> {
    let mut checks = Vec::new();
    let mut evidence = Vec::new();
    for goal in project(rows(&board["goalEvents"]))? {
        if !goal.tasks.contains(&task) {
            continue;
        }
        for check in goal.checks {
            checks.push(json!({"key":format!("goal-{}",check.id),"title":check.title}));
            let results: Vec<_> = check
                .results
                .into_iter()
                .filter(|result| result["task"] == task)
                .collect();
            evidence.push(json!({"id":check.id,"results":results}));
        }
    }
    Ok((checks, evidence))
}
