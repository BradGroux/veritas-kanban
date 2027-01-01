//! Local owner admission settings. Private requests and replies stay in the
//! attempt store and are never included in the owner control history.
use super::*;
use serde_json::Map;

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS native_provider_controls (
    workspace TEXT PRIMARY KEY REFERENCES preview_workspace(id),
    revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991),
    paused INTEGER NOT NULL CHECK(paused IN (0,1)),
    hard INTEGER NOT NULL CHECK(hard IN (0,1)),
    monthly_limit INTEGER NOT NULL CHECK(monthly_limit BETWEEN 0 AND 1000000),
    profiles TEXT NOT NULL CHECK(json_valid(profiles) AND json_type(profiles)='object')
) STRICT;";

const DENIED: TaskError = TaskError::Denied("Agent controls unavailable.");
pub(super) const CHANGED: &str = "Controls changed. Refresh before saving.";
pub(super) const PAUSED: &str = "Agents paused in Settings → Automation.";
const APPROVAL_UNAVAILABLE: &str = "Held agent approvals are unavailable.";

pub(super) fn settings(db: &Connection, workspace: Uuid) -> Result<Value> {
    let stored = db
        .query_row(
            "SELECT revision,paused,hard,monthly_limit,profiles
         FROM native_provider_controls WHERE workspace=?1",
            [workspace.to_string()],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, bool>(1)?,
                    row.get::<_, bool>(2)?,
                    row.get::<_, u32>(3)?,
                    row.get::<_, String>(4)?,
                ))
            },
        )
        .optional()?;
    let (revision, paused, hard, limit, profiles) = match stored {
        Some((revision, paused, hard, limit, profiles)) => {
            (revision, paused, hard, limit, decode_json(&profiles)?)
        }
        None => (0, false, false, 0, json!({})),
    };
    Ok(
        json!({"revision":revision,"paused":paused,"approve":false,"hard":hard,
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
         WHERE workspace=?1 AND actor=?2 ORDER BY rowid DESC LIMIT 50",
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
    if approve {
        return Err(Error::Conflict(APPROVAL_UNAVAILABLE));
    }
    next["limit"] = json!(limit);
    next["hard"] = json!(hard);
    next["profiles"] = input["profiles"].clone();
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
                    "configure" => configure(input, engines, &mut config)?,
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
                    "INSERT INTO native_provider_controls (workspace,revision,paused,hard,monthly_limit,profiles)
                     VALUES (?1,?2,?3,?4,?5,?6)
                     ON CONFLICT(workspace) DO UPDATE SET revision=excluded.revision,paused=excluded.paused,
                         hard=excluded.hard,monthly_limit=excluded.monthly_limit,profiles=excluded.profiles",
                    params![claim.workspace.to_string(), config["revision"].as_i64(), config["paused"].as_bool(),
                            config["hard"].as_bool(), config["limit"].as_i64(), config["profiles"].to_string()],
                )?;
                identity::touch(&tx, claim.hash, claim.now)?;
            }
            Some("approve" | "reject") => return Err(Error::Conflict(APPROVAL_UNAVAILABLE)),
            _ => return Err(TaskError::InvalidInput("Invalid request.").into()),
        }
        config["used"] = json!(used(&tx, claim)?);
        config["waiting"] = json!([]);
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
    fn reads_preserve_idle_and_unsupported_approval_performs_no_write() {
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
        let mut unsupported = configuration(0);
        unsupported["approve"] = json!(true);
        assert_eq!(
            store.provider_controls(&claim, &unsupported, &engines),
            Err(Error::Conflict(APPROVAL_UNAVAILABLE))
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
}
