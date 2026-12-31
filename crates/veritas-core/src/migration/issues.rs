//! Bounded offline Jira, Linear and GitHub importers.
/// The file stays on the caller's device until an explicit reviewed apply.
use std::collections::{HashMap, HashSet};

use uuid::Uuid;

use super::*;

pub const LIMIT: usize = 1024 * 1024;
const MAX_ROWS: usize = 500;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Origin {
    Jira,
    Linear,
    GitHub,
}

impl Origin {
    pub fn parse(text: &str) -> Result<Self, BoardError> {
        match text {
            "jira" => Ok(Self::Jira),
            "linear" => Ok(Self::Linear),
            "github" => Ok(Self::GitHub),
            _ => Err(invalid("Choose an export format.")),
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::Jira => "jira",
            Self::Linear => "linear",
            Self::GitHub => "github",
        }
    }

    fn columns(self) -> [&'static str; 2] {
        match self {
            Self::Jira => ["Issue key", "Summary"],
            Self::Linear => ["ID", "Title"],
            Self::GitHub => ["number", "title"],
        }
    }
}

pub struct Issues {
    pub origin: Origin,
    pub headers: Vec<String>,
    pub defaults: [Option<usize>; 2],
    rows: Vec<Value>,
}

fn finish_cell(
    row: &mut Vec<String>,
    field: &mut String,
    closed: &mut bool,
) -> Result<(), BoardError> {
    if row.len() == 128 {
        return Err(invalid("Use at most 128 columns."));
    }
    row.push(std::mem::take(field));
    *closed = false;
    Ok(())
}

fn csv(text: &str) -> Result<Vec<Vec<String>>, BoardError> {
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut field = String::new();
    let mut quoted = false;
    let mut closed = false;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if quoted {
            if c != '"' {
                field.push(c);
            } else if chars.next_if_eq(&'"').is_some() {
                field.push('"');
            } else {
                quoted = false;
                closed = true;
            }
        } else {
            match c {
                ',' => finish_cell(&mut row, &mut field, &mut closed)?,
                '\r' | '\n' => {
                    if c == '\r' {
                        chars.next_if_eq(&'\n');
                    }
                    finish_cell(&mut row, &mut field, &mut closed)?;
                    if row.len() > 1 || !row[0].trim().is_empty() {
                        rows.push(std::mem::take(&mut row));
                        if rows.len() > MAX_ROWS + 1 {
                            return Err(invalid("Use at most 500 issues."));
                        }
                    } else {
                        row.clear();
                    }
                }
                '"' if field.is_empty() && !closed => quoted = true,
                _ if closed || c == '"' => return Err(invalid("Check CSV quoting.")),
                _ => field.push(c),
            }
        }
    }
    if quoted {
        return Err(invalid("Close the quoted CSV field."));
    }
    if !field.is_empty() || !row.is_empty() || closed {
        finish_cell(&mut row, &mut field, &mut closed)?;
        rows.push(row);
    }
    Ok(rows)
}

pub fn parse(origin: Origin, raw: &[u8]) -> Result<Issues, BoardError> {
    if raw.len() > LIMIT {
        return Err(invalid("Use a file up to 1 MB."));
    }
    let text = std::str::from_utf8(raw).map_err(|_| invalid("Use UTF-8 text."))?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    if text.contains('\0') {
        return Err(invalid("Use UTF-8 text."));
    }
    let columns = origin.columns();
    let (headers, rows) = if origin == Origin::GitHub {
        let data: Value =
            serde_json::from_str(text).map_err(|_| invalid("Check the GitHub JSON syntax."))?;
        (
            columns.map(str::to_owned).to_vec(),
            read_array(&data, "Use a JSON array of issues.")?.to_vec(),
        )
    } else {
        let mut data = csv(text)?.into_iter();
        let headers = data
            .next()
            .filter(|row| row.len() >= 2)
            .ok_or_else(|| invalid("Include a header row and at least two columns."))?;
        (
            headers.iter().map(|h| h.trim().to_owned()).collect(),
            data.map(|row| json!(row)).collect(),
        )
    };
    if !(1..=MAX_ROWS).contains(&rows.len()) {
        return Err(invalid("Include 1 to 500 issues."));
    }
    let defaults = columns.map(|name| {
        headers
            .iter()
            .position(|header| header.to_lowercase() == name.to_lowercase())
    });
    Ok(Issues {
        origin,
        headers,
        defaults,
        rows,
    })
}

fn github_row<'a>(
    row: &'a Value,
    fallback: &str,
) -> Result<(String, String, &'a Value), &'static str> {
    if !row.is_object() {
        return Err("Expected an issue object");
    }
    if row.get("pull_request").is_some()
        || row["__typename"] == "PullRequest"
        || row["isPullRequest"] == true
    {
        return Err("Pull requests are unsupported");
    }
    let n = row["number"]
        .as_i64()
        .filter(|id| (1..=MAX_SAFE).contains(id))
        .ok_or("Invalid issue number")?;
    let scope = ["nameWithOwner", "full_name"]
        .into_iter()
        .find_map(|key| row["repository"].get(key).filter(|value| !value.is_null()))
        .or_else(|| row.get("repository").filter(|value| !value.is_null()))
        .or_else(|| row.get("repository_url").filter(|value| !value.is_null()));
    let repository = scope
        .map_or(Some(fallback), Value::as_str)
        .ok_or("Use owner/repository")?;
    let lower = repository.trim().to_ascii_lowercase();
    let repo = lower
        .strip_prefix("https://api.github.com/repos/")
        .unwrap_or(&lower);
    let name = |value: &str, extra: &[u8]| {
        (1..=100).contains(&value.len())
            && value
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || extra.contains(&b))
    };
    if !repo
        .split_once('/')
        .is_some_and(|(owner, project)| name(owner, b"-") && name(project, b"-._"))
    {
        return Err("Use owner/repository");
    }
    Ok((n.to_string(), repo.to_owned(), &row["title"]))
}

fn issue_row<'a>(
    row: &'a Value,
    issue: &Issues,
    mapping: [usize; 2],
    repo: &str,
) -> Result<(String, String, &'a str), &'static str> {
    let (id, repo, title) = if issue.origin == Origin::GitHub {
        github_row(row, repo)?
    } else {
        if row
            .as_array()
            .is_none_or(|row| row.len() != issue.headers.len())
        {
            return Err("Column count differs from header");
        }
        (
            row[mapping[0]].as_str().unwrap_or("").trim().to_owned(),
            String::new(),
            &row[mapping[1]],
        )
    };
    if id.is_empty() || id.encode_utf16().count() > 128 || id.contains(['\r', '\n']) {
        return Err("Missing or invalid ID");
    }
    let title = pleasant(title)
        .filter(|title| title.encode_utf16().count() <= 500)
        .ok_or("Enter a title of up to 500 characters")?;
    Ok((id, repo, title.trim()))
}

fn identity(project: usize, reference: &Value) -> String {
    json!([
        project,
        reference["origin"],
        reference["repo"],
        reference["externalId"]
    ])
    .to_string()
}

pub fn preview(
    board: &Value,
    project: usize,
    issues: &Issues,
    mapping: [usize; 2],
    repo: &str,
) -> Result<Vec<Value>, BoardError> {
    if pleasant(&board["projects"][project]).is_none()
        || board["archived"]
            .as_array()
            .is_some_and(|rows| rows.contains(&json!(project)))
    {
        return Err(invalid("Choose an active project."));
    }
    if mapping[0] == mapping[1] || mapping.iter().any(|column| *column >= issues.headers.len()) {
        return Err(invalid("Map two different columns."));
    }
    let known: HashMap<_, _> = read_array(&board["tasks"], "Check the destination tasks.")?
        .iter()
        .filter_map(|task| {
            let reference = task.get("importRef")?;
            Some((
                identity(
                    index(&reference["project"]).or_else(|| index(&task["p"]))?,
                    reference,
                ),
                task,
            ))
        })
        .collect();
    let mut seen: HashSet<_> = known.keys().cloned().collect();
    let origin = issues.origin.name();
    Ok(issues.rows.iter().enumerate().map(|(i,row)| {
        match issue_row(row,issues,mapping,repo) {
            Err(message) => json!({"row":i+1,"error":message}),
            Ok((id,repo,title)) => {
                let reference = json!({"origin":origin,"externalId":id,"repo":repo});
                let key = identity(project,&reference);
                let duplicate = !seen.insert(key.clone());
                let mut result = json!({"row":i+1,"ref":reference,"title":title,"duplicate":duplicate});
                if let Some(old) = known.get(&key).filter(|old| index(&old["p"]) == Some(project)
                    && old["bin"] == "" && old["title"] != title && old["importRef"]["title"] != title)
                {
                    result["comparison"] = json!({"task":old["id"],"original":old["importRef"]["title"],
                        "current":old["title"],"conflict":old["title"] != old["importRef"]["title"]});
                }
                result
            }
        }
    }).collect())
}

fn task(id: i64, reference: &Value) -> Value {
    json!({"id":id,"p":reference["project"],"title":reference["title"],"s":0,"owner":-1,
        "reviewer":-1,"type":reference["type"],"minutes":0,"date":"","bin":"",
        "checks":[],"events":[],"importRef":reference})
}

pub fn apply(
    board: &Value,
    project: usize,
    issues: &Issues,
    mapping: [usize; 2],
    repo: &str,
    batch: Uuid,
) -> Result<Value, BoardError> {
    let reviewed = preview(board, project, issues, mapping, repo)?;
    let rows = read_array(&board["tasks"], "Check the destination tasks.")?;
    if rows
        .iter()
        .any(|task| task["importRef"]["batch"] == batch.to_string())
    {
        return Err(invalid("Use a new batch for this import."));
    }
    let mut next_id = max_id(board)?;
    let mut additions = Vec::new();
    let kind = index(&board["order"][0]).unwrap_or(0);
    for row in reviewed
        .into_iter()
        .filter(|row| row.get("error").is_none() && row["duplicate"] != true)
    {
        let mut reference = row["ref"].clone();
        reference["project"] = json!(project);
        reference["batch"] = json!(batch);
        reference["title"] = row["title"].clone();
        reference["type"] = json!(kind);
        additions.push(task(fresh_id(&mut next_id)?, &reference));
    }
    if additions.is_empty() {
        return Err(invalid("No new issues to import."));
    }
    let mut result = board.clone();
    array_mut(&mut result["tasks"], "Check the destination tasks.")?.extend(additions);
    Ok(result)
}

/// Return only untouched tasks that can be archived without breaking links.
/// The caller still applies normal archive rules and binds the board revision.
pub fn rollback_candidates(board: &Value, batch: Uuid, project: usize) -> Vec<i64> {
    let batch = batch.to_string();
    let rows = board["tasks"].as_array().map_or(&[][..], Vec::as_slice);
    let linked: HashSet<_> = rows
        .iter()
        .flat_map(|task| {
            task["links"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|link| link["target"].as_i64())
                .chain(task["parent"].as_i64())
        })
        .collect();
    rows.iter()
        .filter_map(|row| {
            let id = row["id"].as_i64()?;
            let reference = row.get("importRef")?;
            if reference["batch"] != batch
                || index(&reference["project"]) != Some(project)
                || linked.contains(&id)
                || board["archived"]
                    .as_array()
                    .is_some_and(|rows| rows.contains(&row["p"]))
                || *row != task(id, reference)
            {
                return None;
            }
            Some(id)
        })
        .collect()
}
