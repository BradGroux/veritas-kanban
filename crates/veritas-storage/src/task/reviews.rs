//! Independent rounds never enter the shared board, journal or event feed.
mod registry;
use super::*;
#[cfg(test)]
pub(super) use registry::with_file as with_registry_file;
use rusqlite::Transaction;
use sha2::{Digest, Sha256};
use veritas_core::{
    board::visible_task,
    review::{self, Context, Update},
};
const INVALID: TaskError = TaskError::InvalidInput("Check this review request.");
const DENIED: TaskError = TaskError::Denied("Review unavailable.");

pub(super) fn initialize(db: &Connection) -> Result<(), TaskError> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS preview_rounds(
      seq INTEGER PRIMARY KEY, workspace TEXT NOT NULL,task INTEGER NOT NULL,id TEXT NOT NULL,
      data TEXT NOT NULL CHECK(json_valid(data) AND json_extract(data,'$.id')=id),
      UNIQUE(workspace,task,id)) STRICT;
      CREATE INDEX IF NOT EXISTS preview_round_list ON preview_rounds(workspace,task,seq);
      CREATE INDEX IF NOT EXISTS preview_round_uuid ON preview_rounds(workspace,id,task);",
    )?;
    Ok(())
}
fn save(db: &Connection, workspace: &str, task: i64, update: Update) -> Result<Value, TaskError> {
    for r in update.rounds {
        db.execute(
            "INSERT INTO preview_rounds(workspace,task,id,data) VALUES(?,?,?,?)
          ON CONFLICT(workspace,task,id) DO UPDATE SET data=excluded.data",
            params![
                workspace,
                task,
                r["id"].as_str().ok_or(INVALID)?,
                r.to_string()
            ],
        )?;
    }
    Ok(update.reply)
}
fn load(
    db: &Connection,
    workspace: &str,
    task: i64,
    id: Option<&str>,
    result: bool,
) -> Result<Option<Value>, TaskError> {
    db.query_row(
        "SELECT data FROM preview_rounds WHERE workspace=?1 AND task=?2
      AND (?3 IS NULL OR id=?3) AND (?4=0 OR json_extract(data,'$.mode')='result')
      ORDER BY seq DESC LIMIT 1",
        params![workspace, task, id, result],
        |r| r.get::<_, String>(0),
    )
    .optional()?
    .as_deref()
    .map(decode_json)
    .transpose()
}

pub(super) struct ReadBinding {
    pub packet: Value,
    pub proof: String,
}

/// Resolve the round before looking at the latest one, so an older native
/// round cannot fall back to trusted stand-alone material.
pub(super) fn read_binding(
    tx: &Transaction<'_>,
    workspace: Uuid,
    project: i64,
    round: Uuid,
    reviewer: (&str, &str, Option<i64>),
    now: i64,
) -> Result<Option<ReadBinding>, TaskError> {
    let (workspace_id, revision) = scope(tx)?;
    if workspace_id != workspace.to_string() {
        return Err(DENIED);
    }
    let round = round.to_string();
    let (count, task): (i64, Option<i64>) = tx.query_row(
        "SELECT count(*),min(task) FROM preview_rounds WHERE workspace=?1 AND id=?2",
        params![workspace_id, round],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let task = match (count, task) {
        (0, _) => return Ok(None),
        (1, Some(task)) => task,
        _ => return Err(DENIED),
    };
    let latest = load(tx, &workspace_id, task, None, false)?.ok_or(DENIED)?;
    if latest["id"] != round {
        return Err(DENIED);
    }
    let board = records::read(tx)?.ok_or(DENIED)?;
    if !rows(&board["tasks"])
        .iter()
        .any(|row| row["id"] == task && row["p"] == project && visible_task(&board, row))
    {
        return Err(DENIED);
    }
    let entries = registry::entries(&workspace_id, now);
    let (identity, model, estimate) = reviewer;
    let entry = entries
        .iter()
        .find(|e| {
            e.profile["qualified"] == true
                && e.profile["identity"] == identity
                && e.profile["model"] == model
                && e.profile["estimateCents"].as_i64() == estimate
                && e.profile["id"]
                    .as_str()
                    .is_some_and(|id| latest["invitations"].get(id).is_some())
        })
        .ok_or(DENIED)?;
    let profiles = entries
        .iter()
        .map(|e| e.profile.clone())
        .collect::<Vec<_>>();
    let accounts = identity::accounts(tx)?
        .iter()
        .map(|a| json!(a))
        .collect::<Vec<_>>();
    let ctx = Context {
        workspace: &workspace_id,
        revision,
        board: &board,
        accounts: &accounts,
        profiles: &profiles,
        actor: "",
        now,
    };
    let principal = invited(&ctx, task, &round, entry)?;
    let mut packet = review::exchange(&ctx, &principal, &latest, None, &mut String::new)?.reply;
    let proof = format!(
        "{:x}",
        Sha256::digest(json!([task, project, entry.key_hash, packet]).to_string())
    );
    packet.as_object_mut().ok_or(INVALID)?.remove("attempt");
    Ok(Some(ReadBinding { packet, proof }))
}

pub(super) fn withdraw(db: &Connection, id: &str) -> Result<(), TaskError> {
    let mut stmt = db.prepare(
        "SELECT seq,data FROM preview_rounds WHERE seq IN (
         SELECT MAX(seq) FROM preview_rounds GROUP BY workspace,task,json_extract(data,'$.mode'))",
    )?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?
        .collect::<Result<Vec<_>, _>>()?;
    for (seq, data) in rows {
        let mut round = decode_json(&data)?;
        review::withdraw_account(&mut round, id);
        let updated = round.to_string();
        if updated != data {
            db.execute(
                "UPDATE preview_rounds SET data=? WHERE seq=?",
                params![updated, seq],
            )?;
        }
    }
    Ok(())
}
fn rows(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
pub(super) fn check(
    db: &Connection,
    old: &Value,
    board: &Value,
    users: &[Actor],
    actor: &str,
    now: i64,
) -> Result<(), TaskError> {
    use std::collections::HashSet;
    let done = rows(&old["tasks"])
        .iter()
        .filter(|t| t["s"] == 3)
        .filter_map(|t| t["id"].as_i64())
        .collect::<HashSet<_>>();
    let events = rows(&board["deliveries"]);
    let mut required = HashSet::new();
    if let Some(event) = events.get(rows(&old["deliveries"]).len())
        && matches!(
            event["kind"].as_str(),
            Some("preview" | "approve" | "confirm" | "sent")
        )
    {
        let plan = events
            .iter()
            .find(|e| e["id"] == event["delivery"])
            .ok_or(INVALID)?;
        required.extend(rows(&plan["items"]).iter().filter_map(|i| i["id"].as_i64()));
    }
    let (workspace, revision) = scope(db)?;
    let accounts = users.iter().map(|a| json!(a)).collect::<Vec<_>>();
    let ctx = Context {
        workspace: &workspace,
        revision,
        board,
        accounts: &accounts,
        actor,
        profiles: &[],
        now,
    };
    for t in rows(&board["tasks"]) {
        let id = t["id"].as_i64().ok_or(INVALID)?;
        if required.contains(&id) || (t["s"] == 3 && !done.contains(&id)) {
            review::check_completion(&ctx, t, load(db, &workspace, id, None, true)?.as_ref())?;
        }
    }
    Ok(())
}
fn scope(db: &Connection) -> Result<(String, i64), TaskError> {
    Ok(
        db.query_row("SELECT id,revision FROM preview_workspace", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })?,
    )
}
pub enum Access<'a> {
    Session { actor: Uuid, hash: &'a str },
    Reviewer { hash: &'a str },
}
impl Store {
    pub fn review_request(
        &self,
        access: Access<'_>,
        input: &Value,
        now: i64,
    ) -> Result<Value, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| match sqlite_error(e) {
                Error::Busy => TaskError::Board(
                    503,
                    "Reviews are busy. Keep this page open and try again in a moment.".into(),
                ),
                other => TaskError::Storage(other),
            })?;
        let (workspace, revision) = scope(&tx)?;
        if input["workspace"] != workspace {
            return Err(INVALID);
        }
        let entries = registry::entries(&workspace, now);
        let profiles = entries
            .iter()
            .map(|e| e.profile.clone())
            .collect::<Vec<_>>();
        let accounts = identity::accounts(&tx)?
            .iter()
            .map(|a| json!(a))
            .collect::<Vec<_>>();
        let board = records::read(&tx)?.unwrap_or(Value::Null);
        let mut ctx = Context {
            workspace: &workspace,
            revision,
            board: &board,
            accounts: &accounts,
            profiles: &profiles,
            actor: "",
            now,
        };
        let result = match access {
            Access::Session { actor, hash } => {
                let member = session(&tx, hash, now)?
                    .filter(|a| a.id == actor)
                    .ok_or(TaskError::Unauthenticated)?;
                if !matches!(
                    member.role.as_str(),
                    "owner" | "admin" | "member" | "reviewer"
                ) {
                    return Err(DENIED);
                }
                identity::touch(&tx, hash, now)?;
                let id = actor.to_string();
                ctx.actor = &id;
                human(&tx, &ctx, input)?
            }
            Access::Reviewer { hash } => {
                let entry = entries
                    .iter()
                    .find(|e| e.key_hash == hash && e.profile["qualified"] == true)
                    .ok_or(DENIED)?;
                agent(&tx, &ctx, input, entry)?
            }
        };
        tx.commit()?;
        Ok(result)
    }
}
fn task_id(input: &Value) -> Result<i64, TaskError> {
    input["task"]
        .as_i64()
        .filter(|n| (0..=MAX_NUMBER).contains(n))
        .ok_or(INVALID)
}
fn agent(
    db: &Connection,
    ctx: &Context,
    input: &Value,
    e: &registry::Entry,
) -> Result<Value, TaskError> {
    let task = task_id(input)?;
    let round = input["round"]
        .as_str()
        .filter(|s| s.len() == 36 && Uuid::parse_str(s).is_ok())
        .ok_or(INVALID)?;
    let reply = input.get("reply");
    if input["version"] != 1
        || input
            .as_object()
            .is_none_or(|v| v.len() != 5 + usize::from(reply.is_some()))
        || !matches!(
            (input["command"].as_str(), reply),
            (Some("read"), None) | (Some("submit"), Some(Value::Object(_)))
        )
    {
        return Err(INVALID);
    }
    let principal = invited(ctx, task, round, e)?;
    let latest = load(db, ctx.workspace, task, None, false)?.ok_or(DENIED)?;
    save(
        db,
        ctx.workspace,
        task,
        review::exchange(ctx, &principal, &latest, reply, &mut || {
            Uuid::new_v4().to_string()
        })?,
    )
}
fn invited<'a>(
    ctx: &Context<'a>,
    task: i64,
    round: &'a str,
    e: &'a registry::Entry,
) -> Result<review::AgentPrincipal<'a>, TaskError> {
    Ok(review::AgentPrincipal {
        workspace: ctx.workspace,
        task,
        round,
        id: e.profile["id"].as_str().ok_or(DENIED)?,
        identity: e.profile["identity"].as_str().ok_or(DENIED)?,
        expires: e.expires,
        registered: Some(&e.profile),
        attempt: None,
    })
}
fn before(input: &Value) -> Result<i64, TaskError> {
    input
        .get("before")
        .map(|n| {
            n.as_i64()
                .filter(|n| (1..=MAX_NUMBER).contains(n))
                .ok_or(INVALID)
        })
        .unwrap_or(Ok(MAX_NUMBER))
}
fn human(db: &Connection, ctx: &Context, input: &Value) -> Result<Value, TaskError> {
    if input["apiVersion"] != 1 {
        return Err(INVALID);
    }
    if input["command"] == "inbox" {
        return inbox(db, ctx, before(input)?);
    }
    let task = task_id(input)?;
    if !rows(&ctx.board["tasks"])
        .iter()
        .any(|t| t["id"] == task && visible_task(ctx.board, t))
    {
        return Err(DENIED);
    }
    if input["command"] == "history" {
        let mut stmt=db.prepare("SELECT seq,data FROM preview_rounds r WHERE workspace=?1 AND task=?2 AND seq<?3 AND
        (json_extract(data,'$.owner')=?4 OR EXISTS (SELECT 1 FROM json_each(r.data,'$.seats') WHERE value=?4))
        ORDER BY seq DESC LIMIT 20")?;
        let mut cursor = stmt.query(params![ctx.workspace, task, before(input)?, ctx.actor])?;
        let mut list = vec![];
        while let Some(r) = cursor.next()? {
            let round = decode_json(&r.get::<_, String>(1)?)?;
            if let Some(entry) = review::history_entry(&round, ctx.actor, r.get(0)?) {
                list.push(entry)
            }
        }
        return Ok(Value::Array(list));
    }
    let latest = load(db, ctx.workspace, task, None, false)?;
    let selected = if input["command"] == "read"
        && let Some(id) = input["id"].as_str()
    {
        load(db, ctx.workspace, task, Some(id), false)?
    } else {
        None
    };
    save(
        db,
        ctx.workspace,
        task,
        review::command(ctx, input, latest.as_ref(), selected.as_ref(), &mut || {
            Uuid::new_v4().to_string()
        })?,
    )
}
fn inbox(db: &Connection, ctx: &Context, before: i64) -> Result<Value, TaskError> {
    // Select latest before applying the cursor so older pages cannot revive superseded requests.
    let mut stmt=db.prepare("SELECT seq,task FROM preview_rounds r WHERE workspace=?1 AND seq<?2 AND
        seq=(SELECT MAX(seq) FROM preview_rounds WHERE workspace=r.workspace AND task=r.task)
        AND json_extract(data,'$.decision') IS NULL
        AND (json_extract(data,'$.owner')=?3 OR EXISTS (SELECT 1 FROM json_each(r.data,'$.seats') WHERE value=?3))
        ORDER BY seq DESC LIMIT 26")?;
    let rows = stmt
        .query_map(params![ctx.workspace, before, ctx.actor], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut entries = vec![];
    for &(_, task) in rows.iter().take(25) {
        let latest = load(db, ctx.workspace, task, None, false)?.ok_or(INVALID)?;
        let item = save(
            db,
            ctx.workspace,
            task,
            review::inbox_entry(ctx, task, &latest)?,
        )?;
        if !item.is_null() {
            entries.push(item)
        }
    }
    let mut result = json!({"entries":entries});
    if rows.len() > 25 {
        result["next"] = json!(rows[24].0)
    }
    Ok(result)
}
