//! A checkpoint only names the frames present at the last verified step.
use super::{MAX_JPEG, MAX_MEDIA, MAX_TEXT, files};
use rustix::{
    fs::{self, FlockOperation, Mode, OFlags},
    io::Errno,
    process::{Pid, test_kill_process},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs::File,
    io::{self, Write},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

const INVALID: &str = "Invalid checkpoint.";
const CHANGED: &str = "A saved frame changed. Keep the original plan and rehearse again.";
const PRIVATE: &str = "Use a private recovery folder.";
const BUSY: &str = "This recording is in use.";
const COPY: &str = "Choose a recovery copy.";
const STOPPED: &str = "Stopped. The verified draft is still available.";
const WRITE: &str = "Check the recovery folder and available space.";
const MAX_FRAMES: usize = 30_000;
const META_BYTES: usize = 4 * 1024 * 1024;

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Source {
    edition: String,
    revision: String,
    viewport: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Chapter {
    caption: String,
    time: f64,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Checkpoint {
    version: u8,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source: Option<Source>,
    total: usize,
    frames: Vec<f64>,
    end: f64,
    hashes: Vec<String>,
    chapters: Vec<Chapter>,
}

impl Checkpoint {
    fn validate(&self) -> Result<(), String> {
        if self.version != 1
            || !(1..=100).contains(&self.total)
            || !(1..=MAX_FRAMES).contains(&self.frames.len())
            || self.frames.len() != self.hashes.len()
            || self.chapters.is_empty()
            || self.chapters.len() > self.total
            || self.end <= 0.0
            || !self.end.is_finite()
            || self
                .frames
                .iter()
                .any(|frame| !frame.is_finite() || *frame < 0.0)
            || self.frames.windows(2).any(|window| window[0] > window[1])
            || self.end < self.frames[self.frames.len() - 1]
            || self.end - self.frames[0] > 86_400_000.0
            || self.hashes.iter().any(|digest| !hex(digest))
            || self.chapters.iter().any(|chapter| {
                chapter.caption.encode_utf16().count() > 1000
                    || !(0.0..86400.0).contains(&chapter.time)
            })
            || self
                .chapters
                .windows(2)
                .any(|window| window[0].time >= window[1].time)
            || self.source.as_ref().is_some_and(|source| !source.valid())
        {
            return Err(INVALID.into());
        }
        Ok(())
    }
}

impl Source {
    fn valid(&self) -> bool {
        let digits =
            |value: &str| !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit());
        let mut parts = self.viewport.split(" × ");
        hex(&self.edition)
            && hex(&self.revision)
            && self.viewport.len() <= 50
            && parts.next().is_some_and(digits)
            && parts.next().is_some_and(digits)
            && matches!(parts.next(), Some("light" | "dark"))
            && parts.next().is_none()
    }
}

fn hex(digest: &str) -> bool {
    digest.len() == 64
        && digest
            .bytes()
            .all(|ch| ch.is_ascii_digit() || (b'a'..=b'f').contains(&ch))
}

fn take_id(id: &str) -> bool {
    id.strip_prefix("take-").is_some_and(|suffix| {
        suffix.len() == 6 && suffix.bytes().all(|ch| ch.is_ascii_alphanumeric())
    })
}

pub(in crate::studio) struct DraftMedia {
    pub video: Vec<u8>,
    pub captions: String,
    pub walkthrough: String,
}

pub(in crate::studio) struct RecoveryShelf {
    root: PathBuf,
    parent: PathBuf,
}

impl RecoveryShelf {
    pub(in crate::studio) fn new(root: &Path, parent: &Path) -> Self {
        Self {
            root: root.into(),
            parent: parent.into(),
        }
    }

    fn folder(&self, id: &str) -> Result<PathBuf, String> {
        if !take_id(id) {
            return Err(COPY.into());
        }
        files::private_folder(&self.root).map_err(|_| PRIVATE)?;
        let path = self.root.join(id);
        files::private_folder(&path).map_err(|_| COPY)?;
        path.canonicalize().map_err(|_| COPY.into())
    }

    pub(in crate::studio) fn begin(&self, source: Option<&Value>) -> Result<Draft, String> {
        let source: Option<Source> = source.map(|value| {
            // The capture identity can contain additional rehearsal metadata.
            serde_json::from_value(json!({"edition":value["edition"],"revision":value["revision"],"viewport":value["viewport"]}))
        }).transpose().map_err(|_| INVALID)?;
        if source.as_ref().is_some_and(|source| !source.valid()) {
            return Err(INVALID.into());
        }
        let root = files::create_private(&self.root).map_err(|_| PRIVATE)?;
        let temp = files::staging(&root, "take-").map_err(|_| WRITE)?;
        let lease = Lease::claim(temp.path())?;
        let path = temp.keep();
        let id = path
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|id| take_id(id))
            .ok_or(COPY)?
            .to_owned();
        Ok(Draft {
            lease,
            id,
            hashes: Vec::new(),
            saved: 0.into(),
            source,
        })
    }

    pub(in crate::studio) fn list(&self) -> Result<Value, String> {
        match files::private_folder(&self.root) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(json!([])),
            Err(_) => return Err(PRIVATE.into()),
            Ok(()) => {}
        }
        let rows = std::fs::read_dir(&self.root).map_err(|_| PRIVATE)?;
        let mut items = Vec::new();
        for item in rows {
            let id = item.map_err(|_| PRIVATE)?.file_name();
            let Some(id) = id.to_str().filter(|id| take_id(id)) else {
                continue;
            };
            let inspect = || -> Result<Option<Value>, String> {
                let path = self.folder(id)?;
                if owner(&path)?.is_some_and(alive) {
                    return Ok(None);
                }
                let data = load(&path)?;
                let modified = path
                    .join("checkpoint.json")
                    .symlink_metadata()
                    .map_err(|_| INVALID)?
                    .modified()
                    .map_err(|_| INVALID)?
                    .duration_since(UNIX_EPOCH)
                    .map_err(|_| INVALID)?;
                Ok(Some(
                    json!({"id":id,"steps":data.chapters.len(),"total":data.total,"date":modified.as_secs_f64()*1000.0}),
                ))
            };
            match inspect() {
                Ok(Some(value)) => items.push(value),
                Ok(None) => {}
                Err(_) => items.push(json!({"id":id,"steps":0})),
            }
        }
        items.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
        Ok(items.into())
    }

    pub(in crate::studio) fn discard(&self, id: &str) -> Result<(), String> {
        let lease = Lease::claim(&self.folder(id)?)?;
        std::fs::remove_dir_all(&lease.path).map_err(|_| WRITE.into())
    }

    /// Copies verified bytes into isolated scratch. The encoder never opens the
    /// draft's original frame files. Only a published recovery consumes a draft.
    pub(in crate::studio) fn recover(
        &self,
        id: &str,
        cancelled: impl Fn() -> bool,
        encode: impl FnOnce(&Path, &[f64], &Value, f64) -> Result<DraftMedia, String>,
    ) -> Result<PathBuf, String> {
        let lease = Lease::claim(&self.folder(id)?)?;
        let meta = load(&lease.path)?;
        let parent = files::destination_parent(&self.parent)?;
        if cancelled() {
            return Err(STOPPED.into());
        }
        let scratch = files::staging(&lease.path, "encode-").map_err(|_| WRITE)?;
        for (index, digest) in meta.hashes.iter().enumerate() {
            if cancelled() {
                return Err(STOPPED.into());
            }
            let filename = format!("{index}.jpg");
            // The older Node recorder used permissions inherited from the
            // private draft directory for its frame files.
            let bytes =
                files::read_frame(&lease.path.join(&filename), MAX_JPEG).map_err(|_| CHANGED)?;
            if files::digest(&bytes) != *digest {
                return Err(CHANGED.into());
            }
            files::write(&scratch.path().join(filename), &bytes).map_err(|_| WRITE)?;
        }
        let chapters = serde_json::to_value(&meta.chapters).map_err(|_| INVALID)?;
        let media = encode(scratch.path(), &meta.frames, &chapters, meta.end)?;
        if cancelled() {
            return Err(STOPPED.into());
        }
        if media.video.is_empty()
            || media.video.len() > MAX_MEDIA
            || media.captions.len() > MAX_TEXT
            || media.walkthrough.len() > MAX_TEXT
        {
            return Err(WRITE.into());
        }
        let stage = files::staging(&parent, ".veritas-recovering-").map_err(|_| WRITE)?;
        let mut readme = format!(
            "Recovered draft. {} of {} steps. Rehearse again before recording a complete take.",
            meta.chapters.len(),
            meta.total
        );
        if let Some(source) = meta.source {
            use std::fmt::Write as _;
            let _ = write!(
                readme,
                "\nApp fingerprint {}\nPlan edition {}\nScreen {}",
                source.revision, source.edition, source.viewport
            );
        }
        for (filename, body) in [
            ("draft.mp4", media.video.as_slice()),
            ("steps.txt", media.walkthrough.as_bytes()),
            ("captions.vtt", media.captions.as_bytes()),
            ("README.txt", readme.as_bytes()),
        ] {
            if cancelled() {
                return Err(STOPPED.into());
            }
            files::write(&stage.path().join(filename), body).map_err(|_| WRITE)?;
        }
        if cancelled() {
            return Err(STOPPED.into());
        }
        let destination = files::publish(stage, &parent, "recovered-draft").map_err(|_| WRITE)?;
        drop(scratch);
        // Publication succeeded. A cleanup error must not hide the saved copy.
        let _ = std::fs::remove_dir_all(&lease.path);
        Ok(destination)
    }
}

pub(in crate::studio) struct Draft {
    lease: Lease,
    id: String,
    hashes: Vec<String>,
    saved: std::cell::Cell<usize>,
    source: Option<Source>,
}

impl Draft {
    pub(in crate::studio) fn dir(&self) -> &Path {
        &self.lease.path
    }
    pub(in crate::studio) fn id(&self) -> &str {
        &self.id
    }

    pub(in crate::studio) fn push_frame(&mut self, jpeg: &[u8]) -> Result<usize, String> {
        let index = self.hashes.len();
        if jpeg.is_empty() || jpeg.len() > MAX_JPEG || index >= MAX_FRAMES {
            return Err(WRITE.into());
        }
        files::write(&self.dir().join(format!("{index}.jpg")), jpeg).map_err(|_| WRITE)?;
        self.hashes.push(files::digest(jpeg));
        Ok(index)
    }

    pub(in crate::studio) fn checkpoint(
        &self,
        frames: &[f64],
        chapters: &Value,
        total: usize,
        end: f64,
    ) -> Result<(), String> {
        if !(self.saved.get()..=self.hashes.len()).contains(&frames.len()) {
            return Err(INVALID.into());
        }
        let rows = chapters
            .as_array()
            .filter(|rows| (1..=100).contains(&rows.len()))
            .ok_or(INVALID)?;
        let chapters = rows
            .iter()
            .map(|row| {
                serde_json::from_value(json!({
                    "caption":row["caption"],"time":row["time"],
                }))
            })
            .collect::<Result<_, _>>()
            .map_err(|_| INVALID)?;
        let data = Checkpoint {
            version: 1,
            source: self.source.clone(),
            total,
            frames: frames.to_vec(),
            end,
            hashes: self.hashes[..frames.len()].to_vec(),
            chapters,
        };
        data.validate()?;
        let mut pending = tempfile::NamedTempFile::new_in(self.dir()).map_err(|_| WRITE)?;
        serde_json::to_writer(&mut pending, &data).map_err(|_| WRITE)?;
        pending.flush().map_err(|_| WRITE)?;
        pending.as_file().sync_all().map_err(|_| WRITE)?;
        pending
            .persist(self.dir().join("checkpoint.json"))
            .map_err(|_| WRITE)?;
        self.saved.set(frames.len());
        let _ = File::open(self.dir()).and_then(|file| file.sync_all());
        Ok(())
    }

    pub(in crate::studio) fn finish(self) -> Result<(), String> {
        self.clean().map_err(|_| WRITE.into())
    }

    fn clean(&self) -> io::Result<()> {
        if self.saved.get() == 0 {
            return match std::fs::remove_dir_all(self.dir()) {
                Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
                result => result,
            };
        }
        for index in self.saved.get()..self.hashes.len() {
            match std::fs::remove_file(self.dir().join(format!("{index}.jpg"))) {
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                result => result?,
            }
        }
        Ok(())
    }
}

impl Drop for Draft {
    fn drop(&mut self) {
        let _ = self.clean();
    }
}

fn load(path: &Path) -> Result<Checkpoint, String> {
    let bytes =
        files::read_private(&path.join("checkpoint.json"), META_BYTES).map_err(|_| INVALID)?;
    let meta: Checkpoint = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
    meta.validate()?;
    Ok(meta)
}

fn owner(path: &Path) -> Result<Option<Pid>, String> {
    let bytes = match files::read_private(&path.join("owner"), 48) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(INVALID.into()),
    };
    let number = std::str::from_utf8(&bytes)
        .ok()
        .and_then(|pid| pid.trim().parse::<i32>().ok())
        .filter(|number| *number > 0)
        .and_then(Pid::from_raw)
        .ok_or(INVALID)?;
    Ok(Some(number))
}

fn alive(pid: Pid) -> bool {
    test_kill_process(pid) != Err(Errno::SRCH)
}

struct Lease {
    path: PathBuf,
    lock: File,
}

impl Lease {
    fn claim(path: &Path) -> Result<Self, String> {
        files::private_folder(path).map_err(|_| PRIVATE)?;
        let file = File::from(
            fs::open(
                path.join(".lease"),
                OFlags::RDWR
                    | OFlags::CREATE
                    | OFlags::NOFOLLOW
                    | OFlags::NONBLOCK
                    | OFlags::CLOEXEC,
                Mode::RUSR | Mode::WUSR,
            )
            .map_err(|_| WRITE)?,
        );
        let info = file.metadata().map_err(|_| WRITE)?;
        use std::os::unix::fs::MetadataExt as _;
        if !info.is_file()
            || !files::same_user(&info)
            || info.mode() & 0o077 != 0
            || info.nlink() != 1
        {
            return Err(PRIVATE.into());
        }
        fs::flock(&file, FlockOperation::NonBlockingLockExclusive).map_err(|error| {
            if error == Errno::WOULDBLOCK {
                BUSY
            } else {
                WRITE
            }
        })?;
        if let Some(pid) = owner(path)? {
            if alive(pid) {
                return Err(BUSY.into());
            }
            std::fs::remove_file(path.join("owner")).map_err(|_| WRITE)?;
        }
        let mut owner = tempfile::NamedTempFile::new_in(path).map_err(|_| WRITE)?;
        write!(owner, "{}", std::process::id()).map_err(|_| WRITE)?;
        owner.as_file().sync_all().map_err(|_| WRITE)?;
        owner
            .persist_noclobber(path.join("owner"))
            .map_err(|error| {
                if error.error.kind() == io::ErrorKind::AlreadyExists {
                    BUSY
                } else {
                    WRITE
                }
            })?;
        Ok(Self {
            path: path.into(),
            lock: file,
        })
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(self.path.join("owner"));
        // Closing the file isn't enough. A program that starts at this moment
        // briefly holds a copy, which would keep the recording in use.
        let _ = fs::flock(&self.lock, FlockOperation::Unlock);
    }
}

#[cfg(test)]
#[test]
fn a_released_recording_is_free_even_if_a_starting_program_copied_its_lock() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("recording");
    use std::os::unix::fs::DirBuilderExt as _;
    std::fs::DirBuilder::new()
        .mode(0o700)
        .create(&path)
        .unwrap();
    let lease = Lease::claim(&path).unwrap();
    let copied = lease.lock.try_clone().unwrap();
    assert!(Lease::claim(&path).is_err());
    drop(lease);
    assert!(Lease::claim(&path).is_ok());
    drop(copied);
}
