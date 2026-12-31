//! Provider policy and optional adapter contracts. This module has no SDK or
//! credential access. The host authenticates the caller and owns persistence.
pub mod pi;
pub mod profiles;
pub mod rex;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, time::Duration};
use tokio::sync::watch;
use uuid::Uuid;

const INPUT_LIMIT: usize = 16_000;
const REPLY_LIMIT: usize = 64_000;
const MESSAGE_LIMIT: usize = 30;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Surface {
    PersonalWeb,
    TeamWeb,
    MacPersonal,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum MemberRole {
    Owner,
    Admin,
    Member,
    Reviewer,
    Viewer,
    Agent,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Kind {
    BoardTools,
    Veritas,
    Harness,
    WorkspaceModel,
    PersonalOpenAi,
    PersonalGemini,
    PersonalGeminiApi,
    Apple,
    OpenAi,
    Codex,
    Antigravity,
    Pi,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Use {
    Chat,
    Review,
    Coding,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Billing {
    Local,
    Workspace,
    PersonalAccount,
    GoogleQuotaProject,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Readiness {
    Ready,
    Disabled,
    MissingRuntime,
    MissingConnection,
    MissingModel,
    Incompatible,
    Unqualified,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Attempt {
    pub workspace: Uuid,
    pub task: u64,
    pub session: Uuid,
    pub attempt: Uuid,
}

impl Attempt {
    fn valid(self) -> bool {
        !self.workspace.is_nil() && !self.session.is_nil() && !self.attempt.is_nil()
    }
}

/// This is a trusted observation from the host, never decoded from a request.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Principal {
    pub workspace: Uuid,
    pub actor: Uuid,
    pub session: Uuid,
    pub role: MemberRole,
    pub surface: Surface,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Registration {
    pub kind: Kind,
    pub model: String,
    /// A new binding after configuration, permission or connection changes.
    pub generation: Uuid,
    pub readiness: Readiness,
    pub uses: Vec<Use>,
    pub primary: bool,
    pub workspace: Uuid,
    /// Session binding for a user-owned connection; unset for managed routes.
    pub owner: Option<(Uuid, Uuid)>,
    /// Scope-wide allowance; required for workspace billing.
    pub monthly_limit: Option<u64>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PickerEntry {
    pub engine: String,
    pub label: String,
    pub kind: Kind,
    pub model: String,
    pub billing: Billing,
    pub readiness: Readiness,
    pub uses: Vec<Use>,
    pub monthly_limit: Option<u64>,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum MessageRole {
    User,
    Assistant,
}

/// Message and context are private to the authenticated thread.
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Message {
    pub role: MessageRole,
    pub content: String,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Request {
    pub binding: Attempt,
    pub thread: Uuid,
    pub engine: String,
    pub purpose: Use,
    pub messages: Vec<Message>,
    pub context: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Preview {
    pub binding: Attempt,
    pub thread: Uuid,
    pub actor: Uuid,
    pub route: PickerEntry,
    pub purpose: Use,
    pub input_bytes: usize,
    pub input_digest: String,
    pub generation: Uuid,
    pub requires_consent: bool,
}

/// Hand this to the host's durable admission transaction before dispatch.
/// Workspace quota is shared by all models in the same workspace.
pub struct Reservation {
    pub binding: Attempt,
    pub thread: Uuid,
    pub actor: Uuid,
    pub generation: Uuid,
    pub decision_digest: String,
    pub billing: Billing,
    pub monthly_limit: Option<u64>,
}

pub struct Authorized {
    preview: Preview,
    payload: Vec<u8>,
}

impl Authorized {
    pub fn preview(&self) -> &Preview {
        &self.preview
    }

    /// Exact reviewed payload for an isolated adapter. Keep this private.
    pub fn payload(&self) -> &[u8] {
        &self.payload
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Error {
    Denied,
    Invalid,
    Changed,
    ConsentRequired,
    Unavailable,
    Quota,
    Duplicate,
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Denied => "Agent access is unavailable for this account.",
            Self::Invalid => "Check the selected model, context and request limits.",
            Self::Changed => "Model or context changed. Review the current request.",
            Self::ConsentRequired => "Review and approve what will be sent.",
            Self::Unavailable => "Agent unavailable. Check the connection and retry.",
            Self::Quota => "Monthly run limit reached.",
            Self::Duplicate => "This request already has an attempt.",
        })
    }
}
impl std::error::Error for Error {}

#[derive(Default)]
pub struct Catalog {
    routes: BTreeMap<RouteKey, Registration>,
}

#[derive(Eq, Ord, PartialEq, PartialOrd)]
struct RouteKey {
    workspace: Uuid,
    owner: Option<(Uuid, Uuid)>,
    engine: String,
}

impl Catalog {
    /// Replace or register one host-selected route and its private binding.
    pub fn register(&mut self, route: Registration) -> Result<(), Error> {
        if route.kind == Kind::BoardTools
            || !identifier(&route.model)
            || route.generation.is_nil()
            || route.workspace.is_nil()
            || route.uses.is_empty()
            || route.kind.personal() != route.owner.is_some()
            || route
                .owner
                .is_some_and(|(actor, session)| actor.is_nil() || session.is_nil())
            || route.monthly_limit == Some(0)
            || (route.kind == Kind::WorkspaceModel && route.monthly_limit.is_none())
        {
            return Err(Error::Invalid);
        }
        let key = RouteKey {
            workspace: route.workspace,
            owner: route.owner,
            engine: route.engine(),
        };
        if route.kind == Kind::WorkspaceModel
            && !self.routes.contains_key(&key)
            && self
                .routes
                .values()
                .filter(|existing| {
                    existing.workspace == route.workspace && existing.kind == Kind::WorkspaceModel
                })
                .count()
                >= 20
        {
            return Err(Error::Invalid);
        }
        self.routes.insert(key, route);
        Ok(())
    }

    pub fn remove(&mut self, workspace: Uuid, owner: Option<(Uuid, Uuid)>, engine: &str) {
        self.routes.remove(&RouteKey {
            workspace,
            owner,
            engine: engine.to_owned(),
        });
    }

    pub fn picker(&self, principal: Principal, task: Option<u64>) -> Vec<PickerEntry> {
        if !principal.permits() {
            return Vec::new();
        }
        let mut result = vec![board_tools()];
        let mut routes: Vec<_> = self
            .routes
            .values()
            .filter(|route| route.visible(principal, task))
            .collect();
        routes.sort_by_key(|route| (route.kind, !route.primary, route.model.as_str()));
        result.extend(routes.into_iter().map(Registration::entry));
        result
    }

    pub fn preview(&self, principal: Principal, request: &Request) -> Result<Preview, Error> {
        if !principal.permits()
            || request.binding.workspace != principal.workspace
            || request.binding.session != principal.session
        {
            return Err(Error::Denied);
        }
        if !request.binding.valid() || request.thread.is_nil() || request.engine.len() > 180 {
            return Err(Error::Invalid);
        }
        let task = (request.binding.task > 0).then_some(request.binding.task);
        let (route, generation) = if request.engine.is_empty() {
            (board_tools(), Uuid::nil())
        } else {
            let selected = self
                .routes
                .values()
                .find(|route| route.visible(principal, task) && route.engine() == request.engine)
                .ok_or(Error::Unavailable)?;
            (selected.entry(), selected.generation)
        };
        if route.readiness != Readiness::Ready {
            return Err(Error::Unavailable);
        }
        if !route.uses.contains(&request.purpose)
            || (request.purpose != Use::Chat && task.is_none())
        {
            return Err(Error::Denied);
        }
        let (input_bytes, payload) = reviewed_input(request)?;
        let requires_consent = route.kind != Kind::BoardTools;
        Ok(Preview {
            binding: request.binding,
            thread: request.thread,
            actor: principal.actor,
            route,
            purpose: request.purpose,
            input_bytes,
            input_digest: digest(&payload),
            generation,
            requires_consent,
        })
    }

    /// Compare the operator's reviewed snapshot before durably reserving.
    /// The reserve callback must check current access and atomically reject duplicate
    /// or over-budget attempts. It may reuse an existing receipt outside this call.
    pub fn authorize(
        &self,
        principal: Principal,
        request: &Request,
        reviewed: &Preview,
        consent: bool,
        reserve: impl FnOnce(Reservation) -> Result<(), Error>,
    ) -> Result<Authorized, Error> {
        let current = self.preview(principal, request)?;
        if &current != reviewed {
            return Err(Error::Changed);
        }
        if current.requires_consent && !consent {
            return Err(Error::ConsentRequired);
        }
        let (_, payload) = reviewed_input(request)?;
        let bytes = serde_json::to_vec(&current).map_err(|_| Error::Invalid)?;
        reserve(Reservation {
            binding: current.binding,
            thread: current.thread,
            actor: current.actor,
            generation: current.generation,
            decision_digest: digest(&bytes),
            billing: current.route.billing,
            monthly_limit: current.route.monthly_limit,
        })?;
        Ok(Authorized {
            preview: current,
            payload,
        })
    }
}

impl Principal {
    fn permits(self) -> bool {
        !self.workspace.is_nil()
            && !self.session.is_nil()
            && !self.actor.is_nil()
            && match self.surface {
                Surface::TeamWeb => matches!(
                    self.role,
                    MemberRole::Owner | MemberRole::Admin | MemberRole::Member
                ),
                Surface::PersonalWeb | Surface::MacPersonal => self.role == MemberRole::Owner,
            }
    }
}

impl Kind {
    fn personal(self) -> bool {
        matches!(
            self,
            Self::PersonalOpenAi
                | Self::PersonalGemini
                | Self::PersonalGeminiApi
                | Self::OpenAi
                | Self::Codex
                | Self::Antigravity
        )
    }

    fn billing(self) -> Billing {
        match self {
            Self::WorkspaceModel => Billing::Workspace,
            Self::PersonalGemini => Billing::GoogleQuotaProject,
            Self::PersonalOpenAi
            | Self::PersonalGeminiApi
            | Self::OpenAi
            | Self::Codex
            | Self::Antigravity => Billing::PersonalAccount,
            _ => Billing::Local,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::BoardTools => "Board tools",
            Self::Veritas => "Veritas",
            Self::Harness => "My harness",
            Self::WorkspaceModel => "Workspace model",
            Self::PersonalOpenAi => "My OpenAI",
            Self::PersonalGemini => "My Gemini",
            Self::PersonalGeminiApi => "My Gemini API",
            Self::Apple => "On this Mac",
            Self::OpenAi => "OpenAI",
            Self::Codex => "ChatGPT via Codex",
            Self::Antigravity => "Google Antigravity",
            Self::Pi => "Pi",
        }
    }
}

impl Registration {
    fn visible(&self, principal: Principal, task: Option<u64>) -> bool {
        self.workspace == principal.workspace
            && self
                .owner
                .is_none_or(|owner| owner == (principal.actor, principal.session))
            && match self.kind {
                Kind::Veritas | Kind::Harness => principal.surface == Surface::PersonalWeb,
                Kind::WorkspaceModel
                | Kind::PersonalOpenAi
                | Kind::PersonalGemini
                | Kind::PersonalGeminiApi => principal.surface == Surface::TeamWeb,
                Kind::Apple | Kind::OpenAi | Kind::Codex | Kind::Antigravity => {
                    principal.surface == Surface::MacPersonal
                }
                Kind::Pi => {
                    principal.surface != Surface::TeamWeb
                        && task.is_some_and(|task| task > 0)
                        && self.readiness == Readiness::Ready
                }
                Kind::BoardTools => false,
            }
    }

    fn engine(&self) -> String {
        if self.kind == Kind::WorkspaceModel && !self.primary {
            format!("Workspace model:{}", self.model)
        } else {
            self.kind.label().to_owned()
        }
    }

    fn entry(&self) -> PickerEntry {
        let label = match self.kind {
            Kind::WorkspaceModel | Kind::Pi => format!("{} · {}", self.kind.label(), self.model),
            _ => self.kind.label().to_owned(),
        };
        PickerEntry {
            engine: self.engine(),
            label,
            kind: self.kind,
            model: self.model.clone(),
            billing: self.kind.billing(),
            readiness: self.readiness,
            uses: self.uses.clone(),
            monthly_limit: self.monthly_limit,
        }
    }
}

fn board_tools() -> PickerEntry {
    PickerEntry {
        engine: String::new(),
        label: Kind::BoardTools.label().to_owned(),
        kind: Kind::BoardTools,
        model: String::new(),
        billing: Billing::Local,
        readiness: Readiness::Ready,
        uses: vec![Use::Chat],
        monthly_limit: None,
    }
}

fn reviewed_input(request: &Request) -> Result<(usize, Vec<u8>), Error> {
    if request.messages.is_empty()
        || request.messages.len() > MESSAGE_LIMIT
        || request
            .messages
            .last()
            .is_none_or(|message| message.role != MessageRole::User)
        || request.context.len() > INPUT_LIMIT
    {
        return Err(Error::Invalid);
    }
    let mut input_bytes = request.context.len();
    let mut parts = Vec::with_capacity(request.messages.len());
    for message in &request.messages {
        if message.content.trim().is_empty() || message.content.len() > INPUT_LIMIT - input_bytes {
            return Err(Error::Invalid);
        }
        input_bytes += message.content.len();
        parts.push((message.role, message.content.as_str()));
    }
    let record =
        serde_json::to_vec(&(request.context.as_str(), parts)).map_err(|_| Error::Invalid)?;
    Ok((input_bytes, record))
}

fn identifier(value: &str) -> bool {
    (1..=160).contains(&value.len())
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._:/-".contains(&byte))
}

fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Outcome {
    Review,
    Cancelled,
    Timeout,
    Unavailable,
    Failed,
    Interrupted,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedEvidence {
    pub binding: Attempt,
    pub kind: Kind,
    pub purpose: Use,
    pub outcome: Outcome,
    pub synthetic: bool,
}

pub struct FixtureResult {
    pub evidence: SharedEvidence,
    /// Host must return this only to the authenticated conversation owner.
    pub reply: Option<String>,
}

/// A fixed, in-process fixture. It models only local success/failure timing.
/// Host-owned adapters and delivery paths must separately establish live evidence.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Fixture {
    Reply,
    Unavailable,
    Failure,
    Slow,
}

pub async fn run_fixture(
    authorized: Authorized,
    fixture: Fixture,
    timeout: Duration,
    mut cancel: watch::Receiver<bool>,
) -> FixtureResult {
    let delay = match fixture {
        Fixture::Slow => Duration::from_secs(10),
        _ => Duration::from_millis(1),
    };
    let outcome = if *cancel.borrow() {
        Outcome::Cancelled
    } else {
        tokio::select! {
            biased;
            result = cancel.wait_for(|cancelled| *cancelled) =>
                if result.is_ok() { Outcome::Cancelled } else { Outcome::Interrupted },
            _ = tokio::time::sleep(timeout.min(Duration::from_secs(30))) => Outcome::Timeout,
            _ = tokio::time::sleep(delay) => match fixture {
                Fixture::Reply | Fixture::Slow => Outcome::Review,
                Fixture::Unavailable => Outcome::Unavailable,
                Fixture::Failure => Outcome::Failed,
            }
        }
    };
    let preview = authorized.preview;
    FixtureResult {
        evidence: SharedEvidence {
            binding: preview.binding,
            kind: preview.route.kind,
            purpose: preview.purpose,
            outcome,
            synthetic: true,
        },
        reply: (outcome == Outcome::Review).then(|| "Fixture reply for review.".to_owned()),
    }
}
