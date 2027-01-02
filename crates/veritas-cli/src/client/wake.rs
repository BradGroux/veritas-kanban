//! Start an agent on its owner's computer when new work reaches its inbox.
//!
//! The owner types the command here. The server only says that work is
//! waiting. It never sends a command, and nothing here clears the inbox.
use super::*;
use rustix::process::{Pid, Signal, kill_process_group};
use std::{
    os::unix::process::CommandExt,
    process::{Child, Command, Stdio},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};
use tokio::signal::unix::{SignalKind, signal};

const ASK_EVERY: Duration = Duration::from_secs(5);
/// Stop when the server can't confirm the run for this long. The server gives
/// up on a silent launcher after a minute.
const UNREACHABLE: Duration = Duration::from_secs(45);
const STOP_WAIT: Duration = Duration::from_secs(5);
const REPORT_TRIES: u32 = 5;

struct Launcher<'a> {
    client: &'a Client,
    token: String,
    stopping: Arc<AtomicBool>,
}

/// The agent and everything it started. Dropping this ends all of them.
struct Agent {
    child: Child,
    group: Option<Pid>,
}

impl Agent {
    fn start(command: &[&str], items: u64) -> Result<Self> {
        let child = Command::new(command[0])
            .args(&command[1..])
            .env("VERITAS_WAKE_ITEMS", items.to_string())
            .stdin(Stdio::null())
            .process_group(0)
            .spawn()
            .map_err(|_| "Cannot start the agent command. Check its path.")?;
        let group = i32::try_from(child.id()).ok().and_then(Pid::from_raw);
        Ok(Self { child, group })
    }
    fn signal(&self, signal: Signal) {
        if let Some(group) = self.group {
            let _ = kill_process_group(group, signal);
        }
    }
    /// The exit result, once the command itself has ended.
    fn ended(&mut self) -> Option<bool> {
        match self.child.try_wait() {
            Ok(None) => None,
            Ok(Some(status)) => Some(status.success()),
            Err(_) => Some(false),
        }
    }
}

impl Drop for Agent {
    fn drop(&mut self) {
        if self.ended().is_none() {
            self.signal(Signal::TERM);
            let until = Instant::now() + STOP_WAIT;
            while self.ended().is_none() && Instant::now() < until {
                thread::sleep(Duration::from_millis(50));
            }
        }
        // Anything the command left behind goes too.
        self.signal(Signal::KILL);
        let _ = self.child.wait();
    }
}

pub(super) fn serve(client: &Client, command: &[&str]) -> Result<()> {
    if command.is_empty() || command[0].is_empty() {
        return Err("Add the command that starts your agent after --.".into());
    }
    let launcher = Launcher {
        client,
        token: transport::agent_token()?,
        stopping: Arc::new(AtomicBool::new(false)),
    };
    let access = launcher.ask(json!({"action":"access"}))?;
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(1)
        .enable_all()
        .build()
        .map_err(|_| "Cannot start the agent launcher.")?;
    {
        let _guard = runtime.enter();
        for kind in [SignalKind::interrupt(), SignalKind::terminate()] {
            let mut stop = signal(kind).map_err(|_| "Cannot watch for a stop request.")?;
            let stopping = launcher.stopping.clone();
            runtime.spawn(async move {
                stop.recv().await;
                stopping.store(true, Ordering::Release);
            });
        }
    }
    eprintln!(
        "Waiting for work for {}. Press Control-C to stop.",
        access["agent"]["name"].as_str().unwrap_or("your agent")
    );
    launcher.run(command)
}

impl Launcher<'_> {
    fn ask(&self, body: Value) -> Result<Value> {
        Ok(self
            .client
            .request("agent/tasks", Some(&body), None, Some(&self.token))?
            .data)
    }
    fn stopping(&self) -> bool {
        self.stopping.load(Ordering::Acquire)
    }
    fn pause(&self, length: Duration) {
        let until = Instant::now() + length;
        while !self.stopping() && Instant::now() < until {
            thread::sleep(Duration::from_millis(100));
        }
    }

    fn run(&self, command: &[&str]) -> Result<()> {
        let mut shown = String::new();
        while !self.stopping() {
            match self.ask(json!({"action":"wake"})) {
                Ok(reply) if reply["status"] == "start" => {
                    shown.clear();
                    self.start(command, &reply)?;
                    continue;
                }
                Ok(reply) => {
                    let note = match reply["status"].as_str() {
                        Some("paused") => "Workers are paused. The workspace owner can allow them.",
                        Some("daily_limit") => "This agent reached its daily limit.",
                        Some("busy") => "Other work is running. Waiting for a place.",
                        _ => "",
                    };
                    if note != shown {
                        note.clone_into(&mut shown);
                        if !note.is_empty() {
                            eprintln!("{note}");
                        }
                    }
                }
                // Keep waiting through a restart. A refusal needs the owner.
                Err(error) if matches!(error.status, 401 | 403) => return Err(error),
                Err(_) => {}
            }
            self.pause(ASK_EVERY);
        }
        Ok(())
    }

    fn start(&self, command: &[&str], reply: &Value) -> Result<()> {
        let run = reply["run"].as_str().ok_or(BAD)?;
        let limit = Duration::from_millis(reply["millis"].as_u64().ok_or(BAD)?);
        let items = reply["items"].as_u64().ok_or(BAD)?;
        eprintln!("Starting the agent. Items waiting: {items}.");
        let mut agent = match Agent::start(command, items) {
            Ok(agent) => agent,
            Err(error) => {
                self.report(run, "failed");
                return Err(error);
            }
        };
        let (started, mut confirmed) = (Instant::now(), Instant::now());
        let mut asked = Instant::now();
        let outcome = loop {
            if let Some(success) = agent.ended() {
                break if success { "done" } else { "failed" };
            }
            if self.stopping() {
                break "stopped";
            }
            if started.elapsed() >= limit {
                break "timed_out";
            }
            if asked.elapsed() >= ASK_EVERY {
                asked = Instant::now();
                match self.ask(json!({"action":"wake-check","run":run})) {
                    Ok(reply) if reply["continue"] == true => confirmed = Instant::now(),
                    Ok(_) => break "stopped",
                    Err(error) if matches!(error.status, 401 | 403) => break "stopped",
                    Err(_) if confirmed.elapsed() >= UNREACHABLE => break "stopped",
                    Err(_) => {}
                }
            }
            thread::sleep(Duration::from_millis(100));
        };
        drop(agent);
        eprintln!(
            "{}",
            match outcome {
                "done" => "The agent finished.",
                "failed" => "The agent command failed.",
                "timed_out" => "The agent ran out of time and was stopped.",
                _ => "The agent was stopped.",
            }
        );
        self.report(run, outcome);
        Ok(())
    }

    /// An unreported run ends on the server by itself within a minute.
    fn report(&self, run: &str, outcome: &str) {
        for _ in 0..REPORT_TRIES {
            match self.ask(json!({"action":"wake-finish","run":run,"outcome":outcome})) {
                Err(error) if error.status == 0 || error.status >= 500 => {
                    thread::sleep(Duration::from_secs(1));
                }
                _ => return,
            }
        }
    }
}
