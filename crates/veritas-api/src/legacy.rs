//! Old links select a view. They never grant access or resolve another workspace.
use axum::{
    http::{StatusCode, Uri, header},
    response::{IntoResponse, Response},
};
use regex::Regex;
use std::sync::LazyLock;

static WORKFLOW: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^/workflows/[a-zA-Z0-9][a-zA-Z0-9_-]*(?:/(?:edit|duplicate))?/?$").unwrap()
});
static TASK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i-u)^/tasks?/((?:VK-)?[0-9]+|task_[a-z0-9_-]+)/?$").unwrap());

pub(super) fn personal(uri: &Uri) -> bool {
    form_urlencoded::parse(uri.query().unwrap_or_default().as_bytes())
        .any(|(key, _)| key == "personal")
}

fn location(uri: &Uri) -> Option<String> {
    let path = uri.path();
    let root = if personal(uri) { "/?personal" } else { "/" };
    let view = path.strip_suffix('/').unwrap_or(path);
    if view == "/reports" {
        return Some(format!("{root}#reports"));
    }
    if matches!(
        view,
        "/activity"
            | "/backlog"
            | "/archive"
            | "/templates"
            | "/workflows"
            | "/operations"
            | "/evidence"
            | "/time"
            | "/drift"
            | "/decisions"
            | "/scoring"
            | "/policies"
    ) {
        return Some(format!("{root}#legacy{view}"));
    }
    if WORKFLOW.is_match(path) {
        return Some(format!("{root}#legacy/workflow"));
    }
    let capture = TASK.captures(path)?;
    let mut location = format!("{root}#task/{}", &capture[1]);
    let mut query = form_urlencoded::Serializer::new(String::new());
    for key in [
        "tab", "mode", "event", "attempt", "check", "decision", "proof",
    ] {
        if let Some((_, value)) = form_urlencoded::parse(uri.query().unwrap_or_default().as_bytes())
            .find(|(name, _)| name == key)
        {
            query.append_pair(key, &value);
        }
    }
    let params = query.finish();
    if !params.is_empty() {
        location.push('?');
        location.push_str(&params);
    }
    Some(location)
}

pub(super) fn redirect(uri: &Uri) -> Option<Response> {
    if uri.path() == "/chat/oauth/google" {
        return Some(
            (
                StatusCode::SEE_OTHER,
                [(header::LOCATION, "/#provider-error")],
            )
                .into_response(),
        );
    }
    Some((StatusCode::FOUND, [(header::LOCATION, location(uri)?)]).into_response())
}

#[test]
fn original_links_retain_only_the_first_value_for_each_supported_field() {
    for (input, want) in [
        ("/task/1?tab=results", "/#task/1?tab=results"),
        (
            "/TASKS/Vk-123/?proof=yes&tab=new%20task&tab=ignored&secret=x&person%61l",
            "/?personal#task/Vk-123?tab=new+task&proof=yes",
        ),
        (
            "/tasks/task_Old-1?event=5&mode=desc",
            "/#task/task_Old-1?mode=desc&event=5",
        ),
        ("/workflows/work_1/duplicate/?key=x", "/#legacy/workflow"),
        ("/reports?personal", "/?personal#reports"),
        ("/decisions/", "/#legacy/decisions"),
    ] {
        assert_eq!(location(&input.parse().unwrap()).as_deref(), Some(want));
    }
    for input in ["/tasks/-1", "/task/2/3", "/workflows//edit", "/reports//"] {
        assert_eq!(location(&input.parse().unwrap()), None);
    }
}
