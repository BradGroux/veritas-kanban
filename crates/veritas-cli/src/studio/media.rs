//! One 25 fps presentation clock for playback, chapters, text and recovered drafts.
use super::archive::{self, DraftMedia};
use serde_json::{Value, json};
use std::{
    fs::{self, OpenOptions},
    io::{Read, Write},
    os::unix::fs::OpenOptionsExt,
    path::Path,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

const BAD: &str = "Check the recording chapter times.";
const FAILED: &str = "Check local FFmpeg, ffprobe and free space.";
const LIMIT: u64 = 512 * 1024 * 1024;
const FPS: f64 = 25.0;

pub(super) struct Clip {
    pub media: DraftMedia,
    pub chapters: Value,
    pub duration: f64,
}

fn timeline(frames: &[f64], captured: &Value, end: f64) -> Result<(String, Value, u64), String> {
    let source = captured.as_array().filter(|v| !v.is_empty()).ok_or(BAD)?;
    let mut chapters = Vec::new();
    let mut elapsed = 0.0_f64;
    let mut list = String::new();
    for (i, &ms) in frames.iter().enumerate() {
        let next = frames.get(i + 1).copied().unwrap_or(end);
        if !ms.is_finite() || !next.is_finite() || ms < 0. || next < ms {
            return Err(BAD.into());
        }
        if let Some(ch) = source.get(chapters.len()) {
            let time = ch["time"].as_f64().filter(|t| *t >= 0.).ok_or(BAD)?;
            if time <= (ms - frames[0]) / 1000.0 + 1e-9 {
                let mut chapter = ch.clone();
                chapter["time"] = json!((elapsed * FPS).round() / FPS);
                chapters.push(chapter);
            }
        }
        let duration = ((next - ms) / 1000.).max(1. / FPS);
        elapsed += duration;
        list.push_str(&format!("file {i}.jpg\nduration {duration:.9}\n"));
    }
    if chapters.len() != source.len() || elapsed > 3600. {
        return Err(BAD.into());
    }
    list.push_str(&format!("file {}.jpg\n", frames.len() - 1));
    Ok((list, Value::Array(chapters), (elapsed * FPS).round() as u64))
}

fn run(
    dir: &Path,
    tool: &str,
    args: &[&str],
    cancel: &impl Fn() -> bool,
) -> Result<String, String> {
    let probe = tool == "ffprobe";
    let mut child = Command::new(tool)
        .args(args)
        .current_dir(dir)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(if probe { Stdio::piped() } else { Stdio::null() })
        .spawn()
        .map_err(|_| FAILED)?;
    let start = Instant::now();
    loop {
        let stopped = cancel();
        if stopped
            || start.elapsed() >= Duration::from_secs(180)
            || fs::metadata(dir.join("demo.mp4")).is_ok_and(|m| m.len() > LIMIT)
        {
            let _ = child.kill();
            let _ = child.wait();
            return Err(if stopped {
                "Recording stopped."
            } else {
                FAILED
            }
            .into());
        }
        match child.try_wait() {
            Ok(Some(status)) if status.success() => break,
            Ok(None) => std::thread::sleep(Duration::from_millis(25)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(FAILED.into());
            }
        }
    }
    let mut output = String::new();
    if let Some(out) = child.stdout {
        out.take(128)
            .read_to_string(&mut output)
            .map_err(|_| FAILED)?;
    }
    Ok(output)
}

pub(super) fn encode(
    dir: &Path,
    frames: &[f64],
    captured: &Value,
    end: f64,
    cancel: impl Fn() -> bool,
) -> Result<Clip, String> {
    let (list, chapters, count) = timeline(frames, captured, end)?;
    OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(dir.join("frames.txt"))
        .and_then(|mut f| f.write_all(list.as_bytes()))
        .map_err(|_| FAILED)?;
    run(
        dir,
        "ffmpeg",
        &[
            "-nostdin",
            "-n",
            "-loglevel",
            "error",
            "-protocol_whitelist",
            "file",
            "-f",
            "concat",
            "-safe",
            "1",
            "-i",
            "frames.txt",
            "-vf",
            "fps=25:round=near,pad=ceil(iw/2)*2:ceil(ih/2)*2,format=yuv420p",
            "-frames:v",
            &count.to_string(),
            "-an",
            "-c:v",
            "libx264",
            "-threads",
            "2",
            "-movflags",
            "+faststart",
            "demo.mp4",
        ],
        &cancel,
    )?;
    let duration = run(
        dir,
        "ffprobe",
        &[
            "-v",
            "error",
            "-protocol_whitelist",
            "file",
            "-show_entries",
            "format=duration",
            "-of",
            "csv=p=0",
            "demo.mp4",
        ],
        &cancel,
    )?
    .trim()
    .parse::<f64>()
    .map_err(|_| FAILED)?;
    if !duration.is_finite() || (duration - count as f64 / FPS).abs() > 0.001 {
        return Err(FAILED.into());
    }
    let captions = archive::captions(&chapters, duration)?;
    let walkthrough = archive::walkthrough(&chapters)?;
    let mut video = Vec::new();
    fs::File::open(dir.join("demo.mp4"))
        .map_err(|_| FAILED)?
        .take(LIMIT + 1)
        .read_to_end(&mut video)
        .map_err(|_| FAILED)?;
    if video.len() as u64 > LIMIT || video.get(4..8) != Some(b"ftyp") {
        return Err(FAILED.into());
    }
    Ok(Clip {
        media: DraftMedia {
            video,
            captions,
            walkthrough,
        },
        chapters,
        duration,
    })
}

#[test]
fn short_captures_and_final_pause_share_the_video_clock() {
    let ch = json!([{"time":0},{"time":0.002}]);
    let (_, adjusted, count) = timeline(&[20., 22., 62.], &ch, 1062.).unwrap();
    assert_eq!(count, 27);
    assert_eq!(adjusted[1]["time"], 0.04);
    assert!(timeline(&[20., 19.], &ch, 30.).is_err());
    assert!(timeline(&[20.], &ch, 100.).is_err());
}
