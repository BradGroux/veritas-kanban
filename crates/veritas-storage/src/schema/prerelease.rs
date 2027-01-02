//! Convert a workspace saved by a pre-release 7.0 build.
//!
//! Those builds added tables and columns as features opened, so a version
//! number doesn't say which columns exist. Rows are copied by column name into
//! the baseline, whose defaults fill anything an older build lacked. The former
//! names below also identify tables in archives made by those builds.
use rusqlite::{Transaction, params};

use crate::{Error, sqlite_error};

/// Former and final names. Parents come before their children.
pub(super) const TABLES: &[(&str, &str)] = &[
    ("preview_workspace", "workspace"),
    ("preview_stream", "event_stream"),
    ("preview_record_snapshots", "record_snapshots"),
    ("preview_record_fields", "record_fields"),
    ("preview_record_items", "record_items"),
    ("preview_accounts", "accounts"),
    ("preview_sessions", "sessions"),
    ("preview_invitations", "invitations"),
    ("preview_identity_audit", "identity_audit"),
    ("preview_journal", "journal"),
    ("preview_mutations", "mutations"),
    ("preview_pending", "pending_mutations"),
    ("preview_reserved_names", "reserved_names"),
    ("preview_team", "team"),
    ("preview_admission", "admissions"),
    ("preview_agent_tokens", "agent_tokens"),
    ("preview_room_messages", "room_messages"),
    ("preview_room_reads", "room_reads"),
    ("native_workers", "workers"),
    ("native_worker_control", "worker_control"),
    ("native_worker_consent", "worker_consent"),
    ("native_jobs", "worker_jobs"),
    ("native_job_attempts", "worker_job_attempts"),
    ("native_job_events", "worker_job_events"),
    ("native_job_handoffs", "worker_job_handoffs"),
    ("preview_rounds", "review_rounds"),
    ("preview_clips", "clips"),
    ("preview_clip_links", "clip_links"),
    ("preview_clip_history", "clip_history"),
    ("preview_clip_jobs", "clip_jobs"),
    ("preview_connection_control", "connection_control"),
    ("preview_connection_grants", "connection_grants"),
    ("preview_connection_jobs", "connection_jobs"),
    ("preview_workflow_runs", "workflow_runs"),
    ("native_provider_attempts", "provider_attempts"),
    ("native_provider_usage", "provider_usage"),
    ("native_provider_monitors", "provider_monitors"),
    ("native_provider_controls", "provider_controls"),
    ("native_provider_models", "provider_models"),
    ("native_rex_views", "rex_views"),
    ("native_provider_pending", "provider_pending"),
    ("native_provider_transfers", "provider_transfers"),
    ("native_pi_journal", "pi_journal"),
    ("preview_import_audit", "import_audit"),
    ("preview_import_manifest", "import_manifest"),
];

/// The name pre-release builds and their archives used for a table.
pub(crate) fn former(table: &str) -> &str {
    TABLES
        .iter()
        .find(|(_, name)| *name == table)
        .map_or(table, |(former, _)| former)
}

/// The first builds had one owner and no other accounts.
pub(super) const OWNER: &str = "preview_owner";

fn names(tx: &Transaction<'_>, sql: &str, table: &str) -> Result<Vec<String>, Error> {
    tx.prepare(sql)
        .and_then(|mut query| {
            query
                .query_map([table], |row| row.get(0))?
                .collect::<Result<_, _>>()
        })
        .map_err(sqlite_error)
}

fn columns(tx: &Transaction<'_>, table: &str) -> Result<Vec<String>, Error> {
    names(
        tx,
        "SELECT name FROM pragma_table_info(?1) ORDER BY cid",
        table,
    )
}

pub(super) fn convert(
    tx: &Transaction<'_>,
    baseline: &str,
    checkpoint: &mut dyn FnMut(&str) -> Result<(), Error>,
) -> Result<(), Error> {
    let run = |sql: &str| tx.execute_batch(sql).map_err(sqlite_error);
    let saved = names(
        tx,
        "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'
         AND name NOT IN ('veritas_storage','schema_migrations') AND ?1=''",
        "",
    )?;
    // Never drop a table this release doesn't know how to copy.
    if saved
        .iter()
        .any(|name| name != OWNER && !TABLES.iter().any(|(former, _)| former == name))
    {
        return Err(Error::AlteredHistory);
    }
    // Index and trigger names are shared across the whole file.
    for kind in ["trigger", "index"] {
        for name in names(
            tx,
            "SELECT name FROM sqlite_schema WHERE type=?1 AND sql IS NOT NULL",
            kind,
        )? {
            run(&format!("DROP {kind} \"{}\"", name.replace('"', "\"\"")))?;
        }
    }
    checkpoint("create")?;
    run(baseline)?;
    let single_owner = saved.iter().any(|name| name == OWNER);
    for (former, table) in TABLES {
        if !saved.iter().any(|name| name == former) {
            continue;
        }
        checkpoint(table)?;
        // Early sessions had no idle expiry or credential generation. Ask the
        // owner to sign in again instead of inventing either.
        if !(single_owner && *table == "sessions") {
            copy(tx, former, table)?;
        }
    }
    if single_owner {
        checkpoint("owner")?;
        run(
            "INSERT INTO accounts(slot,id,username,name,role,password_hash,prefs,version)
             SELECT 0,id,username,name,'owner',password_hash,prefs,version FROM preview_owner",
        )?;
    }
    checkpoint("drop")?;
    for name in saved {
        run(&format!("DROP TABLE {name}"))?;
    }
    Ok(())
}

fn copy(tx: &Transaction<'_>, former: &str, table: &str) -> Result<(), Error> {
    let mut targets = columns(tx, former)?;
    let known = columns(tx, table)?;
    if targets.iter().any(|name| !known.contains(name)) {
        return Err(Error::AlteredHistory);
    }
    let mut sources = targets.join(",");
    if table == "mutations" && !targets.iter().any(|name| name == "role") {
        targets.push("role".into());
        sources.push_str(",'owner'");
    }
    // The baseline seeds its control rows. The saved choice replaces them.
    tx.execute_batch(&format!(
        "DELETE FROM {table};
         INSERT INTO {table}({}) SELECT {sources} FROM {former} ORDER BY rowid;",
        targets.join(",")
    ))
    .map_err(sqlite_error)?;
    // AUTOINCREMENT promises that a deleted row's number is never reused.
    let sequence = tx
        .query_row(
            "SELECT max(seq) FROM sqlite_sequence WHERE name=?1",
            [former],
            |row| row.get::<_, Option<i64>>(0),
        )
        .map_err(sqlite_error)?;
    if let Some(sequence) = sequence {
        tx.execute("DELETE FROM sqlite_sequence WHERE name=?1", [table])
            .and_then(|_| {
                tx.execute(
                    "INSERT INTO sqlite_sequence(name,seq) VALUES (?1,?2)",
                    params![table, sequence],
                )
            })
            .map_err(sqlite_error)?;
    }
    Ok(())
}
