//! A reviewed import has one destination and an immutable external identity.
use super::*;
use std::collections::{HashMap, HashSet};

pub(super) fn validate(old: Option<&Value>, board: &Value) -> Result<(), BoardError> {
    let invalid_ref = || invalid("Keep the original import reference.");
    let prior = old
        .into_iter()
        .flat_map(|b| rows(&b["tasks"]))
        .filter_map(|t| Some((id(&t["id"])?, t)))
        .collect::<HashMap<_, _>>();
    let existing = prior
        .values()
        .filter_map(|t| t["importRef"]["batch"].as_str())
        .collect::<HashSet<_>>();
    let mut identities = HashSet::new();
    let mut batches = HashMap::new();
    for row in tasks(board)? {
        let previous = id(&row["id"]).and_then(|id| prior.get(&id));
        if previous.is_some_and(|before| before.get("importRef") != row.get("importRef")) {
            return Err(invalid_ref());
        }
        let Some(reference) = row.get("importRef") else {
            continue;
        };
        let batch = reference["batch"]
            .as_str()
            .filter(|v| v.len() == 36 && uuid::Uuid::parse_str(v).is_ok())
            .ok_or_else(invalid_ref)?;
        let origin = reference["origin"]
            .as_str()
            .filter(|v| matches!(*v, "linear" | "jira" | "github"))
            .ok_or_else(invalid_ref)?;
        let external = reference["externalId"]
            .as_str()
            .filter(|v| !v.is_empty() && *v == v.trim() && v.encode_utf16().count() <= 128)
            .ok_or_else(invalid_ref)?;
        let repo = reference["repo"].as_str().ok_or_else(invalid_ref)?;
        let project = index(&reference["project"]).ok_or_else(invalid_ref)?;
        if reference.as_object().is_none_or(|obj| obj.len() != 7)
            || index(&reference["type"]).is_none()
            || reference["title"]
                .as_str()
                .is_none_or(|t| t.is_empty() || t.encode_utf16().count() > 500)
        {
            return Err(invalid_ref());
        }
        if project >= rows(&board["projects"]).len()
            || previous.is_none()
                && (row["p"] != reference["project"]
                    || rows(&board["archived"]).contains(&row["p"])
                    || row["title"] != reference["title"])
        {
            return Err(invalid("Invalid import destination or title."));
        }
        if origin == "github" {
            let name = |v: &str, extra: &str| {
                (1..=100).contains(&v.len())
                    && v.chars()
                        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || extra.contains(c))
            };
            if !repo
                .split_once('/')
                .is_some_and(|(user, project)| name(user, "-") && name(project, "-._"))
                || external.starts_with('0')
                || !external.bytes().all(|b| b.is_ascii_digit())
            {
                return Err(invalid("Invalid repository scope."));
            }
        } else if !repo.is_empty() {
            return Err(invalid("Invalid repository scope."));
        }
        if previous.is_none() && existing.contains(batch) {
            return Err(invalid("Use a new batch for this import."));
        }
        let group = batches.entry(batch).or_insert((origin, project, 0));
        group.2 += 1;
        if group.0 != origin || group.1 != project || group.2 > 500 {
            return Err(invalid("Invalid import batch."));
        }
        if !identities.insert((project, origin, repo, external)) {
            return Err(invalid("This issue was already imported."));
        }
    }
    Ok(())
}

#[test]
fn batch_size_replay_and_identity_are_checked_independently() {
    let batch = uuid::Uuid::new_v4();
    let task = |i| json!({"id":i,"p":0,"title":"Import","importRef":{"origin":"github","project":0,"type":0,"title":"Import","batch":batch,"repo":"team/work","externalId":format!("{i}")}});
    let mut board = json!({"projects":["Test"],"tasks":(1..=500).map(task).collect::<Vec<_>>()});
    assert!(validate(None, &board).is_ok());
    let prior = board.clone();
    board["tasks"].as_array_mut().unwrap().push(task(501));
    assert!(validate(None, &board).is_err());
    board["tasks"].as_array_mut().unwrap().pop();
    board["tasks"][0]["importRef"]["externalId"] = json!("2");
    assert!(validate(None, &board).is_err());
    board["tasks"][0]["importRef"]["externalId"] = json!("502");
    assert!(validate(Some(&prior), &board).is_err());
    let mut other = task(501);
    other["importRef"]["repo"] = json!("team/other");
    assert!(validate(Some(&prior), &json!({"projects":["Test"],"tasks":[other]})).is_err());
}
