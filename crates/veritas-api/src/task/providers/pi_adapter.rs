//! The in-memory Pi fixture and optional native adapter share the worker turn protocol.
//! Only the explicitly configured native adapter launches an executable.
use super::*;
use std::{collections::BTreeMap, sync::Mutex};
use veritas_worker::providers::pi;
pub(super) mod native;

pub(super) const MODEL: &str = "fixture-pi";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum ProbeMode {
    Disabled,
    Ready,
    MissingModel,
    ProbeOnly,
    Unsupported,
    Changed,
}

impl ProbeMode {
    pub(super) fn from_environment(enabled: bool) -> Self {
        if !enabled || std::env::var("VERITAS_SYNTHETIC_PI").as_deref() != Ok("1") {
            return Self::Disabled;
        }
        match std::env::var("VERITAS_SYNTHETIC_PI_MODE")
            .unwrap_or_default()
            .as_str()
        {
            "" | "ready" => Self::Ready,
            "missing-model" => Self::MissingModel,
            "probe-only" => Self::ProbeOnly,
            "unsupported" => Self::Unsupported,
            "changed" => Self::Changed,
            _ => Self::Disabled,
        }
    }

    fn version(self) -> &'static str {
        match self {
            Self::ProbeOnly => "1.8.0",
            Self::Unsupported => "1.9.0",
            _ => "1.12.0",
        }
    }

    fn readiness(self) -> Result<pi::Model, pi::CapabilityError> {
        let (mut probe, commands) = pi::Probe::new(Some(self.version()), self != Self::Disabled)?;
        let selected = json!({"provider":"fixture","id":MODEL});
        for request in commands {
            let packet =
                serde_json::to_value(request).map_err(|_| pi::CapabilityError::Incompatible)?;
            let data = match packet["type"].as_str() {
                Some("get_state") => json!({
                    "isStreaming":false, "messageCount":0, "pendingMessageCount":0,
                    "model": if self == Self::MissingModel { Value::Null } else { selected.clone() }
                }),
                Some("get_session_stats") => json!({"totalMessages":0,"toolCalls":0}),
                Some("get_available_models") => json!({"models":[selected]}),
                _ => return Err(pi::CapabilityError::Incompatible),
            };
            let frame = json!({
                "type":"response", "success":true, "command":packet["type"], "id":packet["id"], "data":data
            });
            probe.receive(
                &serde_json::to_vec(&frame).map_err(|_| pi::CapabilityError::Incompatible)?,
            )?;
        }
        let model = probe.finish()?;
        if self == Self::Changed {
            return Err(pi::CapabilityError::Changed);
        }
        Ok(model)
    }

    pub(super) fn available(self) -> bool {
        self == Self::Ready
    }

    fn report(self) -> Value {
        if self == Self::Disabled {
            return json!({
                "enabled":false,"executable":"missing","version":null,
                "protocol":"unchecked","model":"unchecked","policy":"disabled"
            });
        }
        let (protocol, model, policy, selection) = match self.readiness() {
            Ok(model) => (
                "compatible",
                "available",
                "probe-only",
                Some(json!([model.provider, model.id])),
            ),
            Err(pi::CapabilityError::MissingModel) => ("compatible", "missing", "probe-only", None),
            Err(pi::CapabilityError::Changed) => ("compatible", "unchecked", "changed", None),
            _ => ("unsupported", "unchecked", "disabled", None),
        };
        let mut report = json!({
            "enabled":self.available(),"executable":"found","version":self.version(),
            "protocol":protocol,"model":model,"policy":policy,"synthetic":true
        });
        if let Some(selection) = selection {
            report["selection"] = selection;
        }
        report
    }
}

pub(super) async fn check(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let (who, input) = caller(&preview, &headers, body).await?;
    if team(&who) || who.remote || who.principal.role != MemberRole::Owner {
        return Err(ApiError(StatusCode::FORBIDDEN, "Local owner required."));
    }
    if !input.as_object().is_some_and(serde_json::Map::is_empty) {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "No probe parameters allowed.",
        ));
    }
    preview.auth.host_limit("pi-check", 6)?;
    if preview.providers.native_pi_configured {
        let report = if let Some(adapter) = &preview.providers.native_pi {
            adapter.probe().await
        } else {
            json!({"enabled":false,"executable":"invalid","version":null,
                "protocol":"unchecked","model":"unchecked","policy":"disabled","synthetic":false})
        };
        if browser_id(
            &preview.store,
            who.principal.workspace,
            who.principal.actor,
            &who.hash,
        )
        .await?
            != who.principal.session
        {
            return Err(SIGN_IN);
        }
        Ok(Json(report))
    } else {
        Ok(Json(preview.providers.pi_mode.report()))
    }
}

#[derive(Clone, Default)]
pub(super) struct Progresses(Arc<Mutex<BTreeMap<Attempt, pi::Progress>>>);

impl Progresses {
    fn publish(&self, binding: Attempt, progress: pi::Progress) {
        if let Ok(mut runs) = self.0.lock() {
            if runs.len() >= 128 && !runs.contains_key(&binding) {
                if let Some(terminal) = runs
                    .iter()
                    .find(|(_, status)| status.status.is_some())
                    .map(|(id, _)| *id)
                {
                    runs.remove(&terminal);
                } else {
                    return;
                }
            }
            runs.insert(binding, progress);
        }
    }

    pub(super) fn read(&self, who: &Caller, attempt: Uuid) -> Option<Value> {
        let runs = self.0.lock().ok()?;
        let (_, progress) = runs.iter().find(|(binding, _)| {
            binding.workspace == who.principal.workspace
                && binding.session == who.principal.session
                && binding.attempt == attempt
        })?;
        let phase = progress.status.map_or_else(
            || {
                progress
                    .events
                    .last()
                    .and_then(|event| serde_json::to_value(event).ok())
            },
            |status| serde_json::to_value(status).ok(),
        )?;
        Some(json!({"phase":phase,"usage":progress.usage}))
    }
}

pub(super) async fn turn(
    mode: ProbeMode,
    authorized: Authorized,
    fixture: Fixture,
    timeout: Duration,
    mut cancel: watch::Receiver<bool>,
    progress: Progresses,
) -> (storage::Outcome, Option<String>) {
    use storage::Outcome;
    let binding = authorized.preview().binding;
    let Ok(model) = mode.readiness() else {
        return (Outcome::Unavailable, None);
    };
    let Ok((mut turn, prompt)) = pi::Turn::start(authorized, mode.version(), &model, &model) else {
        return (Outcome::Unavailable, None);
    };
    let Ok(packet) = serde_json::to_value(prompt) else {
        return (Outcome::Failed, None);
    };
    let response = |success: bool| {
        json!({
            "type":"response", "command":"prompt", "id":packet["id"], "success":success,
            "data":{"disposition":"started"}
        })
    };
    if fixture == Fixture::Unavailable {
        frame(&mut turn, response(false));
        progress.publish(binding, turn.finish(true).progress);
        return (Outcome::Unavailable, None);
    }
    frame(&mut turn, response(true));
    frame(&mut turn, json!({"type":"agent_start"}));
    frame(
        &mut turn,
        json!({"type":"message_update","assistantMessageEvent":{
            "type":"text_delta","delta":"Fictional partial text"
        }}),
    );
    if let Ok(current) = turn.resume(binding, true) {
        progress.publish(binding, current.clone());
    }
    let delay = if fixture == Fixture::Slow {
        Duration::from_secs(10)
    } else {
        Duration::from_millis(100)
    };
    let outcome = tokio::select! {
        biased;
        _ = cancel.wait_for(|value| *value) => Some(Outcome::Cancelled),
        _ = tokio::time::sleep(timeout) => Some(Outcome::Timeout),
        _ = tokio::time::sleep(delay) => None,
    };
    if let Some(outcome) = outcome {
        let abort = turn.stop_and_abort(outcome == Outcome::Timeout);
        if let Some(command) = abort.and_then(|command| serde_json::to_value(command).ok()) {
            // A simulated peer receives the single abort. Even a late success
            // frame cannot revive the stopped attempt.
            if command["type"] == "abort" {
                frame(&mut turn, json!({"type":"agent_settled","aborted":false}));
            }
        }
        progress.publish(binding, turn.finish(false).progress);
        return (outcome, None);
    }
    frame(
        &mut turn,
        json!({"type":"message_end","message":{
            "role":"assistant",
            "stopReason":if fixture == Fixture::Failure {"error"} else {"stop"},
            "content":[{"type":"text","text":"Pi fixture reply for review."}],
            "usage":{"input":12,"output":8}
        }}),
    );
    frame(&mut turn, json!({"type":"agent_end"}));
    frame(&mut turn, json!({"type":"agent_settled","aborted":false}));
    let result = turn.finish(true);
    let outcome = if result.progress.status == Some(pi::Status::Review) {
        Outcome::Completed
    } else {
        Outcome::Failed
    };
    progress.publish(binding, result.progress);
    (outcome, result.reply)
}

fn frame(turn: &mut pi::Turn, value: Value) {
    if let Ok(bytes) = serde_json::to_vec(&value) {
        turn.receive(&bytes);
    }
}
