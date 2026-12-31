//! A separate process sees a fixed scene and theme only. No owner credentials,
//! caller text, browser profile or path to the server workspace crosses over.
use super::*;
use rustix::process::{Pid, Signal, kill_process_group};
use std::{process::Stdio, time::Duration};
use tokio::{
    io::AsyncReadExt,
    process::Command,
    time::{sleep, timeout},
};

#[derive(Clone)]
pub(super) struct Run {
    pub store: Store,
    pub owner: Owner,
    pub grant: Uuid,
    pub job: Uuid,
    pub generation: i64,
    pub deadline: i64,
}

struct Group(Option<Pid>);
impl Drop for Group {
    fn drop(&mut self) {
        if let Some(pid) = self.0 {
            let _ = kill_process_group(pid, Signal::KILL);
        }
    }
}

impl Run {
    async fn active(&self) -> bool {
        let run = self.clone();
        matches!(
            tokio::task::spawn_blocking(move || run.store.demo_active(
                &run.owner,
                run.grant,
                run.job,
                run.generation,
                now()
            ))
            .await,
            Ok(Ok(true))
        )
    }
    pub async fn execute(self, params: Value) {
        let clip = self.capture(&params).await;
        let _ = tokio::task::spawn_blocking(move || {
            self.store.finish_demo(
                &self.owner,
                self.grant,
                self.job,
                self.generation,
                clip.as_ref(),
                now(),
            )
        })
        .await;
    }
    async fn capture(&self, params: &Value) -> Option<Value> {
        let scene = params["scene"].as_str()?;
        let theme = params["theme"].as_str()?;
        if !matches!(scene, "review" | "skills")
            || !matches!(theme, "light" | "dark")
            || !self.active().await
        {
            return None;
        }
        let temp = tempfile::tempdir().ok()?;
        let mut child = Command::new(std::env::current_exe().ok()?)
            .args(["demo-capture", scene, theme])
            .env_clear()
            .env("HOME", temp.path())
            .env("TMPDIR", temp.path())
            .env("PATH", "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin")
            .current_dir(temp.path())
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .process_group(0)
            .kill_on_drop(true)
            .spawn()
            .ok()?;
        let pid = Pid::from_raw(i32::try_from(child.id()?).ok()?)?;
        let mut group = Group(Some(pid));
        let mut output = Vec::new();
        let mut pipe = child.stdout.take()?.take(6_000_001);
        let monitor = async {
            loop {
                sleep(Duration::from_millis(120)).await;
                if !self.active().await {
                    break;
                }
            }
        };
        let until =
            Duration::from_millis(self.deadline.saturating_sub(now()).clamp(0, 120_000) as u64);
        let done = tokio::select! {
            _=monitor=>None,
            _=sleep(until)=>None,
            result=async{
                let n=pipe.read_to_end(&mut output).await.ok()?;
                if n>6_000_000{return None}
                child.wait().await.ok()
            }=>result,
        };
        if let Some(status) = done {
            group.0 = None;
            if status.success() {
                return serde_json::from_slice(&output).ok();
            }
        } else {
            let _ = kill_process_group(pid, Signal::TERM);
            sleep(Duration::from_millis(350)).await;
            drop(group);
            let _ = timeout(Duration::from_secs(1), child.wait()).await;
        }
        None
    }
}
