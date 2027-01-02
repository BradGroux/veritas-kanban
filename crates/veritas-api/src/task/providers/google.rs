//! Google OAuth for the private team browser. This adapter uses only the fixed
//! authorization and token endpoints. It never asks for an offline token.
use super::{cloud, loopback::Failure, *};
use axum::{body::Bytes, http::Request};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use http_body_util::Full;
use zeroize::Zeroizing;

const AUTHORIZE: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_HOST: &str = "oauth2.googleapis.com";
const TOKEN_PATH: &str = "/token";
const CALLBACK: &str = "/chat/oauth/google";
const SCOPE: &[&str] = &[
    "https://www.googleapis.com/auth/cloud-platform",
    "https://www.googleapis.com/auth/generative-language.retriever",
];
const EXCHANGE_MS: i64 = 10_000;
pub(super) const SIGN_IN_EXPIRED: ApiError = ApiError(
    StatusCode::FORBIDDEN,
    "Sign-in expired. Start again from Chat.",
);
const SIGN_IN_CANCELLED: ApiError =
    ApiError(StatusCode::FORBIDDEN, "Google sign-in was cancelled.");
const SIGN_IN_FAILED: ApiError = ApiError(
    StatusCode::BAD_GATEWAY,
    "Google could not complete sign-in.",
);

pub(super) struct Settings {
    client: String,
    secret: Zeroizing<String>,
    pub(super) project: String,
    model: String,
}

pub(super) struct Pending {
    state_hash: String,
    verifier: Zeroizing<String>,
    pub(super) expires: i64,
}

pub(super) struct Exchange {
    pub(super) id: Uuid,
    pub(super) expires: i64,
    _stop: tokio::sync::oneshot::Sender<()>,
}

pub(super) enum Phase {
    Pending(Pending),
    Exchanging(Exchange),
}

impl Phase {
    pub(super) fn expires(&self) -> i64 {
        match self {
            Phase::Pending(attempt) => attempt.expires,
            Phase::Exchanging(attempt) => attempt.expires,
        }
    }
}

pub(super) struct Token {
    key: Zeroizing<String>,
    expires: i64,
}

impl Settings {
    pub(super) fn from_environment() -> Option<Self> {
        let get = |key| std::env::var(key).ok();
        Self::checked(
            get("VERITAS_TEAM_GOOGLE_CLIENT_ID")?,
            get("VERITAS_TEAM_GOOGLE_CLIENT_SECRET")?,
            get("VERITAS_TEAM_GOOGLE_PROJECT")?,
            get("VERITAS_TEAM_GOOGLE_MODEL")?,
        )
    }

    fn checked(client: String, secret: String, project: String, model: String) -> Option<Self> {
        let secret = Zeroizing::new(secret);
        if client.is_empty()
            || client.len() > 512
            || !client
                .bytes()
                .all(|ch| ch.is_ascii_alphanumeric() || b"._-".contains(&ch))
            || !credential(&secret, 1, 1024)
            || !cloud::valid_project(&project)
            || !cloud::valid_model(&model)
        {
            return None;
        }
        Some(Self {
            client,
            secret,
            project,
            model,
        })
    }

    pub(super) fn begin(&self, origin: &str, now: i64) -> Result<(String, Pending), ApiError> {
        let (state, state_hash) = auth::new_token()?;
        let (verifier, _) = auth::new_token()?;
        let verifier = Zeroizing::new(verifier);
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        let mut query = form_urlencoded::Serializer::new(String::new());
        query.extend_pairs([
            ("client_id", self.client.as_str()),
            ("redirect_uri", &format!("{origin}{CALLBACK}")),
            ("response_type", "code"),
            ("scope", &SCOPE.join(" ")),
            ("access_type", "online"),
            ("prompt", "select_account"),
            ("code_challenge", &challenge),
            ("code_challenge_method", "S256"),
            ("state", &state),
        ]);
        Ok((
            format!("{AUTHORIZE}?{}", query.finish()),
            Pending {
                state_hash,
                verifier,
                expires: now.saturating_add(300_000),
            },
        ))
    }

    fn token_packet(
        &self,
        origin: &str,
        attempt: &Pending,
        code: &str,
    ) -> Result<Request<Full<Bytes>>, ApiError> {
        let mut form = form_urlencoded::Serializer::new(String::new());
        form.extend_pairs([
            ("client_id", self.client.as_str()),
            ("client_secret", self.secret.as_str()),
            ("code", code),
            ("code_verifier", attempt.verifier.as_str()),
            ("redirect_uri", &format!("{origin}{CALLBACK}")),
            ("grant_type", "authorization_code"),
        ]);
        let bytes = Zeroizing::new(form.finish().into_bytes());
        Request::post(TOKEN_PATH)
            .header(header::HOST, TOKEN_HOST)
            .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
            .header(header::CONNECTION, "close")
            .body(Full::new(Bytes::from_owner(bytes)))
            .map_err(|_| SIGN_IN_FAILED)
    }

    pub(super) async fn exchange(
        &self,
        origin: &str,
        attempt: &Pending,
        code: &str,
    ) -> Result<Token, ApiError> {
        let packet = self.token_packet(origin, attempt, code)?;
        let body = tokio::time::timeout(
            Duration::from_millis(EXCHANGE_MS as u64),
            cloud::request(TOKEN_HOST, packet, 12_288),
        )
        .await
        .map_err(|_| SIGN_IN_FAILED)?
        .map_err(|_: Failure| SIGN_IN_FAILED)?;
        Token::read(&body, now())
    }

    pub(super) fn account(&self, token: Token) -> (Arc<cloud::Account>, i64) {
        let account = cloud::Account::google(self.model.clone(), self.project.clone(), token.key);
        (Arc::new(account), token.expires)
    }
}

impl Pending {
    pub(super) fn matches(&self, state: &str, now: i64) -> bool {
        now < self.expires && state.len() == 43 && auth::digest(state) == self.state_hash
    }
}

impl Exchange {
    pub(super) fn new(now: i64) -> (Self, tokio::sync::oneshot::Receiver<()>) {
        let (stop, cancelled) = tokio::sync::oneshot::channel();
        (
            Self {
                id: Uuid::new_v4(),
                expires: now.saturating_add(EXCHANGE_MS + 5000),
                _stop: stop,
            },
            cancelled,
        )
    }
}

#[derive(Deserialize)]
struct Response {
    token_type: String,
    access_token: String,
    scope: String,
    expires_in: f64,
}

impl Token {
    fn read(body: &[u8], now: i64) -> Result<Self, ApiError> {
        let response: Response = serde_json::from_slice(body).map_err(|_| SIGN_IN_FAILED)?;
        let key = Zeroizing::new(response.access_token);
        if !response.token_type.eq_ignore_ascii_case("bearer")
            || !response.expires_in.is_finite()
            || response.expires_in <= 0.0
            || !credential(&key, 16, 4096)
            || !SCOPE.iter().all(|scope| {
                response
                    .scope
                    .split_ascii_whitespace()
                    .any(|value| value == *scope)
            })
        {
            return Err(ApiError(
                StatusCode::FORBIDDEN,
                "Google did not grant the permissions required for Gemini.",
            ));
        }
        let lifetime_ms = (response.expires_in.min(3600.0) * 1000.0) as i64;
        if lifetime_ms == 0 {
            return Err(SIGN_IN_FAILED);
        }
        Ok(Self {
            key,
            expires: now.saturating_add(lifetime_ms),
        })
    }
}

fn credential(value: &str, min: usize, max: usize) -> bool {
    (min..=max).contains(&value.len()) && value.bytes().all(|ch| (0x21..=0x7e).contains(&ch))
}

pub(super) fn code(value: Option<&str>) -> Result<Zeroizing<String>, ApiError> {
    value
        .filter(|code| credential(code, 1, 2048))
        .map(|code| Zeroizing::new(code.into()))
        .ok_or(SIGN_IN_CANCELLED)
}

#[cfg(test)]
pub(super) fn test_pending(now: i64) -> (String, Pending) {
    let (state, state_hash) = auth::new_token().unwrap();
    (
        state,
        Pending {
            state_hash,
            verifier: Zeroizing::new("fictional-test-verifier".into()),
            expires: now + 300_000,
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::BodyExt;
    use std::collections::BTreeMap;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    const ORIGIN: &str = "https://board.fixture.invalid";
    const SECRET: &str = "fictional-oauth-secret";
    const ACCESS: &str = "fictional-google-access-012345678";
    const CLIENT: &str = "fictional-client.apps.googleusercontent.com";

    fn settings() -> Settings {
        Settings::checked(
            CLIENT.into(),
            SECRET.into(),
            "fixture-quota".into(),
            "gemini-fixture".into(),
        )
        .unwrap()
    }

    fn response(expires: Value) -> Vec<u8> {
        json!({
            "access_token":ACCESS, "expires_in":expires, "scope":SCOPE.join(" "),
            "token_type":"Bearer", "refresh_token":"fictional-unused-refresh"
        })
        .to_string()
        .into_bytes()
    }

    #[tokio::test]
    async fn fixed_oauth_hosts_pkce_and_online_form() {
        let settings = settings();
        let (url, pending) = settings.begin(ORIGIN, 1_000).unwrap();
        let query: BTreeMap<_, _> = form_urlencoded::parse(
            url.strip_prefix(&format!("{AUTHORIZE}?"))
                .unwrap()
                .as_bytes(),
        )
        .collect();
        assert_eq!(query["client_id"], CLIENT);
        assert_eq!(query["redirect_uri"], format!("{ORIGIN}{CALLBACK}"));
        assert_eq!(query["scope"], SCOPE.join(" "));
        assert_eq!(query["prompt"], "select_account");
        assert_eq!(query["access_type"], "online");
        assert_eq!(query["response_type"], "code");
        assert_eq!(query["code_challenge_method"], "S256");
        assert_eq!(
            query["code_challenge"],
            URL_SAFE_NO_PAD.encode(Sha256::digest(pending.verifier.as_bytes()))
        );
        assert!(!url.contains(SECRET) && !url.contains(pending.verifier.as_str()));
        assert_eq!(pending.verifier.len(), 43);
        assert_ne!(query["state"], pending.verifier.as_str());
        assert!(pending.matches(&query["state"], 300_999));
        assert!(!pending.matches(&query["state"], 301_000));

        let packet = settings
            .token_packet(ORIGIN, &pending, "fixture+with%chars")
            .unwrap();
        assert_eq!(packet.uri(), TOKEN_PATH);
        assert_eq!(packet.headers()["host"], TOKEN_HOST);
        assert_eq!(
            packet.headers()["content-type"],
            "application/x-www-form-urlencoded"
        );
        let bytes = packet.into_body().collect().await.unwrap().to_bytes();
        let form: BTreeMap<_, _> = form_urlencoded::parse(&bytes).collect();
        assert_eq!(form.len(), 6);
        assert_eq!(form["client_id"], CLIENT);
        assert_eq!(form["client_secret"], SECRET);
        assert_eq!(form["code"], "fixture+with%chars");
        assert_eq!(form["code_verifier"], pending.verifier.as_str());
        assert_eq!(form["grant_type"], "authorization_code");
        assert_eq!(form["redirect_uri"], format!("{ORIGIN}{CALLBACK}"));
    }

    async fn local_exchange(status: u16, body: &[u8]) -> Result<Token, ApiError> {
        let settings = settings();
        let (_, pending) = settings.begin(ORIGIN, 1_000).unwrap();
        let packet = settings
            .token_packet(ORIGIN, &pending, "fictional-code")
            .unwrap();
        let (stream, mut peer) = tokio::io::duplex(32_768);
        let serve = async {
            let mut buf = [0; 8192];
            let mut request = Vec::new();
            while !request
                .windows(14)
                .any(|window| window == b"grant_type=aut")
            {
                let size = peer.read(&mut buf).await.unwrap();
                assert_ne!(size, 0);
                request.extend_from_slice(&buf[..size]);
            }
            assert!(request.starts_with(b"POST /token HTTP/1.1\r\n"));
            let header = format!(
                "HTTP/1.1 {status} test\r\nLocation: https://fixture.invalid/\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = peer.write_all(header.as_bytes()).await;
            let _ = peer.write_all(body).await;
        };
        let (answer, ()) = tokio::time::timeout(Duration::from_secs(2), async {
            tokio::join!(cloud::exchange(stream, packet, 12_288), serve)
        })
        .await
        .unwrap();
        Token::read(&answer.map_err(|_| SIGN_IN_FAILED)?, 10)
    }

    #[tokio::test]
    async fn token_transport_keeps_only_short_lived_scoped_credentials() {
        let token = local_exchange(200, &response(json!(8000))).await.unwrap();
        assert_eq!(token.key.as_str(), ACCESS);
        assert_eq!(token.expires, 3_600_010);
        let (account, expires) = settings().account(token);
        assert_eq!(expires, 3_600_010);
        assert_eq!(account.provider, connections::Provider::Gemini);
        assert!(local_exchange(302, &response(json!(5))).await.is_err());
        assert!(local_exchange(401, &response(json!(5))).await.is_err());
        assert!(local_exchange(200, &vec![b' '; 12_289]).await.is_err());
        assert!(local_exchange(200, b"{ malformed").await.is_err());
        let token = local_exchange(200, &response(json!(42))).await.unwrap();
        assert_eq!(token.expires, 42_010);
        for (key, value) in [
            ("scope", json!(SCOPE[0])),
            ("scope", Value::Null),
            ("token_type", json!("Basic")),
            ("access_token", json!("a token containing spaces")),
            ("access_token", json!("x".repeat(4097))),
            ("expires_in", json!(0)),
            ("expires_in", json!(-1)),
        ] {
            let mut invalid: Value = serde_json::from_slice(&response(json!(10))).unwrap();
            invalid[key] = value;
            assert!(
                Token::read(invalid.to_string().as_bytes(), 0).is_err(),
                "{key}"
            );
        }
    }

    #[test]
    fn invalid_configuration_and_callback_codes_are_rejected() {
        for (client, secret, project, model) in [
            ("", SECRET, "fixture-quota", "gemini-fixture"),
            (CLIENT, "line\nbreak", "fixture-quota", "gemini-fixture"),
            (CLIENT, SECRET, "../other", "gemini-fixture"),
            (CLIENT, SECRET, "fixture-quota", "gemini-fixture/path"),
        ] {
            assert!(
                Settings::checked(client.into(), secret.into(), project.into(), model.into())
                    .is_none()
            );
        }
        assert!(code(None).is_err());
        assert!(code(Some("code\0")).is_err());
        assert!(code(Some(&"x".repeat(2049))).is_err());
    }
}
