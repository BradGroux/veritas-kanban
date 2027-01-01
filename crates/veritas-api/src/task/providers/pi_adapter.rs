//! The synthetic Pi fixture and optional native adapter share the worker turn protocol.
//! Only the explicitly configured native adapter launches an executable.
use super::*;
use veritas_worker::providers::pi;
pub(super) mod native;
mod native_scratch;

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
    let (who, input) = caller_with_denial(&preview, &headers, body, LOCAL_OWNER).await?;
    if team(&who) || who.remote || who.principal.role != MemberRole::Owner {
        return Err(LOCAL_OWNER);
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

pub(super) struct Journal {
    store: Store,
    owner: Caller,
    key: storage::Lookup,
    recorded: usize,
}

impl Journal {
    pub(super) fn new(store: Store, owner: Caller, key: storage::Lookup) -> Self {
        Self {
            store,
            owner,
            key,
            recorded: 0,
        }
    }

    async fn append(&self, update: storage::PiUpdate) -> bool {
        let store = self.store.clone();
        let owner = self.owner.clone();
        let key = self.key;
        provider_db(move || store.record_pi_activity(&owner.claim(), key, update))
            .await
            .unwrap_or(false)
    }

    async fn record_event(&mut self, progress: &pi::Progress) -> bool {
        let sequence = progress.events.len();
        if sequence == self.recorded {
            return true;
        }
        let (Some(&event), true) = (progress.events.last(), sequence == self.recorded + 1) else {
            return false;
        };
        let step = storage::PiStep {
            sequence,
            event,
            usage: progress.usage,
        };
        if !self.append(storage::PiUpdate::Event(step)).await {
            return false;
        }
        self.recorded = sequence;
        true
    }

    async fn finish(&self, progress: &pi::Progress) -> bool {
        match progress.status {
            Some(phase) => self.append(storage::PiUpdate::Terminal(phase)).await,
            None => false,
        }
    }
}

pub(super) async fn turn(
    mode: ProbeMode,
    authorized: Authorized,
    fixture: Fixture,
    timeout: Duration,
    mut cancel: watch::Receiver<bool>,
    mut journal: Journal,
) -> (storage::Outcome, Option<String>) {
    use storage::Outcome;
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
        if !frame(&mut turn, &mut journal, response(false)).await {
            return (Outcome::Failed, None);
        }
        let _ = journal.finish(&turn.finish(true).progress).await;
        return (Outcome::Unavailable, None);
    }
    for value in [
        response(true),
        json!({"type":"agent_start"}),
        json!({"type":"message_update","assistantMessageEvent":{
            "type":"text_delta","delta":"Fictional partial text"
        }}),
    ] {
        if !frame(&mut turn, &mut journal, value).await {
            return (Outcome::Failed, None);
        }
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
                let _ = frame(
                    &mut turn,
                    &mut journal,
                    json!({"type":"agent_settled","aborted":false}),
                )
                .await;
            }
        }
        let _ = journal.finish(&turn.finish(false).progress).await;
        return (outcome, None);
    }
    for value in [
        json!({"type":"message_end","message":{
            "role":"assistant",
            "stopReason":if fixture == Fixture::Failure {"error"} else {"stop"},
            "content":[{"type":"text","text":"Pi fixture reply for review."}],
            "usage":{"input":12,"output":8}
        }}),
        json!({"type":"agent_end"}),
        json!({"type":"agent_settled","aborted":false}),
    ] {
        if !frame(&mut turn, &mut journal, value).await {
            return (Outcome::Failed, None);
        }
    }
    let result = turn.finish(true);
    let outcome = if result.progress.status == Some(pi::Status::Review) {
        Outcome::Completed
    } else {
        Outcome::Failed
    };
    if !journal.finish(&result.progress).await {
        return (Outcome::Failed, None);
    }
    (outcome, result.reply)
}

async fn frame(turn: &mut pi::Turn, journal: &mut Journal, value: Value) -> bool {
    let Ok(bytes) = serde_json::to_vec(&value) else {
        return false;
    };
    turn.receive(&bytes);
    journal.record_event(turn.progress()).await
}
