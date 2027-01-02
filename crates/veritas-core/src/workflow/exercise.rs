use std::sync::LazyLock;

use jiff::Timestamp;
use regex::Regex;

use super::*;
use preview::read_commands;

const LIMIT: i64 = 3_600_000;
static CHECKLIST_ITEM: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^ *[-*] \[ \] +\S").unwrap());

pub fn finished(state: &Value) -> bool {
    matches!(
        state["status"].as_str(),
        Some("complete" | "cancelled" | "expired" | "rejected")
    )
}

pub fn begin_exercise(
    def: &Value,
    event: &Value,
    access: &Value,
    preview: &Value,
    now: i64,
    id: &str,
) -> Result<Value, Error> {
    if preview["key"] != preview_key(def, event, access) {
        return Err(Error::Changed("Preview these steps and inputs again."));
    }
    let state = simulate(def, event, access, &read_commands(preview)?)?;
    if state["status"] != "complete" {
        return Err(Error::Changed("Finish the preview first."));
    }
    let trace = array(&state["trace"])
        .iter()
        .map(|entry| &entry["step"])
        .collect::<Vec<_>>();
    let expected = json!({"expected":trace,"expectedResult":state["result"],"expectedSeconds":state["seconds"]});
    start_workflow_run(def, event, access, now, id, Some(&expected))
}

pub fn start_workflow_run(
    def: &Value,
    event: &Value,
    access: &Value,
    now: i64,
    id: &str,
    expected: Option<&Value>,
) -> Result<Value, Error> {
    compile_workflow(def)?;
    event_shape(event)?;
    let mut run = json!({"id":id,"def":def,"event":event,"access":access});
    if let Some(expected) = expected {
        for key in ["expected", "expectedResult", "expectedSeconds"] {
            if let Some(value) = expected.get(key) {
                run[key] = value.clone();
            }
        }
    }
    run["started"] = json!(now);
    run["updated"] = json!(now);
    run["revision"] = json!(1);
    run["trace"] = json!([]);
    run["step"] = json!(0);
    run["status"] = json!("running");
    run["values"] = event.clone();
    advance(&mut run, now)?;
    Ok(run)
}

fn record(run: &mut Value, now: i64, detail: &str) -> Result<(), Error> {
    let entry = json!({"step":run["step"],"at":now,"detail":detail});
    run["trace"].as_array_mut().ok_or(RUN_CHANGED)?.push(entry);
    Ok(())
}

fn advance(run: &mut Value, now: i64) -> Result<(), Error> {
    let def = run["def"].clone();
    let steps = array(&def["steps"]);
    while run["status"] == "running" {
        let i = index(&run["step"]).ok_or(RUN_CHANGED)?;
        let step = steps.get(i).ok_or(RUN_CHANGED)?;
        let field = text(&step["field"]);
        let label = text(&step["label"]);
        let kind = text(&step["kind"]);
        match kind {
            "condition" => {
                let yes = same(&run["values"][field], &step["equals"]);
                record(run, now, if yes { "Yes" } else { "No" })?;
                let next = index(&step[if yes { "yes" } else { "no" }])
                    .filter(|next| (i + 1..steps.len()).contains(next))
                    .ok_or(RUN_CHANGED)?;
                run["step"] = json!(next);
            }
            "result" => {
                run["result"] = run["values"][field].clone();
                let detail = format!("{label} · {}", display(&run["result"]));
                record(run, now, &detail)?;
                run["status"] = json!("complete");
            }
            "approval" | "agent" | "wait" => {
                run["status"] = json!(kind);
                let detail = match kind {
                    "agent" => {
                        format!("Agent input · {field} · {}", display(&run["values"][field]))
                    }
                    "approval" => format!("Local decision for {label}"),
                    _ => {
                        let seconds = step["seconds"]
                            .as_i64()
                            .filter(|seconds| (1..=3600).contains(seconds))
                            .ok_or(RUN_CHANGED)?;
                        let due = now.checked_add(seconds * 1000).ok_or(RUN_CHANGED)?;
                        run["due"] = json!(due);
                        let stamp = Timestamp::from_millisecond(due).map_err(|_| RUN_CHANGED)?;
                        format!("Wait until {}", stamp.strftime("%Y-%m-%dT%H:%M:%S%.3fZ"))
                    }
                };
                record(run, now, &detail)?;
            }
            _ => return Err(RUN_CHANGED),
        }
    }
    Ok(())
}

fn checklist(input: &str) -> String {
    let found = input
        .lines()
        .filter(|line| CHECKLIST_ITEM.is_match(line))
        .map(str::trim)
        .collect::<Vec<_>>();
    if found.is_empty() {
        "No open checklist items".to_owned()
    } else {
        found.join("\n")
    }
}

pub fn act_on_exercise(
    previous: &Value,
    access: &Value,
    command: &str,
    now: i64,
    provider_reply: Option<&str>,
) -> Result<Value, Error> {
    if finished(previous) {
        return Err(RUN_CHANGED);
    }
    let revision = previous["revision"]
        .as_i64()
        .filter(|revision| *revision > 0)
        .and_then(|revision| revision.checked_add(1))
        .ok_or(RUN_CHANGED)?;
    let mut run = previous.clone();
    run["revision"] = json!(revision);
    if command == "cancel" {
        run["status"] = json!("cancelled");
        return Ok(run);
    }
    if exact_json(&run["access"]) != exact_json(access) {
        return Err(Error::Denied(
            "Access changed. Cancel this run and preview again.",
        ));
    }
    let started = run["started"].as_i64().ok_or(RUN_CHANGED)?;
    if now < run["updated"].as_i64().ok_or(RUN_CHANGED)? || now.saturating_sub(started) >= LIMIT {
        run["status"] = json!("expired");
        return Ok(run);
    }
    run["updated"] = json!(now);
    if command == "pause" && run["status"] != "paused" {
        run["resume"] = run["status"].clone();
        run["status"] = json!("paused");
        return Ok(run);
    }
    if run["status"] == "paused" {
        if command != "resume" {
            return Err(RUN_CHANGED);
        }
        run["status"] = run
            .as_object_mut()
            .and_then(|run| run.shift_remove("resume"))
            .ok_or(RUN_CHANGED)?;
        return Ok(run);
    }
    let i = index(&run["step"]).ok_or(RUN_CHANGED)?;
    let step = array(&run["def"]["steps"])
        .get(i)
        .cloned()
        .ok_or(RUN_CHANGED)?;
    match text(&run["status"]) {
        "wait" if command == "continue" => {
            if now < run["due"].as_i64().ok_or(RUN_CHANGED)? {
                return Err(Error::Changed("The wait has not ended yet."));
            }
            run.as_object_mut().ok_or(RUN_CHANGED)?.shift_remove("due");
        }
        "agent" if command == "run" => {
            let field = text(&step["field"]);
            if !run["values"].is_object() {
                return Err(RUN_CHANGED);
            }
            let reply = provider_reply
                .map_or_else(|| checklist(&display(&run["values"][field])), str::to_owned);
            let source = if provider_reply.is_none() {
                "Open items returned"
            } else {
                "Workspace model returned"
            };
            record(&mut run, now, &format!("{source} {reply}"))?;
            run["values"][format!("reply{}", i + 1)] = json!(reply);
        }
        "approval" if matches!(command, "approve" | "reject") => {
            record(
                &mut run,
                now,
                if command == "approve" {
                    "Approved locally"
                } else {
                    "Rejected locally"
                },
            )?;
            if command == "reject" {
                run["status"] = json!("rejected");
                return Ok(run);
            }
        }
        _ => return Err(RUN_CHANGED),
    }
    let next = index(&step["next"])
        .filter(|next| *next > i)
        .ok_or(RUN_CHANGED)?;
    run["step"] = json!(next);
    run["status"] = json!("running");
    advance(&mut run, now)?;
    Ok(run)
}

pub fn compare_steps(run: &Value) -> String {
    let observed = array(&run["trace"]);
    let expected = array(&run["expected"]);
    for (i, line) in observed.iter().enumerate() {
        if expected.get(i) != Some(&line["step"]) {
            let target = expected
                .get(i)
                .and_then(index)
                .map_or("the end".to_owned(), |i| format!("step {}", i + 1));
            return format!(
                "Path changed. Expected {target} and reached step {}.",
                index(&line["step"]).unwrap_or(0) + 1
            );
        }
    }
    if run["status"] == "complete" {
        if observed.len() != expected.len() {
            return "The run ended before the preview did.".to_owned();
        }
        if run.get("expectedResult").is_none() {
            return "Steps matched. This earlier preview has no saved result to compare."
                .to_owned();
        }
        if !same(&run["result"], &run["expectedResult"]) {
            return "Steps matched. The result differs from the preview.".to_owned();
        }
        return "Steps and result matched the preview.".to_owned();
    }
    format!(
        "Matched {} of {} preview entries.",
        observed.len(),
        expected.len()
    )
}
