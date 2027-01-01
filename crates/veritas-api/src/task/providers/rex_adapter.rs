//! The optional local Rex host opens a fixed status viewer. The in-memory
//! fixture does not launch a terminal. Each pane belongs to one attempt.
pub(in crate::task) mod native;
use super::*;
use std::{collections::BTreeMap, num::NonZeroU16, sync::Mutex};
use veritas_worker::providers::rex;

fn state(value: &str) -> rex::State {
    match value {
        "permission" => rex::State::Permission,
        "blocked" => rex::State::Blocked,
        "running" => rex::State::Working,
        "completed" => rex::State::Finished,
        _ => rex::State::Failed,
    }
}

const UNAVAILABLE_VIEW: ApiError = ApiError(
    StatusCode::CONFLICT,
    "Viewer unavailable. Check the Rex session and current attempt.",
);
const MISSING_VIEW: ApiError = ApiError(StatusCode::FORBIDDEN, "Local viewer unavailable.");

const SESSIONS: [&str; 2] = [
    "session:10000000-0000-4000-8000-000000000001",
    "session:10000000-0000-4000-8000-000000000002",
];

#[derive(Clone, Copy, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
enum Action {
    #[default]
    Open,
    Resume,
    Poll,
    Disconnect,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Command {
    task: i64,
    #[serde(rename = "ref")]
    reference: String,
    session: String,
    #[serde(default)]
    action: Action,
    window: Option<String>,
    block: Option<String>,
}

#[derive(Default)]
struct Active {
    watchers: rex::Viewers,
    by_task: BTreeMap<(Uuid, u64), (Uuid, rex::Viewer)>,
}

#[derive(Clone, Default)]
pub(super) struct Monitors(Arc<Mutex<Active>>);

impl Monitors {
    fn handle(&self, action: Action, current: rex::Current, port: NonZeroU16) -> Reply {
        let mut active = self.0.lock().map_err(|_| UNAVAILABLE_VIEW)?;
        let key = (
            current.identity.binding.workspace,
            current.identity.binding.task,
        );
        let attempt = current.identity.binding.attempt;
        let connected = active.by_task.get(&key).copied();
        if matches!(action, Action::Disconnect) {
            if let Some((_, viewer)) = connected.filter(|(id, _)| *id == attempt) {
                active.watchers.disconnect(viewer);
                active.by_task.remove(&key);
            }
            return Ok(Json(json!({"connected":false,"synthetic":true})));
        }
        let viewer = if matches!(action, Action::Open | Action::Resume) {
            if active.by_task.len() >= 64 && connected.is_none() {
                return Err(UNAVAILABLE_VIEW);
            }
            if let Some((_, viewer)) = connected.filter(|(id, _)| *id != attempt) {
                active.watchers.disconnect(viewer);
                active.by_task.remove(&key);
            }
            let record =
                rex::Viewers::bind(current.identity, current).map_err(|_| UNAVAILABLE_VIEW)?;
            let viewer = active
                .watchers
                .attach(record, current)
                .map_err(|_| UNAVAILABLE_VIEW)?;
            active.by_task.insert(key, (attempt, viewer));
            viewer
        } else {
            connected
                .filter(|(id, _)| *id == attempt)
                .map(|(_, viewer)| viewer)
                .ok_or(UNAVAILABLE_VIEW)?
        };
        let report = active
            .watchers
            .poll(viewer, current, port)
            .map_err(|_| UNAVAILABLE_VIEW)?;
        Ok(Json(json!({
            "window":format!("window:{}",current.pane.window),
            "block":format!("block:{}",current.pane.block),
            "synthetic":true,
            "status":report.status,
            "label":report.text,
            "link":report.link,
            "programStatus":rex::report_status(Some(report.status), current.capability),
        })))
    }
}

pub(super) async fn monitor(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let (who, input) = caller_with_denial(&preview, &headers, body, MISSING_VIEW).await?;
    if team(&who)
        || who.remote
        || !preview.providers.rex_available()
        || who.principal.role != MemberRole::Owner
    {
        return Err(MISSING_VIEW);
    }
    preview
        .auth
        .host_limit(&format!("monitor:{}", who.principal.actor), 20)?;
    let command: Command = serde_json::from_value(input).map_err(|_| INVALID)?;
    if command.reference.len() != 64 {
        return Err(UNAVAILABLE_VIEW);
    }
    let terminal_session = id(&command.session, "session:")?;
    let expected = match (
        command.action,
        command.window.as_deref(),
        command.block.as_deref(),
    ) {
        (Action::Open, None, None) => None,
        (Action::Resume | Action::Poll | Action::Disconnect, Some(window), Some(block)) => {
            Some((id(window, "window:")?, id(block, "block:")?))
        }
        _ => return Err(INVALID),
    };
    if let Some(host) = preview
        .providers
        .native_rex
        .as_ref()
        .filter(|host| host.available())
    {
        return native::browser(host, &preview, who, command, terminal_session, expected).await;
    }
    if !preview.providers.rex_fixture || !SESSIONS.contains(&command.session.as_str()) {
        return Err(UNAVAILABLE_VIEW);
    }
    let store = preview.store.clone();
    let principal = who.principal;
    let view = provider_db(move || {
        store.provider_monitor(
            &who.claim(),
            command.task,
            &command.reference,
            terminal_session,
            expected,
        )
    })
    .await?;
    let task = u64::try_from(command.task).map_err(|_| INVALID)?;
    let binding = Attempt {
        workspace: principal.workspace,
        task,
        session: principal.session,
        attempt: view.attempt,
    };
    // The fixture has no checkout path. Its stable scope combines only IDs
    // from the current authorized board and attempt.
    let checkout_digest = Sha256::digest(format!(
        "fixture/{}/{}/{}",
        binding.workspace, task, view.attempt
    ))
    .into();
    let current = rex::Current {
        identity: rex::Identity {
            binding,
            client: principal.actor,
            terminal_session,
        },
        pane: rex::Pane {
            checkout_digest,
            window: view.window,
            block: view.block,
        },
        allowed: true,
        local: true,
        capability: rex::Capability::StatusProtocol,
        state: state(&view.status),
    };
    let port = preview
        .origin
        .parse::<axum::http::Uri>()
        .ok()
        .and_then(|origin| origin.port_u16())
        .and_then(NonZeroU16::new)
        .ok_or(MISSING_VIEW)?;
    preview
        .providers
        .monitors
        .handle(command.action, current, port)
}

fn id(value: &str, prefix: &str) -> Result<Uuid, ApiError> {
    value
        .strip_prefix(prefix)
        .filter(|suffix| suffix.len() == 36)
        .and_then(|suffix| suffix.parse::<Uuid>().ok())
        .filter(|id| !id.is_nil())
        .ok_or(UNAVAILABLE_VIEW)
}
