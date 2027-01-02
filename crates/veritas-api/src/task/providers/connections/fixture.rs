//! Test keys and a local one-time sign-in callback. Packages are built without
//! them.
use super::*;

const OPENAI_KEY: &str = "sk-veritas-fixture-only-openai-key";
const GEMINI_KEY: &str = "veritas-fixture-only-gemini-api-key";
pub(super) const OAUTH_CODE: &str = "veritas-fixture-only-google-code";
const OAUTH_TTL: i64 = 5 * 60 * 1000;

pub(in crate::task::providers) fn model(provider: Provider) -> &'static str {
    match provider {
        Provider::OpenAi => "fixture-openai",
        Provider::Gemini => "fixture-gemini",
        Provider::GeminiApi => "fixture-gemini-api",
    }
}

pub(in crate::task::providers) fn describe(service: &Service, view: &mut Value) {
    if service.fixtures.connections {
        view["personalChatConnection"] = json!(true);
        view["googleChatConnection"] = json!(true);
        view["geminiKeyConnection"] = json!({"model":"fixture-gemini-api","cloud":false});
        view["googleChatProject"] = json!("fixture-quota-project");
        view["syntheticChatConnections"] = json!(true);
    }
}

pub(super) fn check_key(provider: Provider, data: &Value) -> Result<(), ApiError> {
    let (key, message) = match provider {
        Provider::OpenAi => (OPENAI_KEY, "Enter the fictional OpenAI fixture key."),
        _ => (GEMINI_KEY, "Enter the fictional Gemini fixture key."),
    };
    if data["action"] != "connect" || data["secret"] != key {
        return Err(ApiError(StatusCode::BAD_REQUEST, message));
    }
    Ok(())
}

impl Connections {
    pub(super) fn begin(&self, principal: Principal) -> Result<Uuid, ApiError> {
        let mut links = self.0.lock().map_err(|_| UNAVAILABLE)?;
        let now = now();
        links.sweep(now);
        let key = principal.into();
        if links.pending.len() >= MAX_CONNECTIONS && !links.pending.contains_key(&key) {
            return Err(ApiError(
                StatusCode::TOO_MANY_REQUESTS,
                "Too many sign-in attempts. Try again later.",
            )
            .rate_limited(60));
        }
        let state = Uuid::new_v4();
        links.pending.insert(
            key,
            Lease {
                account: None,
                generation: state,
                expires: now.saturating_add(OAUTH_TTL),
            },
        );
        Ok(state)
    }

    pub(super) fn finish(
        &self,
        principal: Principal,
        state: Uuid,
        code: Option<&str>,
    ) -> Result<(), ApiError> {
        let mut links = self.0.lock().map_err(|_| UNAVAILABLE)?;
        let now = now();
        links.sweep(now);
        let key = principal.into();
        let valid = links
            .pending
            .get(&key)
            .is_some_and(|pending| pending.generation == state);
        if !valid {
            return Err(ApiError(
                StatusCode::FORBIDDEN,
                "Sign-in expired. Start again from Chat.",
            ));
        }
        links.pending.remove(&key);
        if code != Some(OAUTH_CODE) {
            return Err(ApiError(
                StatusCode::FORBIDDEN,
                "Google sign-in was cancelled.",
            ));
        }
        links.connect(
            key,
            Provider::Gemini,
            now.saturating_add(CONNECTION_TTL),
            None,
        )
    }
}
