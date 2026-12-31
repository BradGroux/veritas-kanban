//! Load only the named fictional assets. Never expose a directory to Chrome.
use super::{archive, player::Fixture};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap, fs::OpenOptions, io::Read, os::unix::fs::OpenOptionsExt, path::Path,
};

const INVALID: &str = "Check the fictional test app manifest and file names.";
const PAGE: &str = "Choose the configured test page and data set.";
const KEYS: [&str; 5] = ["environment", "start", "fixture", "width", "height"];

fn read(path: &Path, max: usize) -> Result<Vec<u8>, String> {
    let mut f = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(|_| INVALID)?;
    let meta = f.metadata().map_err(|_| INVALID)?;
    if !meta.is_file() || meta.len() > max as u64 {
        return Err(INVALID.into());
    }
    let mut bytes = Vec::new();
    (&mut f)
        .take(max as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| INVALID)?;
    let after = f.metadata().map_err(|_| INVALID)?;
    if bytes.len() as u64 != meta.len()
        || after.len() != meta.len()
        || after.modified().ok() != meta.modified().ok()
    {
        return Err(INVALID.into());
    }
    Ok(bytes)
}

fn asset(name: &str) -> bool {
    matches!(name.rsplit_once('.'),Some((stem,"html"|"css"|"js"|"svg"|"png"|"woff2")) if !stem.is_empty())
        && !name.starts_with('.')
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
}

pub(super) fn inspect_config(plan: &Value) -> Result<(), String> {
    let mut copy = plan.clone();
    if copy
        .as_object()
        .is_none_or(|obj| obj.len() != KEYS.len() || KEYS.iter().any(|k| !obj.contains_key(*k)))
    {
        return Err(PAGE.into());
    }
    copy["goal"] = json!("Inspect");
    copy["audience"] = json!("Author");
    copy["steps"] = json!([{"control":"Inspect","expected":"Ready"}]);
    archive::validate_plan(&copy)
}

pub(super) fn load(path: Option<&Path>, plan: Option<&Value>) -> Result<(Fixture, Value), String> {
    let Some(path) = path else {
        if let Some(plan) = plan
            && (plan["fixture"] != "example"
                || plan["environment"] != "local"
                || !matches!(plan["start"].as_str(), Some("project" | "task" | "library")))
        {
            return Err(PAGE.into());
        }
        return Ok((Fixture::Example, Value::Null));
    };
    let doc: Value = serde_json::from_slice(&read(path, 65536)?).map_err(|_| INVALID)?;
    if doc["fictional"] != true || doc["version"] != 1 {
        return Err(INVALID.into());
    }
    let mut config = json!({});
    for key in KEYS {
        config[key] = doc[key].clone();
        if plan.is_some_and(|p| p[key] != doc[key]) {
            return Err(PAGE.into());
        }
    }
    inspect_config(&config)?;
    let entry = doc["entry"]
        .as_str()
        .filter(|s| s.ends_with(".html"))
        .ok_or(INVALID)?;
    let names = doc["files"]
        .as_array()
        .filter(|v| (1..=100).contains(&v.len()))
        .ok_or(INVALID)?;
    let mut files = BTreeMap::new();
    let mut left = 20 * 1024 * 1024;
    for value in names {
        let name = value
            .as_str()
            .filter(|s| asset(s) && !files.contains_key(*s))
            .ok_or(INVALID)?;
        let bytes = read(&path.with_file_name(name), left)?;
        left -= bytes.len();
        files.insert(name.to_owned(), bytes);
    }
    if !files.contains_key(entry) {
        return Err(INVALID.into());
    }
    Ok((
        Fixture::Fictional {
            entry: entry.into(),
            files,
        },
        config,
    ))
}

#[test]
fn explicit_fixture_is_bounded_and_cannot_follow_links() {
    use std::{fs, os::unix::fs::symlink};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("fixture.json");
    let config =
        json!({"environment":"local","fixture":"demo","start":"home","width":640,"height":480});
    let mut doc = config.clone();
    doc.as_object_mut().unwrap().extend(
        json!({"version":1,"fictional":true,"entry":"index.html","files":["index.html"]})
            .as_object()
            .unwrap()
            .clone(),
    );
    let write = |value: &Value| fs::write(&path, value.to_string()).unwrap();
    write(&doc);
    fs::write(dir.path().join("index.html"), "Welcome").unwrap();
    assert!(load(Some(&path), Some(&config)).is_ok());
    for names in [
        json!(["index.html", "../file.js"]),
        json!(["index.html", "index.html"]),
        json!(["index.html", "alias.js"]),
    ] {
        doc["files"] = names;
        write(&doc);
        assert!(load(Some(&path), None).is_err());
    }
    symlink("index.html", dir.path().join("alias.js")).unwrap();
    assert!(load(Some(&path), None).is_err());
}
