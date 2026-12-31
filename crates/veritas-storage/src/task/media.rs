//! The same video can belong to multiple tasks. Guides and chapter selections
//! are scoped to the link and the last unlink removes the private bytes.
use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use std::path::Path;

const INVALID: TaskError = TaskError::InvalidInput("Check the recording request.");
const MISSING: TaskError = TaskError::Missing("Recording unavailable.");
const GUIDE: TaskError = TaskError::InvalidInput("Choose the matching guide.json.");
pub(super) const LIMIT: u64 = 1024 * 1024 * 1024;

pub(super) fn initialize(db: &Connection) -> Result<(), TaskError> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS preview_clips(
       id TEXT PRIMARY KEY, type TEXT NOT NULL CHECK(type IN('video/mp4','video/webm')),
       video BLOB NOT NULL CHECK(length(video) BETWEEN 1 AND 4194304)) STRICT;
       CREATE TABLE IF NOT EXISTS preview_clip_links(
       task INTEGER NOT NULL CHECK(task>=0),id TEXT NOT NULL REFERENCES preview_clips(id),
       guide TEXT CHECK(json_valid(guide) OR guide IS NULL),PRIMARY KEY(task,id)) STRICT;
       CREATE INDEX IF NOT EXISTS preview_clip_use ON preview_clip_links(id);
       CREATE TABLE IF NOT EXISTS preview_clip_history(
       actor TEXT NOT NULL REFERENCES preview_accounts(id),action TEXT NOT NULL CHECK(action IN('save','unlink')),
       task INTEGER NOT NULL CHECK(task>=0),id TEXT NOT NULL,at INTEGER NOT NULL) STRICT;
       CREATE TABLE IF NOT EXISTS preview_clip_jobs(
       job TEXT PRIMARY KEY,task INTEGER NOT NULL,id TEXT NOT NULL) STRICT;")?;
    Ok(())
}
pub(super) fn valid_clip(mime: &str, bytes: &[u8]) -> bool {
    match mime {
        "video/mp4" => bytes.get(4..8) == Some(b"ftyp"),
        "video/webm" => bytes.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]),
        _ => false,
    }
}
pub(super) fn guide(value: &Value, id: &str) -> Result<Value, TaskError> {
    fn text(v: &Value, n: usize) -> bool {
        v.as_str()
            .is_some_and(|s| !s.trim().is_empty() && s.encode_utf16().count() <= n)
    }
    if value["version"] != 1
        || value["video"] != id
        || !text(&value["title"], 240)
        || !text(&value["audience"], 240)
    {
        return Err(GUIDE);
    }
    let steps = value["steps"]
        .as_array()
        .filter(|a| (1..=100).contains(&a.len()))
        .ok_or(GUIDE)?;
    let mut times = Vec::new();
    let mut clean = Vec::new();
    for step in steps {
        let t = step["time"]
            .as_f64()
            .filter(|n| (0.0..86400.).contains(n))
            .ok_or(GUIDE)?;
        if times.contains(&t)
            || !["title", "action", "outcome"]
                .iter()
                .all(|k| text(&step[k], 500))
            || step["note"]
                .as_str()
                .is_none_or(|s| s.encode_utf16().count() > 2000)
        {
            return Err(GUIDE);
        }
        times.push(t);
        clean.push(json!({"time":step["time"],"title":step["title"],"action":step["action"],"outcome":step["outcome"],"note":step["note"]}));
    }
    let mut result = json!({"version":1,"video":id,"title":value["title"],"audience":value["audience"],"steps":clean});
    if let Some(start) = value.get("start") {
        if !times.contains(&start.as_f64().ok_or(GUIDE)?) {
            return Err(GUIDE);
        }
        result["start"] = start.clone();
    }
    Ok(result)
}
fn available(db: &Connection, path: &Path) -> Result<u64, TaskError> {
    let used: i64 = db.query_row(
        "SELECT coalesce(sum(length(video)),0) FROM preview_clips",
        [],
        |r| r.get(0),
    )?;
    let info = rustix::fs::statvfs(path).map_err(|_| Error::StoreUnavailable)?;
    let free = info
        .f_bavail
        .saturating_mul(info.f_frsize)
        .saturating_sub(16 * 1024 * 1024);
    Ok(free.min(LIMIT.saturating_sub(used as u64)))
}
fn linked(db: &Connection, task: i64, id: &str) -> Result<Option<Option<String>>, TaskError> {
    Ok(db
        .query_row(
            "SELECT guide FROM preview_clip_links WHERE task=? AND id=?",
            params![task, id],
            |r| r.get(0),
        )
        .optional()?)
}
fn clip_id(input: &Value) -> Result<&str, TaskError> {
    input["id"]
        .as_str()
        .filter(|s| {
            s.len() == 64
                && s.bytes()
                    .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
        })
        .ok_or(INVALID)
}
fn task_id(board: &Value, value: &Value) -> Result<i64, TaskError> {
    let task = value
        .as_i64()
        .filter(|n| (0..=MAX_NUMBER).contains(n))
        .ok_or(INVALID)?;
    board::task_fields(board, task)?;
    Ok(task)
}
pub(super) fn save_clip(
    tx: &Connection,
    directory: &Path,
    task: i64,
    input: &Value,
) -> Result<(String, bool), TaskError> {
    let encoded = input["data"].as_str().ok_or(INVALID)?;
    if encoded.len() > 5_592_408 {
        return Err(TaskError::Board(413, "Choose a video up to 4 MiB.".into()));
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| INVALID)?;
    if bytes.len() > 4194304 {
        return Err(TaskError::Board(413, "Choose a video up to 4 MiB.".into()));
    }
    let mime = input["type"].as_str().ok_or(INVALID)?;
    if !valid_clip(mime, &bytes) {
        return Err(TaskError::InvalidInput("Choose an MP4 or WebM video."));
    }
    let id = format!("{:x}", Sha256::digest(&bytes));
    let material = input
        .get("guide")
        .map(|v| guide(v, &id).map(|v| v.to_string()))
        .transpose()?;
    if !tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM preview_clips WHERE id=?)",
        [&id],
        |r| r.get::<_, bool>(0),
    )? {
        if available(tx, directory)? < bytes.len() as u64 {
            return Err(TaskError::Board(
                507,
                "Free space on the server and try again.".into(),
            ));
        }
        tx.execute(
            "INSERT INTO preview_clips VALUES(?,?,?)",
            params![id, mime, bytes],
        )?;
    }
    let previous = linked(tx, task, &id)?;
    if let Some(Some(prior)) = &previous
        && material.as_ref().is_some_and(|m| m != prior)
    {
        return Err(TaskError::Board(
            409,
            "This recording already has a different guide.".into(),
        ));
    }
    let changed = previous.is_none() || (previous == Some(None) && material.is_some());
    if changed {
        tx.execute(
            "INSERT OR REPLACE INTO preview_clip_links VALUES(?,?,?)",
            params![task, id, material],
        )?;
    }
    Ok((id, changed))
}
impl Store {
    pub fn recording(
        &self,
        actor: Uuid,
        hash: &str,
        now: i64,
        input: &Value,
    ) -> Result<Value, TaskError> {
        let action = input["action"].as_str().ok_or(INVALID)?;
        let allowed: &[&str] = match action {
            "list" => &[],
            "save" => &["data", "type", "guide"],
            "link" => &["id", "source", "start"],
            "play" | "export" | "seek" | "unlink" => &["id"],
            _ => return Err(INVALID),
        };
        if input.as_object().ok_or(INVALID)?.keys().any(|k| {
            !matches!(k.as_str(), "action" | "task" | "workspace") && !allowed.contains(&k.as_str())
        }) {
            return Err(INVALID);
        }
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let write = matches!(action, "save" | "link" | "unlink");
        let tx = db.transaction_with_behavior(if write {
            TransactionBehavior::Immediate
        } else {
            TransactionBehavior::Deferred
        })?;
        let user = session(&tx, hash, now)?
            .filter(|u| u.id == actor)
            .ok_or(TaskError::Unauthenticated)?;
        let workspace: String =
            tx.query_row("SELECT id FROM preview_workspace", [], |r| r.get(0))?;
        if input["workspace"] != workspace {
            return Err(TaskError::Missing("Unknown workspace."));
        }
        let board = records::read(&tx)?.ok_or(TaskError::Missing("Task unavailable."))?;
        let task = task_id(&board, &input["task"])?;
        if action == "list" {
            let mut items = vec![];
            let mut stmt =
                tx.prepare("SELECT id,guide FROM preview_clip_links WHERE task=? ORDER BY rowid")?;
            let mut cursor = stmt.query([task])?;
            while let Some(row) = cursor.next()? {
                let mut item = json!({"task":task,"id":row.get::<_,String>(0)?});
                if let Some(data) = row.get::<_, Option<String>>(1)? {
                    item["guide"] = decode_json(&data)?
                }
                items.push(item);
            }
            return Ok(json!({"available":available(&tx,&self.directory)?,"items":items}));
        }
        if !write {
            let id = clip_id(input)?;
            let (mime,data):(String,Option<Vec<u8>>)=tx.query_row("SELECT type,CASE WHEN ?3 THEN video END FROM preview_clip_links JOIN preview_clips USING(id) WHERE task=?1 AND id=?2",params![task,id,action!="seek"],|r|Ok((r.get(0)?,r.get(1)?))).optional()?.ok_or(MISSING)?;
            return Ok(match data {
                Some(bytes) => json!({"type":mime,"data":STANDARD.encode(bytes)}),
                None => json!({"type":mime,"ok":true}),
            });
        }
        if !matches!(user.role.as_str(), "owner" | "admin" | "member") {
            return Err(TaskError::Denied("You need edit access."));
        }
        let (id, changed) = match action {
            "unlink" => {
                let id = clip_id(input)?;
                let changed = tx.execute(
                    "DELETE FROM preview_clip_links WHERE task=? AND id=?",
                    params![task, id],
                )? > 0;
                if changed {
                    tx.execute("DELETE FROM preview_clips WHERE id=?1 AND NOT EXISTS(SELECT 1 FROM preview_clip_links WHERE id=?1)",[id])?;
                }
                (id.to_string(), changed)
            }
            "link" => {
                let id = clip_id(input)?;
                let source = task_id(&board, &input["source"])?;
                let mut material = linked(&tx, source, id)?
                    .ok_or(MISSING)?
                    .as_deref()
                    .map(decode_json)
                    .transpose()?;
                if let Some(ref mut m) = material {
                    m.as_object_mut().ok_or(GUIDE)?.remove("start");
                    if let Some(start) = input.get("start") {
                        m["start"] = start.clone()
                    }
                    *m = guide(m, id).map_err(|_| TaskError::InvalidInput("Choose a chapter."))?;
                } else if input.get("start").is_some() {
                    return Err(TaskError::InvalidInput("Choose a chapter."));
                }
                let encoded = material.map(|v| v.to_string());
                if let Some(existing) = linked(&tx, task, id)? {
                    if existing != encoded {
                        return Err(TaskError::Board(
                            409,
                            "This task already has a different link. Check the existing guide."
                                .into(),
                        ));
                    }
                    (id.to_string(), false)
                } else {
                    tx.execute(
                        "INSERT INTO preview_clip_links VALUES(?,?,?)",
                        params![task, id, encoded],
                    )?;
                    (id.to_string(), true)
                }
            }
            "save" => save_clip(&tx, &self.directory, task, input)?,
            _ => return Err(INVALID),
        };
        if changed {
            tx.execute(
                "INSERT INTO preview_clip_history VALUES (?,?,?,?,?)",
                params![
                    actor.to_string(),
                    if action == "unlink" { "unlink" } else { "save" },
                    task,
                    id,
                    now
                ],
            )?;
        }
        tx.commit()?;
        Ok(json!({"id":id,"task":task}))
    }
}

pub(super) fn verify(db: &Connection, board: &Value) -> Result<Value, TaskError> {
    let tasks = board["tasks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|t| t["id"].as_i64())
        .collect::<std::collections::HashSet<_>>();
    let mut stmt=db.prepare("SELECT id,type,video,EXISTS(SELECT 1 FROM preview_clip_links l WHERE l.id=c.id) FROM preview_clips c")?;
    let mut rows = stmt.query([])?;
    let mut bytes = 0u64;
    let mut clips = 0;
    while let Some(row) = rows.next()? {
        let data = row.get::<_, Vec<u8>>(2)?;
        bytes += data.len() as u64;
        if bytes > LIMIT
            || !row.get::<_, bool>(3)?
            || !valid_clip(&row.get::<_, String>(1)?, &data)
            || format!("{:x}", Sha256::digest(&data)) != row.get::<_, String>(0)?
        {
            return Err(INVALID);
        }
        clips += 1;
    }
    let mut stmt = db.prepare("SELECT task,id,guide FROM preview_clip_links")?;
    let mut rows = stmt.query([])?;
    let mut links = 0;
    while let Some(row) = rows.next()? {
        if !tasks.contains(&row.get::<_, i64>(0)?) {
            return Err(INVALID);
        }
        if let Some(raw) = row.get::<_, Option<String>>(2)? {
            let doc = decode_json(&raw)?;
            if guide(&doc, &row.get::<_, String>(1)?)? != doc {
                return Err(GUIDE);
            }
        }
        links += 1;
    }
    // Unlink can retire the last copy of a video. Keep its historical receipt
    // bound to the original save even when the bytes no longer exist.
    if db.query_row(
        "SELECT EXISTS(SELECT 1 FROM preview_clip_jobs c
          LEFT JOIN preview_connection_jobs j ON j.id=c.job
          WHERE j.status IS NOT 'succeeded'
             OR json_extract(j.request,'$.action') IS NOT 'demo.record'
             OR json_extract(j.request,'$.fields.task') IS NOT CAST(c.task AS TEXT)
             OR json_extract(j.decision,'$.choice') IS NOT 'approve'
             OR json_extract(j.decision,'$.actor') IS NOT json_extract(j.request,'$.approver')
             OR length(c.id)<>64 OR c.id GLOB '*[^0-9a-f]*'
             OR NOT EXISTS(SELECT 1 FROM preview_clip_history h WHERE h.action='save' AND h.id=c.id AND h.task=c.task))",
        [], |r|r.get::<_,bool>(0)
    )? {return Err(INVALID)}
    let history: i64 = db.query_row("SELECT count(*) FROM preview_clip_history", [], |r| {
        r.get(0)
    })?;
    Ok(json!({"clips":clips,"links":links,"history":history,"bytes":bytes}))
}
