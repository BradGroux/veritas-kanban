use std::time::Duration;

use axum::{
    extract::{
        Path, State, WebSocketUpgrade,
        ws::{CloseFrame, Message, WebSocket},
    },
    http::{HeaderMap, StatusCode},
    response::Response,
};
use serde_json::{Value, json};
use tokio::time::{self, Instant, MissedTickBehavior};

use super::{Actor, ApiError, Preview, Snapshot, actor, auth, snapshot, validate_request};

const DENIED: ApiError = ApiError(StatusCode::FORBIDDEN, "Invalid live connection.");

pub(super) async fn connect(
    State(preview): State<Preview>,
    Path(requested): Path<String>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Result<Response, ApiError> {
    let workspace = validate_request(&preview, &headers)
        .await
        .map_err(|_| DENIED)?;
    if requested != workspace.to_string() {
        return Err(DENIED);
    }
    let hash = auth::cookie_hash(&headers, workspace).ok_or(DENIED)?;
    let actor = actor(&preview, &hash).await?.ok_or(DENIED)?;
    Ok(upgrade
        .max_message_size(128)
        .max_frame_size(128)
        .on_upgrade(move |socket| live(preview, socket, hash, actor)))
}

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
            field => Some(
                field
                    .as_i64()
                    .filter(|id| (-9007199254740991..=9007199254740991).contains(id))?,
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

    fn display(&self, state: &Snapshot) -> Value {
        let current = state.shared.as_ref().and_then(Value::as_object);
        let editing = self.editing.filter(|id| {
            !self.away
                && matches!(state.actor.role.as_str(), "owner" | "admin" | "member")
                && current.is_some_and(|board| {
                    board
                        .get("tasks")
                        .and_then(Value::as_array)
                        .is_some_and(|tasks| {
                            tasks.iter().any(|task| {
                                task["id"].as_i64() == Some(*id)
                                    && task["bin"].as_str() != Some("archive")
                                    && !board
                                        .get("archived")
                                        .and_then(Value::as_array)
                                        .is_some_and(|projects| projects.contains(&task["p"]))
                            })
                        })
                })
        });
        let mut person = json!({"slot":state.actor.slot,"away":self.away,"editing":editing.into_iter().collect::<Vec<_>>()});
        if let (Some(task), Some(field)) = (editing, &self.field) {
            person["fields"] = json!({task.to_string(): field});
        }
        json!({"presence":[person]})
    }
}

async fn close(socket: &mut WebSocket, code: u16, reason: &'static str) {
    let _ = socket
        .send(Message::Close(Some(CloseFrame {
            code,
            reason: reason.into(),
        })))
        .await;
}

async fn live(preview: Preview, mut socket: WebSocket, hash: String, actor: Actor) {
    let mut commits = preview.commits.subscribe();
    let mut recheck = time::interval(Duration::from_secs(1));
    recheck.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut last = None;
    let mut pulse: Option<(Pulse, Instant)> = None;
    let mut respond_to_pulse = false;
    loop {
        if last.is_some() {
            tokio::select! {
                _ = recheck.tick() => {}
                _ = commits.changed() => {}
                message = socket.recv() => match message {
                    Some(Ok(Message::Text(text))) if text == "refresh" => {}
                    Some(Ok(Message::Text(text))) => {
                        let Some(current) = Pulse::parse(&text) else {
                            close(&mut socket, 1008, "Invalid presence").await;
                            return;
                        };
                        pulse = Some((current, Instant::now()));
                        respond_to_pulse = true;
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
        let version = (state.revision, state.version, state.chat_revision);
        if last != Some(version) {
            let mut frame = json!({"revision":state.revision,"version":state.version});
            if state.chat_revision > 0 {
                frame["chat"] = json!(state.chat_revision);
            }
            if socket
                .send(Message::Text(frame.to_string().into()))
                .await
                .is_err()
            {
                return;
            }
            last = Some(version);
        }
        if let Some((pulse, at)) = &pulse {
            if at.elapsed() >= Duration::from_secs(35) {
                close(&mut socket, 4000, "Presence expired").await;
                return;
            }
            if respond_to_pulse {
                if socket
                    .send(Message::Text(pulse.display(&state).to_string().into()))
                    .await
                    .is_err()
                {
                    return;
                }
                respond_to_pulse = false;
            }
        }
    }
}
