use std::{
    fs::{self, File},
    io::Read,
    process::Stdio,
};

use tokio::process::Command;

const LIMIT: u64 = 4 * 1024 * 1024;
const ENCODER: &str = "Could not encode the demo. Install local FFmpeg with libx264.";
const FRAMES: &str = "Could not save the temporary demo frames.";
const VIDEO: &str = "The recorded video is missing, invalid or larger than 4 MiB.";

pub(super) async fn encode(before: &[u8], after: &[u8]) -> Result<Vec<u8>, String> {
    let dir = tempfile::tempdir().map_err(|_| FRAMES)?;
    fs::write(dir.path().join("before.jpg"), before).map_err(|_| FRAMES)?;
    fs::write(dir.path().join("after.jpg"), after).map_err(|_| FRAMES)?;
    fs::write(
        dir.path().join("frames.txt"),
        "file before.jpg\nduration 1.2\nfile after.jpg\nduration 1.8\nfile after.jpg\n",
    )
    .map_err(|_| FRAMES)?;
    let status = Command::new("ffmpeg")
        .args([
            "-nostdin",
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
            "fps=25:round=near,scale=in_range=full:out_range=tv,format=yuv420p",
            "-color_range",
            "tv",
            "-frames:v",
            "75",
            "-c:v",
            "libx264",
            "-threads",
            "2",
            "-movflags",
            "+faststart",
            "demo.mp4",
        ])
        .current_dir(dir.path())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .status()
        .await
        .map_err(|_| ENCODER)?;
    if !status.success() {
        return Err(ENCODER.into());
    }
    let file = File::open(dir.path().join("demo.mp4")).map_err(|_| VIDEO)?;
    if file.metadata().map_err(|_| VIDEO)?.len() > LIMIT {
        return Err(VIDEO.into());
    }
    let mut video = Vec::new();
    file.take(LIMIT + 1)
        .read_to_end(&mut video)
        .map_err(|_| VIDEO)?;
    if video.len() as u64 > LIMIT || video.get(4..8) != Some(b"ftyp") {
        return Err(VIDEO.into());
    }
    Ok(video)
}
