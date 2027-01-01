//! In-process test provider. Packages are built without it.
use super::{Authorized, Outcome, SharedEvidence};
use std::time::Duration;
use tokio::sync::watch;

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
