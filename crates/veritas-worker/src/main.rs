use std::{io, process::ExitCode};

fn main() -> ExitCode {
    if std::env::args_os().len() == 1
        && veritas_worker::run_stdio(io::stdin().lock(), io::stdout().lock()).is_ok()
    {
        ExitCode::SUCCESS
    } else {
        eprintln!("Worker request unavailable.");
        ExitCode::FAILURE
    }
}
