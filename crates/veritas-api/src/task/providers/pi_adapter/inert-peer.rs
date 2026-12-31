// Compiled only by verify-pi-executable.mjs. Exercises the admitted pipe
// without loading a model, touching any actual credentials or starting tools.
use std::{
    env, fs,
    io::{self, BufRead, Write},
    net::TcpListener,
    path::Path,
    process::Command,
};

fn property<'a>(line: &'a str, name: &str) -> &'a str {
    let prefix = format!("\"{name}\":\"");
    line.split_once(&prefix)
        .and_then(|(_, field)| field.split_once('"'))
        .map(|(value, _)| value)
        .unwrap_or_default()
}

fn emit(row: &str) {
    let mut output = io::stdout().lock();
    writeln!(output, "{row}").unwrap();
    output.flush().unwrap();
}

fn main() {
    let canary = Path::new(env!("VK_PI_FIXTURE_CANARY"));
    assert!(fs::read(canary).is_err());
    assert!(fs::write(canary, "unchecked").is_err());
    assert!(env::var_os("VK_PI_AMBIENT_MARKER").is_none());
    assert!(Command::new("/usr/bin/true").status().is_err());
    assert!(TcpListener::bind(("127.0.0.1", 0)).is_err());
    fs::write("scratch-only", "fixture").unwrap();
    fs::remove_file("scratch-only").unwrap();
    let args: Vec<_> = env::args().skip(1).collect();
    if args == ["--version"] {
        emit("1.12.0");
        return;
    }
    assert_eq!(
        args[..args.len() - 1],
        [
            "--mode",
            "rpc",
            "--no-session",
            "--offline",
            "--no-tools",
            "--no-extensions",
            "--no-skills",
            "--no-themes",
            "--no-prompt-templates",
            "--no-context-files",
            "--no-mcp",
            "--provider",
            "local",
            "--model",
        ]
    );
    let stdin = io::stdin();
    let mut frames = stdin.lock().lines().map_while(Result::ok);
    let Some(prompt) = frames.by_ref().find(|line| {
        let command = property(line, "type");
        if command == "prompt" {
            return true;
        }
        let id = property(line, "id");
        assert_eq!(id.len(), 36);
        let data = match command {
            "get_state" => r#"{"isStreaming":false,"messageCount":0,"pendingMessageCount":0,"model":{"provider":"local","id":"fixture-native-pi"}}"#,
            "get_session_stats" => r#"{"totalMessages":0,"toolCalls":0}"#,
            "get_available_models" => r#"{"models":[{"provider":"local","id":"fixture-native-pi"}]}"#,
            _ => panic!("unexpected fixture packet"),
        };
        emit(&format!(r#"{{"type":"response","command":"{command}","id":"{id}","success":true,"data":{data}}}"#));
        false
    }) else { return; };
    assert!(prompt.contains("Fictional reviewed Pi"));
    let id = property(&prompt, "id");
    let correlation = if prompt.contains("wrong-correlation") {
        "invalid"
    } else {
        id
    };
    emit(&format!(
        r#"{{"type":"response","command":"prompt","id":"{correlation}","success":true,"data":{{"disposition":"started"}}}}"#
    ));
    emit(r#"{"type":"agent_start"}"#);
    emit(
        r#"{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"Fictional partial Pi text"}}"#,
    );
    if prompt.contains("oversize-frame") {
        emit(&"x".repeat(131_073));
        return;
    }
    if prompt.contains("stall-for-stop") {
        if let Some(line) = frames.next() {
            assert_eq!(property(&line, "type"), "abort");
            assert_ne!(property(&line, "id"), id);
        } else {
            return;
        }
    }
    emit(
        r#"{"type":"message_end","message":{"role":"assistant","stopReason":"stop","content":[{"type":"text","text":"Inert Pi review reply."}],"usage":{"input":10,"output":5}}}"#,
    );
    emit(r#"{"type":"agent_end"}"#);
    if prompt.contains("missing-settle") {
        return;
    }
    emit(r#"{"type":"agent_settled","aborted":false}"#);
    assert!(
        frames.next().is_none(),
        "one invocation must not receive a second prompt"
    );
}
