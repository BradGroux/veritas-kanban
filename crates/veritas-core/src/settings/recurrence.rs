use std::collections::BTreeSet;

use jiff::{Timestamp, tz::TimeZone};
use serde_json::{Value, json};
use uuid::Uuid;

use super::{BoardError, invalid};

mod output;

const MINUTE: i64 = 60_000;
const HOUR: i64 = 60 * MINUTE;
const DAY: i64 = 24 * HOUR;
const MAX_DATE: i64 = 8_640_000_000_000_000;
const MAX_SAFE: i64 = 9_007_199_254_740_991;
const STAGES: [&str; 4] = ["To do", "In progress", "In review", "Done"];

fn row(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

fn number(value: &Value, min: i64, max: i64) -> Option<i64> {
    let value = value.as_f64()?;
    (value.fract() == 0.0 && (min as f64..=max as f64).contains(&value)).then_some(value as i64)
}

fn number_optional(rule: &Value, key: &str, min: i64, max: i64) -> bool {
    rule.get(key)
        .is_none_or(|value| number(value, min, max).is_some())
}

fn range(rule: &Value, key: &str, default: i64) -> i64 {
    number(&rule[key], 0, MAX_SAFE).unwrap_or(default)
}

fn index(value: &Value) -> Option<usize> {
    usize::try_from(number(value, 0, MAX_SAFE)?).ok()
}

fn interval(rule: &Value) -> Option<i64> {
    match rule["frequency"].as_str()? {
        "hourly" => Some(HOUR),
        "daily" => Some(DAY),
        "weekly" => Some(7 * DAY),
        _ => None,
    }
}

fn zone(rule: &Value) -> Option<TimeZone> {
    rule.get("zone").map_or(Some(TimeZone::UTC), |value| {
        let name = value
            .as_str()
            .filter(|name| (1..=80).contains(&name.encode_utf16().count()))?;
        TimeZone::get(name).ok()
    })
}

// JavaScript dates extend past Jiff's civil year range. Project only the
// distant future onto an equivalent Gregorian year with the same weekdays,
// leap days and recurring zone rules. Keep the actual instant in storage.
const CYCLE_MS: i64 = 146_097 * DAY;
const YEAR_2400: i64 = 13_569_465_600_000;
const YEAR_9999: i64 = 253_370_764_800_000;

fn calendar_time(ms: i64) -> Option<(Timestamp, i64)> {
    if !(-MAX_DATE..=MAX_DATE).contains(&ms) {
        return None;
    }
    let cycles = if ms >= YEAR_9999 {
        (ms - YEAR_2400) / CYCLE_MS
    } else {
        0
    };
    Some((
        Timestamp::from_millisecond(ms - cycles * CYCLE_MS).ok()?,
        cycles,
    ))
}

fn wall(ms: i64, zone: &TimeZone) -> Option<i64> {
    let (instant, _) = calendar_time(ms)?;
    let local = ms + i64::from(zone.to_offset(instant).seconds()) * 1000;
    (local <= MAX_DATE).then_some(local)
}

fn timestamp(wall: i64, zone: &TimeZone) -> Option<i64> {
    let (projected, cycles) = calendar_time(wall)?;
    let date = TimeZone::UTC.to_datetime(projected);
    let next = zone
        .to_ambiguous_timestamp(date)
        .compatible()
        .ok()?
        .as_millisecond()
        + cycles * CYCLE_MS;
    (0..MAX_DATE).contains(&next).then_some(next)
}

fn advance(rule: &Value, now: i64) -> Option<i64> {
    let start = number(&rule["next"], 0, MAX_DATE - 1)?;
    if start > now {
        return Some(start);
    }
    let step = interval(rule)?;
    let anchor = number(&rule["anchor"], 0, DAY - 1);
    if let Some(anchor) = anchor
        && rule.get("zone").is_some()
        && rule["zone"] != "UTC"
        && step != HOUR
    {
        let zone = zone(rule)?;
        let base = wall(start, &zone)?.div_euclid(DAY) * DAY + anchor;
        let mut k = ((wall(now, &zone)? - base) / step).max(1);
        loop {
            let next = timestamp(base + k * step, &zone)?;
            if next > now {
                return Some(next);
            }
            k += 1;
        }
    }
    let next = start + ((now - start) / step + 1) * step;
    (next < MAX_DATE).then_some(next)
}

fn project_available(board: &Value, value: &Value) -> bool {
    index(value)
        .and_then(|index| row(&board["projects"]).get(index))
        .and_then(Value::as_str)
        .is_some_and(|name| !name.is_empty())
        && !row(&board["archived"]).contains(value)
}

fn available(board: &Value, rule: &Value) -> bool {
    project_available(board, &rule["project"])
        && row(&rule["include"])
            .iter()
            .all(|id| project_available(board, id))
}

fn included(rule: &Value) -> bool {
    rule.get("include").is_none_or(|include| {
        rule["kind"] == "update"
            && include.as_array().is_some_and(|items| {
                let mut seen = BTreeSet::new();
                items.iter().all(|item| {
                    index(item)
                        .is_some_and(|i| Some(i) != index(&rule["project"]) && seen.insert(i))
                })
            })
    })
}

fn valid(rule: &Value) -> bool {
    let Some(kind) = rule["kind"].as_str() else {
        return false;
    };
    let title = &rule["title"];
    if !title
        .as_str()
        .is_some_and(|name| !name.is_empty() && name.encode_utf16().count() <= 120)
        || index(&rule["project"]).is_none()
        || !included(rule)
        || rule.get("executor").is_some_and(|value| {
            kind != "task" || !matches!(value.as_str(), Some("Veritas" | "My harness"))
        })
    {
        return false;
    }
    if kind == "update"
        && (!matches!(
            rule["audience"].as_str(),
            Some("Project owners" | "Leadership" | "External readers")
        ) || !matches!(number(&rule["days"], 1, 30), Some(1 | 7 | 30)))
    {
        return false;
    }
    if kind == "queue" {
        return number(&rule["stage"], 0, 2).is_some()
            && number(&rule["threshold"], 1, 999).is_some();
    }
    matches!(kind, "task" | "report" | "update" | "checks")
        && interval(rule).is_some()
        && number(&rule["next"], 0, MAX_DATE - 1).is_some()
        && number_optional(rule, "until", 1, MAX_DATE - 1)
        && number_optional(rule, "budget", 0, 10_000)
        && rule
            .get("missed")
            .is_none_or(|v| matches!(v.as_str(), Some("skip" | "once")))
        && rule
            .get("overlap")
            .is_none_or(|v| matches!(v.as_str(), Some("skip" | "allow")))
        && zone(rule).is_some()
}

fn rules(board: &mut Value) -> Result<&mut Vec<Value>, BoardError> {
    if board.get("recurring").is_none() {
        board["recurring"] = json!([]);
    }
    board["recurring"]
        .as_array_mut()
        .ok_or_else(|| invalid("Check recurring work."))
}

pub fn configure(
    board: &mut Value,
    command: &Value,
    actor: i64,
    now: i64,
    id: Uuid,
) -> Result<(), BoardError> {
    configure_with_agents(board, command, actor, now, id, &[])
}

fn assignment_limit(
    board: &Value,
    rule: &Value,
    routes: &[String],
    additions: &[Value],
) -> Option<&'static str> {
    let engine = rule.get("executor")?.as_str().unwrap_or_default();
    if !matches!(engine, "Veritas" | "My harness") || !routes.iter().any(|route| route == engine) {
        return Some("Agent unavailable");
    }
    crate::board::helper_limit(board, &json!({"p":rule["project"]}), engine, additions)
}

pub fn configure_with_agents(
    board: &mut Value,
    command: &Value,
    actor: i64,
    now: i64,
    id: Uuid,
    routes: &[String],
) -> Result<(), BoardError> {
    if command["action"] == "add" {
        if row(&board["recurring"]).len() >= 50 {
            return Err(invalid("Remove an unused schedule first."));
        }
        let mut rule = json!({
            "id":id,"title":command["title"].as_str().unwrap_or("").trim(),
            "project":command["project"],"kind":command["kind"],"actor":actor
        });
        for key in ["audience", "days", "include", "executor"] {
            if let Some(value) = command.get(key)
                && (!matches!(key, "audience" | "days") || rule["kind"] == "update")
            {
                rule[key] = value.clone();
            }
        }
        rule["paused"] = json!(false);
        if rule["kind"] == "queue" {
            rule["stage"] = command["stage"].clone();
            rule["threshold"] = command["threshold"].clone();
            rule["triggered"] = json!(false);
        } else {
            rule["frequency"] = command["frequency"].clone();
            rule["next"] = command
                .get("next")
                .filter(|v| !v.is_null())
                .cloned()
                .unwrap_or(json!(now));
            for key in ["zone", "until", "budget", "missed", "overlap"] {
                if let Some(value) = command.get(key) {
                    rule[key] = value.clone();
                }
            }
        }
        if !valid(&rule) {
            return Err(invalid("Check the name, project and trigger."));
        }
        if !available(board, &rule) {
            return Err(invalid("Choose an active project."));
        }
        if let Some(reason) = assignment_limit(board, &rule, routes, &[]) {
            return Err(invalid(reason));
        }
        if rule["kind"] != "queue" {
            let next = range(&rule, "next", now);
            if next >= range(&rule, "until", MAX_DATE) || rule["budget"] == 0 {
                return Err(invalid("Check the end date and run limit."));
            }
            if rule.get("zone").is_some() {
                let zone =
                    zone(&rule).ok_or_else(|| invalid("Check the name, project and trigger."))?;
                let wall = if zone == TimeZone::UTC {
                    Some(next)
                } else {
                    wall(next, &zone)
                };
                let anchor = wall.ok_or_else(|| invalid("Check the name, project and trigger."))?;
                rule["anchor"] = json!(anchor.rem_euclid(DAY));
            }
        }
        rules(board)?.push(rule);
        return Ok(());
    }
    let (i, rule) = row(&board["recurring"])
        .iter()
        .enumerate()
        .find(|(_, rule)| rule["id"] == command["id"])
        .ok_or_else(|| invalid("Recurring work no longer exists."))?;
    match command["action"].as_str() {
        Some("remove") => {
            rules(board)?.remove(i);
        }
        Some("pause") => rules(board)?[i]["paused"] = json!(true),
        Some("resume") => {
            if !available(board, rule) {
                let message = if !row(&rule["include"]).is_empty() {
                    "Restore all selected projects before resuming."
                } else {
                    "Restore this project before resuming."
                };
                return Err(invalid(message));
            }
            let end = range(rule, "until", MAX_DATE);
            if now >= end || rule["budget"] == 0 {
                return Err(invalid("This schedule has ended. Add a new schedule."));
            }
            if let Some(reason) = assignment_limit(board, rule, routes, &[]) {
                return Err(invalid(reason));
            }
            let next = if rule["kind"] == "queue" {
                None
            } else {
                Some(
                    advance(rule, now)
                        .filter(|next| *next < end)
                        .ok_or_else(|| invalid("No runs remain before the end date."))?,
                )
            };
            let rule = &mut rules(board)?[i];
            if let Some(next) = next {
                rule["next"] = json!(next);
            }
            rule["actor"] = json!(actor);
            rule["paused"] = json!(false);
        }
        _ => return Err(invalid("Unknown schedule action.")),
    }
    Ok(())
}

pub fn pause(board: &mut Value, actor: Option<i64>) {
    if let Some(rows) = board.get_mut("recurring").and_then(Value::as_array_mut) {
        for rule in rows {
            if actor.is_none_or(|actor| rule["actor"] == actor) {
                rule["paused"] = json!(true);
            }
        }
    }
}

fn remember(rule: &mut Value, due: i64, result: &str) {
    if let Some(receipt) = rule.get("receipt") {
        rule["history"] = json!(
            std::iter::once(receipt)
                .chain(row(&rule["history"]).iter().take(28))
                .collect::<Vec<_>>()
        );
    }
    rule["receipt"] = json!({"due":due,"result":result});
}

fn scheduled(
    rule: &mut Value,
    now: i64,
    tasks: &[Value],
    next_id: i64,
    limit: Option<&str>,
) -> bool {
    let due = range(rule, "next", MAX_DATE);
    let budget = number(&rule["budget"], 0, 10_000);
    let end = range(rule, "until", MAX_DATE);
    let Some(next) = advance(rule, now).filter(|_| now < end && budget != Some(0)) else {
        rule["paused"] = json!(true);
        remember(rule, due, "Schedule ended");
        return false;
    };
    rule["next"] = json!(next);
    if next >= end {
        rule["paused"] = json!(true);
    }
    if rule["missed"] == "skip" && now - due >= MINUTE {
        remember(
            rule,
            due,
            "Skipped because the run was at least a minute late",
        );
        return false;
    }
    if let Some(reason) = limit {
        remember(rule, due, &format!("Skipped · {reason}"));
        return false;
    }
    let creates = matches!(rule["kind"].as_str(), Some("task" | "update"));
    if creates && rule["overlap"] == "skip" {
        let prior = row(&rule["pending"]);
        let open: Vec<Value> = tasks
            .iter()
            .filter(|task| prior.contains(&task["id"]) && !output::binned(task) && task["s"] != 3)
            .map(|task| task["id"].clone())
            .collect();
        if !open.is_empty() {
            rule["pending"] = json!(open);
            remember(rule, due, "Skipped while the previous task is open");
            return false;
        }
        rule["pending"] = json!([next_id]);
    }
    if let Some(budget) = budget {
        rule["budget"] = json!(budget - 1);
        if budget == 1 {
            rule["paused"] = json!(true);
        }
    }
    if let Some(engine) = rule["executor"].as_str() {
        remember(
            rule,
            due,
            &format!("Assigned VK-{next_id} to {engine} · Start manually"),
        );
    } else if creates {
        remember(rule, due, &format!("Created task {next_id}"));
    } else {
        remember(rule, due, "Posted report");
    }
    true
}

/// Run each due schedule once against a shared snapshot. An immediate duplicate
/// tick sees advanced times and latched queue thresholds and performs no work.
pub fn run_due(board: &mut Value, roles: &[String], now: i64) -> Result<bool, BoardError> {
    run_due_with_agents(board, roles, now, &[])
}

pub fn run_due_with_agents(
    board: &mut Value,
    roles: &[String],
    now: i64,
    routes: &[String],
) -> Result<bool, BoardError> {
    let prior = row(&board["recurring"]);
    if prior.is_empty() {
        return Ok(false);
    }
    let mut rules = prior.to_vec();
    let tasks = row(&board["tasks"]);
    let mut next_id = tasks
        .iter()
        .map(|task| range(task, "id", 0))
        .max()
        .unwrap_or(0);
    let mut additions = Vec::new();
    let mut messages = Vec::new();
    let at = output::iso(now)?;
    for rule in &mut rules {
        if rule["paused"] == true {
            continue;
        }
        let role = index(&rule["actor"])
            .and_then(|slot| roles.get(slot))
            .map(String::as_str);
        if !available(board, rule)
            || !matches!(role, Some("owner" | "admin"))
            || rule.get("executor").is_some() && role != Some("owner")
        {
            rule["paused"] = json!(true);
            remember(rule, now, "Paused because the project or access changed");
            continue;
        }
        let project = range(rule, "project", 0);
        let scope: BTreeSet<i64> = std::iter::once(project)
            .chain(row(&rule["include"]).iter().filter_map(Value::as_i64))
            .collect();
        let counts = output::counts(tasks, &scope);
        let kind = rule["kind"].as_str().unwrap_or("").to_owned();
        if kind == "queue" {
            let stage = index(&rule["stage"])
                .filter(|stage| *stage < 3)
                .ok_or_else(|| invalid("Check recurring work."))?;
            let above = counts[stage] >= range(rule, "threshold", 1);
            if rule["triggered"] == above {
                continue;
            }
            rule["triggered"] = json!(above);
            if !above {
                continue;
            }
            let details = format!("{} · {} waiting", STAGES[stage], counts[stage]);
            remember(rule, now, &details);
        } else if range(rule, "next", MAX_DATE) > now
            || !scheduled(
                rule,
                now,
                tasks,
                next_id + 1,
                assignment_limit(board, rule, routes, &additions),
            )
        {
            continue;
        }
        if matches!(kind.as_str(), "task" | "update") {
            next_id = next_id
                .checked_add(1)
                .filter(|id| *id <= MAX_SAFE)
                .ok_or_else(|| invalid("Workspace has reached its task ID limit."))?;
            let mut task = json!({
                "id":next_id,"title":rule["title"],"p":rule["project"],"s":0,
                "type":0,"owner":-1,"reviewer":-1,"minutes":0,"date":"","bin":"",
                "checks":[],"desc":"","output":"",
                "events":[[rule["actor"],format!("Created by schedule · {}", rule["title"].as_str().unwrap_or("")),at,"activity"]]
            });
            if let Some(engine) = rule.get("executor") {
                task["executor"] = engine.clone();
            }
            if kind == "update" {
                output::report(&mut task, rule, tasks, counts, now, &scope)?;
            }
            additions.push(task);
        } else {
            let (label, details) = match kind.as_str() {
                "queue" => (
                    "Queue monitor",
                    rule["receipt"]["result"].as_str().unwrap_or("").to_owned(),
                ),
                "checks" => {
                    let details = output::checklists(tasks, project);
                    rule["receipt"]["result"] =
                        json!(details.split(" · ").take(4).collect::<Vec<_>>().join(" · "));
                    ("Open checklist report", details)
                }
                _ => ("Scheduled report", output::totals(counts)),
            };
            let title = rule["title"].as_str().unwrap_or("");
            messages.push(json!([
                rule["actor"],
                format!("{label} · {title} · {details}"),
                at,
                project + 1
            ]));
        }
        rule["last"] = json!(now);
    }
    if rules == prior {
        return Ok(false);
    }
    board["recurring"] = json!(rules);
    if !additions.is_empty() {
        board["tasks"]
            .as_array_mut()
            .ok_or_else(|| invalid("Check recurring work."))?
            .splice(..0, additions.into_iter().rev());
    }
    if !messages.is_empty() {
        board["messages"]
            .as_array_mut()
            .ok_or_else(|| invalid("Check recurring work."))?
            .extend(messages);
    }
    Ok(true)
}
