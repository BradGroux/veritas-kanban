#![forbid(unsafe_code)]

mod config;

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

const HELP: &str =
    "Usage: vk serve [--data DIRECTORY] [--port PORT] [--task-preview]\n       vk --version";

fn main() -> ExitCode {
    let arguments: Vec<_> = env::args_os().skip(1).collect();
    let result = match arguments.as_slice() {
        [flag] if flag == "--version" || flag == "version" => {
            println!("vk {}", env!("CARGO_PKG_VERSION"));
            Ok(())
        }
        [flag] if flag == "--help" || flag == "-h" => {
            println!("{HELP}");
            Ok(())
        }
        [command, flags @ ..] if command == "serve" => {
            config::parse(flags, |name| env::var_os(name)).and_then(start)
        }
        _ => Err(HELP),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(reason) => {
            eprintln!("vk: {reason}");
            ExitCode::FAILURE
        }
    }
}

fn start(config: config::Config) -> Result<(), &'static str> {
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
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, config.port))
        .await
        .map_err(|_| "Cannot bind the local port. Choose another port.")?;
    let address = listener
        .local_addr()
        .map_err(|_| "Cannot read the listening port.")?;
    let store = veritas_storage::Store::open(&config.data).map_err(
        |_| "Cannot open native storage. Use a private directory without earlier workspace files.",
    )?;
    writeln!(io::stdout().lock(), "VERITAS listening at http://{address}")
        .map_err(|_| "Cannot report the listening address.")?;
    veritas_api::serve(
        listener,
        store,
        config.save_limit,
        config.task_preview,
        async move {
            tokio::select! {
                _ = terminate.recv() => {},
                _ = interrupt.recv() => {},
            }
        },
    )
    .await
    .map_err(|_| "The service stopped unexpectedly or could not drain within the time limit.")
}
