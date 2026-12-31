mod presence;

use std::{sync::Arc, time::Duration};

use axum::{
    extract::{
        Path, State, WebSocketUpgrade,
        ws::{CloseFrame, Message, WebSocket, rejection::WebSocketUpgradeRejection},
    },
    http::{HeaderMap, StatusCode, Uri, header},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use tokio::time::{self, Instant, MissedTickBehavior};

use super::{Actor, ApiError, Preview, actor, auth, snapshot, validate_request};
pub(super) use presence::Presence;

const CHECK_INTERVAL: Duration = Duration::from_secs(1);
const PULSE_LIFETIME: Duration = Duration::from_secs(35);
const SEND_LIMIT: Duration = Duration::from_secs(1);

pub(super) async fn connect(
    State(preview): State<Preview>,
    Path(requested): Path<String>,
    uri: Uri,
    headers: HeaderMap,
    upgrade: Result<WebSocketUpgrade, WebSocketUpgradeRejection>,
) -> Response {
    let denied = || StatusCode::FORBIDDEN.into_response();
    if !headers
        .get(header::UPGRADE)
        .is_some_and(|value| value.as_bytes().eq_ignore_ascii_case(b"websocket"))
    {
        return ApiError(StatusCode::NOT_FOUND, "Page not found.").into_response();
    }
    let Ok(workspace) = validate_request(&preview, &headers).await else {
        return denied();
    };
    if uri.query().is_some()
        || uri.path() != format!("/live/{workspace}")
        || requested != workspace.to_string()
    {
        return denied();
    }
    let Some(hash) = auth::cookie_hash(&headers, workspace) else {
        return denied();
    };
    let Ok(Some(actor)) = actor(&preview, &hash).await else {
        return denied();
    };
    let upgrade = match upgrade {
        Ok(upgrade) => upgrade,
        Err(rejection) => return rejection.into_response(),
    };
    upgrade
        .read_buffer_size(1024)
        .write_buffer_size(0)
        .max_write_buffer_size(65536)
        .max_message_size(128)
        .max_frame_size(128)
        .on_upgrade(move |socket| live(preview, socket, hash, actor))
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Pulse {
    away: bool,
    editing: Option<i64>,
    field: Option<String>,
}

impl Pulse {
    fn parse(text: &str) -> Option<Self> {
        let message: Value = serde_json::from_str(text).ok()?;
        let map = message.as_object()?;
        let away = map.get("away")?.as_bool()?;
        let editing = match map.get("editing")? {
            Value::Null => None,
            value => Some(
                value
                    .as_f64()
                    .filter(|id| id.fract() == 0.0 && id.abs() <= 9007199254740991.0)?
                    as i64,
            ),
        };
        let field = match map.get("field") {
            Some(Value::String(field))
                if [
                    "Title",
                    "Description",
                    "Checklist",
                    "Work product",
                    "Blocker",
                    "Handoff",
                    "Expected work",
                ]
                .contains(&field.as_str()) =>
            {
                Some(field.clone())
            }
            Some(_) => return None,
            None => None,
        };
        (map.len() == 2 + usize::from(field.is_some())).then_some(Self {
            away,
            editing,
            field,
        })
    }
}

async fn send(socket: &mut WebSocket, message: Message) -> bool {
    matches!(
        time::timeout(SEND_LIMIT, socket.send(message)).await,
        Ok(Ok(()))
    )
}

async fn close(socket: &mut WebSocket, code: u16, reason: &'static str) {
    send(
        socket,
        Message::Close(Some(CloseFrame {
            code,
            reason: reason.into(),
        })),
    )
    .await;
}

async fn live(preview: Preview, mut socket: WebSocket, hash: String, actor: Actor) {
    let registration = preview.presence.register(&preview, &actor, &hash);
    let mut presence = preview.presence.subscribe();
    let mut commits = preview.commits.subscribe();
    let mut recheck = time::interval(CHECK_INTERVAL);
    recheck.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut last = None;
    let mut last_presence: Option<Arc<str>> = None;
    let mut pulse_at: Option<Instant> = None;
    let mut pending = None;
    let mut presence_after = Instant::now();

    loop {
        let mut pulse = None;
        if last.is_some() {
            tokio::select! {
                _ = recheck.tick() => {}
                _ = commits.changed() => { presence_after = Instant::now(); }
                _ = presence.changed(), if pulse_at.is_some() => {}
                message = socket.recv() => match message {
                    Some(Ok(Message::Text(text))) if text == "refresh" => {}
                    Some(Ok(Message::Text(text))) => {
                        let Some(current) = Pulse::parse(&text) else {
                            close(&mut socket, 1008, "Invalid presence").await;
                            return;
                        };
                        pulse = Some(current);
                    }
                    Some(Ok(Message::Binary(_))) => {
                        close(&mut socket, 1008, "Invalid presence").await;
                        return;
                    }
                    Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
                    _ => return,
                }
            }
        }

        // Read the actor and revision in the same storage snapshot before
        // delivering anything. Pulse participants cannot outlive access.
        let state = match snapshot(&preview, actor.id, &hash).await {
            Ok(state) => state,
            Err(error) if error.0 == StatusCode::UNAUTHORIZED => {
                close(&mut socket, 4401, "Sign in again").await;
                return;
            }
            Err(_) => {
                close(&mut socket, 1011, "Cannot verify session").await;
                return;
            }
        };
        if state.actor.role != actor.role {
            close(&mut socket, 4403, "Access changed").await;
            return;
        }
        if let Some(pulse) = pulse {
            let at = Instant::now();
            pulse_at = Some(at);
            pending = Some(registration.pulse(pulse, at));
        }
        if pulse_at.is_some_and(|at| at.elapsed() >= PULSE_LIFETIME) {
            close(&mut socket, 4000, "Presence expired").await;
            return;
        }
        let version = (state.revision, state.version, state.chat_revision);
        if last != Some(version) {
            let mut frame = json!({"revision":state.revision,"version":state.version});
            if state.chat_revision > 0 {
                frame["chat"] = json!(state.chat_revision);
            }
            if !send(&mut socket, Message::Text(frame.to_string().into())).await {
                return;
            }
            last = Some(version);
        }
        let frame = presence.borrow_and_update().clone();
        if !commits.has_changed().unwrap_or(true)
            && frame.checked_at >= presence_after
            && registration.is_current(frame.generation)
            && frame.recipients.contains(&registration.id)
            && pending.is_none_or(|wanted| frame.generation >= wanted)
            && (pending.is_some() || last_presence.as_ref() != Some(&frame.text))
        {
            if !send(&mut socket, Message::Text(frame.text.as_ref().into())).await {
                return;
            }
            last_presence = Some(frame.text.clone());
            pending = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pulse_matches_javascript_safe_integer_and_exact_fields() {
        assert_eq!(
            Pulse::parse(r#"{"away":false,"editing":4.0,"field":"Title"}"#)
                .unwrap()
                .editing,
            Some(4)
        );
        for invalid in [
            r#"{"away":false,"editing":9007199254740992}"#,
            r#"{"away":false,"editing":1.5}"#,
            r#"{"away":false,"editing":null,"field":"invalid"}"#,
            r#"{"away":false,"editing":null,"extra":false}"#,
        ] {
            assert!(Pulse::parse(invalid).is_none());
        }
    }
}
