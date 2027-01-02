//! Settings for the in-process test providers. Packages are built without them.
use super::{Service, pi_adapter, rex_adapter};
use std::time::Duration;
use veritas_worker::providers::Fixture;

pub(super) const MODEL: &str = "fixture-chat";
pub(super) const INSTRUCTIONS: &str = "Local synthetic fixture. Does not contact a provider.";

#[derive(Clone)]
pub(super) struct Settings {
    pub(super) reply: Option<Fixture>,
    pub(super) timeout: Duration,
    pub(super) connections: bool,
    pub(super) pi: pi_adapter::fixture::ProbeMode,
    pub(super) rex: bool,
    pub(super) monitors: rex_adapter::fixture::Monitors,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            reply: None,
            timeout: Duration::from_secs(15),
            connections: false,
            pi: pi_adapter::fixture::ProbeMode::Disabled,
            rex: false,
            monitors: Default::default(),
        }
    }
}

fn on(name: &str) -> bool {
    std::env::var(name).as_deref() == Ok("1")
}

impl Service {
    /// Returns whether real providers may also be configured.
    pub(super) fn add_fixtures(&mut self) -> bool {
        self.fixtures.rex = on("VERITAS_SYNTHETIC_REX");
        if !on("VERITAS_SYNTHETIC_CHAT") {
            return true;
        }
        let limit = match std::env::var("VERITAS_SYNTHETIC_CHAT_MONTHLY_REQUESTS") {
            Ok(limit) => limit
                .parse()
                .ok()
                .filter(|limit| (1..=1000).contains(limit)),
            Err(std::env::VarError::NotPresent) => Some(20),
            Err(std::env::VarError::NotUnicode(_)) => None,
        };
        let Some(limit) = limit else { return false };
        self.monthly_limit = limit;
        let mode = std::env::var("VERITAS_SYNTHETIC_CHAT_MODE").unwrap_or_default();
        self.fixtures.reply = match mode.as_str() {
            "" | "reply" => Some(Fixture::Reply),
            "slow" | "timeout" => Some(Fixture::Slow),
            "failure" => Some(Fixture::Failure),
            "unavailable" => Some(Fixture::Unavailable),
            _ => None,
        };
        if mode == "timeout" {
            self.fixtures.timeout = Duration::from_millis(15);
        }
        if self.fixtures.reply.is_some() {
            self.fixtures.connections = on("VERITAS_SYNTHETIC_CHAT_CONNECTIONS");
            self.fixtures.pi = pi_adapter::fixture::ProbeMode::from_environment();
        }
        false
    }
}
