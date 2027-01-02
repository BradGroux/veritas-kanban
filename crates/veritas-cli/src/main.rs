#![forbid(unsafe_code)]

mod audit;
mod backup;
mod client;
mod coding;
mod compare_agents;
mod config;
mod demo_capture;
mod extract;
mod health;
mod migration;
mod rehearse;
mod settings;
mod studio;
mod team;

use std::{
    env,
    io::{self, Write},
    net::Ipv4Addr,
    process::ExitCode,
    time::Duration,
};
use tokio::{
    net::TcpListener,
    runtime::Builder,
    signal::unix::{SignalKind, signal},
};

const HELP: &str = "Usage: vk serve [--data DIRECTORY] [--port PORT] [--container]\n       vk health\n       vk plan-team DIRECTORY HOST NAME USER\n       vk enroll-team DIRECTORY HOST NAME USER WORKSPACE_ID\n       vk backup FILE\n       vk extract FILE\n       vk compare-agents FILE\n       vk rehearse FILE [--confirm KEY]\n       vk studio [MANIFEST]\n       vk demo-capture review|skills light|dark\n       vk migration --help\n       vk verify FILE\n       vk audit digest NEW_FILE | audit compare FILE\n       vk restore FILE NEW_DIRECTORY [--authority-from STOPPED_SOURCE_COPY | --model-approvals-from STOPPED_SOURCE_COPY]\n       vk reset USER\n       vk worker stdio\n       vk worker once --stdin\n       vk worker serve REPOSITORY SCRATCH < CONNECTION.json\n       vk worker coding help\n       vk operator backup|verify|restore|audit|plan-team|enroll-team|reset|check-tailnet [ARGS]\n       vk status | diagnostics | run | migrate --help\n       vk login USER | logout | api [NAME [--stdin | key=value ...]]\n       vk list | show ID | read RESOURCE | preview-plan ID\n       vk initialize | create | archive | restore | backlog | board | replace | apply-plan | undo-plan\n       vk update ID REVISION VERSION [UUID] | links ID | assignments ID\n       vk add|remove ID KIND TARGET REVISION VERSION [UUID]\n       vk assign ID REVISION VERSION PATCH [UUID]\n       vk mcp [--tasks] [--assignments]\n       vk mcp --agent\n       vk agent wake -- COMMAND [ARGS]\n       vk --version\nSet VERITAS_LINK_SESSION to a private path and pipe passwords and JSON on stdin.";

fn main() -> ExitCode {
    let mut arguments: Vec<_> = env::args_os().skip(1).collect();
    if matches!(arguments.as_slice(), [command] if command == "__pi-peer") {
        return if veritas_api::supervise_pi_peer() {
            ExitCode::SUCCESS
        } else {
            ExitCode::FAILURE
        };
    }
    if arguments.first().is_some_and(|arg| arg == "operator") {
        arguments.remove(0);
        if !matches!(
            arguments.first().and_then(|v| v.to_str()),
            Some(
                "backup"
                    | "verify"
                    | "restore"
                    | "audit"
                    | "plan-team"
                    | "enroll-team"
                    | "reset"
                    | "check-tailnet"
            )
        ) || arguments.len() < 2 && arguments.first().is_none_or(|arg| arg != "check-tailnet")
        {
            return report(Err(HELP));
        }
    }
    let result = match arguments.as_slice() {
        [] => {
            println!("{HELP}");
            Ok(())
        }
        [cmd] if cmd == "help" => {
            println!("{HELP}");
            Ok(())
        }
        [cmd] if cmd == "health" => config::parse_port(env::var_os("PORT")).and_then(health::check),
        [cmd] if cmd == "check-tailnet" => {
            let port = env::var("PORT")
                .unwrap_or_else(|_| "7030".into())
                .parse::<u16>();
            match port {
                Ok(port) if port > 0 => Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .map_err(|_| "Runtime unavailable.")
                    .map(|runtime| {
                        println!("{}", runtime.block_on(veritas_api::tailnet_status(port)))
                    }),
                _ => Err("Invalid port."),
            }
        }
        [cmd] if cmd == "restore" => return client::main(&arguments),
        [flag] if flag == "--version" || flag == "version" => {
            println!("vk {}", env!("CARGO_PKG_VERSION"));
            Ok(())
        }
        [flag] if flag == "--help" || flag == "-h" => {
            println!("{HELP}");
            Ok(())
        }
        [command, rest @ ..] if command == "rehearse" => return report(rehearse::run(rest)),
        [command, rest @ ..] if command == "studio" => return report(studio::run(rest)),
        [command, rest @ ..] if command == "demo-capture" => {
            return report(demo_capture::run(rest));
        }
        [command, rest @ ..] if command == "compare-agents" => {
            return report(compare_agents::run(rest));
        }
        [command, rest @ ..] if command == "extract" => return report(extract::run(rest)),
        [command, rest @ ..] if command == "migration" || command == "migrate" => {
            return migration::run(rest).unwrap_or_else(|reason| report(Err(reason)));
        }
        [command, ..] if matches!(command.to_str(), Some("backup" | "verify" | "restore")) => {
            return report(backup::run(&arguments));
        }
        [command, rest @ ..] if command == "audit" => {
            return audit::run(rest).unwrap_or_else(|reason| report(Err(reason)));
        }
        [command, transport, rest @ ..] if command == "worker" && transport == "coding" => {
            return report(coding::run(rest));
        }
        [command, transport] if command == "worker" && transport == "stdio" => {
            veritas_worker::run_stdio(io::stdin().lock(), io::stdout().lock())
                .map_err(|_| "Cannot process worker packet.")
        }
        [command, socket, attempt] if command == "rex-viewer" => Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| "Runtime unavailable.")
            .and_then(|runtime| {
                let attempt = attempt.to_str().ok_or("Invalid viewer attempt.")?;
                runtime.block_on(veritas_api::run_rex_viewer(
                    std::path::Path::new(socket),
                    attempt,
                ))
            }),
        [command, flags @ ..] if command == "serve" => {
            config::parse(flags, |name| env::var_os(name)).and_then(start)
        }
        [command, ..]
            if matches!(
                command.to_str(),
                Some("plan-team" | "enroll-team" | "reset")
            ) =>
        {
            team::run(&arguments)
        }
        _ => return client::main(&arguments),
    };
    report(result)
}

fn report(result: Result<(), impl std::fmt::Display>) -> ExitCode {
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(reason) => {
            eprintln!("vk: {reason}");
            ExitCode::FAILURE
        }
    }
}

fn start(config: config::Config) -> Result<(), &'static str> {
    for name in settings::unknown(env::vars_os().map(|(name, _)| name)) {
        eprintln!("vk: Ignoring unknown setting {name}.");
    }
    // A panic message can quote workspace content. Keep only its location.
    std::panic::set_hook(Box::new(|panic| {
        let place = panic
            .location()
            .map_or_else(|| "unknown".to_owned(), ToString::to_string);
        eprintln!("vk: internal error at {place}");
    }));
    let runtime = Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .map_err(|_| "Cannot start the service runtime.")?;
    let result = runtime.block_on(run(config));
    runtime.shutdown_timeout(Duration::from_secs(1));
    result
}

async fn run(config: config::Config) -> Result<(), &'static str> {
    // Establish signal handlers and bind before creating the workspace.
    let mut terminate = signal(SignalKind::terminate()).map_err(|_| "Cannot watch SIGTERM.")?;
    let mut interrupt = signal(SignalKind::interrupt()).map_err(|_| "Cannot watch SIGINT.")?;
    let ip = if config.container {
        Ipv4Addr::UNSPECIFIED
    } else {
        Ipv4Addr::LOCALHOST
    };
    let listener = TcpListener::bind((ip, config.port))
        .await
        .map_err(|_| "Cannot bind the local port. Choose another port.")?;
    let address = listener
        .local_addr()
        .map_err(|_| "Cannot read the listening port.")?;
    let apps = match config.apps {
        None => None,
        Some(apps) => Some(veritas_api::Apps {
            listener: TcpListener::bind((ip, apps.port)).await.map_err(
                |_| "Cannot bind the hosted app port. Set VERITAS_APPS_PORT to another port.",
            )?,
            host: apps.host,
        }),
    };
    let store =
        veritas_storage::Store::open(&config.data).map_err(veritas_storage::Error::message)?;
    let _lock = store
        .writer_lock()
        .map_err(|_| "Stop the existing workspace writer before starting another one.")?;
    let workspace = store.preview_workspace().map_err(|error| match error {
        veritas_storage::task::TaskError::Storage(error) => error.message(),
        _ => "Cannot initialize the native workspace.",
    })?;
    store
        .provider_interrupt_pending(workspace, 0)
        .map_err(|_| "Cannot reconcile interrupted private provider attempts.")?;
    let team = store
        .registered_team()
        .map_err(|_| "Cannot verify enrollment.")?;
    if team.as_ref().is_some_and(|team| !team.enrolled)
        || config
            .team_host
            .as_ref()
            .is_some_and(|host| team.as_ref().is_none_or(|team| team.host != *host))
    {
        return Err(
            "This workspace isn't enrolled for that team host. Finish vk enroll-team, then set VERITAS_TEAM_HOST to the same host name.",
        );
    }
    let local_url = std::net::SocketAddrV4::new(Ipv4Addr::LOCALHOST, address.port());
    writeln!(
        io::stdout().lock(),
        "VERITAS listening at http://{local_url}"
    )
    .map_err(|_| "Cannot report the listening address.")?;
    if let Some(apps) = &apps {
        let port = apps
            .listener
            .local_addr()
            .map_err(|_| "Cannot read the listening port.")?
            .port();
        writeln!(
            io::stdout().lock(),
            "Hosted apps can connect to https://{} through a proxy to http://127.0.0.1:{port}",
            apps.host
        )
        .map_err(|_| "Cannot report the listening address.")?;
    }
    let shutdown = async move {
        tokio::select! {
            _ = terminate.recv() => {},
            _ = interrupt.recv() => {},
        }
    };
    let team = config.team_host.map(|host| format!("https://{host}"));
    let outcome = if config.container {
        veritas_api::serve_container(listener, store, config.save_limit, team, apps, shutdown).await
    } else {
        veritas_api::serve(listener, store, config.save_limit, team, apps, shutdown).await
    };
    outcome
        .map_err(|_| "The service stopped unexpectedly or could not drain within the time limit.")
}
