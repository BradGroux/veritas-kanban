use std::collections::HashSet;

use super::*;

const ENDED: Error = Error::Changed("This preview has ended.");

#[derive(Default)]
struct Preview {
    values: Value,
    trace: Vec<Value>,
    seconds: u64,
    step: usize,
    waiting: String,
    paused: bool,
    cursor: usize,
}

impl Preview {
    fn record(&mut self, summary: &str, failure: bool) {
        let mut entry = json!({"step":self.step,"seconds":self.seconds,"summary":summary});
        if failure {
            entry["failure"] = json!(true);
        }
        self.trace.push(entry);
    }

    fn finish(self, status: &str, result: Option<Value>) -> Value {
        let mut state = json!({"status":status,"trace":self.trace,"seconds":self.seconds,
            "step":self.step,"waiting":self.waiting,"paused":self.paused});
        if let Some(result) = result {
            state["result"] = result;
        }
        state
    }

    fn next(
        &mut self,
        step: &Value,
        commands: &[String],
        forecast: bool,
    ) -> Result<Option<String>, Error> {
        let command = if forecast {
            match self.waiting.as_str() {
                "approval" => "approve",
                "agent" => "answer",
                "wait" => "advance",
                _ => return Err(ENDED),
            }
        } else if let Some(command) = commands.get(self.cursor) {
            self.cursor += 1;
            command.as_str()
        } else {
            return Ok(Some(if self.paused {
                "paused".to_string()
            } else {
                self.waiting.clone()
            }));
        };
        if command == "cancel" {
            return Ok(Some("cancelled".into()));
        }
        if self.paused {
            require(command == "resume", "Resume the preview first.")?;
            self.paused = false;
            return Ok(None);
        }
        if command == "pause" {
            self.paused = true;
            return Ok(None);
        }
        match self.waiting.as_str() {
            "approval" => {
                require(
                    matches!(command, "approve" | "reject"),
                    "Choose a review decision.",
                )?;
                self.record(
                    if command == "approve" {
                        "Approved"
                    } else {
                        "Rejected"
                    },
                    false,
                );
                if command == "reject" {
                    return Ok(Some("rejected".into()));
                }
            }
            "wait" => {
                require(command == "advance", "Advance the simulated clock.")?;
                self.seconds += step["seconds"].as_u64().ok_or(ENDED)?;
            }
            _ => {
                require(
                    matches!(command, "answer" | "fail"),
                    "Choose an example reply or a failure.",
                )?;
                if command == "fail" {
                    let attempt = self
                        .trace
                        .iter()
                        .filter(|entry| entry["step"] == self.step && entry["failure"] == true)
                        .count()
                        + 1;
                    self.record("Agent unavailable", true);
                    if attempt > index(&step["retries"]).ok_or(ENDED)? {
                        return Ok(Some("failed".into()));
                    }
                    self.seconds += 1 << attempt;
                    return Ok(None);
                }
                self.values[format!("reply{}", self.step + 1)] =
                    json!(format!("Example reply from {}", text(&step["label"])));
                self.record("Received an example reply", false);
            }
        }
        self.waiting.clear();
        self.step = index(&step["next"]).ok_or(ENDED)?;
        Ok(None)
    }
}

fn require(condition: bool, message: &'static str) -> Result<(), Error> {
    if condition {
        Ok(())
    } else {
        Err(Error::Invalid(message))
    }
}

fn walk(def: &Value, event: &Value, commands: &[String], forecast: bool) -> Result<Value, Error> {
    compile_workflow(def)?;
    event_shape(event)?;
    require(commands.len() <= 240, "Start a new preview.")?;
    let mut preview = Preview {
        values: event.clone(),
        ..Preview::default()
    };
    let steps = array(&def["steps"]);
    loop {
        if preview.seconds >= 3600 {
            return Ok(preview.finish("expired", None));
        }
        let step = steps.get(preview.step).ok_or(ENDED)?;
        if preview.paused || !preview.waiting.is_empty() {
            if let Some(status) = preview.next(step, commands, forecast)? {
                return Ok(preview.finish(&status, None));
            }
            continue;
        }
        let kind = text(&step["kind"]);
        let field = text(&step["field"]);
        let label = text(&step["label"]);
        match kind {
            "condition" => {
                let yes = same(&preview.values[field], &step["equals"]);
                preview.record(
                    &format!("{field} · {}", if yes { "Yes" } else { "No" }),
                    false,
                );
                preview.step = index(&step[if yes { "yes" } else { "no" }]).ok_or(ENDED)?;
            }
            "result" => {
                let result = preview.values[field].clone();
                preview.record(&format!("{label} · {}", display(&result)), false);
                require(
                    preview.cursor == commands.len(),
                    "Start a new preview after changing the path.",
                )?;
                return Ok(preview.finish("complete", Some(result)));
            }
            _ => {
                let summary = match kind {
                    "agent" => format!(
                        "{label} would receive {field} · {}. Requires agent access. Live cost unknown.",
                        display(&preview.values[field])
                    ),
                    "approval" => format!("Decision required from {label}"),
                    "wait" => format!("Wait {} seconds", step["seconds"]),
                    _ => return Err(ENDED),
                };
                preview.record(&summary, false);
                preview.waiting = kind.to_owned();
            }
        }
    }
}

pub fn simulate(
    def: &Value,
    event: &Value,
    _access: &Value,
    commands: &[String],
) -> Result<Value, Error> {
    walk(def, event, commands, false)
}

pub fn preview_impact(def: &Value, event: &Value) -> Result<Value, Error> {
    let state = walk(def, event, &[], true)?;
    let mut seen = HashSet::new();
    let steps = array(&state["trace"])
        .iter()
        .filter_map(|entry| index(&entry["step"]))
        .filter(|step| seen.insert(*step))
        .collect::<Vec<_>>();
    let mut agents = Vec::new();
    let mut reviewers = Vec::new();
    for step in &steps {
        let row = &def["steps"][*step];
        if row["kind"] == "agent" {
            agents.push(json!({"step":step,"label":row["label"],"field":row["field"]}));
        }
        if row["kind"] == "approval" {
            reviewers.push(json!({"step":step,"label":row["label"]}));
        }
    }
    Ok(
        json!({"steps":steps,"agents":agents,"reviewers":reviewers,"seconds":state["seconds"],"expired":state["status"]=="expired"}),
    )
}

pub fn preview_key(def: &Value, event: &Value, access: &Value) -> String {
    String::from_utf8(exact_json(&json!([def, event, access]))).expect("JSON is UTF-8")
}

pub(super) fn read_commands(preview: &Value) -> Result<Vec<String>, Error> {
    preview["commands"]
        .as_array()
        .ok_or(PREVIEW_CHANGED)?
        .iter()
        .map(|value| value.as_str().map(str::to_owned).ok_or(PREVIEW_CHANGED))
        .collect()
}

pub fn advance_preview(
    previous: Option<&Value>,
    def: &Value,
    event: &Value,
    access: &Value,
    command: &str,
) -> Result<Value, Error> {
    let key = preview_key(def, event, access);
    let mut commands = Vec::new();
    if let Some(previous) = previous {
        if previous["key"] != key {
            return Err(PREVIEW_CHANGED);
        }
        commands = read_commands(previous)?;
        let state = simulate(def, event, access, &commands)?;
        if !matches!(
            state["status"].as_str(),
            Some("approval" | "wait" | "agent" | "paused")
        ) {
            return Err(ENDED);
        }
        commands.push(command.to_owned());
    }
    let state = simulate(def, event, access, &commands)?;
    Ok(json!({"key":key,"commands":commands,"state":state}))
}
