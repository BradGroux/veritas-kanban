//! Versioned worker packets and public receipt projections.
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub const VERSION: u32 = 1;
pub const MAX_INPUT_UNITS: usize = 8_000;
pub const MAX_OUTPUT_BYTES: u32 = 16_000;
pub const MAX_RUN_MILLIS: u32 = 5_000;
pub const MAX_PENDING: i64 = 32;
pub const MAX_PARALLEL: i64 = 2;
pub const MAX_ATTEMPTS: i64 = 3;
/// The Mac action gives an agent ten minutes. Checks before and after add more.
pub const MAX_CODING_MILLIS: u32 = 720_000;
pub const MAX_CODING_UNITS: usize = 16_000;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum WorkerKind {
    Builtin,
    Python,
    Remote,
}

impl WorkerKind {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Builtin => "builtin",
            Self::Python => "python",
            Self::Remote => "remote",
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
pub enum Action {
    #[serde(rename = "checklist.open")]
    ChecklistOpen,
    #[serde(rename = "code.change")]
    CodeChange,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Input {
    pub action: Action,
    pub text: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Limits {
    pub max_millis: u32,
    pub max_bytes: u32,
    pub max_cents: u32,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Work {
    pub project: i64,
    pub task: Option<i64>,
    pub edition: u32,
    pub worker: Uuid,
    pub input: Input,
    pub limits: Limits,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub coding: Option<CodingPlan>,
}

/// What a member's coding worker can run now. It names the repository without
/// saying where it is stored.
#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CodingOffer {
    pub repository: String,
    pub revision: String,
    pub agent: String,
    pub command: String,
    pub max_millis: u32,
    pub max_patch_bytes: u32,
    /// SHA-256 of the installed Mac action, so an update needs a new review.
    pub action: String,
}

/// Exactly what the member reviewed in Chat.
#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CodingPlan {
    pub offer: CodingOffer,
    pub title: String,
    pub description: String,
    pub files: Vec<String>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum CodingOutcome {
    /// A patch to review. `exit` says whether its tests passed.
    Patch,
    NoChanges,
    OutsideFiles,
    RepositoryChanged,
    TimedOut,
    AgentFailed,
    Stopped,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CodingReport {
    pub outcome: CodingOutcome,
    pub diff: String,
    pub log: String,
    pub exit: Option<i32>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub consent: Uuid,
    pub workspace: Uuid,
    pub destination: String,
    pub request: Work,
    pub cents: u32,
    pub expires: i64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub enum Status {
    #[serde(rename = "pending approval")]
    PendingApproval,
    #[serde(rename = "queued")]
    Queued,
    #[serde(rename = "leased")]
    Leased,
    #[serde(rename = "running")]
    Running,
    #[serde(rename = "succeeded")]
    Succeeded,
    #[serde(rename = "failed")]
    Failed,
    #[serde(rename = "cancelled")]
    Cancelled,
    #[serde(rename = "uncertain")]
    Uncertain,
}

impl Status {
    pub(super) fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "pending approval" => Self::PendingApproval,
            "queued" => Self::Queued,
            "leased" => Self::Leased,
            "running" => Self::Running,
            "succeeded" => Self::Succeeded,
            "failed" => Self::Failed,
            "cancelled" => Self::Cancelled,
            "uncertain" => Self::Uncertain,
            _ => return None,
        })
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Receipt {
    pub id: Uuid,
    pub seq: i64,
    pub status: Status,
    pub attempt: Option<Uuid>,
    pub result: Option<String>,
    pub cents: u32,
}

#[derive(Clone, Copy)]
pub struct TaskHold {
    pub task: i64,
    pub run: Uuid,
    pub attempt: Uuid,
    pub status: Status,
}

#[derive(Clone, Copy, Debug)]
pub struct Owner<'a> {
    pub actor: Uuid,
    pub session: &'a str,
}

#[derive(Clone, Copy)]
pub enum WorkerAuth<'a> {
    Local {
        workspace: Uuid,
        worker: Uuid,
        kind: WorkerKind,
    },
    Remote {
        workspace: Uuid,
        worker: Uuid,
        digest: &'a str,
    },
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Lease {
    pub version: u32,
    pub workspace: Uuid,
    pub worker: Uuid,
    pub run: Uuid,
    pub attempt: Uuid,
    pub generation: i64,
    pub deadline: i64,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Packet {
    pub lease: Lease,
    pub request: Work,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Outcome {
    Succeeded { output: String, cents: u32 },
    Uncertain,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Reconcile {
    Confirmed { evidence: String },
    NoEffect { evidence: String },
    Cancelled { evidence: String },
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attempt {
    pub id: Uuid,
    pub generation: i64,
    pub deadline: i64,
    pub started: Option<i64>,
    pub finished: Option<i64>,
    pub status: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum HandoffState {
    Pending,
    Accepted,
    Denied,
    Cancelled,
    Expired,
    Superseded,
}

impl HandoffState {
    pub(super) fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "pending" => Self::Pending,
            "accepted" => Self::Accepted,
            "denied" => Self::Denied,
            "cancelled" => Self::Cancelled,
            "expired" => Self::Expired,
            "superseded" => Self::Superseded,
            _ => return None,
        })
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Handoff {
    pub id: Uuid,
    pub run: Uuid,
    pub from_worker: Uuid,
    pub to_worker: Uuid,
    pub requested_by: Uuid,
    pub attempt: Option<Uuid>,
    pub expires: i64,
    pub state: HandoffState,
}
