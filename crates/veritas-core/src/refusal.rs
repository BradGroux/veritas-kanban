//! Stable codes for every request VERITAS refuses.
//!
//! The server adds a code beside the sentence in `error`. Clients use the code
//! to decide what to do next. Published codes keep their meaning.

macro_rules! codes {
    ($($name:ident $text:literal $retry:literal $meaning:literal)*) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        pub enum Code { $($name),* }

        impl Code {
            pub const ALL: &[Self] = &[$(Self::$name),*];

            pub const fn as_str(self) -> &'static str {
                match self { $(Self::$name => $text),* }
            }

            /// The same request can succeed later without a change.
            pub const fn retryable(self) -> bool {
                match self { $(Self::$name => $retry),* }
            }

            pub const fn meaning(self) -> &'static str {
                match self { $(Self::$name => $meaning),* }
            }
        }
    };
}

codes! {
    InvalidRequest "invalid_request" false "A value or the request format is wrong. Correct it first."
    SignInRequired "sign_in_required" false "The session or key is missing, expired or revoked."
    Forbidden "forbidden" false "This account or connection can't do this."
    NotFound "not_found" false "The item or address doesn't exist."
    NotSupported "not_supported" false "The method or connection version isn't supported."
    Conflict "conflict" false "The current state doesn't allow this. Read it again before deciding."
    StaleRevision "stale_revision" false "Someone saved a newer version. Reload, then make the edit again."
    NewerComments "newer_comments" false "An agent hasn't seen the newest comments. Read those in the reply, then send the comment again if it still fits."
    RequestIdUsed "request_id_used" false "This request ID belongs to a different change. Use a new one."
    AlreadySetUp "already_set_up" false "The workspace already has an owner. Sign in."
    Expired "expired" false "The link, cursor or operation is no longer available."
    TooLarge "too_large" false "The request is over its size limit."
    LimitReached "limit_reached" false "A quota is used up. Waiting a moment won't help."
    RateLimited "rate_limited" true "Too many attempts. Wait for the time in Retry-After."
    Busy "busy" true "Another change holds the workspace. Nothing was saved. Send the same request again."
    StorageFull "storage_full" false "The disk is full. Nothing was saved. Free some space first."
    StorageFailed "storage_failed" false "The workspace could not be read or saved. Check the server log."
    Unavailable "unavailable" false "A required service or setting isn't available."
    UpstreamFailed "upstream_failed" false "An outside service failed. Check whether it acted before trying again."
    Timeout "timeout" false "No answer arrived in time. Check the result before trying again."
    Internal "internal" false "The server failed unexpectedly. Check the result, then the server log."
}

impl Code {
    /// The general code for a status, when the refusal has no narrower one.
    pub const fn for_status(status: u16) -> Self {
        match status {
            401 => Self::SignInRequired,
            402 | 429 => Self::LimitReached,
            403 => Self::Forbidden,
            404 => Self::NotFound,
            405 | 406 => Self::NotSupported,
            408 | 504 => Self::Timeout,
            409 => Self::Conflict,
            410 => Self::Expired,
            413 => Self::TooLarge,
            502 => Self::UpstreamFailed,
            503 => Self::Unavailable,
            500.. => Self::Internal,
            _ => Self::InvalidRequest,
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        Self::ALL.iter().copied().find(|code| code.as_str() == text)
    }
}

/// The published table in `docs/v7/rust/ERRORS.md`.
pub fn table() -> String {
    let mut text =
        String::from("| Code | Retry the same request | Meaning |\n| --- | --- | --- |\n");
    for code in Code::ALL {
        let retry = if code.retryable() { "Yes" } else { "No" };
        text += &format!("| `{}` | {retry} | {} |\n", code.as_str(), code.meaning());
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_guide_lists_every_code() {
        let guide = include_str!("../../../docs/v7/rust/ERRORS.md");
        assert!(
            guide.contains(&table()),
            "Replace the table in docs/v7/rust/ERRORS.md with:\n{}",
            table()
        );
    }

    #[test]
    fn codes_are_distinct_and_survive_a_round_trip() {
        for (index, code) in Code::ALL.iter().enumerate() {
            assert_eq!(Code::parse(code.as_str()), Some(*code));
            assert!(
                !Code::ALL[..index]
                    .iter()
                    .any(|other| other.as_str() == code.as_str())
            );
        }
        assert_eq!(Code::parse("other"), None);
    }
}
