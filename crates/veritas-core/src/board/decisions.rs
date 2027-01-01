//! Validate review events against the assignment and work the reviewer saw.
//! Both approval and a request for changes are decisions.
use super::*;
use crate::planning::{product_version, review_evidence};

const RETIRED: &str = "Earlier decision · review updated work";

fn assigned(task: &Value, people: &[Person], slot: i64) -> bool {
    let Some(person) = usize::try_from(slot).ok().and_then(|i| people.get(i)) else {
        return false;
    };
    assignments::eligible(&person.role, "reviewer")
        && (task["reviewer"] == slot
            || (task["reviewer"] == -1
                && person.role == "owner"
                && task["gate"]["approval"] != true
                && people.iter().filter(|p| p.role != "removed").count() == 1))
}

fn approved(event: &Value) -> bool {
    event[1]
        .as_str()
        .is_some_and(|s| s == "Approved" || s.starts_with("Approved · "))
}

pub(super) struct Decisions<'a> {
    prior: &'a [Value],
    current: &'a [Value],
    recorded: std::collections::HashSet<i64>,
}

impl<'a> Decisions<'a> {
    pub(super) fn new(old: Option<&'a Value>, board: &'a Value) -> Self {
        let prior = old.map_or(&[][..], |b| rows(&b["goalEvents"]));
        let current = rows(&board["goalEvents"]);
        let recorded = current
            .iter()
            .filter(|e| e["kind"] == "record")
            .filter_map(|e| id(&e["task"]))
            .collect();
        Self {
            prior,
            current,
            recorded,
        }
    }

    pub(super) fn check(
        &self,
        before: Option<&Value>,
        task: &Value,
        people: &[Person],
        actor: i64,
    ) -> Result<(), BoardError> {
        let previous = before.map_or(&[][..], |t| rows(&t["events"]));
        let events = rows(&task["events"]);
        if !events.starts_with(previous) {
            return Err(invalid("Keep the original task activity."));
        }
        let mut decisions = events[previous.len()..]
            .iter()
            .filter(|e| e[3] == "decision");
        let Some(event) = decisions.next() else {
            if task["decision"]
                .as_str()
                .is_some_and(|label| !label.is_empty() && label != RETIRED)
                && before.is_none_or(|t| t["decision"] != task["decision"])
            {
                return Err(invalid("Record a review decision first."));
            }
            if let Some(prior) = before.filter(|t| t["s"] == 3 && task["s"] == 3)
                && (prior["decision"] == "Approved"
                    || previous
                        .iter()
                        .rev()
                        .find(|e| e[3] == "decision")
                        .is_some_and(approved))
                && review_evidence(prior) != review_evidence(task)
            {
                return Err(invalid("Reopen before changing approved work."));
            }
            if task["s"] == 3
                && !before.is_some_and(|t| t["s"] == 3)
                && (task["gate"]["approval"] == true
                    || number(&task["reviewer"], 0, MAX_SAFE).is_some()
                    || before.is_some_and(|t| {
                        t["s"] == 2
                            || t["gate"]["approval"] == true
                            || number(&t["reviewer"], 0, MAX_SAFE).is_some()
                    }))
            {
                return Err(invalid("Review is required."));
            }
            return Ok(());
        };
        let Some(prior) = before.filter(|t| t["s"] == 2 && decisions.next().is_none()) else {
            return Err(invalid("Send this task to review first."));
        };
        if event[0] != actor || !assigned(prior, people, actor) {
            return Err(denied("Only the assigned reviewer can decide."));
        }
        let proof = &event[5];
        if (!proof.is_null() || id(&task["id"]).is_some_and(|i| self.recorded.contains(&i)))
            && (proof["product"] != product_version(prior)
                || proof["product"] != product_version(task)
                || proof["goalCount"] != self.prior.len()
                || self.prior != self.current)
        {
            return Err(conflict("Review the latest check results before deciding."));
        }
        if event[4] != review_evidence(prior) || event[4] != review_evidence(task) {
            return Err(conflict("Review the current work before deciding."));
        }
        let label = if task["s"] == 3 {
            "Approved"
        } else {
            "Changes requested"
        };
        if !(task["s"] == 1 || task["s"] == 3)
            || task["decision"] != label
            || !event[1].as_str().is_some_and(|s| {
                s == label
                    || s.strip_prefix(label)
                        .is_some_and(|rest| rest.starts_with(" · "))
            })
        {
            return Err(invalid("Invalid review decision."));
        }
        Ok(())
    }
}
