//! Run one explicitly confirmed step against offline synthetic page snapshots.
pub(crate) mod browser;
mod receipts;

use std::{
    ffi::OsString, fs::OpenOptions, io::Read, os::unix::fs::OpenOptionsExt, path::Path,
    time::Duration,
};

use serde_json::{Value, json};
use uuid::Uuid;
use veritas_core::migration::personal::digest_json;

const LIMIT: u64 = 4 * 1024 * 1024;
const INVALID: &str = "Check the rehearsal version, plan and test pages.";
const CHANGED: &str = "The plan changed. Check the earlier receipt before starting a new plan.";
const PRIVACY: &str = "Complete sign-in separately or remove private fields. Nothing was recorded.";
const DESTINATION: &str = "Unexpected destination. Check the site before continuing.";

fn exact(value: &Value, keys: &[&str]) -> bool {
    value
        .as_object()
        .is_some_and(|map| map.len() == keys.len() && keys.iter().all(|key| map.contains_key(*key)))
}

fn label(value: &Value) -> Option<&str> {
    let text = value.as_str()?.trim();
    let lower = text.to_ascii_lowercase();
    let terms = [
        "password",
        "passcode",
        "token",
        "authorization",
        "session",
        "secret",
        "http://",
        "https://",
    ];
    let api_key = lower.match_indices("api").any(|(i, _)| {
        let tail = &lower[i + 3..];
        tail.starts_with("key")
            || tail
                .chars()
                .next()
                .is_some_and(|c| tail[c.len_utf8()..].starts_with("key"))
    });
    let query = text.split(['?', '&']).skip(1).any(|part| {
        part.split_once('=').is_some_and(|(key, _)| {
            !key.is_empty() && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        })
    });
    ((1..=240).contains(&text.encode_utf16().count())
        && !terms.iter().any(|term| lower.contains(term))
        && !api_key
        && !query
        && !text.contains('\0'))
    .then_some(text)
}

fn allowed_origin(origin: &str) -> bool {
    origin
        .strip_prefix("http://127.0.0.1:")
        .is_some_and(|port| {
            (1..=5).contains(&port.len())
                && !port.starts_with('0')
                && port.bytes().all(|b| b.is_ascii_digit())
                && port.parse::<u16>().is_ok_and(|p| p != 80 && p != 0)
        })
}

struct Bundle {
    plan: Value,
    pages: Value,
}

fn bundle(bytes: &[u8]) -> Result<Bundle, String> {
    let input: Value = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    if !exact(&input, &["version", "plan", "pages"])
        || input["version"].as_f64() != Some(1.0)
        || input["pages"].as_object().is_none_or(|pages| {
            pages.values().any(|page| {
                page.as_str()
                    .is_none_or(|text| text.encode_utf16().count() > 1_000_000)
            })
        })
    {
        return Err(INVALID.into());
    }
    let plan = &input["plan"];
    let sites = plan["sites"]
        .as_array()
        .filter(|sites| {
            (1..=10).contains(&sites.len())
                && sites
                    .iter()
                    .all(|site| site.as_str().is_some_and(allowed_origin))
        })
        .ok_or(INVALID)?;
    let id = plan["id"]
        .as_str()
        .filter(|id| id.len() == 36 && Uuid::parse_str(id).is_ok())
        .ok_or(INVALID)?;
    if !exact(plan, &["id", "sites", "steps"]) {
        return Err(INVALID.into());
    }
    let steps = plan["steps"]
        .as_array()
        .filter(|steps| (1..=100).contains(&steps.len()))
        .ok_or(INVALID)?;
    let steps = steps
        .iter()
        .map(|step| {
            if !exact(step, &["site", "control", "expected"]) {
                return Err(INVALID);
            }
            let site = step["site"]
                .as_str()
                .filter(|site| allowed_origin(site))
                .ok_or(INVALID)?;
            if !sites.contains(&step["site"]) {
                return Err("Check the allowed sites before continuing.");
            }
            let control = label(&step["control"]).ok_or(INVALID)?;
            let expected = label(&step["expected"]).ok_or(INVALID)?;
            Ok(json!({"site":site,"control":control,"expected":expected}))
        })
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Bundle {
        plan: json!({"id":id,"sites":sites,"steps":steps}),
        pages: input["pages"].clone(),
    })
}

fn choose_input(file: &OsString) -> Result<Bundle, String> {
    let error = "Choose a readable rehearsal file up to 4 MB.";
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(Path::new(file))
        .map_err(|_| error)?;
    let metadata = file.metadata().map_err(|_| error)?;
    if !metadata.is_file() || metadata.len() > LIMIT {
        return Err(error.into());
    }
    let mut bytes = Vec::new();
    file.take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| error)?;
    if bytes.len() as u64 > LIMIT {
        return Err(error.into());
    }
    bundle(&bytes)
}

fn status(step: usize, count: usize) -> Value {
    json!({"status":if step==count {"complete"} else {"verified"},"completed":step})
}

fn uncertain(step: usize) -> Value {
    json!({"status":"uncertain","completed":step,"next":"Check the destination receipt. Do not resubmit."})
}

async fn rehearse(bundle: Bundle, consent: Option<&str>) -> Result<Value, String> {
    let key = bundle.plan["id"].as_str().ok_or(INVALID)?;
    let edition = digest_json(&bundle.plan);
    let steps = bundle.plan["steps"].as_array().ok_or(INVALID)?;
    let receipts = receipts::Receipts::open()?;
    let row = receipts.read(key, &edition)?;
    if row.edition != edition || row.next > steps.len() {
        return Err(CHANGED.into());
    }
    if row.next == steps.len() {
        return Ok(status(row.next, steps.len()));
    }
    let step = &steps[row.next];
    let site = step["site"].as_str().ok_or(INVALID)?;
    let control = step["control"].as_str().ok_or(INVALID)?;
    let expected = step["expected"].as_str().ok_or(INVALID)?;
    let snapshot = bundle.pages[site]
        .as_str()
        .ok_or("Refresh the local test page.")?;
    let mut browser = browser::Browser::open(site, snapshot).await?;
    let inspection = browser.inspect(control, expected).await?;
    let matches = inspection["expected"].as_u64().unwrap_or(0);
    if row.pending {
        if matches == 1 {
            receipts.finish(key, &row)?;
            return Ok(status(row.next + 1, steps.len()));
        }
        return Ok(uncertain(row.next));
    }
    if matches != 0 {
        return Err("The expected result already appears. Check the destination first.".into());
    }
    let controls = inspection["matching"].as_array().ok_or(DESTINATION)?;
    if controls.len() != 1 || controls[0]["click"] != true || controls[0]["disabled"] == true {
        return Err("Check the changed control and rehearse again.".into());
    }
    let confirmation = digest_json(&json!([edition, row.next, snapshot]));
    if consent != Some(confirmation.as_str()) {
        return Ok(json!({"status":"confirm","completed":row.next,"step":step,
            "remaining":&steps[row.next..],"key":confirmation,
            "next":"Check the site, button and expected result. To rehearse just this step, repeat the command with --confirm and the key."}));
    }
    let action = browser.prepare(control, expected).await?;
    receipts.begin(key, &row)?;
    if browser.click(&action, control, expected).await.is_err() {
        return Ok(uncertain(row.next));
    }
    receipts.finish(key, &row)?;
    Ok(status(row.next + 1, steps.len()))
}

pub(super) fn run(args: &[OsString]) -> Result<(), String> {
    let (file, consent) = match args {
        [file] => (file, None),
        [file, flag, key] if flag == "--confirm" => {
            let key = key
                .to_str()
                .filter(|key| {
                    key.len() == 64
                        && key
                            .bytes()
                            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
                })
                .ok_or("Use the confirmation key from the current preview.")?;
            (file, Some(key))
        }
        _ => return Err("Usage: vk rehearse FILE [--confirm KEY]".into()),
    };
    let bundle = choose_input(file)?;
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| "Could not start the local rehearsal.")?;
    let value = runtime.block_on(async {
        tokio::time::timeout(Duration::from_secs(12), rehearse(bundle, consent))
            .await
            .map_err(
                |_| "The local rehearsal timed out. Check the last receipt before continuing.",
            )?
    })?;
    println!("{}", serde_json::to_string(&value).map_err(|_| INVALID)?);
    Ok(())
}
