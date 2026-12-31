//! Reference names for review and coding pickers. These entries describe
//! supported contract roles. They grant no permission to execute a provider.
use super::{Readiness, Use};
use serde::Serialize;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
pub struct Profile {
    pub id: &'static str,
    pub label: &'static str,
    pub purpose: Use,
    pub readiness: Readiness,
}

const fn coding(id: &'static str, label: &'static str) -> Profile {
    Profile {
        id,
        label,
        purpose: Use::Coding,
        readiness: Readiness::MissingRuntime,
    }
}

const fn reviewer(id: &'static str, label: &'static str) -> Profile {
    Profile {
        id,
        label,
        purpose: Use::Review,
        readiness: Readiness::Unqualified,
    }
}

pub const CODING: &[Profile] = &[
    coding("codex-cli", "Codex CLI"),
    coding("codex-sdk", "Codex SDK"),
    coding("codex-app-server", "Codex app-server"),
    coding("claude-code", "Claude Code"),
    coding("pi-cli", "Pi (ChatGPT)"),
    coding("copilot", "GitHub Copilot"),
    coding("grok-build", "Grok Build"),
    coding("antigravity", "Google Antigravity"),
    coding("buzz-goose", "Buzz Desktop · Goose with Codex (GPT-5.5)"),
    coding("buzz-agent", "Buzz Agent CLI"),
    coding("acp-stdio", "Custom ACP"),
    coding("hermes-cli", "Hermes"),
    coding("openclaw", "OpenClaw"),
];

pub const REVIEW: &[Profile] = &[
    reviewer("grok-build", "Grok Build"),
    reviewer("claude-code", "Claude Code"),
    reviewer("chatgpt", "ChatGPT"),
    reviewer("codex", "Codex"),
    reviewer("pi", "Pi"),
    reviewer("grok-bot", "Grok Bot"),
    reviewer("meta-muse", "Meta Muse"),
    reviewer("custom", "Custom reviewer"),
];
