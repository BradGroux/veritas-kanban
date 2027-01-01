use super::*;

type Check = fn(&Value) -> bool;
type Fields = &'static [(&'static str, Check)];

fn bad_preferences() -> BoardError {
    invalid("Check the workspace preferences.")
}

fn clean(value: &Value, required: Fields, optional: Fields) -> Result<Value, BoardError> {
    let values = value.as_object().ok_or_else(bad_preferences)?;
    let mut result = Map::new();
    for (name, check) in required {
        let value = values
            .get(*name)
            .filter(|value| check(value))
            .ok_or_else(bad_preferences)?;
        result.insert((*name).into(), value.clone());
    }
    for (name, check) in optional {
        if let Some(value) = values.get(*name) {
            if !check(value) {
                return Err(bad_preferences());
            }
            result.insert((*name).into(), value.clone());
        }
    }
    Ok(Value::Object(result))
}

fn plain_index(value: &Value) -> bool {
    number(value, 0, MAX_SAFE).is_some()
}
fn person(value: &Value) -> bool {
    number(value, -1, MAX_SAFE).is_some()
}
fn view(value: &Value) -> bool {
    number(value, 0, 6).is_some()
}
fn filter(value: &Value) -> bool {
    number(value, 0, 3).is_some()
}
fn stage(value: &Value) -> bool {
    number(value, -1, 3).is_some()
}
fn boolean(value: &Value) -> bool {
    value.is_boolean()
}
fn text(value: &Value) -> bool {
    value.is_string()
}
fn layout(value: &Value) -> bool {
    matches!(value.as_str(), Some("project" | "cards" | "list"))
}

const MODES: [&str; 9] = [
    "board-only",
    "agent-ready",
    "solo-coding",
    "pm-orchestration",
    "qa-review",
    "research",
    "operations",
    "advanced",
    "custom",
];
fn mode(value: &Value) -> bool {
    value.as_str().is_some_and(|mode| MODES.contains(&mode))
}
fn hints(value: &Value) -> bool {
    value.as_array().is_some_and(|values| {
        values.len() <= 256 && values.iter().all(|row| optional_text(row, 256))
    })
}
fn last_selected(value: &Value) -> bool {
    optional_text(value, 64)
}

fn project_views(value: &Value) -> Result<Value, BoardError> {
    let views = value.as_object().ok_or_else(bad_preferences)?;
    let mut next = Map::new();
    for (key, value) in views {
        if key != "0"
            && (key.is_empty()
                || key.starts_with('0')
                || !key.bytes().all(|digit| digit.is_ascii_digit()))
        {
            return Err(bad_preferences());
        }
        next.insert(
            key.clone(),
            clean(
                value,
                &[],
                &[
                    ("layout", view),
                    ("tasks", filter),
                    ("compact", boolean),
                    ("sortBy", view),
                    ("descending", boolean),
                    ("stage", stage),
                    ("filter", plain_index),
                    ("collapsed", boolean),
                ],
            )?,
        );
    }
    Ok(Value::Object(next))
}

fn clean_list(value: &Value, required: Fields, optional: Fields) -> Result<Value, BoardError> {
    Ok(Value::Array(
        value
            .as_array()
            .ok_or_else(bad_preferences)?
            .iter()
            .map(|value| clean(value, required, optional))
            .collect::<Result<Vec<_>, _>>()?,
    ))
}

fn uuid(value: &Value) -> bool {
    let Some(value) = value.as_str() else {
        return false;
    };
    value.len() == 36
        && value.bytes().enumerate().all(|(i, byte)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        })
}

fn avatar(value: &Value) -> bool {
    value.is_null() || valid_avatar(value)
}

/// The shared profile can expose only the same bounded JPEG accepted on save.
pub fn valid_avatar(value: &Value) -> bool {
    value
        .as_str()
        .filter(|value| value.len() <= 49_152)
        .and_then(|value| value.strip_prefix("data:image/jpeg;base64,/9j/"))
        .is_some_and(|encoded| {
            let body = encoded.trim_end_matches('=');
            !body.is_empty()
                && encoded.len() - body.len() <= 2
                && body
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/'))
        })
}

fn checklist_drafts(value: &Value) -> bool {
    let defaults: Fields = &[
        ("taskTitle", text),
        ("projectId", person),
        ("kind", plain_index),
        ("assignee", person),
        ("reviewBy", person),
        ("description", text),
        ("days", text),
    ];
    value.as_array().is_some_and(|drafts| {
        drafts.iter().all(|draft| {
            let Some(items) = draft.as_array() else {
                return false;
            };
            items.len() >= 2
                && items[0].is_string()
                && items[1].is_string()
                && items[2..]
                    .iter()
                    .all(|value| clean(value, defaults, &[]).is_ok())
        })
    })
}

fn procedure_drafts(value: &Value) -> bool {
    value.as_array().is_some_and(|drafts| {
        drafts.iter().all(|draft| {
            draft["name"].is_string()
                && draft["steps"]
                    .as_array()
                    .is_some_and(|steps| steps.iter().all(Value::is_string))
                && draft.get("owner").is_none_or(person)
                && draft.get("kind").is_none_or(plain_index)
                && draft.get("version").is_none_or(plain_index)
                && draft.get("tools").is_none_or(|tools| {
                    tools
                        .as_array()
                        .is_some_and(|tools| tools.iter().all(plain_index))
                })
        })
    })
}

fn chats(value: &Value) -> bool {
    value.as_array().is_some_and(|chats| {
        chats.iter().all(|chat| {
            uuid(&chat["id"])
                && chat["title"].is_string()
                && person(&chat["project"])
                && chat.get("task").is_none_or(plain_index)
                && chat.get("unread").is_none_or(boolean)
                && chat["messages"].as_array().is_some_and(|messages| {
                    messages.iter().all(|message| {
                        ["author", "body", "time"]
                            .iter()
                            .all(|key| message[*key].is_string())
                            && message
                                .get("proposedTask")
                                .is_none_or(|text| optional_text(text, 120))
                            && message.get("proposedTitle").is_none_or(|proposal| {
                                proposal.as_object().is_some_and(|row| row.len() == 3)
                                    && plain_index(&proposal["task"])
                                    && proposal["before"].is_string()
                                    && proposal["after"].as_str().is_some_and(|text| {
                                        !text.trim().is_empty()
                                            && text.encode_utf16().count() <= 120
                                    })
                            })
                            && message.get("proposedProcedure").is_none_or(|proposal| {
                                proposal.as_object().is_some_and(|row| row.len() == 3)
                                    && plain_index(&proposal["index"])
                                    && proposal["name"].is_string()
                                    && plain_index(&proposal["edition"])
                            })
                    })
                })
        })
    })
}

/// Extract private preferences from a board save. Inbox state and account
/// authority are separate stores and cannot be changed by this function.
pub fn preferences(old: &Value, data: &Value) -> Result<Value, BoardError> {
    let mut prefs = old.as_object().ok_or_else(bad_preferences)?.clone();
    let supplied = data.as_object().ok_or_else(bad_preferences)?;
    // The full browser save sends these three base fields, while automation
    // may provide only the fields it owns. Optional settings can be removed
    // from a full save. Avatars and procedure drafts also round-trip old clients.
    let full = ["dark", "notify", "views"]
        .iter()
        .all(|key| supplied.contains_key(*key));
    let optional = [
        "systemTheme",
        "hideDemos",
        "hideHelp",
        "automation",
        "boardOnly",
        "productMode",
        "previousMode",
        "collapsed",
        "boardDefaults",
        "projectViews",
        "pins",
        "highlight",
        "draft",
        "draftSteps",
        "checklistDrafts",
        "chats",
    ];
    if full {
        for key in optional {
            prefs.remove(key);
        }
    }
    prefs.remove("taskDraft");
    for (key, value) in supplied {
        let parsed = match key.as_str() {
            "dark" | "systemTheme" | "notify" | "hideDemos" | "hideHelp" | "automation"
            | "boardOnly" | "collapsed"
                if value.is_boolean() =>
            {
                value.clone()
            }
            "draft" | "draftSteps" if value.is_string() => value.clone(),
            "taskDraft" if value.is_object() => value.clone(),
            "avatar" if avatar(value) => value.clone(),
            "checklistDrafts" if checklist_drafts(value) => value.clone(),
            "procedureDrafts" if procedure_drafts(value) => value.clone(),
            "chats" if chats(value) => value.clone(),
            "highlight" if number(value, 0, 5).is_some() => value.clone(),
            "previousMode" if mode(value) && value != "board-only" => value.clone(),
            "productMode" => clean(
                value,
                &[("selectedMode", mode), ("dismissedHints", hints)],
                &[("lastSelectedAt", last_selected)],
            )?,
            "boardDefaults" => clean(
                value,
                &[],
                &[
                    ("layout", layout),
                    ("compact", boolean),
                    ("expanded", boolean),
                    ("due", boolean),
                    ("owner", boolean),
                    ("checks", boolean),
                    ("activity", boolean),
                ],
            )?,
            "projectViews" => project_views(value)?,
            "pins" => clean_list(value, &[("id", plain_index), ("p", plain_index)], &[])?,
            "views" => clean_list(
                value,
                &[
                    ("title", text),
                    ("p", plain_index),
                    ("view", view),
                    ("filter", person),
                ],
                &[("tasks", filter)],
            )?,
            "defaultAgent" => {
                if !matches!(value.as_str(), Some("Veritas" | "My harness"))
                    || prefs.get(key) != Some(value)
                {
                    return Err(denied("Change the default agent in Settings."));
                }
                continue;
            }
            "dark" | "notify" | "taskDraft" | "avatar" | "procedureDrafts" => {
                return Err(bad_preferences());
            }
            invalid if optional.contains(&invalid) => return Err(bad_preferences()),
            _ => continue,
        };
        prefs.insert(key.clone(), parsed);
    }
    Ok(Value::Object(prefs))
}
