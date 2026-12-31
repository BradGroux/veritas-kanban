use std::{ffi::OsString, path::PathBuf};
use veritas_core::SaveLimit;

#[derive(Debug)]
pub struct Config {
    pub task_preview: bool,
    pub team_host: Option<String>,
    pub port: u16,
    pub data: PathBuf,
    pub save_limit: SaveLimit,
}

pub fn parse(
    args: &[OsString],
    env: impl Fn(&str) -> Option<OsString>,
) -> Result<Config, &'static str> {
    let mut port = None;
    let mut data = None;
    let mut task_preview = false;
    let mut args = args.iter();
    while let Some(flag) = args.next() {
        if flag == "--task-preview" && !task_preview {
            task_preview = true;
            continue;
        }
        let Some(value) = args.next() else {
            return Err("Missing option value.");
        };
        if value.is_empty() || value.as_encoded_bytes().starts_with(b"--") {
            return Err("Missing option value.");
        }
        match flag.to_str() {
            Some("--port") if port.is_none() => port = Some(value.clone()),
            Some("--data") if data.is_none() => data = Some(value.clone()),
            _ => return Err("Unknown or repeated option. Run vk --help."),
        }
    }
    if task_preview && data.is_none() {
        return Err("Choose an isolated --data directory for the task preview.");
    }
    for key in [
        "VERITAS_ADMIN_KEY",
        "VERITAS_API_KEYS",
        "VERITAS_AUTH_LOCALHOST_BYPASS",
    ] {
        if env(key).is_some_and(|v| !v.is_empty()) {
            return Err("Remove legacy authentication settings before startup.");
        }
    }
    let team_host = env("VERITAS_TEAM_HOST")
        .filter(|s| !s.is_empty())
        .map(|s| s.into_string().map_err(|_| "Invalid private team host."))
        .transpose()?;
    if let Some(host) = &team_host
        && (!task_preview || !veritas_core::access::valid_host(host))
    {
        return Err("Choose an enrolled private team host and explicit task preview.");
    }
    let data = PathBuf::from(
        data.or_else(|| env("VERITAS_DATA"))
            .unwrap_or_else(|| ".data".into()),
    );
    if data.as_os_str().is_empty() {
        return Err("Provide a data directory.");
    }
    let port = port
        .or_else(|| env("PORT"))
        .unwrap_or_else(|| "7030".into());
    let port = port
        .to_str()
        .and_then(|v| v.parse().ok())
        .ok_or("Choose a port from 0 to 65535.")?;
    let save_limit = match env("VERITAS_SAVE_MIB") {
        None => SaveLimit::DEFAULT,
        Some(raw) => raw
            .to_str()
            .and_then(|s| s.parse().ok())
            .and_then(SaveLimit::from_mib)
            .ok_or("VERITAS_SAVE_MIB must be an integer from 8 to 64.")?,
    };
    Ok(Config {
        team_host,
        task_preview,
        data,
        port,
        save_limit,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_needs_explicit_storage() {
        let flags = ["--task-preview", "--data", "scratch"].map(OsString::from);
        assert!(parse(&flags[..1], |_| Some("ignored".into())).is_err());
        assert!(parse(&flags, |_| None).unwrap().task_preview);
    }

    #[test]
    fn defaults_and_overrides() {
        let defaults = parse(&[], |_| None).unwrap();
        assert_eq!(defaults.port, 7030);
        assert_eq!(defaults.data, PathBuf::from(".data"));
        assert_eq!(defaults.save_limit.bytes(), 8 << 20);
        let flags = ["--data", "work", "--port", "0"].map(OsString::from);
        let overridden = parse(&flags, |k| match k {
            "PORT" | "VERITAS_DATA" => Some("ignored".into()),
            "VERITAS_SAVE_MIB" => Some("64".into()),
            _ => None,
        })
        .unwrap();
        assert_eq!(overridden.port, 0);
        assert_eq!(overridden.data, PathBuf::from("work"));
        assert_eq!(overridden.save_limit.bytes(), 64 << 20);
    }

    #[test]
    fn invalid_configuration_never_echoes_input() {
        for bad in [
            vec!["--data"],
            vec!["--port", "65536"],
            vec!["--data", "--port"],
            vec!["--data", "private", "--data", "other"],
            vec!["--private", "value"],
        ] {
            let flags = bad.into_iter().map(OsString::from).collect::<Vec<_>>();
            assert!(!parse(&flags, |_| None).unwrap_err().contains("private"));
        }
    }
}
