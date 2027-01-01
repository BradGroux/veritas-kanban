//! Fixed OpenAI-compatible HTTP adapter for an operator-selected loopback host.
//! No DNS or redirects. Optional bearer tokens come from the operator only.
use axum::{
    body::Bytes,
    http::{Request, StatusCode, Uri, header},
};
use http_body_util::{BodyExt, Full, Limited};
use hyper::client::conn::http1;
use hyper_util::rt::TokioIo;
use serde_json::{Value, json};
use std::{
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    time::Duration,
};
use tokio::{net::TcpStream, task::JoinHandle};
use veritas_worker::providers::Message;

const MAX_INPUT: usize = 16_000;
const MAX_RESPONSE: usize = 128_000;
pub(crate) const MAX_REPLY: usize = 50_000;

#[derive(Clone)]
pub(crate) struct Endpoint {
    address: SocketAddr,
    path: String,
    model: String,
    bearer: Option<header::HeaderValue>,
    local_bearer_generation: Option<uuid::Uuid>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Failure {
    Configuration,
    InvalidInput,
    Unavailable,
    Timeout,
    Quota,
    Response,
}

impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Configuration => "Choose a local HTTP provider and model.",
            Self::InvalidInput => "Shorten the model request.",
            Self::Unavailable => "Agent unavailable. Check the connection and try again.",
            Self::Timeout => "Agent request timed out.",
            Self::Quota => "The provider reported a quota or rate limit.",
            Self::Response => "The model did not return a usable reply.",
        })
    }
}
impl std::error::Error for Failure {}

impl Endpoint {
    pub(crate) fn parse(url: &str, model: &str) -> Result<Self, Failure> {
        let uri = url.parse::<Uri>().map_err(|_| Failure::Configuration)?;
        let authority = uri.authority().ok_or(Failure::Configuration)?;
        let address = match authority.host() {
            "127.0.0.1" | "localhost" => IpAddr::V4(Ipv4Addr::LOCALHOST),
            "[::1]" => IpAddr::V6(Ipv6Addr::LOCALHOST),
            _ => return Err(Failure::Configuration),
        };
        let port = authority
            .port_u16()
            .filter(|port| *port != 0)
            .ok_or(Failure::Configuration)?;
        let path = uri.path();
        if uri.scheme_str() != Some("http")
            || authority.as_str().contains('@')
            || uri.query().is_some()
            || !path.starts_with('/')
            || path.starts_with("//")
            || path.len() > 256
            || url.contains('#')
            || !path
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"/-._".contains(&byte))
            || !valid_model(model)
        {
            return Err(Failure::Configuration);
        }
        Ok(Self {
            address: SocketAddr::new(address, port),
            path: path.to_owned(),
            model: model.to_owned(),
            bearer: None,
            local_bearer_generation: None,
        })
    }

    pub(super) fn with_bearer(mut self, token: String) -> Result<Self, Failure> {
        let token = zeroize::Zeroizing::new(token);
        if token.is_empty() || token.len() > 4096 || !token.bytes().all(|b| b.is_ascii_graphic()) {
            return Err(Failure::Configuration);
        }
        let value = zeroize::Zeroizing::new(format!("Bearer {}", token.as_str()));
        let mut header = header::HeaderValue::from_bytes(value.as_bytes())
            .map_err(|_| Failure::Configuration)?;
        header.set_sensitive(true);
        self.bearer = Some(header);
        Ok(self)
    }

    pub(super) fn with_local_bearer(self, token: String) -> Result<Self, Failure> {
        let mut endpoint = self.with_bearer(token)?;
        // Reconfirm protected personal routes on restart. Never expose a
        // reusable digest of a token that the operator may have chosen.
        endpoint.local_bearer_generation = Some(uuid::Uuid::new_v4());
        Ok(endpoint)
    }

    /// Keep the original identity for anonymous and managed endpoints.
    pub(crate) fn id(&self) -> String {
        if let Some(generation) = self.local_bearer_generation {
            return super::digest(
                serde_json::to_vec(&(self.address, &self.path, &self.model, generation))
                    .expect("bounded endpoint fields are JSON"),
            );
        }
        if self.bearer.is_some() {
            return super::digest(
                serde_json::to_vec(&(self.address, &self.path, &self.model, "bearer"))
                    .expect("bounded endpoint fields are JSON"),
            );
        }
        super::digest(
            serde_json::to_vec(&(self.address, self.path.as_str(), self.model.as_str()))
                .expect("bounded endpoint fields are JSON"),
        )
    }

    pub(crate) fn model(&self) -> &str {
        &self.model
    }

    pub(super) fn with_model(&self, model: &str) -> Result<Self, Failure> {
        if !valid_model(model) {
            return Err(Failure::Configuration);
        }
        Ok(Self {
            model: model.to_owned(),
            ..self.clone()
        })
    }

    pub(crate) async fn complete(
        &self,
        messages: &[Message],
        timeout: Duration,
    ) -> Result<String, Failure> {
        self.complete_with_headers(messages, timeout, None).await
    }
    pub(super) async fn complete_with_headers(
        &self,
        messages: &[Message],
        timeout: Duration,
        headers: Option<tokio::sync::oneshot::Sender<()>>,
    ) -> Result<String, Failure> {
        if messages.is_empty() || messages.len() > 30 {
            return Err(Failure::InvalidInput);
        }
        let mut total = 0;
        let mut turns = Vec::with_capacity(messages.len());
        for turn in messages {
            if turn.content.trim().is_empty() || turn.content.len() > MAX_INPUT - total {
                return Err(Failure::InvalidInput);
            }
            total += turn.content.len();
            turns.push(json!({"role":turn.role,"content":turn.content}));
        }
        let body = json!({"model":self.model,"messages":turns,"stream":false,"max_tokens":1024});
        tokio::time::timeout(
            timeout.min(Duration::from_secs(30)),
            self.send(body, headers),
        )
        .await
        .map_err(|_| Failure::Timeout)?
    }

    async fn send(
        &self,
        body: Value,
        headers: Option<tokio::sync::oneshot::Sender<()>>,
    ) -> Result<String, Failure> {
        let stream = TcpStream::connect(self.address)
            .await
            .map_err(|_| Failure::Unavailable)?;
        let (mut sender, driver) = http1::Builder::new()
            .max_headers(40)
            .max_buf_size(16_384)
            .handshake(TokioIo::new(stream))
            .await
            .map_err(|_| Failure::Unavailable)?;
        let _driver = Driver(tokio::spawn(async move {
            let _ = driver.await;
        }));
        let mut packet = Request::post(&self.path);
        if let Some(value) = &self.bearer {
            packet = packet.header(header::AUTHORIZATION, value.clone());
        }
        let packet = packet
            .header(header::HOST, self.address.to_string())
            .header(header::CONTENT_TYPE, "application/json")
            .header(header::CONNECTION, "close")
            .body(Full::new(Bytes::from(
                serde_json::to_vec(&body).map_err(|_| Failure::InvalidInput)?,
            )))
            .map_err(|_| Failure::Configuration)?;
        let reply = sender
            .send_request(packet)
            .await
            .map_err(|_| Failure::Unavailable)?;
        match reply.status() {
            StatusCode::OK => {}
            StatusCode::TOO_MANY_REQUESTS => return Err(Failure::Quota),
            StatusCode::NOT_FOUND | StatusCode::SERVICE_UNAVAILABLE => {
                return Err(Failure::Unavailable);
            }
            StatusCode::REQUEST_TIMEOUT | StatusCode::GATEWAY_TIMEOUT => {
                return Err(Failure::Timeout);
            }
            _ => return Err(Failure::Response),
        }
        if let Some(signal) = headers {
            let _ = signal.send(());
        }
        let bytes = Limited::new(reply.into_body(), MAX_RESPONSE)
            .collect()
            .await
            .map_err(|_| Failure::Response)?
            .to_bytes();
        let response: Value = serde_json::from_slice(&bytes).map_err(|_| Failure::Response)?;
        response["choices"][0]["message"]["content"]
            .as_str()
            .filter(|text| text.len() <= MAX_REPLY && !text.trim().is_empty())
            .map(str::to_owned)
            .ok_or(Failure::Response)
    }
}

fn valid_model(model: &str) -> bool {
    (1..=128).contains(&model.len())
        && model.as_bytes()[0].is_ascii_alphanumeric()
        && model
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._:/-".contains(&byte))
}

struct Driver(JoinHandle<()>);
impl Drop for Driver {
    fn drop(&mut self) {
        self.0.abort();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn bearer_stays_on_reviewed_endpoint_and_cannot_follow_a_redirect() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = Endpoint::parse(
            &format!("http://{}/chat", listener.local_addr().unwrap()),
            "fixture",
        )
        .unwrap();
        for invalid in ["", "two words", "token\n"] {
            assert!(endpoint.clone().with_bearer(invalid.into()).is_err())
        }
        let managed = endpoint
            .clone()
            .with_bearer("inert-example".into())
            .unwrap();
        assert_ne!(endpoint.id(), managed.id());
        assert_eq!(
            managed.id(),
            endpoint.with_bearer("replacement".into()).unwrap().id()
        );
        let extra = managed.with_model("second").unwrap();
        assert!(extra.bearer.as_ref().unwrap().is_sensitive());
        let response = async {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut raw = Vec::new();
            while !raw.windows(4).any(|s| s == b"\r\n\r\n") {
                raw.push(socket.read_u8().await.unwrap());
            }
            assert!(
                String::from_utf8(raw)
                    .unwrap()
                    .lines()
                    .any(|s| s.eq_ignore_ascii_case("authorization: Bearer inert-example"))
            );
            socket.write_all(b"HTTP/1.1 307 Temporary Redirect\r\nLocation: /other\r\nContent-Length: 0\r\n\r\n").await.unwrap();
        };
        let calls = [Message {
            role: veritas_worker::providers::MessageRole::User,
            content: "test".into(),
        }];
        let ((), result) = tokio::join!(response, extra.complete(&calls, Duration::from_secs(2)));
        assert_eq!(result, Err(Failure::Response));
        assert!(
            tokio::time::timeout(Duration::from_millis(30), listener.accept())
                .await
                .is_err()
        );
    }

    #[test]
    fn requires_a_fixed_loopback_url_and_bounded_model() {
        let first =
            Endpoint::parse("http://localhost:19981/v1/chat/completions", "fixture").unwrap();
        let second =
            Endpoint::parse("http://127.0.0.1:19981/v1/chat/completions", "fixture").unwrap();
        assert_eq!(first.id(), second.id());
        assert_eq!(first.model(), "fixture");
        for wrong in [
            "https://127.0.0.1:19981/v1/chat/completions",
            "http://127.0.0.2:19981/v1/chat/completions",
            "http://localhost:0/v1/chat/completions",
            "http://example.invalid:19981/v1/chat/completions",
            "http://name@localhost:19981/v1/chat/completions",
            "http://localhost:19981//other",
            "http://localhost:19981/v1/chat/completions?query=unexpected",
        ] {
            assert!(matches!(
                Endpoint::parse(wrong, "fixture"),
                Err(Failure::Configuration)
            ));
        }
        assert!(Endpoint::parse("http://[::1]:19981/v1/chat/completions", "fixture").is_ok());
    }
}
