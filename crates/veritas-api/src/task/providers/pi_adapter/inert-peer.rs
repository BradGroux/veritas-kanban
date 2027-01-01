// Compiled only by Pi fixtures. Exercises the admitted pipe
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
    let home = env::var_os("HOME").unwrap();
    let scratch = Path::new(&home).join("scratch-only");
    fs::write(&scratch, "fixture").unwrap();
    fs::remove_file(scratch).unwrap();
    let args: Vec<_> = env::args().skip(1).collect();
    if args == ["--version"] {
        if option_env!("VK_PI_FIXTURE_SLOW_PROBE").is_some() {
            fs::write("version-probe", "fixture").unwrap();
            std::thread::sleep(std::time::Duration::from_millis(500));
        }
        emit(option_env!("VK_PI_FIXTURE_VERSION").unwrap_or("1.12.0"));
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
            "get_state" if args.last().is_some_and(|model| model == "fixture-missing-model") => {
                r#"{"isStreaming":false,"messageCount":0,"pendingMessageCount":0,"model":null}"#
            }
            "get_state" => r#"{"isStreaming":false,"messageCount":0,"pendingMessageCount":0,"model":{"provider":"local","id":"fixture-native-pi"}}"#,
            "get_session_stats" => r#"{"totalMessages":0,"toolCalls":0}"#,
            "get_available_models" => r#"{"models":[{"provider":"local","id":"fixture-native-pi"}]}"#,
            _ => panic!("unexpected fixture packet"),
        };
        let mode = option_env!("VK_PI_FIXTURE_DISCOVERY");
        if mode == Some("hang") {
            std::thread::sleep(std::time::Duration::from_secs(300));
            return false;
        }
        let response_id = if mode == Some("bad-id") { "invalid" } else { id };
        emit(&format!(r#"{{"type":"response","command":"{command}","id":"{response_id}","success":true,"data":{data}}}"#));
        false
    }) else { return; };
    assert!(prompt.contains("Fictional reviewed Pi"));
    if prompt.contains("worktree-read-only") {
        assert_ne!(env::current_dir().unwrap(), Path::new(&home));
        assert_eq!(
            fs::read_to_string("approved-context").unwrap(),
            "Fictional checked-out result"
        );
        assert!(fs::read(".git").is_err());
        assert!(fs::read("outside-link").is_err());
        assert!(fs::write("approved-context", "must not change").is_err());
        assert!(fs::write("new-worktree-file", "must not be created").is_err());
    }
    let id = property(&prompt, "id");
    if prompt.contains("handled-without-run") {
        emit(&format!(
            r#"{{"type":"response","command":"prompt","id":"{id}","success":true,"data":{{"disposition":"handled"}}}}"#
        ));
        return;
    }
    let correlation = if prompt.contains("wrong-correlation") {
        "invalid"
    } else {
        id
    };
    emit(&format!(
        r#"{{"type":"response","command":"prompt","id":"{correlation}","success":true,"data":{{"disposition":"started"}}}}"#
    ));
    if prompt.contains("ignore-host-loss") {
        fs::write("peer-id", std::process::id().to_string()).unwrap();
    }
    emit(r#"{"type":"agent_start"}"#);
    emit(
        r#"{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"Fictional partial Pi text"}}"#,
    );
    if prompt.contains("ignore-host-loss") {
        // Deliberately ignore stdin EOF after a host crash.
        std::thread::sleep(std::time::Duration::from_secs(10));
        return;
    }
    if prompt.contains("transport-exit") {
        std::process::exit(7);
    }
    if prompt.contains("hold-review") {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while !Path::new("release-review").is_file() {
            assert!(std::time::Instant::now() < deadline);
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }
    if prompt.contains("oversize-frame") {
        emit(&"x".repeat(131_073));
        return;
    }
    if prompt.contains("unexpected-tool") {
        emit(r#"{"type":"tool_execution_start","toolName":"fixture private tool label"}"#);
        return;
    }
    if prompt.contains("provider-error") {
        emit(
            r#"{"type":"message_end","message":{"role":"assistant","stopReason":"error","errorMessage":"fixture private provider message","usage":{"input":2,"output":1}}}"#,
        );
        emit(r#"{"type":"agent_end"}"#);
        emit(r#"{"type":"agent_settled","aborted":false}"#);
        return;
    }
    if prompt.contains("retry-and-compact") {
        emit(
            r#"{"type":"message_end","willRetry":true,"message":{"role":"assistant","stopReason":"error","usage":{"input":4,"output":2}}}"#,
        );
        emit(r#"{"type":"auto_retry_start"}"#);
        emit(r#"{"type":"auto_retry_end","success":true}"#);
        emit(r#"{"type":"compaction_start"}"#);
        emit(r#"{"type":"compaction_end","result":{"usage":{"input":2,"output":1}}}"#);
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
    if prompt.contains("stall-for-stop-ignore") {
        // Record only that the inert peer wrote the late frame. The host
        // can discard it while the stopped peer still has an open pipe.
        fs::write("late-frame-emitted", "fixture").unwrap();
        // Force the host to escalate after the late successful result.
        std::thread::sleep(std::time::Duration::from_secs(300));
    }
    if prompt.contains("trailing-frame") {
        emit("unframed trailing output");
    }
    assert!(
        frames.next().is_none(),
        "one invocation must not receive a second prompt"
    );
}
