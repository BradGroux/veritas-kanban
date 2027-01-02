//! A fingerprint of every audit entry, kept outside the server.
//!
//! Triggers stop VERITAS from changing history. They can't stop someone who can
//! write to the database file. Comparing with an earlier digest shows it.
use std::{
    collections::BTreeMap,
    fs::File,
    io::{BufWriter, Read, Write},
    path::Path,
};

use rusqlite::{Connection, OpenFlags, types::ValueRef};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use crate::{Store, task::TaskError};

#[cfg(test)]
mod tests;

const FORMAT: &str = "veritas-audit-digest";
const INVALID: TaskError = TaskError::InvalidInput("This is not a complete audit digest.");
const FAILED: TaskError = TaskError::InvalidInput("Cannot save or read this audit digest.");
const EXISTS: TaskError = TaskError::InvalidInput("Choose a new destination.");
const OTHER: TaskError = TaskError::InvalidInput("This digest belongs to another workspace.");
const LISTED: usize = 100;

// The name in reports, every recorded column, and whether the entry must stay
// when an owner limits history.
const HISTORY: [(&str, &str); 3] = [
    (
        "access",
        "SELECT a.seq,a.action IN ('setup','restore','retention'),
                a.actor,a.action,a.target,a.at,i.original_id
         FROM identity_audit a LEFT JOIN import_audit i ON i.seq=a.seq ORDER BY a.seq",
    ),
    (
        "tasks",
        "SELECT j.seq,0,j.task,j.revision,j.actor,j.at,j.created,j.delta,j.origin,g.id,g.name
         FROM journal j LEFT JOIN agent_entries e ON e.kind='task' AND e.entry=j.seq
         LEFT JOIN agents g ON g.id=e.agent ORDER BY j.seq",
    ),
    (
        "messages",
        "SELECT m.seq,1,m.actor,m.request,m.project,m.task,m.body,m.at,g.id,g.name
         FROM room_messages m LEFT JOIN agent_entries e ON e.kind='comment' AND e.entry=m.seq
         LEFT JOIN agents g ON g.id=e.agent ORDER BY m.seq",
    ),
];

#[derive(Clone, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    number: i64,
    sha256: String,
    keep: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Saved {
    format: String,
    version: u8,
    workspace: String,
    created: i64,
    history: BTreeMap<String, Vec<Entry>>,
}

fn entries(db: &Connection, sql: &str) -> Result<Vec<Entry>, TaskError> {
    let mut statement = db.prepare(sql)?;
    let columns = statement.column_count();
    let mut rows = statement.query([])?;
    let mut found = Vec::new();
    while let Some(row) = rows.next()? {
        let mut hash = Sha256::new();
        for column in 0..columns {
            // Type and length keep neighboring columns apart.
            let (kind, bytes) = match row.get_ref(column)? {
                ValueRef::Null => (0, Vec::new()),
                ValueRef::Integer(value) => (1, value.to_be_bytes().to_vec()),
                ValueRef::Real(value) => (2, value.to_be_bytes().to_vec()),
                ValueRef::Text(value) => (3, value.to_vec()),
                ValueRef::Blob(value) => (4, value.to_vec()),
            };
            hash.update([kind]);
            hash.update((bytes.len() as u64).to_be_bytes());
            hash.update(bytes);
        }
        found.push(Entry {
            number: row.get(0)?,
            sha256: format!("{:x}", hash.finalize()),
            keep: row.get(1)?,
        });
    }
    Ok(found)
}

fn read(path: &Path) -> Result<(Saved, String), TaskError> {
    let mut bytes = Vec::new();
    File::open(path)
        .and_then(|mut file| file.read_to_end(&mut bytes))
        .map_err(|_| FAILED)?;
    let saved: Saved = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
    let ordered = |list: &Vec<Entry>| list.windows(2).all(|pair| pair[0].number < pair[1].number);
    if saved.format != FORMAT
        || saved.version != 1
        || saved.history.len() != HISTORY.len()
        || HISTORY
            .iter()
            .any(|(name, _)| !saved.history.get(*name).is_some_and(ordered))
    {
        return Err(INVALID);
    }
    Ok((saved, format!("{:x}", Sha256::digest(&bytes))))
}

impl Store {
    /// Save a private digest of the audit history to a new file.
    pub fn audit_digest(&self, path: &Path, now: i64) -> Result<Value, TaskError> {
        let parent = match path.parent().ok_or(FAILED)? {
            parent if parent.as_os_str().is_empty() => Path::new("."),
            parent => parent,
        };
        if path.symlink_metadata().is_ok() {
            return Err(EXISTS);
        }
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        let mut history = BTreeMap::new();
        for (name, sql) in HISTORY {
            history.insert(name.to_owned(), entries(&tx, sql)?);
        }
        let saved = Saved {
            format: FORMAT.into(),
            version: 1,
            workspace: tx.query_row("SELECT id FROM workspace", [], |row| row.get(0))?,
            created: now,
            history,
        };
        tx.commit()?;
        // The temporary file is readable by this account only.
        let stage = tempfile::NamedTempFile::new_in(parent).map_err(|_| FAILED)?;
        let mut out = BufWriter::new(stage.as_file());
        serde_json::to_writer(&mut out, &saved).map_err(|_| FAILED)?;
        out.flush().map_err(|_| FAILED)?;
        drop(out);
        stage.as_file().sync_all().map_err(|_| FAILED)?;
        let (_, sha256) = read(stage.path())?;
        stage.persist_noclobber(path).map_err(|_| FAILED)?;
        File::open(parent)
            .and_then(|folder| folder.sync_all())
            .map_err(|_| FAILED)?;
        let counts: BTreeMap<_, _> = saved
            .history
            .iter()
            .map(|(name, list)| (name, list.len()))
            .collect();
        Ok(json!({"workspace":saved.workspace,"created":now,"sha256":sha256,"entries":counts}))
    }

    /// Compare the live audit history with an earlier digest.
    pub fn compare_audit(&self, path: &Path) -> Result<Value, TaskError> {
        let (saved, sha256) = read(path)?;
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        let workspace: String = tx.query_row("SELECT id FROM workspace", [], |row| row.get(0))?;
        if workspace != saved.workspace {
            return Err(OTHER);
        }
        // Cleanup removes old entries only after an owner's choice, and that
        // choice always stays in the access history.
        let limit = |column: &str| -> Result<i64, TaskError> {
            Ok(tx.query_row(
                &format!(
                    "SELECT coalesce((SELECT {column} FROM retention
                       WHERE EXISTS(SELECT 1 FROM identity_audit WHERE action='retention')),0)"
                ),
                [],
                |row| row.get(0),
            )?)
        };
        let limits = [limit("audit")?, limit("journal")?, 0];
        let mut matches = true;
        let mut report = serde_json::Map::new();
        for ((name, sql), limit) in HISTORY.into_iter().zip(limits) {
            let before = &saved.history[name];
            let last = before.last().map_or(0, |entry| entry.number);
            let mut live: BTreeMap<_, _> = entries(&tx, sql)?
                .into_iter()
                .map(|entry| (entry.number, entry.sha256))
                .collect();
            let (mut changed, mut missing, mut same, mut expired) = (vec![], vec![], 0, 0);
            for entry in before {
                match live.remove(&entry.number) {
                    Some(hash) if hash == entry.sha256 => same += 1,
                    Some(_) => changed.push(entry.number),
                    None if !entry.keep && entry.number <= limit => expired += 1,
                    None => missing.push(entry.number),
                }
            }
            let newer = live.split_off(&(last + 1)).len();
            let added: Vec<_> = live.into_keys().collect();
            matches &= changed.is_empty() && missing.is_empty() && added.is_empty();
            let list = |all: Vec<i64>| json!({"count":all.len(),"entries":all.into_iter().take(LISTED).collect::<Vec<_>>()});
            report.insert(
                name.into(),
                json!({"same":same,"changed":list(changed),"missing":list(missing),
                    "added":list(added),"expired":expired,"newer":newer}),
            );
        }
        tx.commit()?;
        Ok(
            json!({"matches":matches,"workspace":workspace,"digestCreated":saved.created,
            "digestSha256":sha256,"history":report}),
        )
    }
}
