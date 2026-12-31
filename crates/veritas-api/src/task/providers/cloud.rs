//! Personal API keys never select the host, enter a URL, or become part of a receipt.
//! Use one authenticated TLS connection per approved attempt, with no redirect or retry.
use super::{
    connections::Provider,
    loopback::{Failure, MAX_REPLY},
    *,
};
use axum::{
    body::Bytes,
    http::{HeaderValue, Request, header},
};
use http_body_util::{BodyExt, Full, Limited};
use hyper::client::conn::http1;
use hyper_util::rt::TokioIo;
use tokio::net::TcpStream;
use tokio_rustls::{
    TlsConnector,
    rustls::{ClientConfig, RootCertStore, pki_types::ServerName},
};
use zeroize::Zeroizing;

#[derive(Clone, Default)]
pub(super) struct Options {
    pub openai: bool,
    pub gemini: Option<String>,
    pub project: Option<String>,
}

impl Options {
    pub fn from_environment() -> Self {
        let get = |name| std::env::var(name).ok();
        let mut options = Self {
            openai: get("VERITAS_TEAM_PERSONAL_OPENAI").as_deref() == Some("1"),
            ..Self::default()
        };
        if get("VERITAS_TEAM_PERSONAL_GEMINI").as_deref() == Some("1") {
            let Ok(model) = optional("VERITAS_TEAM_GOOGLE_MODEL") else {
                return options;
            };
            let Ok(project) = optional("VERITAS_TEAM_GEMINI_CLOUD_PROJECT") else {
                return options;
            };
            options.enable_gemini(model.unwrap_or_else(|| "gemini-3.8-flash".into()), project);
        }
        options
    }

    fn enable_gemini(&mut self, model: String, project: Option<String>) {
        if model.len() <= 128
            && regex::Regex::new(r"^gemini-[a-z0-9]+(?:[.-][a-z0-9]+)*$")
                .unwrap()
                .is_match(&model)
            && project.as_ref().is_none_or(|id| {
                regex::Regex::new(r"^[a-z][a-z0-9-]{4,28}[a-z0-9]$")
                    .unwrap()
                    .is_match(id)
            })
        {
            self.gemini = Some(model);
            self.project = project;
        }
    }

    pub fn enabled(&self) -> bool {
        self.openai || self.gemini.is_some()
    }

    pub fn model(&self, provider: Provider) -> Option<&str> {
        match provider {
            Provider::OpenAi if self.openai => Some("gpt-4.1-mini"),
            Provider::GeminiApi => self.gemini.as_deref(),
            _ => None,
        }
    }

    pub fn account(&self, provider: Provider, key: String) -> Result<Arc<Account>, ApiError> {
        let key = Zeroizing::new(key);
        let model = self.model(provider).ok_or(AGENT_ACCESS)?;
        let (pattern, error) = match provider {
            Provider::OpenAi => (r"^sk-[a-zA-Z0-9_-]{16,512}$", "Enter an OpenAI API key."),
            Provider::GeminiApi => (r"^[a-zA-Z0-9._=-]{30,200}$", "Enter a Gemini API key."),
            _ => return Err(AGENT_ACCESS),
        };
        if !regex::Regex::new(pattern).unwrap().is_match(&key)
            || key.contains("veritas-fixture-only")
        {
            return Err(ApiError(StatusCode::BAD_REQUEST, error));
        }
        Ok(Arc::new(Account {
            provider,
            model: model.to_owned(),
            project: self.project.clone(),
            key,
        }))
    }
}

fn optional(name: &str) -> Result<Option<String>, ()> {
    match std::env::var(name) {
        Ok(value) => Ok(Some(value)),
        Err(std::env::VarError::NotPresent) => Ok(None),
        Err(_) => Err(()),
    }
}

pub(super) struct Account {
    pub provider: Provider,
    pub model: String,
    project: Option<String>,
    key: Zeroizing<String>,
}

impl Account {
    fn host(&self) -> &'static str {
        match self.provider {
            Provider::OpenAi => "api.openai.com",
            Provider::GeminiApi if self.project.is_some() => "aiplatform.googleapis.com",
            _ => "generativelanguage.googleapis.com",
        }
    }

    fn packet(&self, messages: &[Message]) -> Result<Request<Full<Bytes>>, Failure> {
        if messages.is_empty()
            || messages.len() > 30
            || messages.iter().any(|m| m.content.trim().is_empty())
            || messages.iter().map(|m| m.content.len()).sum::<usize>() > 16_000
        {
            return Err(Failure::InvalidInput);
        }
        let (path, key, value, body) = match self.provider {
            Provider::OpenAi => {
                let auth = Zeroizing::new(format!("Bearer {}", self.key.as_str()));
                (
                    "/v1/chat/completions".to_owned(),
                    header::AUTHORIZATION,
                    HeaderValue::from_bytes(auth.as_bytes()),
                    json!({"model":self.model,"messages":messages.iter().map(|m|json!({"role":m.role,"content":m.content})).collect::<Vec<_>>(),"max_tokens":1024,"stream":false}),
                )
            }
            Provider::GeminiApi => {
                let path = match &self.project {
                    Some(project) => format!(
                        "/v1/projects/{project}/locations/global/publishers/google/models/{}:generateContent",
                        self.model
                    ),
                    None => format!("/v1beta/models/{}:generateContent", self.model),
                };
                let contents = messages
                    .iter()
                    .map(|m| {
                        let role = if m.role == worker::MessageRole::Assistant {
                            "model"
                        } else {
                            "user"
                        };
                        json!({"role":role,"parts":[{"text":m.content}]})
                    })
                    .collect::<Vec<_>>();
                (
                    path,
                    header::HeaderName::from_static("x-goog-api-key"),
                    HeaderValue::from_bytes(self.key.as_bytes()),
                    json!({"contents":contents,"generationConfig":{"maxOutputTokens":1024}}),
                )
            }
            _ => return Err(Failure::Configuration),
        };
        let mut sensitive = value.map_err(|_| Failure::Configuration)?;
        sensitive.set_sensitive(true);
        Request::post(path)
            .header(header::HOST, self.host())
            .header(key, sensitive)
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::CONNECTION, "close")
            .body(Full::new(Bytes::from(body.to_string())))
            .map_err(|_| Failure::Configuration)
    }

    pub async fn complete(&self, messages: &[Message]) -> Result<String, Failure> {
        let packet = self.packet(messages)?;
        let host = self.host();
        tokio::time::timeout(Duration::from_secs(30), async {
            let roots = RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
            let config = ClientConfig::builder_with_provider(Arc::new(
                tokio_rustls::rustls::crypto::aws_lc_rs::default_provider(),
            ))
            .with_safe_default_protocol_versions()
            .map_err(|_| Failure::Configuration)?
            .with_root_certificates(roots)
            .with_no_client_auth();
            let server = ServerName::try_from(host).map_err(|_| Failure::Configuration)?;
            let tcp = TcpStream::connect((host, 443))
                .await
                .map_err(|_| Failure::Unavailable)?;
            let tls = TlsConnector::from(Arc::new(config))
                .connect(server, tcp)
                .await
                .map_err(|_| Failure::Unavailable)?;
            self.exchange(tls, packet).await
        })
        .await
        .map_err(|_| Failure::Timeout)?
    }

    async fn exchange<S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin>(
        &self,
        stream: S,
        packet: Request<Full<Bytes>>,
    ) -> Result<String, Failure> {
        let (mut tx, driver) = http1::Builder::new()
            .max_headers(64)
            .max_buf_size(32_768)
            .handshake(TokioIo::new(stream))
            .await
            .map_err(|_| Failure::Unavailable)?;
        let response = async {
            let reply = tx
                .send_request(packet)
                .await
                .map_err(|_| Failure::Unavailable)?;
            match reply.status() {
                StatusCode::OK => {}
                StatusCode::TOO_MANY_REQUESTS | StatusCode::PAYMENT_REQUIRED => {
                    return Err(Failure::Quota);
                }
                StatusCode::REQUEST_TIMEOUT | StatusCode::GATEWAY_TIMEOUT => {
                    return Err(Failure::Timeout);
                }
                _ => return Err(Failure::Unavailable),
            }
            let bytes = Limited::new(reply.into_body(), 128_000)
                .collect()
                .await
                .map_err(|_| Failure::Response)?
                .to_bytes();
            self.read(&bytes)
        };
        // Keep the response body and socket in this future. Cancelling an attempt drops both.
        tokio::select! {
            result=response=>result,
            result=async {driver.await.map_err(|_|Failure::Unavailable)?; std::future::pending().await}=>result,
        }
    }

    fn read(&self, bytes: &[u8]) -> Result<String, Failure> {
        let data: Value = serde_json::from_slice(bytes).map_err(|_| Failure::Response)?;
        let text = if self.provider == Provider::OpenAi {
            data["choices"][0]["message"]["content"]
                .as_str()
                .ok_or(Failure::Response)?
                .to_owned()
        } else {
            data["candidates"][0]["content"]["parts"]
                .as_array()
                .ok_or(Failure::Response)?
                .iter()
                .filter(|p| p["thought"] != true)
                .filter_map(|p| p["text"].as_str())
                .collect()
        };
        if text.trim().is_empty() || text.len() > MAX_REPLY || text.contains(self.key.as_str()) {
            return Err(Failure::Response);
        }
        Ok(text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    const KEY: &str = "sk-inert_no_provider_fixture_000000001";
    fn account(provider: Provider, project: Option<&str>) -> Arc<Account> {
        let mut options = Options {
            openai: true,
            ..Default::default()
        };
        options.enable_gemini("gemini-test".into(), project.map(str::to_owned));
        options.account(provider, KEY.to_owned()).ok().unwrap()
    }
    fn messages() -> Vec<Message> {
        vec![
            Message {
                role: worker::MessageRole::User,
                content: "One".into(),
            },
            Message {
                role: worker::MessageRole::Assistant,
                content: "Two".into(),
            },
        ]
    }

    #[test]
    fn invalid_configuration_and_fixture_keys_stay_local() {
        let mut options = Options::default();
        options.enable_gemini("gemini-test/bad".into(), None);
        options.enable_gemini("gemini-test".into(), Some("../other".into()));
        assert!(!options.enabled());
        assert!(options.account(Provider::OpenAi, KEY.to_owned()).is_err());
        options.openai = true;
        for key in [
            "bad",
            "sk-veritas-fixture-only-openai-key",
            "sk-0000000000000000\n",
        ] {
            assert!(options.account(Provider::OpenAi, key.into()).is_err())
        }
        let a = account(Provider::OpenAi, None);
        assert!(a.packet(&[]).is_err());
        assert!(
            a.packet(&[Message {
                role: worker::MessageRole::User,
                content: "x".repeat(16001)
            }])
            .is_err()
        );
    }

    #[tokio::test]
    async fn fixed_hosts_and_only_selected_sensitive_header() {
        for (provider, project, host, path, key) in [
            (
                Provider::OpenAi,
                None,
                "api.openai.com",
                "/v1/chat/completions",
                "authorization",
            ),
            (
                Provider::GeminiApi,
                None,
                "generativelanguage.googleapis.com",
                "/v1beta/models/gemini-test:generateContent",
                "x-goog-api-key",
            ),
            (
                Provider::GeminiApi,
                Some("project-test"),
                "aiplatform.googleapis.com",
                "/v1/projects/project-test/locations/global/publishers/google/models/gemini-test:generateContent",
                "x-goog-api-key",
            ),
        ] {
            let account = account(provider, project);
            let request = account.packet(&messages()).unwrap();
            assert_eq!(request.uri(), path);
            assert_eq!(request.headers()["host"], host);
            assert!(request.headers()[key].is_sensitive());
            assert_eq!(
                request.headers().contains_key("authorization"),
                provider == Provider::OpenAi
            );
            assert_eq!(
                request.headers().contains_key("x-goog-api-key"),
                provider == Provider::GeminiApi
            );
            assert!(!format!("{request:?}").contains(KEY));
            let body: Value =
                serde_json::from_slice(&request.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert!(!body.to_string().contains(KEY));
            if provider == Provider::OpenAi {
                assert_eq!(body["messages"][1]["role"], "assistant");
                assert_eq!(body["model"], "gpt-4.1-mini");
            } else {
                assert_eq!(body["contents"][1]["role"], "model");
                assert_eq!(body["contents"][0]["parts"][0]["text"], "One");
            }
        }
    }

    async fn simulate(account: &Account, code: u16, data: &str) -> Result<String, Failure> {
        let (client, mut peer) = tokio::io::duplex(8192);
        let serve = async {
            let mut buf = [0; 4096];
            assert!(peer.read(&mut buf).await.unwrap() > 0);
            let reply = format!(
                "HTTP/1.1 {code} test\r\nLocation: https://example.invalid/\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{data}",
                data.len()
            );
            let _ = peer.write_all(reply.as_bytes()).await;
            drop(peer);
        };
        let packet = account.packet(&messages())?;
        let (result, ()) = tokio::join!(account.exchange(client, packet), serve);
        result
    }

    #[tokio::test]
    async fn complete_bounded_replies_without_following_redirects_or_exposing_errors() {
        let a = account(Provider::OpenAi, None);
        let b = account(Provider::GeminiApi, None);
        let reply = |text: &str| json!({"choices":[{"message":{"content":text}}]}).to_string();
        assert_eq!(simulate(&a, 200, &reply("ok")).await.as_deref(), Ok("ok"));
        assert_eq!(simulate(&b,200,r#"{"candidates":[{"content":{"parts":[{"thought":true,"text":"internal"},{"text":"yes"}]}}]}"#).await.as_deref(),Ok("yes"));
        for (code, reason) in [
            (307, Failure::Unavailable),
            (401, Failure::Unavailable),
            (429, Failure::Quota),
            (504, Failure::Timeout),
        ] {
            assert_eq!(simulate(&a, code, &reply(KEY)).await, Err(reason));
        }
        for invalid in [
            reply(KEY),
            reply(""),
            reply(&"x".repeat(50001)),
            "{}".into(),
            " ".repeat(128001),
        ] {
            assert_eq!(simulate(&a, 200, &invalid).await, Err(Failure::Response))
        }
    }
}
