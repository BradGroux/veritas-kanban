//! Local owner admission settings. Private requests and replies stay in the
//! attempt store and are never included in the owner control history.
use super::*;
use serde_json::Map;

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS native_provider_controls (
    workspace TEXT PRIMARY KEY REFERENCES preview_workspace(id),
    revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991),
    paused INTEGER NOT NULL CHECK(paused IN (0,1)),
    approve INTEGER NOT NULL DEFAULT 0 CHECK(approve IN (0,1)),
    hard INTEGER NOT NULL CHECK(hard IN (0,1)),
    monthly_limit INTEGER NOT NULL CHECK(monthly_limit BETWEEN 0 AND 1000000),
    profiles TEXT NOT NULL CHECK(json_valid(profiles) AND json_type(profiles)='object')
) STRICT;";

const DENIED: TaskError = TaskError::Denied("Agent controls unavailable.");
pub(super) const CHANGED: &str = "Controls changed. Refresh before saving.";
pub(super) const PAUSED: &str = "Agents paused in Settings → Automation.";
const REQUEST_CHANGED: Error = Error::Conflict("Request changed. Refresh the queue.");

pub(super) fn initialize(tx: &rusqlite::Transaction<'_>) -> Result<(), TaskError> {
    tx.execute_batch(SCHEMA)?;
    if !tx
        .prepare(
            "SELECT 1 FROM pragma_table_info('native_provider_controls') WHERE name='approve'",
        )?
        .exists([])?
    {
        tx.execute_batch("ALTER TABLE native_provider_controls ADD COLUMN approve INTEGER NOT NULL DEFAULT 0 CHECK(approve IN (0,1));")?;
    }
    Ok(())
}

pub(super) fn settings(db: &Connection, workspace: Uuid) -> Result<Value> {
    let stored = db
        .query_row(
            "SELECT revision,paused,approve,hard,monthly_limit,profiles
         FROM native_provider_controls WHERE workspace=?1",
            [workspace.to_string()],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, bool>(1)?,
                    row.get::<_, bool>(2)?,
                    row.get::<_, bool>(3)?,
                    row.get::<_, u32>(4)?,
                    row.get::<_, String>(5)?,
                ))
            },
        )
        .optional()?;
    let (revision, paused, approve, hard, limit, profiles) = match stored {
        Some((revision, paused, approve, hard, limit, profiles)) => (
            revision,
            paused,
            approve,
            hard,
            limit,
            decode_json(&profiles)?,
        ),
        None => (0, false, false, false, 0, json!({})),
    };
    Ok(
        json!({"revision":revision,"paused":paused,"approve":approve,"hard":hard,
              "limit":limit,"profiles":profiles}),
    )
}

/// Use the content-free allowance counter so a restore cannot reset usage.
pub(super) fn used(db: &Connection, claim: &Access<'_>) -> Result<u64> {
    let count: i64 = db.query_row(
        "SELECT coalesce(sum(used),0) FROM native_provider_usage
         WHERE workspace=?1 AND actor=?2 AND billing='actor'
           AND month=strftime('%Y-%m',?3/1000.0,'unixepoch')",
        params![
            claim.workspace.to_string(),
            claim.actor.to_string(),
            claim.now
        ],
        |row| row.get(0),
    )?;
    u64::try_from(count).map_err(|_| crate::Error::InvalidIdentity.into())
}

fn history(db: &Connection, claim: &Access<'_>) -> Result<Vec<Value>> {
    let mut rows = db.prepare(
        "SELECT created,engine,task,status FROM native_provider_attempts
         WHERE workspace=?1 AND actor=?2 AND status<>'queued' AND deadline<9223372036854775807 ORDER BY rowid DESC LIMIT 50",
    )?;
    let entries = rows.query_map(params![claim.workspace.to_string(), claim.actor.to_string()], |row| {
        let status: String = row.get(3)?;
        let status = match status.as_str() {
            "timeout" => "expired",
            "unavailable" => "failed",
            _ => &status,
        };
        // Existing native receipts do not preserve the time of settlement.
        Ok(json!({"started": row.get::<_, i64>(0)?, "ended":null,
                  "engine":row.get::<_, String>(1)?, "task":row.get::<_, Option<i64>>(2)?, "status":status}))
    })?;
    Ok(entries.collect::<rusqlite::Result<_>>()?)
}

fn configure(input: &Value, engines: &[String], next: &mut Value) -> Result<()> {
    let bad = TaskError::InvalidInput("Invalid request.");
    let limit = input["limit"]
        .as_u64()
        .filter(|limit| *limit <= 1_000_000)
        .ok_or(bad.clone())?;
    let hard = input["hard"].as_bool().ok_or(bad.clone())?;
    let approve = input["approve"].as_bool().ok_or(bad.clone())?;
    let profiles: &Map<String, Value> = input["profiles"].as_object().ok_or(bad.clone())?;
    if profiles.len() > engines.len()
        || profiles.iter().any(|(engine, instruction)| {
            !engines.contains(engine)
                || instruction
                    .as_str()
                    .is_none_or(|text| text.encode_utf16().count() > 16_000)
        })
    {
        return Err(bad.into());
    }
    next["approve"] = json!(approve);
    next["limit"] = json!(limit);
    next["hard"] = json!(hard);
    next["profiles"] = input["profiles"].clone();
    Ok(())
}

pub(super) fn still_attached(
    tx: &rusqlite::Transaction<'_>,
    actor: Uuid,
    thread: Uuid,
    task: Option<i64>,
) -> Result<bool> {
    let attached = match task {
        Some(task) => check_task(tx, actor, thread, task).map(|_| true),
        None => linked_task(tx, actor, thread).map(|task| task.is_none()),
    };
    match attached {
        Err(Error::Conflict(_)) => Ok(false),
        result => result,
    }
}

fn waiting(
    tx: &rusqlite::Transaction<'_>,
    claim: &Access<'_>,
    session: &str,
    engines: &[String],
) -> Result<Vec<Value>> {
    let mut awaiting = tx.prepare(
        "SELECT a.attempt,a.engine,a.task,a.thread,p.approved,json_extract(p.payload,'$[#-1].content')
         FROM native_provider_attempts a JOIN native_provider_pending p ON p.request=a.request
         WHERE a.workspace=?1 AND a.actor=?2 AND a.session=?3 AND a.status='queued'
         ORDER BY a.rowid LIMIT 20",
    )?;
    let mut rows = awaiting.query(params![
        claim.workspace.to_string(),
        claim.actor.to_string(),
        session
    ])?;
    let mut items = Vec::new();
    while let Some(row) = rows.next()? {
        let engine: String = row.get(1)?;
        let task: Option<i64> = row.get(2)?;
        let thread = read_uuid(row.get(3)?)?;
        if engines.contains(&engine) && still_attached(tx, claim.actor, thread, task)? {
            items.push(
                json!({"attempt":row.get::<_, String>(0)?,"engine":engine,"task":task,
                "approved":row.get::<_, bool>(4)?,"preview":row.get::<_, String>(5)?}),
            );
        }
    }
    Ok(items)
}

fn decide(
    tx: &rusqlite::Transaction<'_>,
    claim: &Access<'_>,
    session: &str,
    engines: &[String],
    input: &Value,
    approve: bool,
) -> Result<()> {
    let attempt = input["attempt"]
        .as_str()
        .and_then(|value| Uuid::parse_str(value).ok())
        .filter(|id| !id.is_nil())
        .ok_or(TaskError::InvalidInput("Invalid request."))?;
    let (request, engine, thread, task): (String, String, String, Option<i64>) = tx.query_row(
        "SELECT a.request,a.engine,a.thread,a.task FROM native_provider_attempts a
         JOIN native_provider_pending p ON p.request=a.request
         WHERE a.workspace=?1 AND a.actor=?2 AND a.session=?3 AND a.status='queued' AND a.attempt=?4",
        params![claim.workspace.to_string(), claim.actor.to_string(), session, attempt.to_string()],
        |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?)),
    ).optional()?.ok_or(REQUEST_CHANGED)?;
    if !engines.contains(&engine) || !still_attached(tx, claim.actor, read_uuid(thread)?, task)? {
        return Err(REQUEST_CHANGED);
    }
    let changed = if approve {
        tx.execute(
            "UPDATE native_provider_pending SET approved=1 WHERE request=?1 AND approved=0",
            [&request],
        )?
    } else {
        tx.execute("UPDATE native_provider_attempts SET status='cancelled',reply=NULL,notice=NULL,revision=revision+1
                    WHERE request=?1 AND status='queued'", [&request])?
    };
    if changed != 1 {
        return Err(REQUEST_CHANGED);
    }
    identity::touch(tx, claim.hash, claim.now)?;
    Ok(())
}

impl Store {
    pub fn provider_controls(
        &self,
        claim: &Access<'_>,
        input: &Value,
        engines: &[String],
    ) -> Result<Value> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let user = access(&tx, claim)?;
        if user.actor.role != "owner"
            || user.actor.slot != 0
            || engines.is_empty()
            || tx.prepare("SELECT 1 FROM preview_team")?.exists([])?
        {
            return Err(DENIED.into());
        }
        let mut config = settings(&tx, claim.workspace)?;
        let revision = config["revision"]
            .as_i64()
            .ok_or(crate::Error::InvalidIdentity)?;
        match input["action"].as_str() {
            Some("preview") => {
                let engine = input["engine"]
                    .as_str()
                    .filter(|&engine| engines.iter().any(|name| name == engine))
                    .ok_or(Error::Conflict("Provider unavailable."))?;
                let profile = config["profiles"][engine].as_str().unwrap_or_default();
                tx.commit()?;
                return Ok(json!({"revision":revision,"instructions":profile}));
            }
            Some("read") => refresh(&tx, claim.now)?,
            Some(action @ ("configure" | "pause" | "resume")) => {
                if action != "pause" && input["revision"].as_i64() != Some(revision) {
                    return Err(Error::Conflict(CHANGED));
                }
                match action {
                    "configure" => {
                        let old_profiles = config["profiles"].clone();
                        configure(input, engines, &mut config)?;
                        let new_profiles = &config["profiles"];
                        let changed = old_profiles
                            .as_object()
                            .ok_or(crate::Error::InvalidIdentity)?
                            .keys()
                            .chain(engines.iter())
                            .collect::<std::collections::BTreeSet<_>>();
                        let mut cancel = tx.prepare(
                            "UPDATE native_provider_attempts SET status='cancelled',reply=NULL,notice=NULL,revision=revision+1
                             WHERE workspace=?1 AND engine=?2 AND status='queued'",
                        )?;
                        for engine in changed {
                            let old = old_profiles[engine].as_str().unwrap_or_default();
                            let new = new_profiles[engine].as_str().unwrap_or_default();
                            if old != new {
                                cancel.execute(params![claim.workspace.to_string(), engine])?;
                            }
                        }
                    }
                    "pause" => config["paused"] = json!(true),
                    _ => config["paused"] = json!(false),
                }
                config["revision"] = json!(increment(revision)?);
                refresh(&tx, claim.now)?;
                if config["paused"] == true {
                    tx.execute(
                        "UPDATE native_provider_attempts SET status='cancelled',reply=NULL,notice=NULL,revision=revision+1
                         WHERE workspace=?1 AND status='running'",
                        [claim.workspace.to_string()],
                    )?;
                }
                tx.execute(
                    "INSERT INTO native_provider_controls (workspace,revision,paused,approve,hard,monthly_limit,profiles)
                     VALUES (?1,?2,?3,?4,?5,?6,?7)
                     ON CONFLICT(workspace) DO UPDATE SET revision=excluded.revision,paused=excluded.paused,
                         approve=excluded.approve,hard=excluded.hard,monthly_limit=excluded.monthly_limit,profiles=excluded.profiles",
                    params![claim.workspace.to_string(), config["revision"].as_i64(), config["paused"].as_bool(),
                            config["approve"].as_bool(), config["hard"].as_bool(), config["limit"].as_i64(),
                            config["profiles"].to_string()],
                )?;
                identity::touch(&tx, claim.hash, claim.now)?;
            }
            Some(action @ ("approve" | "reject")) => {
                refresh(&tx, claim.now)?;
                decide(
                    &tx,
                    claim,
                    &user.session,
                    engines,
                    input,
                    action == "approve",
                )?;
            }
            _ => return Err(TaskError::InvalidInput("Invalid request.").into()),
        }
        config["used"] = json!(used(&tx, claim)?);
        config["waiting"] = json!(waiting(&tx, claim, &user.session, engines)?);
        config["history"] = json!(history(&tx, claim)?);
        tx.commit()?;
        Ok(config)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_767_225_600_000;
    const HASH: &str = "fixture-control-session";

    fn fixture() -> (tempfile::TempDir, Store, Access<'static>, Vec<String>) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();
        let workspace = store.preview_workspace().unwrap();
        let actor = store
            .preview_setup_with_recovery(
                "operator",
                "Operator",
                "fictional password",
                "fictional recovery",
                HASH,
                NOW,
                NOW + identity::DAY,
            )
            .unwrap()
            .id;
        (
            dir,
            store,
            Access {
                workspace,
                actor,
                hash: HASH,
                now: NOW,
            },
            vec!["My harness".into()],
        )
    }

    fn configuration(revision: i64) -> Value {
        json!({"action":"configure","revision":revision,"approve":false,"hard":true,"limit":2,
               "profiles":{"My harness":"Use plain language"}})
    }

    #[test]
    fn settings_are_revision_bound_and_survive_restart() {
        let (dir, store, claim, engines) = fixture();
        let preview = json!({"action":"preview","engine":"My harness"});
        assert_eq!(
            store.provider_controls(&claim, &preview, &engines),
            Ok(json!({"revision":0,"instructions":""}))
        );
        let request = configuration(0);
        let saved = store.provider_controls(&claim, &request, &engines).unwrap();
        assert_eq!(saved["revision"], 1);
        assert_eq!(saved["hard"], true);
        assert_eq!(saved["limit"], 2);
        assert_eq!(
            store.provider_controls(&claim, &request, &engines),
            Err(Error::Conflict(CHANGED))
        );
        let reopened = Store::open(dir.path()).unwrap();
        assert_eq!(
            reopened.provider_controls(&claim, &preview, &engines),
            Ok(json!({"revision":1,"instructions":"Use plain language"}))
        );
        assert_eq!(
            reopened.provider_controls(&claim, &json!({"action":"read"}), &engines),
            Ok(saved)
        );
    }

    #[test]
    fn portable_restore_omits_profiles_and_requires_owner_resume() {
        let (_dir, store, claim, engines) = fixture();
        store
            .provider_controls(&claim, &configuration(0), &engines)
            .unwrap();
        let copies = tempfile::tempdir().unwrap();
        let archive = copies.path().join("snapshot");
        let target = copies.path().join("restored");
        store.backup(&archive).unwrap();
        assert!(
            !std::fs::read_to_string(&archive)
                .unwrap()
                .contains("Use plain language")
        );
        crate::task::backup::restore(&archive, &target, NOW + 1).unwrap();
        let reopened = Store::open(&target).unwrap();
        let db = reopened
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
            .unwrap();
        let held = settings(&db, claim.workspace).unwrap();
        assert_eq!(held["paused"], true);
        assert_eq!(held["profiles"], json!({}));
        assert_eq!(
            store.provider_profile(&claim, &engines[0]).unwrap().1,
            "Use plain language"
        );
    }

    #[test]
    fn pause_cancels_running_work_without_refund_or_private_history() {
        let (_dir, store, claim, engines) = fixture();
        let request = Uuid::new_v4();
        let launch = Launch {
            request,
            thread: Uuid::new_v4(),
            attempt: Uuid::new_v4(),
            task: None,
            engine: engines[0].clone(),
            mode: "start".into(),
            signature: "a".repeat(64),
            billing: Billing::Actor,
            monthly_limit: 20,
            synthetic: true,
            model_revision: None,
        };
        let (receipt, _) = store.provider_start(&claim, launch).unwrap();
        let key = receipt.lookup(request);
        let paused = store
            .provider_controls(&claim, &json!({"action":"pause"}), &engines)
            .unwrap();
        assert_eq!(paused["paused"], true);
        assert_eq!(paused["used"], 1);
        assert_eq!(
            paused["history"],
            json!([{"started":NOW,"ended":null,"engine":"My harness","task":null,"status":"cancelled"}])
        );
        store
            .provider_complete(
                &claim,
                key,
                Outcome::Completed,
                Some("Late private reply"),
                || Some(()),
            )
            .unwrap();
        let stopped = store.provider_status(&claim, key, false).unwrap();
        assert_eq!(stopped.status, "cancelled");
        assert_eq!(stopped.reply, None);
        assert_eq!(
            store.provider_controls(&claim, &json!({"action":"resume","revision":0}), &engines),
            Err(Error::Conflict(CHANGED))
        );
        let resumed = store
            .provider_controls(&claim, &json!({"action":"resume","revision":1}), &engines)
            .unwrap();
        assert_eq!(resumed["paused"], false);
        assert_eq!(resumed["revision"], 2);
        assert_eq!(resumed["used"], 1);
    }

    #[test]
    fn reads_preserve_idle_and_unknown_attempt_performs_no_write() {
        let (_dir, store, claim, engines) = fixture();
        let db = store
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
            .unwrap();
        let idle = || {
            db.query_row(
                "SELECT idle FROM preview_sessions WHERE digest=?1",
                [HASH],
                |row| row.get::<_, i64>(0),
            )
            .unwrap()
        };
        db.execute(
            "UPDATE preview_sessions SET idle=?1 WHERE digest=?2",
            params![NOW + 60_000, HASH],
        )
        .unwrap();
        let until = idle();
        assert_eq!(
            store.provider_controls(
                &claim,
                &json!({"action":"approve","attempt":Uuid::new_v4()}),
                &engines
            ),
            Err(REQUEST_CHANGED)
        );
        let read = store
            .provider_controls(&claim, &json!({"action":"read"}), &engines)
            .unwrap();
        assert_eq!(read["revision"], 0);
        assert_eq!(idle(), until);
        assert!(
            store
                .provider_controls(&claim, &configuration(0), &engines)
                .is_ok()
        );
        assert!(idle() > until);
        assert_eq!(
            store.provider_controls(&claim, &json!({"action":"read"}), &[]),
            Err(DENIED.into())
        );
    }

    fn queue(db: &Connection, claim: &Access<'_>, engine: &str, task: Option<i64>) -> (Uuid, Uuid) {
        let request = Uuid::new_v4();
        let attempt = Uuid::new_v4();
        db.execute(
            "INSERT INTO native_provider_attempts
             (request,queue,attempt,workspace,actor,session,signature,thread,task,engine,mode,created,deadline,revision,status)
             VALUES (?1,?2,?3,?4,?5,(SELECT id FROM preview_sessions WHERE digest=?6),?7,?8,?9,?10,'start',?11,?12,0,'queued')",
            params![request.to_string(),Uuid::new_v4().to_string(),attempt.to_string(),claim.workspace.to_string(),
                claim.actor.to_string(),claim.hash,"b".repeat(64),Uuid::new_v4().to_string(),task,engine,NOW,NOW+30_000],
        ).unwrap();
        db.execute(
            "INSERT INTO native_provider_pending(request,payload,endpoint) VALUES(?1,?2,?3)",
            params![
                request.to_string(),
                json!([{"role":"user","content":"Fictional held prompt"}]).to_string(),
                "a".repeat(64)
            ],
        )
        .unwrap();
        (request, attempt)
    }

    #[test]
    fn approval_is_one_use_and_private_to_the_submitting_browser() {
        let (dir, store, claim, engines) = fixture();
        let db = store
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
            .unwrap();
        let mut config = configuration(0);
        config["approve"] = json!(true);
        assert_eq!(
            store.provider_controls(&claim, &config, &engines).unwrap()["approve"],
            true
        );
        let (request, attempt) = queue(&db, &claim, &engines[0], None);
        let monitor = || {
            crate::task::providers::rex::monitor_status(&db, &attempt.to_string(), "queued".into())
                .unwrap()
        };
        assert_eq!(monitor(), "permission");
        let (_, foreign_task) = queue(&db, &claim, &engines[0], Some(137));
        db.execute(
            "INSERT INTO preview_sessions(digest,id,actor,credential,idle,expires,client)
             SELECT ?1,?2,actor,credential,idle,expires,client FROM preview_sessions WHERE digest=?3",
            params!["other-controls-browser",Uuid::new_v4().to_string(),claim.hash],
        ).unwrap();
        let sibling = Access {
            hash: "other-controls-browser",
            workspace: claim.workspace,
            actor: claim.actor,
            now: claim.now,
        };
        let read = json!({"action":"read"});
        let selected = json!({"action":"approve","attempt":attempt});
        let current = store.provider_controls(&claim, &read, &engines).unwrap();
        assert_eq!(
            current["waiting"],
            json!([{"attempt":attempt,"engine":"My harness","task":null,
            "preview":"Fictional held prompt","approved":false}])
        );
        assert_eq!(current["history"], json!([]));
        assert_eq!(current["used"], 0);
        assert_eq!(
            store.provider_controls(&sibling, &read, &engines).unwrap()["waiting"],
            json!([])
        );
        assert_eq!(
            store.provider_controls(&sibling, &selected, &engines),
            Err(REQUEST_CHANGED)
        );
        assert_eq!(
            store.provider_controls(
                &claim,
                &json!({"action":"approve","attempt":foreign_task}),
                &engines
            ),
            Err(REQUEST_CHANGED)
        );
        let approved = store
            .provider_controls(&claim, &selected, &engines)
            .unwrap();
        assert_eq!(monitor(), "blocked");
        assert_eq!(approved["waiting"][0]["approved"], true);
        assert_eq!(
            store.provider_controls(&claim, &selected, &engines),
            Err(REQUEST_CHANGED)
        );
        let reopened = Store::open(dir.path()).unwrap();
        assert_eq!(
            reopened.provider_controls(&claim, &read, &engines).unwrap()["waiting"][0]["approved"],
            true
        );
        let cancelled = reopened
            .provider_controls(
                &claim,
                &json!({"action":"reject","attempt":attempt}),
                &engines,
            )
            .unwrap();
        assert_eq!(cancelled["used"], 0);
        assert_eq!(cancelled["waiting"], json!([]));
        assert!(
            !db.prepare("SELECT 1 FROM native_provider_pending WHERE request=?1")
                .unwrap()
                .exists([request.to_string()])
                .unwrap()
        );
    }

    #[test]
    fn changing_one_profile_discards_only_its_queued_payloads() {
        let (_dir, store, claim, mut engines) = fixture();
        engines.push("Veritas".into());
        let db = store
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
            .unwrap();
        store
            .provider_controls(&claim, &configuration(0), &engines)
            .unwrap();
        let (old_request, _) = queue(&db, &claim, "My harness", None);
        let (_, unaffected) = queue(&db, &claim, "Veritas", None);
        let mut config = configuration(1);
        config["limit"] = json!(1);
        assert_eq!(
            store.provider_controls(&claim, &config, &engines).unwrap()["waiting"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        config["revision"] = json!(2);
        config["profiles"]["My harness"] = json!("New instructions");
        let changed = store.provider_controls(&claim, &config, &engines).unwrap();
        assert_eq!(changed["waiting"].as_array().unwrap().len(), 1);
        assert_eq!(changed["waiting"][0]["attempt"], json!(unaffected));
        assert!(
            !db.prepare("SELECT 1 FROM native_provider_pending WHERE request=?1")
                .unwrap()
                .exists([old_request.to_string()])
                .unwrap()
        );
    }
}
