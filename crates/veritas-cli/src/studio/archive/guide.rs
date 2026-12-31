use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeSet;

const BAD_STEPS: &str = "Check the guide steps.";
const BAD_PLAN: &str = "Check the guide plan.";
const BAD_TIME: &str = "Check the recording chapter times.";

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Section {
    index: usize,
    title: String,
    action: String,
    outcome: String,
    note: String,
    alt: String,
}

pub(super) struct Guide {
    pub html: String,
    pub plan: Value,
    pub steps: Vec<Value>,
    pub timed_steps: Vec<Value>,
    pub images: Vec<usize>,
}

pub(super) fn guide(take: &Value, selection: &Value, stills: usize) -> Result<Guide, String> {
    let chapters = chapters(&take["chapters"])?;
    let base_plan = &take["plan"];
    validate_plan(base_plan)?;
    let base_steps = base_plan["steps"].as_array().ok_or(BAD_PLAN)?;
    if chapters.len() != base_steps.len() {
        return Err(BAD_PLAN.into());
    }
    let incoming = selection
        .as_array()
        .filter(|steps| !steps.is_empty() && steps.len() <= chapters.len())
        .ok_or(BAD_STEPS)?;
    let mut seen = BTreeSet::new();
    let mut plan = base_plan.clone();
    let mut plan_steps = Vec::new();
    let mut steps = Vec::new();
    let mut timed_steps = Vec::new();
    let mut images = Vec::new();
    let mut parts = String::new();
    for value in incoming {
        let mut section: Section = serde_json::from_value(value.clone()).map_err(|_| BAD_STEPS)?;
        for field in [
            &mut section.title,
            &mut section.action,
            &mut section.outcome,
        ] {
            *field = trim(field).to_owned();
            if !simple_text(field, 500) {
                return Err(BAD_STEPS.into());
            }
        }
        if section.note.encode_utf16().count() > 2000 || section.alt.encode_utf16().count() > 500 {
            return Err(BAD_STEPS.into());
        }
        let index = section.index;
        let chapter = chapters
            .get(index)
            .filter(|_| seen.insert(index))
            .ok_or("Choose distinct chapters.")?;
        let mut step = base_steps[index].clone();
        step["caption"] = section.action.clone().into();
        step["expected"] = section.outcome.clone().into();
        plan_steps.push(step);
        let selected = serde_json::to_value(&section).map_err(|_| BAD_STEPS)?;
        let mut timed = selected.clone();
        timed["time"] = take["chapters"][index]["time"].clone();
        steps.push(selected);
        timed_steps.push(timed);
        use std::fmt::Write as _;
        let _ = write!(
            parts,
            "<section><h2>{}</h2><p>{}</p><p>Look for “{}”.</p>",
            escape(&section.title, true),
            escape(&section.action, true),
            escape(&section.outcome, true)
        );
        if !section.note.is_empty() {
            let _ = write!(parts, "<p>{}</p>", escape(&section.note, true));
        }
        if !trim(&section.alt).is_empty() {
            if index >= stills {
                return Err("Check the saved still.".into());
            }
            images.push(index);
            let _ = write!(
                parts,
                "<img src=\"step-{}.jpg\" alt=\"{}\">",
                index + 1,
                escape(&section.alt, true)
            );
        }
        let _ = write!(
            parts,
            "<p><a href=\"demo.mp4#t={:.3}\">Watch at {}</a></p></section>",
            chapter.time,
            stamp(ticks(chapter.time))
        );
    }
    plan["steps"] = plan_steps.into();
    validate_plan(&plan)?;
    let title = escape(base_plan["goal"].as_str().ok_or(BAD_PLAN)?, true);
    let caption_track = STANDARD.encode(super::text(take, "captions")?);
    let viewport = take["viewport"]
        .as_str()
        .filter(|value| !value.is_empty())
        .map(|value| format!(" · {}", escape(value, true)))
        .unwrap_or_default();
    let revision = take["revision"]
        .as_str()
        .filter(|value| !value.is_empty())
        .map(|value| {
            format!(
                " · App fingerprint {}",
                escape(&value.chars().take(12).collect::<String>(), true)
            )
        })
        .unwrap_or_default();
    let html = format!(
        concat!(
            "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>{0}",
            "</title><style>body{{font:1rem/1.5 system-ui;color-scheme:light dark;max-width:44rem;margin:auto;padding:1.5rem;overflow-wrap:anywhere}}",
            "img,video{{max-width:100%}}section{{padding-block:1rem;border-bottom:1px solid GrayText}}p{{white-space:pre-wrap}}</style><main><h1>{0}",
            "</h1><p>Browser recording{1}{2}</p><video controls src=\"demo.mp4\"><track kind=\"captions\" label=\"English\" ",
            "src=\"data:text/vtt;charset=utf-8;base64,{3}\" srclang=\"en\"></video>{4}</main>"
        ),
        title, viewport, revision, caption_track, parts
    );
    Ok(Guide {
        html,
        plan,
        steps,
        timed_steps,
        images,
    })
}

fn trim(text: &str) -> &str {
    text.trim_matches(|ch: char| ch.is_whitespace() || ch == '\u{feff}')
}

fn simple_text(text: &str, limit: usize) -> bool {
    !trim(text).is_empty() && trim(text).encode_utf16().count() <= limit
}

fn plan_text(value: &Value) -> bool {
    let Some(text) = value.as_str().filter(|text| simple_text(text, 240)) else {
        return false;
    };
    let lower = text.to_ascii_lowercase();
    if [
        "password",
        "passcode",
        "token",
        "authorization",
        "session",
        "secret",
        "http://",
        "https://",
    ]
    .iter()
    .any(|word| lower.contains(word))
    {
        return false;
    }
    let chars: Vec<char> = lower.chars().collect();
    for (index, ch) in chars.iter().enumerate() {
        let rest = &chars[index..];
        if (*ch == '?' || *ch == '&')
            && rest
                .get(1)
                .is_some_and(|c| c.is_ascii_alphanumeric() || *c == '_')
        {
            let end = rest
                .iter()
                .skip(1)
                .position(|c| !(c.is_ascii_alphanumeric() || *c == '_'));
            if end.is_some_and(|offset| rest[offset + 1] == '=') {
                return false;
            }
        }
        if rest.starts_with(&['a', 'p', 'i'])
            && (rest[3..].starts_with(&['k', 'e', 'y'])
                || rest.get(4..).is_some_and(|next| {
                    !matches!(rest[3], '\n' | '\r' | '\u{2028}' | '\u{2029}')
                        && next.starts_with(&['k', 'e', 'y'])
                }))
        {
            return false;
        }
    }
    true
}

fn label(value: &Value) -> bool {
    value.as_str().is_some_and(|value| {
        (1..=61).contains(&value.len())
            && value.as_bytes()[0].is_ascii_alphabetic()
            && value
                .bytes()
                .all(|ch| ch.is_ascii_alphanumeric() || ch == b'_' || ch == b'-')
    })
}

fn bounded_integer(value: &Value, low: u64, high: u64) -> bool {
    value
        .as_f64()
        .is_some_and(|n| n.fract() == 0.0 && (low as f64..=high as f64).contains(&n))
}

pub(in crate::studio) fn validate_plan(plan: &Value) -> Result<(), String> {
    let keys = [
        "version",
        "goal",
        "audience",
        "environment",
        "start",
        "fixture",
        "width",
        "height",
        "steps",
    ];
    if plan
        .as_object()
        .is_none_or(|p| p.keys().any(|key| !keys.contains(&key.as_str())))
        || plan
            .get("version")
            .is_some_and(|v| !bounded_integer(v, 1, 1))
        || !plan_text(&plan["goal"])
        || !plan_text(&plan["audience"])
        || !["environment", "start", "fixture"]
            .iter()
            .all(|key| label(&plan[key]))
        || !bounded_integer(&plan["width"], 320, 3840)
        || !bounded_integer(&plan["height"], 320, 2160)
    {
        return Err(BAD_PLAN.into());
    }
    let steps = plan["steps"]
        .as_array()
        .filter(|steps| (1..=100).contains(&steps.len()))
        .ok_or(BAD_PLAN)?;
    let step_keys = [
        "control",
        "expected",
        "sourceEdition",
        "caption",
        "pause",
        "input",
        "recovery",
    ];
    if steps.iter().any(|step| {
        step.as_object()
            .is_none_or(|s| s.keys().any(|key| !step_keys.contains(&key.as_str())))
            || !plan_text(&step["control"])
            || !plan_text(&step["expected"])
            || ["caption", "sourceEdition"]
                .iter()
                .any(|field| step.get(field).is_some_and(|v| !plan_text(v)))
            || step
                .get("pause")
                .is_some_and(|v| !bounded_integer(v, 1, 20))
            || step.get("input").is_some_and(|v| !label(v))
            || step.get("recovery").is_some_and(|v| !v.is_boolean())
    }) {
        return Err(BAD_PLAN.into());
    }
    Ok(())
}

fn escape(value: &str, quotes: bool) -> String {
    let mut escaped = String::new();
    for ch in value.chars() {
        match ch {
            '&' => escaped.push_str("&amp;"),
            '<' => escaped.push_str("&lt;"),
            '>' => escaped.push_str("&gt;"),
            '"' if quotes => escaped.push_str("&quot;"),
            _ => escaped.push(ch),
        }
    }
    escaped
}

struct Chapter<'a> {
    time: f64,
    caption: &'a str,
    expected: Option<&'a str>,
}

fn chapters(value: &Value) -> Result<Vec<Chapter<'_>>, String> {
    let rows = value
        .as_array()
        .filter(|rows| (1..=100).contains(&rows.len()))
        .ok_or(BAD_TIME)?;
    let mut output = Vec::new();
    for row in rows {
        let time = row["time"]
            .as_f64()
            .filter(|time| {
                (0.0..86400.0).contains(time)
                    && output
                        .last()
                        .is_none_or(|prior: &Chapter<'_>| *time > prior.time)
            })
            .ok_or(BAD_TIME)?;
        let caption = row["caption"]
            .as_str()
            .filter(|s| s.encode_utf16().count() <= 1000)
            .ok_or(BAD_TIME)?;
        let expected = row["expected"].as_str().filter(|s| !s.is_empty());
        output.push(Chapter {
            time,
            caption,
            expected,
        });
    }
    Ok(output)
}

fn ticks(seconds: f64) -> u64 {
    (seconds * 1000.0).floor() as u64
}

fn stamp(ms: u64) -> String {
    format!(
        "{:02}:{:02}:{:02}.{:03}",
        ms / 3_600_000 % 24,
        ms / 60_000 % 60,
        ms / 1000 % 60,
        ms % 1000
    )
}

pub(in crate::studio) fn captions(value: &Value, duration: f64) -> Result<String, String> {
    let chapters = chapters(value)?;
    if !(chapters.last().ok_or(BAD_TIME)?.time < duration && duration < 86400.0) {
        return Err("Check the video duration.".into());
    }
    let limit = ticks(duration);
    let mut out = String::from("WEBVTT\n\n");
    for (index, chapter) in chapters.iter().enumerate() {
        let first = ticks(chapter.time);
        let end = chapters
            .get(index + 1)
            .map(|next| {
                let boundary = ticks(next.time);
                if boundary > first + 1 {
                    boundary - 1
                } else {
                    boundary
                }
            })
            .unwrap_or(limit)
            .min(limit);
        use std::fmt::Write as _;
        if index > 0 {
            out.push('\n');
        }
        let _ = writeln!(
            out,
            "{} --> {}\n{}",
            stamp(first),
            stamp(end),
            escape(chapter.caption, false)
        );
    }
    Ok(out)
}

pub(in crate::studio) fn walkthrough(value: &Value) -> Result<String, String> {
    let chapters = chapters(value)?;
    let mut out = String::new();
    for (index, chapter) in chapters.iter().enumerate() {
        use std::fmt::Write as _;
        if index > 0 {
            out.push_str("\n\n");
        }
        let _ = write!(
            out,
            "{}. {} {}",
            index + 1,
            stamp(ticks(chapter.time)),
            chapter.caption
        );
        if let Some(expected) = chapter.expected {
            let _ = write!(out, "\n   Look for “{expected}”.");
        }
    }
    Ok(out)
}
