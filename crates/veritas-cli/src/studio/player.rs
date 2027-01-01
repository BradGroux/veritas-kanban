//! Execute reviewed fictional scenes inside the offline Chrome fixture.
mod frames;

use std::{collections::BTreeMap, time::Duration};

use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::time::{Instant, sleep, timeout};
use veritas_core::migration::personal::digest_json;

use crate::rehearse::browser::{Browser, DEMO_ORIGIN};

const INVALID: &str = "Check the demo plan.";
const DESTINATION: &str = "Choose the configured test page and data set.";
const PAGE: &str = include_str!("player/page.js");
const CONTROLS: &str = include_str!("../../../../standalone/public/demo-controls.js");

pub(super) enum Fixture {
    Example,
    Fictional {
        entry: String,
        files: BTreeMap<String, Vec<u8>>,
    },
}

pub(super) trait Sink {
    fn frame(&mut self, jpeg: &[u8], seconds: f64) -> Result<(), String>;
    fn checkpoint(&mut self, chapters: &Value, end_seconds: f64) -> Result<(), String>;
}

pub(super) struct Take {
    pub report: Value,
    pub stills: Vec<Vec<u8>>,
}

struct Player {
    browser: Browser,
}

impl Player {
    async fn open(plan: &Value, fixture: &Fixture, theme: &str) -> Result<Self, String> {
        let width = dimension(plan, "width", 320, 3840)?;
        let height = dimension(plan, "height", 320, 2160)?;
        let dark = match theme {
            "dark" => true,
            "light" => false,
            _ => return Err(INVALID.into()),
        };
        let (entry, files) = match fixture {
            Fixture::Example
                if plan["environment"] == "local"
                    && plan["fixture"] == "example"
                    && matches!(plan["start"].as_str(), Some("project" | "task" | "library")) =>
            {
                ("", None)
            }
            Fixture::Example => return Err(DESTINATION.into()),
            Fixture::Fictional { entry, files } => (entry.as_str(), Some(files)),
        };
        let browser = timeout(
            Duration::from_secs(30),
            Browser::open_studio(entry, files, width, height, dark),
        )
        .await
        .map_err(|_| "The local fixture did not open.")??;
        let mut player = Self { browser };
        player
            .until(
                "ready",
                &json!({}),
                "ready",
                "Open a local page with visible controls.",
            )
            .await?;
        if matches!(fixture, Fixture::Example) {
            player
                .until(
                    "prepare-example",
                    &json!({"start":plan["start"]}),
                    "ready",
                    "Could not open the chosen example.",
                )
                .await?;
        }
        Ok(player)
    }

    async fn page(&mut self, operation: &str, args: &Value) -> Result<Value, String> {
        let mut parameters = args.clone();
        parameters["origin"] = json!(DEMO_ORIGIN);
        let controls = CONTROLS
            .strip_prefix("export ")
            .ok_or("The bundled control scanner is unavailable.")?;
        let expression = format!("({PAGE})(({controls}), {}, {parameters})", json!(operation));
        let outcome = timeout(
            Duration::from_secs(5),
            self.browser.studio_evaluate(&expression),
        )
        .await
        .map_err(|_| "Action timed out.")??;
        if let Some(error) = outcome["error"].as_str() {
            return Err(error.into());
        }
        if !outcome.is_object() {
            return Err("Check the local page and try again.".into());
        }
        Ok(outcome)
    }

    async fn until(
        &mut self,
        operation: &str,
        args: &Value,
        predicate: &str,
        reason: &str,
    ) -> Result<Value, String> {
        let deadline = Instant::now() + Duration::from_secs(4);
        loop {
            let state = self.page(operation, args).await?;
            if state[predicate] == true {
                return Ok(state);
            }
            if Instant::now() >= deadline {
                return Err(reason.into());
            }
            sleep(Duration::from_millis(75)).await;
        }
    }
}

pub(super) async fn inspect(plan: &Value, fixture: &Fixture, theme: &str) -> Result<Value, String> {
    let mut player = Player::open(plan, fixture, theme).await?;
    let snapshot = player.page("inspect", &json!({})).await?;
    if snapshot["width"] != plan["width"] || snapshot["height"] != plan["height"] {
        return Err("Check the screen size.".into());
    }
    Ok(json!({
        "width":snapshot["width"],"height":snapshot["height"],"controls":snapshot["controls"],
    }))
}

pub(super) async fn rehearse(
    plan: &Value,
    fixture: &Fixture,
    values: &Value,
    theme: &str,
) -> Result<Value, String> {
    execute(plan, fixture, values, theme, None)
        .await
        .map(|take| take.report)
}

pub(super) async fn record(
    plan: &Value,
    fixture: &Fixture,
    values: &Value,
    theme: &str,
    receipt: &Value,
    sink: &mut dyn Sink,
) -> Result<Take, String> {
    execute(plan, fixture, values, theme, Some((receipt, sink))).await
}

fn dimension(plan: &Value, key: &str, min: u64, max: u64) -> Result<u32, String> {
    plan[key]
        .as_u64()
        .filter(|value| (min..=max).contains(value))
        .map(|value| value as u32)
        .ok_or_else(|| INVALID.into())
}

fn hash_bytes(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

fn receipt_identity(
    plan: &Value,
    fixture: &Fixture,
    values: &Value,
    theme: &str,
) -> Result<Value, String> {
    if !values.is_object() {
        return Err("Choose fictional inputs.".into());
    }
    let (entry, version, revision) = match fixture {
        Fixture::Example => (
            "/?personal".into(),
            json!("personal-1"),
            veritas_api::demo_asset_revision().to_owned(),
        ),
        Fixture::Fictional { entry, files } => {
            let identities: Vec<_> = files
                .iter()
                .map(|(path, bytes)| json!([format!("/{path}"), hash_bytes(bytes)]))
                .collect();
            (
                format!("/{entry}"),
                json!(1),
                digest_json(&json!(identities)),
            )
        }
    };
    Ok(json!({
        "edition": digest_json(&plan["steps"]),
        "details":digest_json(&json!([plan["goal"],plan["audience"],plan["environment"],
            plan["start"],plan["fixture"],entry])),
        "revision":revision,
        "viewport":format!("{} × {} × {theme}",plan["width"],plan["height"]),
        "data":digest_json(&json!([version,values])),
        "version":version,
    }))
}

struct Step<'a> {
    control: &'a str,
    action: &'a str,
    expected: &'a str,
    input: Option<&'a str>,
    value: Option<&'a str>,
    caption: String,
    pause: Duration,
}

impl<'a> Step<'a> {
    fn bind(step: &'a Value, values: &'a Value, snapshot: &'a Value) -> Result<Self, String> {
        let (Some(control), Some(expected)) = (step["control"].as_str(), step["expected"].as_str())
        else {
            return Err(INVALID.into());
        };
        let mut matching = snapshot["controls"]
            .as_array()
            .ok_or(INVALID)?
            .iter()
            .filter(|row| row["name"] == control);
        let target = matching.next().ok_or("Control missing.")?;
        if matching.next().is_some() {
            return Err("More than one matching control.".into());
        }
        if target["disabled"] == true {
            return Err("Control unavailable.".into());
        }
        let action = target["action"].as_str().ok_or("Check the control type.")?;
        if !matches!(action, "click" | "fill" | "select" | "navigate" | "check") {
            return Err("Check the control type.".into());
        }
        let input = step["input"].as_str();
        let value = if matches!(action, "fill" | "select") {
            let key = input.ok_or("Choose a fictional input.")?;
            let value = values[key]
                .as_str()
                .filter(|text| {
                    !text.is_empty()
                        && text.encode_utf16().count() <= 240
                        && !text.contains(['\r', '\n', '\0'])
                })
                .ok_or("Choose a short fictional value.")?;
            Some(value)
        } else {
            if input.is_some_and(|key| !key.is_empty()) {
                return Err("Check the control type.".into());
            }
            None
        };
        let prefix = match action {
            "fill" => "Fill in ",
            "navigate" => "Open ",
            _ => "Choose ",
        };
        let caption = step["caption"]
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(|| format!("{prefix}{control}"));
        let pause = step["pause"]
            .as_u64()
            .filter(|n| (1..=20).contains(n))
            .map_or_else(
                || Duration::from_millis((caption.encode_utf16().count() as u64 * 55).max(1400)),
                Duration::from_secs,
            );
        Ok(Self {
            control,
            action,
            expected,
            input,
            value,
            caption,
            pause,
        })
    }

    fn arguments(&self) -> Value {
        json!({"control":self.control,"action":self.action,"expected":self.expected,"value":self.value})
    }
}

async fn execute(
    plan: &Value,
    fixture: &Fixture,
    values: &Value,
    theme: &str,
    recording: Option<(&Value, &mut dyn Sink)>,
) -> Result<Take, String> {
    let steps = plan["steps"]
        .as_array()
        .filter(|steps| (1..=100).contains(&steps.len()))
        .ok_or(INVALID)?;
    let mut report = receipt_identity(plan, fixture, values, theme)?;
    let (previous, mut frames) = if let Some((receipt, sink)) = recording {
        let mut changed: Vec<_> = ["edition", "details", "revision", "viewport", "data"]
            .into_iter()
            .filter(|key| report[*key] != receipt[*key])
            .collect();
        if receipt["steps"] != steps.len()
            || receipt["actions"]
                .as_array()
                .is_none_or(|rows| rows.len() != steps.len())
            || receipt["outcomes"]
                .as_array()
                .is_none_or(|rows| rows.len() != steps.len())
        {
            changed.push("steps");
        }
        if !changed.is_empty() {
            return Err(format!("Rehearse again. Check {}.", changed.join(", ")));
        }
        (Some(receipt), Some(frames::Capture::new(sink)))
    } else {
        (None, None)
    };

    let mut player = Player::open(plan, fixture, theme).await?;
    let mut actions = Vec::with_capacity(steps.len());
    let mut outcomes = Vec::with_capacity(steps.len());
    for (index, spec) in steps.iter().enumerate() {
        let snapshot = player.page("inspect", &json!({})).await?;
        let operation = async {
            if snapshot["width"] != plan["width"] || snapshot["height"] != plan["height"] {
                return Err("Check the screen size.".into());
            }
            let step = Step::bind(spec, values, &snapshot)?;
            let mut args = step.arguments();
            let target = player.page("target", &args).await?;
            args["signature"] = target["signature"].clone();
            let action = digest_json(&target["signature"]);
            if previous.is_some_and(|prior| prior["actions"][index] != action) {
                return Err("The page or control changed.".into());
            }
            if let Some(frames) = &mut frames {
                frames.start_step(spec, &step);
                frames
                    .glide(&mut player, &target["area"], &step.caption, 12, false)
                    .await?;
                sleep(Duration::from_millis(300)).await;
            } else {
                let target_area = frames::Area::read(&target["area"])?;
                let (x, y) = target_area.center();
                player.browser.studio_pointer(x, y).await?;
                frames::overlay(&mut player, "measure", &target["area"], x, y, &step.caption)
                    .await?;
            }

            if let (Some(frames), "fill", Some(value)) = (&mut frames, step.action, step.value) {
                let mut prefix = String::new();
                for character in value.chars() {
                    args["typing"] = json!(!prefix.is_empty());
                    prefix.push(character);
                    args["value"] = json!(prefix);
                    player.page("action", &args).await?;
                    frames
                        .frame(&mut player, &target["area"], &step.caption)
                        .await?;
                    sleep(Duration::from_millis(45)).await;
                }
            } else {
                player.page("action", &args).await?;
            }
            let expected = json!({"expected":step.expected});
            let result = player
                .until(
                    "result",
                    &expected,
                    "found",
                    "The expected result did not appear.",
                )
                .await?;
            let outcome = digest_json(&result["url"]);
            if previous.is_some_and(|prior| prior["outcomes"][index] != outcome) {
                return Err(
                    "The result appeared on a different page. Check the destination.".into(),
                );
            }
            if let Some(frames) = &mut frames {
                frames
                    .glide(&mut player, &result["area"], &step.caption, 8, true)
                    .await?;
                player.page("hide", &json!({})).await?;
                frames.still(&mut player).await?;
                sleep(step.pause).await;
            } else {
                let result_area = frames::Area::read(&result["area"])?;
                let (x, y) = result_area.center();
                frames::overlay(&mut player, "measure", &result["area"], x, y, &step.caption)
                    .await?;
            }
            let confirmed = player.page("result", &expected).await?;
            if confirmed["found"] != true {
                return Err("The result disappeared.".into());
            }
            if confirmed["url"] != result["url"] {
                return Err("The destination changed during the result.".into());
            }
            if let Some(frames) = &mut frames {
                frames.checkpoint()?;
            }
            Ok((action, outcome))
        };
        let (action, outcome) = operation.await.map_err(|error: String| {
            let controls = snapshot["controls"]
                .as_array()
                .into_iter()
                .flatten()
                .take(8)
                .filter_map(|row| row["name"].as_str())
                .collect::<Vec<_>>();
            let names = if controls.is_empty() { "none".to_owned() } else { controls.join(", ") };
            format!(
                "Step {}. {error} Expected “{}”. Visible controls included {names}. Correct the step and rehearse again.",
                index + 1,
                spec["expected"].as_str().unwrap_or(""),
            )
        })?;
        actions.push(action);
        outcomes.push(outcome);
    }
    report["actions"] = json!(actions);
    report["outcomes"] = json!(outcomes);
    report["steps"] = json!(steps.len());
    report["source"] = json!("Browser");
    let stills = if let Some(frames) = frames {
        report["chapters"] = json!(frames.chapters);
        frames.stills
    } else {
        Vec::new()
    };
    Ok(Take { report, stills })
}

#[cfg(test)]
mod tests;
