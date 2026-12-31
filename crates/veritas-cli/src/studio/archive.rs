//! Private Studio archives and verified draft checkpoints.
mod draft;
mod files;
mod guide;
#[cfg(test)]
mod tests;

pub(super) use draft::{Draft, DraftMedia, RecoveryShelf};
pub(super) use guide::{captions, validate_plan, walkthrough};

use serde_json::{Value, json};
use std::path::{Path, PathBuf};

const SAVE_ERROR: &str = "Check the free space and try saving again.";
const MAX_MEDIA: usize = 512 * 1024 * 1024;
const MAX_JPEG: usize = 32 * 1024 * 1024;
const MAX_TEXT: usize = 1024 * 1024;

pub(super) fn save(
    take: &Value,
    parent: &Path,
    selection: &Value,
    video: &[u8],
    stills: &[impl AsRef<[u8]>],
) -> Result<PathBuf, String> {
    let document = guide::guide(take, selection, stills.len())?;
    let mut report = take.as_object().cloned().ok_or("Check the recording.")?;
    let name = take["name"]
        .as_str()
        .filter(|name| files::safe_name(name))
        .ok_or("Check the recording name.")?;
    let captions = text(take, "captions")?;
    let walkthrough = text(take, "walkthrough")?;
    if video.is_empty() || video.len() > MAX_MEDIA {
        return Err("Check the recording size.".into());
    }
    for key in ["video", "captions", "walkthrough", "stills"] {
        report.remove(key);
    }
    let metadata = json!({
        "version":1, "video":files::digest(video),
        "title":take["plan"]["goal"], "audience":take["plan"]["audience"],
        "steps":document.timed_steps,
    });
    report.insert("guideSelection".into(), document.steps.into());
    let parent = files::destination_parent(parent)?;
    let stage = files::staging(&parent, ".veritas-saving-").map_err(|_| SAVE_ERROR)?;
    for (name, bytes) in [
        ("demo.mp4", video),
        ("plan.json", &files::json(&take["plan"])?),
        ("captions.vtt", captions.as_bytes()),
        ("steps.txt", walkthrough.as_bytes()),
        ("guide.html", document.html.as_bytes()),
        ("guide-plan.json", &files::json(&document.plan)?),
        ("guide.json", &files::json(&metadata)?),
        ("receipt.json", &files::json(&Value::Object(report))?),
    ] {
        files::write(&stage.path().join(name), bytes).map_err(|_| SAVE_ERROR)?;
    }
    for index in document.images {
        let bytes = stills[index].as_ref();
        if bytes.is_empty() || bytes.len() > MAX_JPEG {
            return Err("Check the saved still.".into());
        }
        files::write(&stage.path().join(format!("step-{}.jpg", index + 1)), bytes)
            .map_err(|_| SAVE_ERROR)?;
    }
    files::publish(stage, &parent, name).map_err(|_| SAVE_ERROR.into())
}

fn text<'a>(take: &'a Value, key: &str) -> Result<&'a str, String> {
    take[key]
        .as_str()
        .filter(|value| value.len() <= MAX_TEXT)
        .ok_or_else(|| "Check the recording text.".into())
}
