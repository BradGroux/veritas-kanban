use std::{ffi::OsString, path::PathBuf};
use veritas_core::SaveLimit;

#[derive(Debug)]
pub struct Config {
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
    for pair in args.chunks(2) {
        let [flag, value] = pair else {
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
    for key in [
        "VERITAS_ADMIN_KEY",
        "VERITAS_API_KEYS",
        "VERITAS_AUTH_LOCALHOST_BYPASS",
    ] {
        if env(key).is_some_and(|v| !v.is_empty()) {
            return Err("Remove legacy authentication settings before startup.");
        }
    }
    if env("VERITAS_TEAM_HOST").is_some_and(|v| !v.is_empty()) {
        return Err("This native preview does not yet support team hosts.");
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
        data,
        port,
        save_limit,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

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
