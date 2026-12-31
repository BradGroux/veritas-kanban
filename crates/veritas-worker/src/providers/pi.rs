//! Pure Pi RPC contract for an already isolated and version-pinned adapter.
//! The host owns process isolation, durable reservation and the output journal.
use super::{Attempt, Authorized, INPUT_LIMIT, Kind, REPLY_LIMIT, identifier};
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;
use uuid::Uuid;

const COMMANDS: [&str; 3] = ["get_state", "get_session_stats", "get_available_models"];
const MAX_EVENTS: usize = 1024;
const MAX_WIRE_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Model {
    pub provider: String,
    pub id: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CapabilityError {
    Disabled,
    MissingRuntime,
    MissingModel,
    Incompatible,
    Changed,
}

#[derive(Serialize)]
pub struct Command {
    id: Uuid,
    #[serde(rename = "type")]
    command: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
}

impl Command {
    fn new(command: &'static str) -> Self {
        Self {
            id: Uuid::new_v4(),
            command,
            message: None,
        }
    }
}

pub struct Probe {
    requests: BTreeMap<&'static str, Uuid>,
    rows: BTreeMap<&'static str, Value>,
    bytes: usize,
}

impl Probe {
    /// 1.8.0 is discovery-only. 1.10.0 and 1.12.0 are the reference review versions.
    pub fn new(
        version: Option<&str>,
        enabled: bool,
    ) -> Result<(Self, Vec<Command>), CapabilityError> {
        if !enabled {
            return Err(CapabilityError::Disabled);
        }
        let version = version.ok_or(CapabilityError::MissingRuntime)?;
        if !matches!(version, "1.8.0" | "1.10.0" | "1.12.0") {
            return Err(CapabilityError::Incompatible);
        }
        let commands: Vec<_> = COMMANDS.into_iter().map(Command::new).collect();
        let requests = commands
            .iter()
            .map(|value| (value.command, value.id))
            .collect();
        Ok((
            Self {
                requests,
                rows: BTreeMap::new(),
                bytes: 0,
            },
            commands,
        ))
    }

    pub fn receive(&mut self, line: &[u8]) -> Result<(), CapabilityError> {
        self.bytes = self.bytes.saturating_add(line.len());
        if self.bytes > MAX_WIRE_BYTES {
            return Err(CapabilityError::Incompatible);
        }
        let row: Value = serde_json::from_slice(line).map_err(|_| CapabilityError::Incompatible)?;
        let command = row["command"]
            .as_str()
            .ok_or(CapabilityError::Incompatible)?;
        let (command, expected) = self
            .requests
            .get_key_value(command)
            .ok_or(CapabilityError::Incompatible)?;
        if row["type"] != "response"
            || row["success"] != true
            || row_id(&row) != Some(*expected)
            || self.rows.contains_key(command)
        {
            return Err(CapabilityError::Incompatible);
        }
        self.rows.insert(command, row["data"].clone());
        Ok(())
    }

    pub fn finish(self) -> Result<Model, CapabilityError> {
        let state = self
            .rows
            .get("get_state")
            .ok_or(CapabilityError::Incompatible)?;
        let stats = self
            .rows
            .get("get_session_stats")
            .ok_or(CapabilityError::Incompatible)?;
        let models = self
            .rows
            .get("get_available_models")
            .and_then(|row| row["models"].as_array())
            .ok_or(CapabilityError::Incompatible)?;
        if state["isStreaming"] != false
            || state["messageCount"] != 0
            || state["pendingMessageCount"] != 0
            || stats["totalMessages"] != 0
            || stats["toolCalls"] != 0
        {
            return Err(CapabilityError::Incompatible);
        }
        if state["model"].is_null() {
            return Err(CapabilityError::MissingModel);
        }
        let model = &state["model"];
        let id = model["id"]
            .as_str()
            .filter(|id| identifier(id))
            .ok_or(CapabilityError::Incompatible)?;
        let provider = model["provider"]
            .as_str()
            .filter(|id| identifier(id))
            .ok_or(CapabilityError::Incompatible)?;
        if !models
            .iter()
            .any(|model| model["id"] == id && model["provider"] == provider)
        {
            return Err(CapabilityError::MissingModel);
        }
        Ok(Model {
            provider: provider.to_owned(),
            id: id.to_owned(),
        })
    }
}

fn row_id(row: &Value) -> Option<Uuid> {
    row["id"].as_str()?.parse().ok()
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Event {
    Accepted,
    AgentStart,
    AgentEnd,
    Streaming,
    Assistant,
    Incomplete,
    AutoRetryStart,
    AutoRetryEnd,
    CompactionStart,
    CompactionEnd,
    Settled,
    UnexpectedTool,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize)]
pub struct Usage {
    pub input: u64,
    pub output: u64,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Status {
    Review,
    Handled,
    Rejected,
    Denied,
    Cancelled,
    Timeout,
    Failed,
    Interrupted,
    Invalid,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Progress {
    pub events: Vec<Event>,
    pub usage: Usage,
    pub status: Option<Status>,
}

pub struct ResultForReview {
    pub progress: Progress,
    /// Returned only to the authenticated conversation. Never journal this reply.
    pub reply: Option<String>,
}

pub struct Turn {
    binding: Attempt,
    prompt: Uuid,
    abort: Uuid,
    progress: Progress,
    reply: String,
    streamed: bool,
    accepted: bool,
    settled: Option<bool>,
    failed: bool,
    bytes: usize,
}

impl Turn {
    /// Recheck the selected model and review protocol on the isolated transport.
    /// Callers must durably reserve this attempt and subscribe before sending.
    pub fn start(
        authorized: Authorized,
        version: &str,
        expected: &Model,
        probed: &Model,
    ) -> Result<(Self, Command), CapabilityError> {
        let preview = authorized.preview();
        if !matches!(version, "1.10.0" | "1.12.0") || preview.route.kind != Kind::Pi {
            return Err(CapabilityError::Incompatible);
        }
        if probed != expected || probed.id != preview.route.model {
            return Err(CapabilityError::Changed);
        }
        let message = String::from_utf8(authorized.payload().to_owned())
            .map_err(|_| CapabilityError::Incompatible)?;
        if message.len() > INPUT_LIMIT {
            return Err(CapabilityError::Incompatible);
        }
        let mut prompt = Command::new("prompt");
        prompt.message = Some(message);
        let turn = Self {
            binding: preview.binding,
            prompt: prompt.id,
            abort: Uuid::new_v4(),
            progress: Progress {
                events: Vec::new(),
                usage: Usage::default(),
                status: None,
            },
            reply: String::new(),
            streamed: false,
            accepted: false,
            settled: None,
            failed: false,
            bytes: 0,
        };
        Ok((turn, prompt))
    }

    /// Attach to current progress. This method emits no prompt or other commands.
    /// The host must recheck that the exact attempt is still visible to the caller.
    pub fn resume(&self, target: Attempt, allowed: bool) -> Result<&Progress, CapabilityError> {
        if !allowed || self.binding != target || self.progress.status.is_some() {
            return Err(CapabilityError::Changed);
        }
        Ok(&self.progress)
    }

    pub fn receive(&mut self, line: &[u8]) {
        if self.progress.status.is_some() {
            return;
        }
        self.bytes = self.bytes.saturating_add(line.len());
        if self.bytes > MAX_WIRE_BYTES
            || serde_json::from_slice(line).map_or(true, |row| self.consume(row).is_err())
        {
            self.stop(Status::Invalid);
        }
    }

    pub fn status(&self) -> Option<Status> {
        self.progress.status
    }

    /// Send the returned abort once, then close input and enforce a bounded
    /// cleanup deadline using the host transport. A late response cannot win.
    pub fn stop_and_abort(&mut self, timeout: bool) -> Option<Command> {
        if self.progress.status.is_some() {
            return None;
        }
        self.stop(if timeout {
            Status::Timeout
        } else {
            Status::Cancelled
        });
        Some(Command {
            id: self.abort,
            command: "abort",
            message: None,
        })
    }

    pub fn finish(mut self, clean_exit: bool) -> ResultForReview {
        if self.progress.status.is_none()
            || (!clean_exit && self.progress.status == Some(Status::Review))
        {
            self.stop(Status::Interrupted);
        }
        let reply = (self.progress.status == Some(Status::Review)).then_some(self.reply);
        ResultForReview {
            progress: self.progress,
            reply,
        }
    }

    fn stop(&mut self, status: Status) {
        self.progress.status = Some(status);
        if status != Status::Review {
            self.reply.clear();
        }
    }

    fn event(&mut self, event: Event) -> Result<(), ()> {
        if self.progress.events.len() >= MAX_EVENTS {
            return Err(());
        }
        self.progress.events.push(event);
        Ok(())
    }

    fn consume(&mut self, row: Value) -> Result<(), ()> {
        let kind = row["type"].as_str().ok_or(())?;
        if self.settled.is_some() && kind != "response" {
            return Err(());
        }
        match kind {
            "response" => self.accept(&row)?,
            "agent_settled" => {
                self.settled = Some(row["aborted"].as_bool().ok_or(())?);
                self.event(Event::Settled)?;
            }
            "message_update" => self.message_update(&row["assistantMessageEvent"])?,
            "message_end" => self.message_end(&row["message"])?,
            "agent_start" => {
                self.streamed = false;
                self.reply.clear();
                self.event(Event::AgentStart)?;
            }
            "agent_end" => self.event(Event::AgentEnd)?,
            "auto_retry_start" => {
                self.reply.clear();
                self.event(Event::AutoRetryStart)?;
            }
            "auto_retry_end" => {
                self.failed |= row["success"] == false;
                self.event(Event::AutoRetryEnd)?;
            }
            "compaction_start" => self.event(Event::CompactionStart)?,
            "compaction_end" => {
                self.add_usage(&row["result"]["usage"])?;
                self.event(Event::CompactionEnd)?;
            }
            value if value.starts_with("tool_execution_") => self.unexpected_tool()?,
            _ => {}
        }
        if row["willRetry"] == true {
            self.reply.clear();
        }
        if let (true, Some(aborted), None) = (self.accepted, self.settled, self.progress.status) {
            self.stop(if aborted {
                Status::Cancelled
            } else if self.failed || self.reply.is_empty() {
                Status::Failed
            } else {
                Status::Review
            });
        }
        Ok(())
    }

    fn accept(&mut self, row: &Value) -> Result<(), ()> {
        if row["command"] != "prompt" || row_id(row) != Some(self.prompt) || self.accepted {
            return Err(());
        }
        if !row["success"].as_bool().ok_or(())? {
            self.stop(Status::Rejected);
        } else {
            match row["data"]["disposition"].as_str() {
                Some("handled") => self.stop(Status::Handled),
                Some("started") => {
                    self.accepted = true;
                    self.event(Event::Accepted)?;
                }
                _ => return Err(()),
            }
        }
        Ok(())
    }

    fn message_update(&mut self, update: &Value) -> Result<(), ()> {
        let kind = update["type"].as_str().ok_or(())?;
        if kind.starts_with("toolcall_") {
            self.unexpected_tool()
        } else if kind == "text_delta"
            && !update["delta"].as_str().ok_or(())?.is_empty()
            && !self.streamed
        {
            self.streamed = true;
            self.reply.clear();
            self.event(Event::Streaming)
        } else {
            Ok(())
        }
    }

    fn message_end(&mut self, message: &Value) -> Result<(), ()> {
        if message["role"].as_str().ok_or(())? != "assistant" {
            return Ok(());
        }
        self.streamed = false;
        let contents = message["content"].as_array();
        if contents.is_some_and(|items| items.iter().any(|part| part["type"] == "toolCall")) {
            return self.unexpected_tool();
        }
        self.add_usage(&message["usage"])?;
        self.failed = message["stopReason"] != "stop";
        self.reply.clear();
        if self.failed {
            return self.event(Event::Incomplete);
        }
        for part in contents
            .ok_or(())?
            .iter()
            .filter(|part| part["type"] == "text")
        {
            let text = part["text"].as_str().ok_or(())?;
            if self.reply.len() + text.len() >= REPLY_LIMIT {
                return Err(());
            }
            if !self.reply.is_empty() {
                self.reply.push('\n');
            }
            self.reply.push_str(text);
        }
        self.reply = self.reply.trim().to_owned();
        self.event(Event::Assistant)
    }

    fn add_usage(&mut self, usage: &Value) -> Result<(), ()> {
        fn total(previous: u64, value: &Value) -> Result<u64, ()> {
            const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;
            let delta = if value.is_null() {
                0
            } else {
                value.as_u64().ok_or(())?
            };
            previous
                .checked_add(delta)
                .filter(|total| *total <= MAX_SAFE_INTEGER)
                .ok_or(())
        }
        let next = Usage {
            input: total(self.progress.usage.input, &usage["input"])?,
            output: total(self.progress.usage.output, &usage["output"])?,
        };
        self.progress.usage = next;
        Ok(())
    }

    fn unexpected_tool(&mut self) -> Result<(), ()> {
        self.event(Event::UnexpectedTool)?;
        self.stop(Status::Denied);
        Ok(())
    }
}
