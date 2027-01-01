use std::{ffi::OsString, path::PathBuf};
use veritas_core::SaveLimit;

#[derive(Debug)]
pub struct Config {
    pub container: bool,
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
    let mut container = false;
    let mut args = args.iter();
    while let Some(flag) = args.next() {
        if flag == "--task-preview" {
            return Err("Remove --task-preview. vk serve starts the app without it.");
        }
        if flag == "--container" && !container {
            container = true;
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
    if container && !cfg!(target_os = "linux") {
        return Err("Container mode requires Linux.");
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
        && !veritas_core::access::valid_host(host)
    {
        return Err(if host.starts_with("http://") {
            "Team access needs HTTPS. Put a private HTTPS proxy in front of VERITAS and set VERITAS_TEAM_HOST to its name only, such as host.example.ts.net."
        } else {
            "Choose an enrolled private team host. Set VERITAS_TEAM_HOST to the name only, such as host.example.ts.net, without https:// or a port."
        });
    }
    let data = PathBuf::from(
        data.or_else(|| env("VERITAS_DATA"))
            .unwrap_or_else(|| ".data".into()),
    );
    if data.as_os_str().is_empty() {
        return Err("Provide a data directory.");
    }
    let port = parse_port(port.or_else(|| env("PORT")))?;
    if container && port == 0 {
        return Err("Choose a fixed port for container mode.");
    }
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
        container,
        data,
        port,
        save_limit,
    })
}

pub fn parse_port(value: Option<OsString>) -> Result<u16, &'static str> {
    value
        .unwrap_or_else(|| "7030".into())
        .to_str()
        .and_then(|v| v.parse().ok())
        .ok_or("Choose a port from 0 to 65535.")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_former_preview_flag_is_refused() {
        let flags = ["--task-preview", "--data", "scratch"].map(OsString::from);
        let refusal = parse(&flags, |_| None).unwrap_err();
        assert!(refusal.starts_with("Remove --task-preview."));
        assert!(parse(&flags[1..], |_| None).is_ok());
    }

    #[test]
    fn a_team_host_must_be_a_private_name() {
        let host = |value: &'static str| {
            parse(&[], move |name| {
                (name == "VERITAS_TEAM_HOST").then(|| value.into())
            })
        };
        assert_eq!(
            host("host.example.ts.net").unwrap().team_host.as_deref(),
            Some("host.example.ts.net")
        );
        assert!(host("https://host.example.ts.net").is_err());
    }

    #[test]
    fn container_is_explicit_and_accepts_only_a_private_team_name() {
        let options = ["--container", "--data", "scratch"].map(OsString::from);
        assert_eq!(parse(&options, |_| None).is_ok(), cfg!(target_os = "linux"));
        assert!(parse(&options, |name| (name == "PORT").then(|| "0".into())).is_err());
        let team = |value: &'static str| {
            parse(&options, move |name| {
                (name == "VERITAS_TEAM_HOST").then(|| value.into())
            })
        };
        assert_eq!(
            team("host.example.ts.net").is_ok(),
            cfg!(target_os = "linux")
        );
        if cfg!(target_os = "linux") {
            // Compose passes an empty value when no team is configured.
            assert_eq!(team("").unwrap().team_host, None);
            let plain = team("http://host.example.ts.net").unwrap_err();
            assert!(plain.starts_with("Team access needs HTTPS."));
            assert!(team("host.example.ts.net:7030").is_err());
            assert!(team("192.168.1.5").is_err());
        }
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
