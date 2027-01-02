//! Import the completed response from a trusted local Mac action invocation.
mod action;
pub use action::MacAction;

use super::{Error, MAX_LOG, MAX_PATCH, Preflight, Profile};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

/// JSON can encode each byte of a patch as a six-byte escape.
pub const MAC_REPLY_LIMIT_BYTES: usize = 1_500_000;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MacActionReply {
    result: MacActionResult,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MacActionResult {
    attempt: Uuid,
    profile: Profile,
    revision: String,
    command: String,
    diff: String,
    exit: i32,
    log: String,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MacCheck {
    pub command: String,
    pub exit: i32,
    pub log: String,
    pub patch_digest: String,
}

impl MacActionReply {
    pub(super) fn validate(self, review: &Preflight) -> Result<(String, MacCheck), Error> {
        let result = self.result;
        if review.profile != Profile::CodexSdk
            || result.profile != review.profile
            || result.attempt != review.attempt
            || result.revision != review.revision
            || review.action_command.as_deref() != Some(result.command.as_str())
            || !(-1..=255).contains(&result.exit)
            || result.log.encode_utf16().count() > MAX_LOG
            || result.diff.len() > MAX_PATCH
            || !result.diff.starts_with("diff --git ")
            || !result.diff.contains('\n')
            || result.diff.contains('\0')
        {
            return Err(Error::Evidence);
        }
        let check = MacCheck {
            command: result.command,
            exit: result.exit,
            log: result.log,
            patch_digest: format!("{:x}", Sha256::digest(result.diff.as_bytes())),
        };
        Ok((result.diff, check))
    }
}
