use std::{ffi::OsString, path::PathBuf};
use veritas_core::SaveLimit;

#[derive(Debug)]
pub struct Config {
    pub container: bool,
    pub team_host: Option<String>,
    pub apps: Option<Apps>,
    pub port: u16,
    pub data: PathBuf,
    pub save_limit: SaveLimit,
}

/// The separate address for hosted apps. Off unless its name is set.
#[derive(Debug)]
pub struct Apps {
    pub host: String,
    pub port: u16,
}

fn apps(
    env: impl Fn(&str) -> Option<OsString>,
    main: u16,
    team: Option<&str>,
) -> Result<Option<Apps>, &'static str> {
    // Compose passes an empty value when the address is off.
    let Some(host) = env("VERITAS_APPS_HOST").filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let host = host
        .into_string()
        .ok()
        .filter(|host| veritas_core::access::valid_apps_host(host))
        .ok_or("Set VERITAS_APPS_HOST to the public name only, such as apps.example.com, without https://. Add a port only if it isn't 443.")?;
    if team == Some(host.as_str()) {
        return Err(
            "Give hosted apps their own address. VERITAS_APPS_HOST can't match VERITAS_TEAM_HOST.",
        );
    }
    let port = match env("VERITAS_APPS_PORT").filter(|s| !s.is_empty()) {
        None => 7031,
        Some(value) => value
            .to_str()
            .and_then(|v| v.parse().ok())
            .ok_or("VERITAS_APPS_PORT must be a port from 0 to 65535.")?,
    };
    if port != 0 && port == main {
        return Err("Choose a different port for hosted apps with VERITAS_APPS_PORT.");
    }
    Ok(Some(Apps { host, port }))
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
    let apps = apps(&env, port, team_host.as_deref())?;
    if container && apps.as_ref().is_some_and(|apps| apps.port == 0) {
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
        apps,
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
    fn hosted_apps_stay_off_until_an_owner_names_the_address() {
        let settings = |host: &'static str, port: &'static str| {
            parse(&[], move |name| match name {
                "VERITAS_APPS_HOST" => Some(host.into()),
                "VERITAS_APPS_PORT" => Some(port.into()),
                "VERITAS_TEAM_HOST" => Some("host.example.ts.net".into()),
                _ => None,
            })
        };
        assert!(parse(&[], |_| None).unwrap().apps.is_none());
        assert!(settings("", "7031").unwrap().apps.is_none());
        let apps = settings("apps.example.org", "").unwrap().apps.unwrap();
        assert_eq!((apps.host.as_str(), apps.port), ("apps.example.org", 7031));
        // One machine can serve both names from different ports.
        assert!(settings("host.example.ts.net:8443", "7032").is_ok());
        for (host, port) in [
            ("https://apps.example.org", ""),
            ("host.example.ts.net", ""),
            ("apps.example.org", "7030"),
            ("apps.example.org", "port"),
        ] {
            assert!(settings(host, port).is_err(), "{host} {port}");
        }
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
