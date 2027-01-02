//! Reload operator-controlled invitations together for each transaction.
use super::*;
use std::{
    collections::HashSet, fs::OpenOptions, io::Read, os::unix::fs::OpenOptionsExt, path::Path,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct File {
    version: u8,
    workspace: String,
    reviewers: Vec<Entry>,
    #[serde(default)]
    holds: Vec<Hold>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Hold {
    provider: String,
    identity: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Entry {
    pub profile: Value,
    pub expires: i64,
    pub key_hash: String,
    evidence: String,
}
impl Entry {
    /// A reviewer on another computer. The decision owner sees this path when
    /// choosing who to invite. Each key works only where its reviewer runs.
    pub fn hosted(&self) -> bool {
        self.profile["path"] == "hosted"
    }
}
fn label(s: &str, max: usize) -> bool {
    (1..=max).contains(&s.trim().encode_utf16().count())
}
fn key(v: &Value) -> bool {
    v.as_str().is_some_and(|s| {
        (1..=120).contains(&s.len())
            && s.bytes().enumerate().all(|(i, c)| {
                c.is_ascii_lowercase() || c.is_ascii_digit() || (i > 0 && b"._:-".contains(&c))
            })
    })
}
fn profile(p: &mut Value) -> Option<()> {
    let obj = p.as_object_mut()?;
    if obj.len() != 9 + usize::from(obj.contains_key("estimateCents"))
        || obj.get("role")? != "reviewer"
        || !obj.get("qualified")?.is_boolean()
        || !key(obj.get("id")?)
        || !key(obj.get("identity")?)
        || !(obj.get("operator")?.is_null() || key(obj.get("operator")?))
    {
        return None;
    }
    if let Some(cost) = obj.get("estimateCents") {
        (0..=MAX_NUMBER).contains(&cost.as_i64()?).then_some(())?;
    }
    for name in ["provider", "model", "path", "version"] {
        let v = obj.get_mut(name)?;
        if name == "model" && v.is_null() {
            continue;
        }
        let s = v.as_str()?.trim();
        label(s, 160).then_some(())?;
        *v = json!(s);
    }
    Some(())
}
fn read(path: &Path, workspace: &str, now: i64) -> Option<Vec<Entry>> {
    let f = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .ok()?;
    let meta = f.metadata().ok()?;
    if !meta.is_file() || meta.len() > 65536 {
        return None;
    }
    let mut buf = Vec::new();
    f.take(65537).read_to_end(&mut buf).ok()?;
    if buf.len() > 65536 {
        return None;
    }
    let mut file: File = serde_json::from_slice(&buf).ok()?;
    if file.workspace != workspace
        || file.version != 1
        || file.reviewers.len() > 32
        || file.holds.len() > 128
        || file
            .holds
            .iter()
            .any(|h| !label(&h.provider, 200) || !label(&h.identity, 200))
    {
        return None;
    }
    let mut hashes = HashSet::new();
    let mut ids = HashSet::new();
    for e in &mut file.reviewers {
        profile(&mut e.profile)?;
        if !ids.insert(e.profile["id"].as_str()?.to_owned())
            || !hashes.insert(&e.key_hash)
            || !label(&e.evidence, 240)
            || !(1..=MAX_NUMBER).contains(&e.expires)
            || e.key_hash.len() != 64
            || !e
                .key_hash
                .bytes()
                .all(|c| c.is_ascii_digit() || matches!(c, b'a'..=b'f'))
        {
            return None;
        }
        if file.holds.iter().any(|h| {
            h.provider.trim().to_lowercase()
                == e.profile["provider"]
                    .as_str()
                    .unwrap_or_default()
                    .to_lowercase()
                || e.profile["identity"] == h.identity.trim()
        }) {
            e.profile["qualified"] = json!(false);
        }
    }
    file.reviewers.retain(|e| e.expires > now);
    Some(file.reviewers)
}
pub(super) fn entries(workspace: &str, now: i64) -> Vec<Entry> {
    #[cfg(test)]
    if let Some(entries) =
        TEST_FILE.with(|file| file.borrow().as_ref().map(|p| read(p, workspace, now)))
    {
        return entries.unwrap_or_default();
    }
    std::env::var_os("VERITAS_REVIEWERS")
        .and_then(|p| read(Path::new(&p), workspace, now))
        .unwrap_or_default()
}

#[cfg(test)]
thread_local! {
    static TEST_FILE: std::cell::RefCell<Option<std::path::PathBuf>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
pub(in crate::task) fn with_file<R>(path: &Path, run: impl FnOnce() -> R) -> R {
    struct Restore(Option<std::path::PathBuf>);
    impl Drop for Restore {
        fn drop(&mut self) {
            TEST_FILE.with(|file| file.replace(self.0.take()));
        }
    }
    let _restore = Restore(TEST_FILE.with(|file| file.replace(Some(path.to_owned()))));
    run()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::symlink};

    #[test]
    fn reviewer_file_fails_closed_and_holds_follow_identity_and_provider() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("registry");
        let link = tmp.path().join("link");
        symlink(&path, &link).unwrap();
        let entry = |id: &str, identity: &str, provider: &str, digit: &str| {
            json!({
              "profile":{"id":id,"identity":identity,"provider":provider,"model":null,"operator":null,"path":"local","version":"1","role":"reviewer","qualified":true},
              "keyHash":digit.repeat(64),"expires":9,"evidence":"local fixture"
            })
        };
        let mut doc = json!({"version":1,"workspace":"one",
          "holds":[{"identity":"held","provider":"Example"}],
          "reviewers":[entry("one","held","A","a"),entry("two","other","EXAMPLE","b"),entry("three","good","C","c")]
        });
        let write = |data: &Value| fs::write(&path, data.to_string()).unwrap();
        write(&doc);
        let entries = read(&path, "one", 8).unwrap();
        assert_eq!(
            entries
                .iter()
                .map(|e| e.profile["qualified"] == true)
                .collect::<Vec<_>>(),
            [false, false, true]
        );
        assert!(entries.iter().all(|entry| !entry.hosted()));
        doc["reviewers"][2]["profile"]["path"] = json!("hosted");
        write(&doc);
        assert!(read(&path, "one", 8).unwrap()[2].hosted());
        assert!(read(&path, "one", 9).unwrap().is_empty());
        assert!(read(&path, "two", 8).is_none());
        assert!(read(&link, "one", 8).is_none());
        assert!(read(tmp.path(), "one", 8).is_none());
        doc["reviewers"][1]["keyHash"] = json!("a".repeat(64));
        write(&doc);
        assert!(read(&path, "one", 8).is_none());
        doc["reviewers"][1]["keyHash"] = json!("b".repeat(64));
        doc["reviewers"][1]["profile"]["id"] = json!("one");
        write(&doc);
        assert!(read(&path, "one", 8).is_none());
        fs::write(&path, vec![b' '; 65537]).unwrap();
        assert!(read(&path, "one", 8).is_none());
    }
}
