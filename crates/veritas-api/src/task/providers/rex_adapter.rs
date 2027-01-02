//! The optional local Rex host opens a fixed status viewer. Each pane belongs
//! to one attempt.
#[cfg(feature = "fixtures")]
pub(super) mod fixture;
pub(in crate::task) mod native;
use super::*;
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
    #[cfg(feature = "fixtures")]
    if preview.providers.fixtures.rex {
        return fixture::view(&preview, who, command, terminal_session, expected).await;
    }
    Err(UNAVAILABLE_VIEW)
}

fn id(value: &str, prefix: &str) -> Result<Uuid, ApiError> {
    value
        .strip_prefix(prefix)
        .filter(|suffix| suffix.len() == 36)
        .and_then(|suffix| suffix.parse::<Uuid>().ok())
        .filter(|id| !id.is_nil())
        .ok_or(UNAVAILABLE_VIEW)
}
