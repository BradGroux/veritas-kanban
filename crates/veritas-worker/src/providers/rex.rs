//! Read-only Rex viewer bindings. Only the trusted local host can supply current
//! pane observations and authorization. This module accepts no process commands.
use super::Attempt;
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, num::NonZeroU16};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Identity {
    pub binding: Attempt,
    pub client: Uuid,
    pub terminal_session: Uuid,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Pane {
    pub checkout_digest: [u8; 32],
    pub window: Uuid,
    pub block: Uuid,
}

/// Host-persisted association for one attempt. A terminal restart may reload
/// this record, which contains no process launch arguments or prompts.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Record {
    pub identity: Identity,
    pub pane: Pane,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum State {
    Working,
    Blocked,
    Permission,
    Finished,
    Failed,
}

impl State {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "working" => Some(Self::Working),
            "blocked" => Some(Self::Blocked),
            "permission" => Some(Self::Permission),
            "finished" => Some(Self::Finished),
            "failed" => Some(Self::Failed),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Capability {
    Missing,
    Plain,
    StatusProtocol,
}

/// Resolve this anew at each launch, attach and poll. The local host checks
/// that the selected pane is live and the client can still see the attempt.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Current {
    pub identity: Identity,
    pub pane: Pane,
    pub allowed: bool,
    pub local: bool,
    pub capability: Capability,
    pub state: State,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Viewer {
    attempt: Uuid,
    connection: Uuid,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Report {
    pub status: State,
    pub text: &'static str,
    pub link: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Unavailable;

impl std::fmt::Display for Unavailable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Monitor unavailable. Select the current attempt in VERITAS.")
    }
}
impl std::error::Error for Unavailable {}

#[derive(Default)]
pub struct Viewers {
    active: BTreeMap<Uuid, (Viewer, Record)>,
}

impl Viewers {
    /// Establish an explicitly selected viewer association. The host persists
    /// the returned record only for the selected local attempt and its new pane.
    pub fn bind(identity: Identity, current: Current) -> Result<Record, Unavailable> {
        let record = Record {
            identity,
            pane: current.pane,
        };
        validate(record, current)?;
        Ok(record)
    }

    pub fn attach(&mut self, record: Record, current: Current) -> Result<Viewer, Unavailable> {
        validate(record, current)?;
        let attempt = record.identity.binding.attempt;
        if let Some((viewer, saved)) = self.active.get(&attempt) {
            return (*saved == record).then_some(*viewer).ok_or(Unavailable);
        }
        if self.active.len() >= 256 {
            return Err(Unavailable);
        }
        let viewer = Viewer {
            attempt,
            connection: Uuid::new_v4(),
        };
        self.active.insert(attempt, (viewer, record));
        Ok(viewer)
    }

    pub fn poll(
        &mut self,
        viewer: Viewer,
        current: Current,
        port: NonZeroU16,
    ) -> Result<Report, Unavailable> {
        let (registered, record) = *self.active.get(&viewer.attempt).ok_or(Unavailable)?;
        if registered != viewer {
            return Err(Unavailable);
        }
        if validate(record, current).is_err() {
            self.disconnect(viewer);
            return Err(Unavailable);
        }
        let task = record.identity.binding.task;
        let (_, text, _) = status(current.state);
        Ok(Report {
            status: current.state,
            text,
            link: format!("http://127.0.0.1:{port}/#task/VK-{task}"),
        })
    }

    pub fn disconnect(&mut self, viewer: Viewer) {
        if self
            .active
            .get(&viewer.attempt)
            .is_some_and(|(registered, _)| *registered == viewer)
        {
            self.active.remove(&viewer.attempt);
        }
    }
}

fn validate(record: Record, current: Current) -> Result<(), Unavailable> {
    let identity = record.identity;
    if current.allowed
        && current.local
        && current.capability != Capability::Missing
        && current.identity == identity
        && current.pane == record.pane
        && identity.binding.valid()
        && identity.binding.task > 0
        && !identity.client.is_nil()
        && !identity.terminal_session.is_nil()
        && !record.pane.window.is_nil()
        && !record.pane.block.is_nil()
        && record.pane.checkout_digest != [0; 32]
    {
        Ok(())
    } else {
        Err(Unavailable)
    }
}

/// OSC 7501 on supported Rex terminals. Only fixed labels are ever emitted.
pub fn report_status(state: Option<State>, capability: Capability) -> String {
    let (kind, text, encoded) = match state {
        Some(state) => status(state),
        None => (
            "clear",
            "Monitor unavailable",
            "TW9uaXRvciB1bmF2YWlsYWJsZQ==",
        ),
    };
    if capability == Capability::StatusProtocol {
        format!("\x1b]7501;state={kind}:app=veritas:msg={encoded}\x1b\\")
    } else {
        text.to_owned()
    }
}

fn status(state: State) -> (&'static str, &'static str, &'static str) {
    match state {
        State::Working => ("working", "Working", "V29ya2luZw=="),
        State::Blocked => ("blocked", "Blocked", "QmxvY2tlZA=="),
        State::Permission => (
            "blocked:kind=permission",
            "Permission needed in VERITAS",
            "UGVybWlzc2lvbiBuZWVkZWQgaW4gVkVSSVRBUw==",
        ),
        State::Finished => ("done", "Finished", "RmluaXNoZWQ="),
        State::Failed => ("error", "Run failed", "UnVuIGZhaWxlZA=="),
    }
}
