//! Every `VERITAS_` environment setting `vk` reads, in one list.
use std::ffi::OsString;

/// Kept equal to the table in docs/v7/rust/SETTINGS.md by a test.
pub const SETTINGS: &[(&str, &str)] = &[
    ("VERITAS_DATA", "Workspace folder. `--data` wins."),
    ("VERITAS_SAVE_MIB", "Largest save, from 8 to 64 MiB."),
    (
        "VERITAS_TEAM_HOST",
        "Enrolled private host name for a team workspace.",
    ),
    (
        "VERITAS_APPS_HOST",
        "Public host name for hosted apps. Turns on their separate address.",
    ),
    (
        "VERITAS_APPS_PORT",
        "Local port for the hosted app address. Default 7031.",
    ),
    (
        "VERITAS_AGENT_TOKEN_FILE",
        "Private file that holds the token for `vk mcp --agent` and `vk agent wake`.",
    ),
    (
        "VERITAS_WAKE_ITEMS",
        "Set by `vk agent wake` for your command: how many items wait.",
    ),
    (
        "VERITAS_LINK_SESSION",
        "Private file that holds the `vk` client session.",
    ),
    ("VERITAS_REVIEWERS", "Review registry file."),
    (
        "VERITAS_GIT_REPOSITORIES",
        "Local repositories allowed as Git evidence.",
    ),
    ("VERITAS_CHROME", "Absolute path to Chrome or Chromium."),
    (
        "VERITAS_CHECKLIST_PY",
        "Installed Python for the reviewed checklist worker.",
    ),
    (
        "VERITAS_DEMO_RUNNER",
        "Set to `1` to allow the demo runner.",
    ),
    (
        "VERITAS_WORKFLOW_AGENT_DAILY_REQUESTS",
        "Daily agent request limit for workflows.",
    ),
    (
        "VERITAS_NATIVE_LOOPBACK_CHAT",
        "Set to `1` to allow model endpoints on this computer.",
    ),
    (
        "VERITAS_NATIVE_LOOPBACK_CA",
        "Certificate file for a local HTTPS model endpoint.",
    ),
    ("VERITAS_MODEL_URL", "Personal Chat model endpoint."),
    ("VERITAS_MODEL_NAME", "Personal Chat model name."),
    ("VERITAS_MODEL_TOKEN", "Personal Chat model credential."),
    ("VERITAS_HARNESS_URL", "Personal harness endpoint."),
    ("VERITAS_HARNESS_NAME", "Personal harness model name."),
    ("VERITAS_HARNESS_TOKEN", "Personal harness credential."),
    ("VERITAS_TEAM_MODEL_URL", "Shared team model endpoint."),
    ("VERITAS_TEAM_MODEL_NAME", "Shared team model name."),
    ("VERITAS_TEAM_MODEL_TOKEN", "Shared team model credential."),
    (
        "VERITAS_TEAM_MODEL_EXTRA_MODELS",
        "More model names on the shared team endpoint.",
    ),
    (
        "VERITAS_TEAM_MODEL_MONTHLY_REQUESTS",
        "Monthly request limit for the shared team model.",
    ),
    (
        "VERITAS_TEAM_PERSONAL_OPENAI",
        "Set to `1` to let members connect their own OpenAI key.",
    ),
    (
        "VERITAS_TEAM_PERSONAL_GEMINI",
        "Set to `1` to let members connect their own Gemini key.",
    ),
    (
        "VERITAS_TEAM_GEMINI_CLOUD_PROJECT",
        "Google Cloud project for members' Gemini keys.",
    ),
    ("VERITAS_TEAM_GOOGLE_CLIENT_ID", "Google sign-in client ID."),
    (
        "VERITAS_TEAM_GOOGLE_CLIENT_SECRET",
        "Google sign-in client secret.",
    ),
    (
        "VERITAS_TEAM_GOOGLE_PROJECT",
        "Google sign-in quota project.",
    ),
    (
        "VERITAS_TEAM_GOOGLE_MODEL",
        "Gemini model for Google sign-in and Gemini keys.",
    ),
    (
        "VERITAS_NATIVE_PI",
        "Set to `1` to allow the local Pi reviewer.",
    ),
    ("VERITAS_NATIVE_PI_EXECUTABLE", "Pi executable path."),
    (
        "VERITAS_NATIVE_PI_SHA256",
        "Approved Pi executable checksum.",
    ),
    ("VERITAS_NATIVE_PI_MODEL", "Pi model."),
    (
        "VERITAS_NATIVE_PI_MODEL_PORT",
        "Local port for the Pi model.",
    ),
    (
        "VERITAS_NATIVE_PI_WORKTREE",
        "Git worktree that Pi may read.",
    ),
    (
        "VERITAS_NATIVE_PI_REVISION",
        "Approved commit of the Pi worktree.",
    ),
    (
        "VERITAS_NATIVE_REX",
        "Set to `1` to allow the local Rex viewer.",
    ),
    ("VERITAS_NATIVE_REX_EXECUTABLE", "Rex executable path."),
    (
        "VERITAS_NATIVE_REX_SHA256",
        "Approved Rex executable checksum.",
    ),
    ("VERITAS_NATIVE_REX_SOCKET", "Rex socket path."),
    (
        "VERITAS_NATIVE_REX_RELAY",
        "`vk` executable that Rex starts for the viewer.",
    ),
    ("VERITAS_NATIVE_REX_WORKTREE", "Git worktree shown in Rex."),
    (
        "VERITAS_NATIVE_REX_REVISION",
        "Approved commit of the Rex worktree.",
    ),
    (
        "VERITAS_ADMIN_KEY",
        "Removed. `vk serve` refuses to start while it is set.",
    ),
    (
        "VERITAS_API_KEYS",
        "Removed. `vk serve` refuses to start while it is set.",
    ),
    (
        "VERITAS_AUTH_LOCALHOST_BYPASS",
        "Removed. `vk serve` refuses to start while it is set.",
    ),
];

/// Names that start with `VERITAS_` but have no effect, often a typing mistake.
/// Returns names only. Values can hold credentials.
pub fn unknown(names: impl Iterator<Item = OsString>) -> Vec<String> {
    let mut found: Vec<_> = names
        .filter_map(|name| name.into_string().ok())
        .filter(|name| name.starts_with("VERITAS_"))
        .filter(|name| !SETTINGS.iter().any(|(known, _)| known == name))
        .filter(|name| !(cfg!(feature = "fixtures") && name.starts_with("VERITAS_SYNTHETIC_")))
        .collect();
    found.sort();
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{collections::BTreeSet, fs, path::Path};

    #[test]
    fn reports_only_unknown_veritas_names() {
        let names = [
            "VERITAS_DATA",
            "VERITAS_DTAA",
            "PATH",
            "VERITAS_SYNTHETIC_CHAT",
        ];
        let found = unknown(names.into_iter().map(OsString::from));
        assert!(found.contains(&"VERITAS_DTAA".to_owned()));
        assert!(!found.contains(&"VERITAS_DATA".to_owned()) && !found.contains(&"PATH".to_owned()));
        assert_eq!(
            found.contains(&"VERITAS_SYNTHETIC_CHAT".to_owned()),
            !cfg!(feature = "fixtures")
        );
    }

    #[test]
    fn the_guide_lists_every_setting() {
        let guide = include_str!("../../../docs/v7/rust/SETTINGS.md");
        let listed: Vec<_> = guide
            .lines()
            .filter(|line| line.starts_with("| `VERITAS_"))
            .collect();
        let expected: Vec<_> = SETTINGS
            .iter()
            .map(|(name, meaning)| format!("| `{name}` | {meaning} |"))
            .collect();
        assert_eq!(listed, expected);
    }

    fn sources(directory: &Path, names: &mut BTreeSet<String>) {
        for entry in fs::read_dir(directory).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                sources(&path, names);
            } else if path.extension().is_some_and(|kind| kind == "rs")
                && !path.ends_with("settings.rs")
            {
                let text = fs::read_to_string(&path).unwrap();
                for part in text.split("\"VERITAS_").skip(1) {
                    let name = part.split('"').next().unwrap();
                    names.insert(format!("VERITAS_{name}"));
                }
            }
        }
    }

    #[test]
    fn every_setting_in_the_source_is_listed() {
        let crates = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        let mut names = BTreeSet::new();
        for entry in fs::read_dir(crates).unwrap() {
            sources(&entry.unwrap().path().join("src"), &mut names);
        }
        assert!(names.contains("VERITAS_DATA"));
        let missing: Vec<_> = names
            .iter()
            .filter(|name| {
                // Skip messages and endpoint names built from a prefix. The others
                // are test only.
                name.bytes()
                    .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
                    && !name.starts_with("VERITAS_CAPACITY_")
                    && !name.starts_with("VERITAS_SYNTHETIC_")
                    && !SETTINGS.iter().any(|(known, _)| known == name)
            })
            .collect();
        assert!(missing.is_empty(), "{missing:?}");
    }
}
