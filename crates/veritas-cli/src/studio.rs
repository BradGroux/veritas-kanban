mod archive;
mod fixture;
mod media;
mod planner;
mod player;

use archive::{Draft, RecoveryShelf};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    cell::Cell,
    ffi::OsString,
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

struct SavedTake {
    report: Value,
    video: Vec<u8>,
    stills: Vec<Vec<u8>>,
    draft: Option<String>,
    saved: Option<(Value, PathBuf)>,
}

struct Session {
    home: PathBuf,
    manifest: Option<PathBuf>,
    receipt: Option<Value>,
    take: Option<SavedTake>,
}

struct Capture<'a> {
    draft: Draft,
    times: Vec<f64>,
    chapters: Value,
    end: f64,
    total: usize,
    progress: &'a Cell<(usize, usize)>,
}
impl player::Sink for Capture<'_> {
    fn frame(&mut self, jpeg: &[u8], seconds: f64) -> Result<(), String> {
        if self.draft.push_frame(jpeg)? != self.times.len() {
            return Err("Check the recording order.".into());
        }
        self.times.push(seconds * 1000.);
        Ok(())
    }
    fn checkpoint(&mut self, chapters: &Value, end_seconds: f64) -> Result<(), String> {
        self.end = end_seconds * 1000.;
        self.draft
            .checkpoint(&self.times, chapters, self.total, self.end)?;
        self.chapters = chapters.clone();
        self.progress
            .set((chapters.as_array().unwrap().len(), self.total));
        Ok(())
    }
}

// Dropping an action stops its encoder even when the planner window disappears.
#[derive(Default)]
struct Stop(Arc<AtomicBool>);
impl Drop for Stop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release)
    }
}

fn shelf(home: &Path) -> RecoveryShelf {
    RecoveryShelf::new(&home.join(".veritas-demo-recovery"), home)
}
fn capacity(home: &Path) -> Result<u64, String> {
    let root = home.join(".veritas-demo-recovery");
    let mut mb = u64::MAX;
    for path in [home, &std::env::temp_dir(), &root] {
        if path == root && !path.exists() {
            continue;
        }
        let disk = rustix::fs::statvfs(path).map_err(|_| "Check disk space.")?;
        mb = mb.min(disk.f_bavail.saturating_mul(disk.f_frsize) / 1048576);
    }
    Ok(mb)
}

impl Session {
    fn current(&self) -> Option<&str> {
        self.take.as_ref().and_then(|take| take.draft.as_deref())
    }
    async fn initial(&self) -> Result<Value, String> {
        let (app, mut config) = fixture::load(self.manifest.as_deref(), None)?;
        if !config.is_null() {
            let state = player::inspect(&config, &app, "light").await?;
            config["state"] = state;
        }
        Ok(config)
    }
    async fn act(
        &mut self,
        action: &str,
        data: &Value,
        progress: &Cell<(usize, usize)>,
    ) -> Result<Value, String> {
        let shelf = shelf(&self.home);
        let stop = Stop::default();
        let flag = stop.0.clone();
        let cancelled = move || flag.load(Ordering::Acquire);
        match action {
            "discard" | "recover" => {
                let id = data["id"]
                    .as_str()
                    .filter(|id| Some(*id) != self.current())
                    .ok_or("Choose another draft.")?
                    .to_owned();
                if action == "discard" {
                    shelf.discard(&id)?;
                    return Ok(Value::Null);
                }
                let path = tokio::task::spawn_blocking(move || {
                    shelf.recover(&id, &cancelled, |dir, times, chapters, end| {
                        Ok(media::encode(dir, times, chapters, end, &cancelled)?.media)
                    })
                })
                .await
                .map_err(|_| "Recovery interrupted.")??;
                return Ok(json!(path));
            }
            "save" => {
                let take = self
                    .take
                    .as_mut()
                    .filter(|t| t.report["name"] == data["name"])
                    .ok_or("Review a completed take first.")?;
                let selection = &data["selection"];
                if take
                    .saved
                    .as_ref()
                    .is_none_or(|(prior, _)| prior != selection)
                {
                    let path = archive::save(
                        &take.report,
                        &self.home,
                        selection,
                        &take.video,
                        &take.stills,
                    )?;
                    take.saved = Some((selection.clone(), path));
                }
                if let Some(id) = &take.draft {
                    shelf.discard(id)?;
                    take.draft = None;
                }
                return Ok(json!(take.saved.as_ref().unwrap().1));
            }
            "capacity" => return capacity(&self.home).map(Value::from),
            "inspect" | "rehearse" | "record" => {}
            _ => return Err("Review a completed take first.".into()),
        }
        let previous = self.receipt.take();
        let plan = &data["plan"];
        let values = &data["values"];
        let theme = if data["theme"] == "dark" {
            "dark"
        } else {
            "light"
        };
        if action == "inspect" {
            fixture::inspect_config(plan)?
        } else {
            archive::validate_plan(plan)?
        }
        let (app, _) = fixture::load(self.manifest.as_deref(), Some(plan))?;
        if action == "inspect" {
            return player::inspect(plan, &app, theme).await;
        }
        if action == "rehearse" {
            let result = player::rehearse(plan, &app, values, theme).await?;
            self.receipt = Some(result.clone());
            return Ok(result);
        }
        let receipt = previous.ok_or("Rehearse again before recording.")?;
        if capacity(&self.home)? < 256 {
            return Err("Free at least 256 MB to start recording.".into());
        }
        let mut capture = Capture {
            draft: shelf.begin(Some(&receipt))?,
            times: vec![],
            chapters: Value::Null,
            end: 0.,
            total: plan["steps"].as_array().unwrap().len(),
            progress,
        };
        let take = player::record(plan, &app, values, theme, &receipt, &mut capture).await?;
        let Capture {
            draft,
            times,
            chapters,
            end,
            total,
            ..
        } = capture;
        if chapters.as_array().is_none_or(|c| c.len() != total) {
            return Err("Rehearse every step again.".into());
        }
        let id = draft.id().to_owned();
        let clip = tokio::task::spawn_blocking(move || {
            let clip = media::encode(draft.dir(), &times, &chapters, end, cancelled)?;
            for file in ["frames.txt", "demo.mp4"] {
                let _ = std::fs::remove_file(draft.dir().join(file));
            }
            draft.finish()?;
            Ok::<_, String>(clip)
        })
        .await
        .map_err(|_| "Encoding interrupted.")??;
        let name = format!(
            "demo-{:.16}",
            format!("{:x}", Sha256::digest(&clip.media.video))
        );
        let result = json!({"name":name,"chapters":clip.chapters,"duration":clip.duration});
        let mut report = take.report;
        report
            .as_object_mut()
            .ok_or("Check the recording.")?
            .extend(result.as_object().unwrap().clone());
        report["plan"] = plan.clone();
        report["walkthrough"] = clip.media.walkthrough.into();
        report["captions"] = clip.media.captions.into();
        self.take = Some(SavedTake {
            report,
            video: clip.media.video,
            stills: take.stills,
            draft: Some(id),
            saved: None,
        });
        Ok(result)
    }
}

pub(super) fn run(args: &[OsString]) -> Result<(), String> {
    if args.len() > 1 {
        return Err("Usage: vk studio [MANIFEST]".into());
    }
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute() && p.is_dir())
        .ok_or("Choose a local home directory.")?;
    let session = Session {
        home,
        manifest: args.first().map(PathBuf::from),
        receipt: None,
        take: None,
    };
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|_| "Cannot start Studio.")?
        .block_on(planner::run(session))
}

#[test]
#[ignore = "Runs a local fictional form in Chrome and encodes the interrupted recording."]
fn interrupted_form_only_recovers_verified_steps() {
    tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(async{
        let root=tempfile::tempdir().unwrap();
        let manifest=Path::new(env!("CARGO_MANIFEST_DIR")).join("../../standalone/examples/request/app.json");
        let mut state=Session{home:root.path().into(),manifest:Some(manifest),receipt:None,take:None};
        let initial=state.initial().await.unwrap();
        assert_eq!(initial["state"]["width"],900);
        let plan:Value=serde_json::from_str(include_str!("../../../standalone/examples/request/plan.json")).unwrap();
        let data=json!({"plan":plan,"values":{"method":"Delivery","address":"12 Example Lane"},"theme":"dark"});
        let progress=Cell::default();
        assert!(state.act("record",&data,&progress).await.is_err());
        state.act("rehearse",&data,&progress).await.unwrap();
        {
            let run=state.act("record",&data,&progress);
            tokio::pin!(run);
            tokio::select!{
                result=&mut run=>panic!("Expected an interruption before completion: {result:?}"),
                _=async{while progress.get().0==0{tokio::time::sleep(std::time::Duration::from_millis(15)).await}}=>{}
            }
        }
        let items=shelf(root.path()).list().unwrap();
        assert_eq!(items[0]["steps"],1,"{items}");
        let path=state.act("recover",&items[0],&progress).await.unwrap();
        let path=Path::new(path.as_str().unwrap());
        assert!(path.join("draft.mp4").is_file());
        let vtt=std::fs::read_to_string(path.join("captions.vtt")).unwrap();
        assert_eq!(vtt.matches("-->").count(),1);
        assert!(vtt.contains("Choose Delivery."));
        assert_eq!(shelf(root.path()).list().unwrap(),json!([]));
    });
}
