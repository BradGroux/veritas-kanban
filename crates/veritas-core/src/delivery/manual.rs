use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
};

use regex::Regex;
use serde_json::{Value, json};

use super::*;

const COMMON: &[&str] = &["id", "delivery", "actor", "at", "kind"];
const PREVIEW: &[&str] = &[
    "name",
    "summary",
    "target",
    "second",
    "items",
    "correction",
    "intended",
    "channel",
    "inbox",
    "inboxRole",
];
const EVENT: &[&str] = &["note", "version", "target", "owner", "task", "attempt"];

static CREDENTIAL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r#"(?i)(?-u:\b)(?:password|passwd|api[_ -]?key|access[_ -]?token|token|secret|authorization)["']?\s*[:=]\s*\S|(?-u:\b)bearer\s+\S|(?-u:\b)(?:sk-|gh[pousr]_|github_pat_)\S{8,}|-----BEGIN [^-]*PRIVATE KEY-----|https?://[^/\s]+@"#,
).unwrap()
});

fn contains_credential(value: &Value) -> bool {
    let mut pending = vec![value];
    while let Some(value) = pending.pop() {
        match value {
            Value::String(text) if CREDENTIAL.is_match(text) => return true,
            Value::Object(fields) => pending.extend(fields.values()),
            Value::Array(items) => pending.extend(items),
            _ => {}
        }
    }
    false
}

fn steps(state: &str) -> &[&str] {
    match state {
        "preview" => &["approve", "withdraw"],
        "approve" => &["confirm", "sent", "withdraw"],
        "confirm" => &["unknown", "failed", "applied"],
        "unknown" => &["failed", "applied"],
        "failed" => &["recover", "problem"],
        "applied" => &["verified", "problem", "recover"],
        "verified" | "recovered" => &["problem"],
        "problem" => &["respond"],
        "respond" => &["recover", "respond"],
        "recover" => &["recovered", "problem"],
        _ => &[],
    }
}

fn editing(accounts: &[Value], id: &Value) -> bool {
    id.as_str()
        .and_then(|id| account(accounts, id))
        .is_some_and(editor)
}

/// Only the text work product is copied to the recipient. Review evidence
/// remains attached to its immutable delivery edition.
pub fn snapshot(task: &Value) -> Value {
    json!({
        "id": task["id"], "version": product_version(task), "evidence": review_evidence(task),
        "decision": task["decision"].as_str().unwrap_or_default(), "gate": task["gate"],
    })
}

struct Record<'a> {
    plan: &'a Value,
    history: Vec<&'a Value>,
    approval: Option<&'a Value>,
    attempt: Option<&'a Value>,
}

impl Record<'_> {
    fn last(&self) -> &Value {
        self.history.last().copied().unwrap_or(self.plan)
    }

    fn state(&self) -> &str {
        self.last()["kind"].as_str().unwrap_or_default()
    }

    fn unresolved(&self) -> bool {
        matches!(self.state(), "confirm" | "unknown")
    }
}

struct Records<'a> {
    index: HashMap<&'a str, usize>,
    rows: Vec<Record<'a>>,
}

impl<'a> Records<'a> {
    fn read(history: &'a [Value]) -> Self {
        let mut records = Self {
            index: HashMap::new(),
            rows: Vec::new(),
        };
        for event in history {
            let Some(delivery) = event["delivery"].as_str() else {
                continue;
            };
            if event["kind"] == "preview" {
                records.index.insert(delivery, records.rows.len());
                records.rows.push(Record {
                    plan: event,
                    history: Vec::new(),
                    approval: None,
                    attempt: None,
                });
            }
            if let Some(index) = records.index.get(delivery) {
                let row = &mut records.rows[*index];
                row.history.push(event);
                match event["kind"].as_str() {
                    Some("approve") => row.approval = Some(event),
                    Some("confirm") => row.attempt = Some(event),
                    _ => {}
                }
            }
        }
        records
    }

    fn get(&self, id: &Value) -> Option<&Record<'a>> {
        self.index
            .get(id.as_str()?)
            .and_then(|index| self.rows.get(*index))
    }
}

fn recipient(accounts: &[Value], plan: &Value) -> bool {
    plan["inbox"]
        .as_str()
        .and_then(|id| account(accounts, id))
        .is_some_and(|account| {
            editor(account)
                && account["role"] == plan["inboxRole"]
                && account["username"]
                    .as_str()
                    .is_some_and(|name| plan["target"] == format!("@{name}"))
        })
}

pub fn received(board: &Value, member: &str, accounts: &[Value]) -> Vec<Value> {
    if member.is_empty() {
        return Vec::new();
    }
    Records::read(array(&board["deliveries"])).rows.iter().rev()
        .filter(|row| row.state() == "sent" && row.plan["inbox"] == member && recipient(accounts, row.plan)
            && array(&row.plan["items"]).iter().all(|item| {
                task(board, &item["id"]).is_some_and(|task| active(board, task))
            }))
        .map(|row| json!({
            "recipient": row.plan["target"],
            "channel": row.plan["channel"],
            "editions": array(&row.plan["items"]).iter().map(|item| {
                json!({"id":item["id"],"version":item["version"],"text":item["evidence"]["output"]})
            }).collect::<Vec<_>>()
        }))
        .collect()
}

fn stale(
    old: &Value,
    current: &Value,
    plan: &Value,
    accounts: &[Value],
    now: i64,
) -> Result<(), BoardError> {
    let selected = array(&plan["items"]);
    if plan.get("inbox").is_some()
        && (!recipient(accounts, plan)
            || plan["channel"] != "Team Inbox"
            || plan["inbox"] == plan["actor"]
            || selected.len() != 1)
    {
        return Err(invalid(
            "Choose one report and an active teammate. Check their current access.",
        ));
    }
    if !text(&plan["channel"], usize::MAX, false) || !text(&plan["target"], usize::MAX, false) {
        return Err(invalid(
            "Prepare a new preview with the recipient and channel.",
        ));
    }
    if !editing(accounts, &plan["actor"]) {
        return Err(invalid("The author no longer has editing access."));
    }
    for board in [old, current] {
        for item in selected {
            let current = task(board, &item["id"]);
            if !current.is_some_and(|task| {
                readiness_issue(board, task, accounts, now).is_none() && same(item, &snapshot(task))
            }) {
                return Err(invalid("Work changed. Preview the current results again."));
            }
        }
    }
    Ok(())
}

fn overlaps(first: &Value, second: &Value) -> bool {
    array(&first["items"]).iter().any(|item| {
        array(&second["items"])
            .iter()
            .any(|other| item["id"] == other["id"])
    })
}

fn details(event: &Value) -> bool {
    text(&event["note"], 2000, false)
        && text(&event["version"], 160, true)
        && text(&event["target"], 240, true)
}

fn valid_preview(event: &Value) -> bool {
    event["id"] == event["delivery"]
        && text(&event["name"], 120, false)
        && text(&event["summary"], 4000, false)
        && text(&event["target"], 240, true)
        && event
            .get("intended")
            .is_none_or(|version| text(version, 160, false))
        && event
            .get("channel")
            .is_none_or(|channel| text(channel, 120, false))
        && (1..=30).contains(&array(&event["items"]).len())
}

/// Verification for imported append-only records, without granting new access
/// or applying current roles to historical decisions.
pub fn valid_history(events: Option<&Value>) -> bool {
    let Some(events) = events else { return true };
    let Some(events) = events.as_array().filter(|rows| rows.len() <= MAX_RECORDS) else {
        return false;
    };
    let mut ids = HashSet::new();
    let mut states: HashMap<&str, &str> = HashMap::new();
    for event in events {
        let Some(kind) = event["kind"].as_str() else {
            return false;
        };
        if !uuid(&event["id"])
            || !uuid(&event["delivery"])
            || event["actor"].as_str().is_none()
            || number(&event["at"]).is_none()
            || !ids.insert(event["id"].as_str())
        {
            return false;
        }
        let delivery = event["delivery"].as_str().unwrap_or_default();
        if kind == "preview" {
            if !valid_preview(event)
                || !array(&event["items"]).iter().all(|item| {
                    number(&item["id"]).is_some()
                        && number(&item["version"]).is_some()
                        && item["evidence"]["output"].as_str().is_some()
                })
            {
                return false;
            }
        } else if !states
            .get(delivery)
            .is_some_and(|state| steps(state).contains(&kind))
            || !details(event)
        {
            return false;
        }
        states.insert(delivery, kind);
    }
    true
}

fn preview(
    old: &Value,
    board: &Value,
    accounts: &[Value],
    actor: &str,
    event: &Value,
    records: &Records<'_>,
    now: i64,
) -> Result<(), BoardError> {
    if !text(&event["channel"], 120, false) || !text(&event["target"], 240, false) {
        return Err(invalid("Enter a recipient or destination and a channel."));
    }
    let items = array(&event["items"]);
    let mut selected = HashSet::new();
    if !valid_preview(event)
        || !event["second"].is_boolean()
        || items.iter().any(|item| {
            !number(&item["id"]).is_some_and(|id| selected.insert(id))
                || item["evidence"]["project"] != items[0]["evidence"]["project"]
        })
    {
        return Err(invalid(
            "Select finished work from one project and review the summary.",
        ));
    }
    if let Some(correction) = event.get("correction")
        && records.get(correction).is_none_or(|prior| {
            prior.attempt.is_none()
                || prior.unresolved()
                || prior.plan["items"][0]["evidence"]["project"] != items[0]["evidence"]["project"]
        })
    {
        return Err(invalid(
            "Resolve the earlier attempt before preparing a correction.",
        ));
    }
    if records.rows.iter().any(|row| {
        row.unresolved() && row.plan["target"] == event["target"] && overlaps(row.plan, event)
    }) {
        return Err(invalid(
            "Check the unresolved delivery at this destination before trying again.",
        ));
    }
    if items.iter().any(|item| {
        !allowed_fields(
            item,
            &["id", "version", "evidence", "decision", "gate"],
            &[],
        )
    }) {
        return Err(invalid("Check the selected versions."));
    }
    if event["second"] == true
        && !accounts
            .iter()
            .any(|account| account["id"] != actor && editor(account))
    {
        return Err(invalid("Choose a workspace with another editor."));
    }
    stale(old, board, event, accounts, now)
}

fn transition(
    old: &Value,
    board: &Value,
    accounts: &[Value],
    actor: &str,
    event: &Value,
    records: &Records<'_>,
    now: i64,
) -> Result<(), BoardError> {
    let kind = event["kind"].as_str().unwrap_or_default();
    let row = records
        .get(&event["delivery"])
        .filter(|row| {
            steps(row.state()).contains(&kind) && number(&event["at"]) >= number(&row.last()["at"])
        })
        .ok_or_else(|| invalid("The delivery changed. Check its latest outcome."))?;
    for current in [old, board] {
        if array(&row.plan["items"]).iter().any(|item| {
            task(current, &item["id"]).is_none_or(|task| !crate::board::visible_task(current, task))
        }) {
            return Err(invalid(
                "Restore the source project and tasks before updating this delivery.",
            ));
        }
    }
    if !details(event) {
        return Err(invalid(
            "Record evidence and check the version and destination.",
        ));
    }
    let inbox = row.plan["inbox"]
        .as_str()
        .is_some_and(|value| !value.is_empty());
    if kind == "sent" && !inbox {
        return Err(invalid("Choose a Team Inbox first."));
    }
    if kind == "confirm" && inbox {
        return Err(invalid("Use Send to Inbox."));
    }
    if matches!(kind, "approve" | "confirm" | "sent") {
        stale(old, board, row.plan, accounts, now)?;
        if event["target"] != row.plan["target"] {
            return Err(invalid("The destination changed. Create a new preview."));
        }
        if kind == "approve" && row.plan["second"] == true && row.plan["actor"] == actor {
            return Err(invalid("A different editor must approve this delivery."));
        }
        if kind == "confirm"
            && records.rows.iter().any(|other| {
                other.unresolved()
                    && other.plan["target"] == event["target"]
                    && overlaps(other.plan, row.plan)
            })
        {
            return Err(invalid(
                "Check the unresolved delivery at this destination before trying again.",
            ));
        }
        if kind == "sent"
            && records.rows.iter().any(|other| {
                other.state() == "sent"
                    && other.plan["inbox"] == row.plan["inbox"]
                    && other.plan["items"][0]["id"] == row.plan["items"][0]["id"]
                    && other.plan["items"][0]["version"] == row.plan["items"][0]["version"]
            })
        {
            return Err(invalid("This edition is already in that Inbox."));
        }
        if matches!(kind, "confirm" | "sent")
            && !row
                .approval
                .is_some_and(|approval| editing(accounts, &approval["actor"]))
        {
            return Err(invalid("The reviewer lost access. Request a new review."));
        }
    }
    if kind == "problem"
        && row.history.iter().any(|prior| {
            prior["kind"] == "problem"
                && ["note", "target", "version"]
                    .iter()
                    .all(|key| prior[key] == event[key])
        })
    {
        return Err(invalid(
            "This problem was already reported. Update its response or describe the new occurrence.",
        ));
    }
    if row.attempt.map(|attempt| &attempt["id"]) != event.get("attempt") {
        return Err(invalid("Check the original attempt."));
    }
    if matches!(kind, "applied" | "verified" | "recovered")
        && (!text(&event["version"], 160, false) || !text(&event["target"], 240, false))
    {
        return Err(invalid("Record the observed version and destination."));
    }
    if kind == "verified" {
        let observed = row.last();
        if event["version"] != observed["version"]
            || event["target"] != observed["target"]
            || (row.plan.get("intended").is_some() && event["version"] != row.plan["intended"])
            || event["target"] != row.plan["target"]
        {
            return Err(invalid(
                "The observed delivery differs from the reviewed one. Record a problem.",
            ));
        }
    }
    if matches!(kind, "problem" | "respond") {
        if !editing(accounts, &event["owner"]) {
            return Err(invalid("Choose an active editor to follow up."));
        }
    } else if event.get("owner").is_some() || event.get("task").is_some() {
        return Err(invalid("Link follow-up work to a problem or response."));
    }
    if let Some(corrective) = event.get("task")
        && task(board, corrective).is_none_or(|task| {
            !crate::board::visible_task(board, task)
                || task["p"] != row.plan["items"][0]["evidence"]["project"]
        })
    {
        return Err(invalid("Choose a corrective task in the same project."));
    }
    Ok(())
}

pub(super) fn validate(
    old: Option<&Value>,
    board: &Value,
    accounts: &[Value],
    actor: &str,
    now: i64,
) -> Result<(), BoardError> {
    let (before, Some(event)) = appended(
        old,
        board,
        "deliveries",
        "Keep earlier deliveries unchanged.",
        "Delivery history is full.",
    )?
    else {
        return Ok(());
    };
    let author = "Check the delivery author and operation ID.";
    let old = old.ok_or_else(|| invalid(author))?;
    if !uuid(&event["id"])
        || !uuid(&event["delivery"])
        || event["actor"] != actor
        || !editing(accounts, &event["actor"])
        || before.iter().any(|prior| prior["id"] == event["id"])
        || number(&event["at"]).is_none_or(|time| time <= 0)
    {
        return Err(invalid(author));
    }
    let kind = event["kind"]
        .as_str()
        .ok_or_else(|| invalid("Check the delivery action."))?;
    let fields = if kind == "preview" { PREVIEW } else { EVENT };
    if !allowed_fields(event, COMMON, fields) {
        return Err(invalid("Unexpected delivery fields."));
    }
    if contains_credential(event) {
        return Err(invalid("Remove credentials before saving this delivery."));
    }
    let records = Records::read(before);
    if kind == "preview" {
        preview(old, board, accounts, actor, event, &records, now)
    } else {
        transition(old, board, accounts, actor, event, &records, now)
    }
}
