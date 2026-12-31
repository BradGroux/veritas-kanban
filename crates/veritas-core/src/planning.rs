//! Deterministic planning rules for the shared and personal workspaces.
//! Storage owns the revision fence, session, receipt transaction and audit.

mod apply;
mod brief;
mod evidence;
mod goals;
mod journey;
#[cfg(test)]
mod tests;

use crate::board::{BoardError, visible_task};
use serde_json::{Value, json};
use std::collections::HashMap;

pub use apply::{apply_selection, undo_selection};
pub use evidence::{compare_impact, evidence_trail, outcome_evidence};
pub use goals::{product_version, review_goals, revoke_grants};
pub use journey::{proof_issue_at, review_evidence};

#[derive(Clone, Copy)]
pub struct Context<'a> {
    pub workspace: &'a str,
    pub actor_slot: i64,
    pub accounts: &'a [Value],
    pub personal: bool,
    pub now: i64,
    pub discussed: &'a [i64],
}

const MAX_SAFE: i64 = 9_007_199_254_740_991;
const DAY: i64 = 86_400_000;

impl Context<'_> {
    fn actor(&self) -> Option<&Value> {
        self.account(self.actor_slot)
    }
    fn account(&self, slot: i64) -> Option<&Value> {
        usize::try_from(slot)
            .ok()
            .and_then(|slot| self.accounts.get(slot))
    }
    fn role(&self) -> &str {
        self.actor().map_or("", |account| text(&account["role"]))
    }
    fn editor(&self) -> bool {
        crate::access::allowed(self.role(), "edit")
    }
    fn reviewer(&self, slot: i64) -> bool {
        self.account(slot).is_some_and(|account| {
            matches!(
                text(&account["role"]),
                "owner" | "admin" | "member" | "reviewer"
            )
        })
    }
    fn manager(&self) -> bool {
        matches!(self.role(), "owner" | "admin")
    }
}

fn error(status: u16, message: &str) -> BoardError {
    BoardError {
        status,
        message: message.into(),
    }
}
fn conflict(message: &str) -> BoardError {
    error(409, message)
}
fn invalid(message: &str) -> BoardError {
    error(400, message)
}
fn unauthorized(message: &str) -> BoardError {
    error(403, message)
}
fn missing() -> BoardError {
    error(404, "Task unavailable.")
}

fn rows(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or(&[])
}
fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}
fn id(value: &Value) -> Option<i64> {
    value
        .as_i64()
        .filter(|value| (0..=MAX_SAFE).contains(value))
}
fn short(value: &Value, max: usize) -> bool {
    value
        .as_str()
        .is_some_and(|text| text.encode_utf16().count() <= max)
}
fn required_text(value: &Value, max: usize) -> bool {
    short(value, max) && !text(value).is_empty() && text(value).trim() == text(value)
}
fn kind(value: &Value) -> &str {
    text(&value["kind"])
}
fn uuid(value: &Value) -> bool {
    value.as_str().is_some_and(|id| {
        id.len() == 36
            && id.bytes().enumerate().all(|(index, byte)| {
                if matches!(index, 8 | 13 | 18 | 23) {
                    byte == b'-'
                } else {
                    byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)
                }
            })
    })
}
fn exact_keys(value: &Value, required: &[&str], optional: &[&str]) -> bool {
    value.as_object().is_some_and(|value| {
        required.iter().all(|name| value.contains_key(*name))
            && value
                .keys()
                .all(|name| required.contains(&name.as_str()) || optional.contains(&name.as_str()))
    })
}
fn task(board: &Value, task_id: i64) -> Option<&Value> {
    rows(&board["tasks"])
        .iter()
        .find(|task| id(&task["id"]) == Some(task_id))
}
fn active_task(board: &Value, task_id: i64) -> Option<&Value> {
    task(board, task_id).filter(|task| visible_task(board, task) && task["bin"] == "")
}
fn current(task: &Value) -> Option<&Value> {
    rows(&task["briefs"])
        .iter()
        .rev()
        .find(|row| kind(row) == "draft")
}
fn assessor(task: &Value) -> Option<i64> {
    id(&task["reviewer"]).or_else(|| id(&task["owner"]))
}

/// Project only the plan and its evidence. The caller provides the counters
/// from the same workspace snapshot used for this read.
pub fn preview(
    board: &Value,
    task_id: i64,
    revision: i64,
    version: i64,
    ctx: &Context<'_>,
) -> Result<Value, BoardError> {
    let source = active_task(board, task_id).ok_or_else(missing)?;
    let draft = apply::linked_draft(source, current(source));
    let choices = apply::options(board, source);
    let edition = draft.as_ref().and_then(|draft| id(&draft["edition"]));
    let reason = if !ctx.editor() {
        Some("Editing access required.")
    } else {
        apply::application_problem(board, source, edition, ctx).or_else(|| {
            choices
                .is_empty()
                .then_some("No changes are available. Check the brief and applied work.")
        })
    };
    let mut applied = Vec::new();
    for receipt in rows(&source["planReceipts"]) {
        let undone = rows(&source["planUndos"])
            .iter()
            .any(|undo| undo["receipt"] == receipt["id"]);
        let actions = if ctx.editor() && !undone && apply::owns_receipt(board, source, receipt, ctx)
        {
            apply::undo_preview(board, source, receipt)?
        } else {
            Vec::new()
        };
        let blocked = actions
            .iter()
            .zip(rows(&receipt["rows"]))
            .any(|(option, row)| {
                option["action"] == "Archive"
                    && id(&row["task"]).is_some_and(|task| ctx.discussed.contains(&task))
            });
        applied.push(json!({"id":receipt["id"],"edition":receipt["edition"],"undone":undone,"undo":actions,
            "reason":blocked.then_some("A task has a shared discussion. Keep the work and review it with the team."),
            "canUndo":!blocked&&actions.iter().any(|action|action["action"]!="Keep")}));
    }
    let decision = rows(&source["briefs"])
        .last()
        .and_then(|row| row["kind"].as_str());
    Ok(
        json!({"workspace":ctx.workspace,"revision":revision,"version":version,"task":task_id,
        "edition":edition,"decision":decision,"canApply":reason.is_none(),"reason":reason,
        "choices":choices,"summary":draft.as_ref().map(|draft|brief::summary(board,draft)),
        "changes":apply::edition_changes(source),"progress":outcome_evidence(board,source,ctx)?,"applied":applied}),
    )
}

/// Reconstruct every new planning action from the last committed board.
/// Never accept a client-produced receipt, approval or evidence mutation by shape alone.
pub fn validate(old: Option<&Value>, new: &Value, ctx: &Context<'_>) -> Result<(), BoardError> {
    validate_with_initial_brief(old, new, ctx, None)
}

/// Validate the first draft of one new task from a trusted owner approval.
pub fn validate_with_initial_brief(
    old: Option<&Value>,
    new: &Value,
    ctx: &Context<'_>,
    initial_brief: Option<i64>,
) -> Result<(), BoardError> {
    let empty = json!({"tasks":[]});
    let previous = old.unwrap_or(&empty);
    let prior: HashMap<_, _> = rows(&previous["tasks"])
        .iter()
        .filter_map(|task| Some((id(&task["id"])?, task)))
        .collect();
    goals::validate_history(previous, new, ctx)?;
    journey::validate_gates(previous, new, ctx)?;
    for candidate in rows(&new["tasks"]) {
        let before = id(&candidate["id"]).and_then(|id| prior.get(&id)).copied();
        if let Some(before) = before {
            let versions = rows(&candidate["versions"]);
            let earlier = rows(&before["versions"]);
            if !versions.starts_with(earlier)
                || (!text(&before["output"]).is_empty()
                    && before["output"] != candidate["output"]
                    && versions.get(earlier.len()) != before.get("output"))
            {
                return Err(invalid("Keep the earlier work product."));
            }
            if before["s"] == 3
                && candidate["s"] == 3
                && before["decision"] == "Approved"
                && review_evidence(before) != review_evidence(candidate)
            {
                return Err(invalid("Reopen before changing approved work."));
            }
        }
        if before.and_then(|task| task.get("briefs")) != candidate.get("briefs") {
            let initial = json!({});
            let prior = before
                .or_else(|| {
                    (initial_brief.is_some()
                        && id(&candidate["id"]) == initial_brief
                        && ctx.role() == "owner"
                        && !ctx.personal
                        && rows(&candidate["briefs"]).len() == 1
                        && candidate["briefs"][0]["kind"] == "draft")
                        .then_some(&initial)
                })
                .ok_or_else(|| conflict("Review the latest brief and check your assignment."))?;
            brief::validate(prior, candidate, new, ctx)?;
        }
        if before.and_then(|task| task.get("planReceipts")) != candidate.get("planReceipts") {
            let receipt = rows(&candidate["planReceipts"])
                .last()
                .ok_or_else(|| conflict("Review the plan before applying changes."))?;
            let selected = receipt["selected"]
                .as_array()
                .ok_or_else(|| conflict("The plan changed. Open a fresh preview."))?
                .iter()
                .map(|item| item.as_str().map(str::to_owned))
                .collect::<Option<Vec<_>>>()
                .ok_or_else(|| conflict("The plan changed. Open a fresh preview."))?;
            let (Some(source), Some(edition)) = (id(&candidate["id"]), id(&receipt["edition"]))
            else {
                return Err(conflict("The plan changed. Open a fresh preview."));
            };
            let reconstructed = apply_selection(
                previous,
                source,
                edition,
                &selected,
                text(&receipt["id"]),
                ctx,
            )
            .map_err(|_| conflict("The plan changed. Open a fresh preview."))?;
            if reconstructed["tasks"] != new["tasks"]
                || previous["projects"] != new["projects"]
                || previous["archived"] != new["archived"]
            {
                return Err(conflict(
                    "Save other changes first and review the selection again.",
                ));
            }
        }
        if before.and_then(|task| task.get("planUndos")) != candidate.get("planUndos") {
            let undo = rows(&candidate["planUndos"])
                .last()
                .ok_or_else(|| conflict("Check the latest undo preview."))?;
            let source =
                id(&candidate["id"]).ok_or_else(|| conflict("Check the latest undo preview."))?;
            let mut reconstructed = undo_selection(previous, source, text(&undo["receipt"]), ctx)?;
            let tasks = reconstructed["tasks"]
                .as_array_mut()
                .ok_or_else(|| conflict("Check the latest undo preview."))?;
            for task in tasks.iter_mut().filter(|task| task["bin"] == "archive") {
                let Some(id) = id(&task["id"]) else { continue };
                if prior.get(&id).is_some_and(|task| task["bin"] != "archive")
                    && let Some(actual) =
                        crate::planning::task(new, id).and_then(|row| row.get("archivedAt"))
                {
                    if actual.as_i64() != Some(ctx.now) {
                        return Err(conflict("The work changed. Preview undo again."));
                    }
                    task["archivedAt"] = actual.clone();
                }
            }
            if reconstructed != *new {
                return Err(conflict("The work changed. Preview undo again."));
            }
        }
    }
    Ok(())
}
