//! Data only. Table names, column lists and SQL always come from this binary.
//! Compare the entire normalized stream a second time after loading a new store.
use super::*;
use crate::schema::former;
use base64::{Engine, engine::general_purpose::STANDARD};
use rusqlite::types::{Value as Sql, ValueRef};
use std::io::{BufRead, BufReader, Write};

pub(super) const FORMAT: &str = "veritas-native-7.7";
// Archives before 7.7 can't say which agents new work may start.
const SEVEN_SIX: &str = "veritas-native-7.6";
const SEVEN_SIX_TABLES: usize = 38;
// Archives before 7.6 don't say which comments an agent has seen.
const SEVEN_FIVE: &str = "veritas-native-7.5";
const SEVEN_FIVE_TABLES: usize = 37;
// Archives before 7.5 have no agent inbox.
const SEVEN_FOUR: &str = "veritas-native-7.4";
const SEVEN_FOUR_TABLES: usize = 35;
// Archives before 7.4 have no agents.
const SEVEN_THREE: &str = "veritas-native-7.3";
const SEVEN_THREE_TABLES: usize = 33;
// Archives before 7.3 have no retention choice or used requests.
const SEVEN_TWO: &str = "veritas-native-7.2";
const SEVEN_TABLES: usize = 31;
// Archives through this format use the table names of pre-release builds.
const SEVEN_ONE: &str = "veritas-native-7.1";
const SIX: &str = "veritas-native-6.1";
const SIX_TABLES: usize = 30;
const PRIOR: &str = "veritas-native-5.1";
const PRIOR_TABLES: usize = 18;
const MAX_ROW: u64 = 256 * 1024 * 1024;
// Order parents before children. Ignore only the explicitly ephemeral tables.
const TABLES: &[&str] = &[
    "workspace",
    "team",
    "accounts",
    "reserved_names",
    "record_snapshots",
    "record_fields",
    "record_items",
    "identity_audit",
    "journal",
    "mutations",
    "room_messages",
    "room_reads",
    "review_rounds",
    "workers",
    "worker_jobs",
    "worker_job_attempts",
    "worker_job_events",
    "worker_job_handoffs",
    "import_audit",
    "import_manifest",
    "workflow_runs",
    "clips",
    "clip_links",
    "clip_history",
    "clip_jobs",
    "provider_usage",
    "provider_models",
    "connection_control",
    "connection_grants",
    "connection_jobs",
    "provider_transfers",
    "used_requests",
    "retention",
    "agents",
    "agent_entries",
    "agent_requests",
    "agent_inbox",
    "agent_reads",
    "agent_wakes",
    "agent_runs",
];
const OMIT: &[&str] = &[
    "veritas_storage",
    "schema_migrations",
    "event_stream",
    "sessions",
    "invitations",
    "admissions",
    "agent_tokens",
    "app_keys",
    "pending_mutations",
    "receipt_marks",
    "worker_control",
    "worker_consent",
    "worker_coding",
    "provider_attempts",
    "provider_monitors",
    "provider_controls",
    "provider_pending",
    "pi_journal",
    "rex_views",
];

fn projections(table: &str) -> &'static str {
    match table {
        "provider_transfers" => {
            "id,actor,task,attempt,holder,requester,NULL,created,CASE WHEN status='Pending' THEN 'Expired' ELSE status END,resolved,successor"
        }
        "workspace" => "singleton,id,revision,NULL",
        "accounts" => "slot,id,username,name,role,NULL,NULL,credential,prefs,version",
        "workers" => {
            "id,workspace,kind,CASE WHEN kind='remote' THEN 'retired-'||id END,CASE WHEN kind='remote' THEN 0 ELSE enabled END"
        }
        "worker_jobs" => {
            "seq,id,workspace,worker,actor,'retired',request,fingerprint,consent,work,destination,task,expires,available,status,attempt,generation,result,cents"
        }
        _ => "*",
    }
}

fn label<'a>(format: &str, table: &'a str) -> &'a str {
    if matches!(
        format,
        FORMAT | SEVEN_SIX | SEVEN_FIVE | SEVEN_FOUR | SEVEN_THREE | SEVEN_TWO
    ) {
        table
    } else {
        former(table)
    }
}

fn check_tables(db: &Connection) -> Result<()> {
    let names = db
        .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'")?
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    if names.len() != TABLES.len() + OMIT.len()
        || names
            .iter()
            .any(|s| !TABLES.contains(&s.as_str()) && !OMIT.contains(&s.as_str()))
    {
        return Err(INVALID);
    }
    Ok(())
}
fn field(v: ValueRef<'_>) -> Result<Value> {
    Ok(match v {
        ValueRef::Integer(n) => json!(n),
        ValueRef::Null => Value::Null,
        ValueRef::Text(s) => json!(std::str::from_utf8(s).map_err(|_| INVALID)?),
        ValueRef::Blob(data) => json!([STANDARD.encode(data)]),
        _ => return Err(INVALID),
    })
}
fn value(v: Value) -> Result<Sql> {
    Ok(match v {
        Value::String(s) => Sql::Text(s),
        Value::Number(n) => Sql::Integer(n.as_i64().ok_or(INVALID)?),
        Value::Null => Sql::Null,
        Value::Array(items) if items.len() == 1 => Sql::Blob(
            STANDARD
                .decode(items[0].as_str().ok_or(INVALID)?)
                .map_err(|_| INVALID)?,
        ),
        _ => return Err(INVALID),
    })
}
fn line(out: &mut impl Write, hash: &mut Sha256, doc: &Value) -> Result<()> {
    let mut bytes = serde_json::to_vec(doc).map_err(|_| INVALID)?;
    bytes.push(b'\n');
    if bytes.len() as u64 > MAX_ROW {
        return Err(INVALID);
    }
    hash.update(&bytes);
    out.write_all(&bytes).map_err(|_| FAILED)
}

pub(super) fn dump(db: &Connection, out: impl Write) -> Result<String> {
    write_format(db, out, FORMAT, TABLES)
}
fn write_format(
    db: &Connection,
    mut out: impl Write,
    format: &str,
    tables: &[&str],
) -> Result<String> {
    check_tables(db)?;
    let mut hash = Sha256::new();
    line(&mut out, &mut hash, &json!([format, tables.len()]))?;
    for &table in tables {
        let count: i64 =
            db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))?;
        line(&mut out, &mut hash, &json!([label(format, table), count]))?;
        let mut stmt = db.prepare(&format!(
            "SELECT {} FROM {table} ORDER BY rowid",
            projections(table)
        ))?;
        let width = stmt.column_count();
        let mut cursor = stmt.query([])?;
        while let Some(row) = cursor.next()? {
            let items = (0..width)
                .map(|i| field(row.get_ref(i)?))
                .collect::<Result<Vec<_>>>()?;
            line(&mut out, &mut hash, &Value::Array(items))?;
        }
    }
    let digest = format!("{:x}", hash.finalize());
    writeln!(out, "{digest}").map_err(|_| FAILED)?;
    out.flush().map_err(|_| FAILED)?;
    Ok(digest)
}

fn next(input: &mut impl BufRead, hash: &mut Sha256) -> Result<Value> {
    let mut buf = Vec::new();
    std::io::Read::take(input, MAX_ROW)
        .read_until(b'\n', &mut buf)
        .map_err(|_| FAILED)?;
    if buf.last() != Some(&b'\n') {
        return Err(INVALID);
    }
    hash.update(&buf);
    serde_json::from_slice(&buf).map_err(|_| INVALID)
}
pub(super) fn load(db: &Connection, file: File) -> Result<(String, &'static str)> {
    let mut input = BufReader::new(file);
    let mut hash = Sha256::new();
    let head = next(&mut input, &mut hash)?;
    let (format, tables) = if head == json!([PRIOR, PRIOR_TABLES]) {
        (PRIOR, &TABLES[..PRIOR_TABLES])
    } else if head == json!([SIX, SIX_TABLES]) {
        (SIX, &TABLES[..SIX_TABLES])
    } else if head == json!([FORMAT, TABLES.len()]) {
        (FORMAT, TABLES)
    } else if head == json!([SEVEN_SIX, SEVEN_SIX_TABLES]) {
        (SEVEN_SIX, &TABLES[..SEVEN_SIX_TABLES])
    } else if head == json!([SEVEN_FIVE, SEVEN_FIVE_TABLES]) {
        (SEVEN_FIVE, &TABLES[..SEVEN_FIVE_TABLES])
    } else if head == json!([SEVEN_FOUR, SEVEN_FOUR_TABLES]) {
        (SEVEN_FOUR, &TABLES[..SEVEN_FOUR_TABLES])
    } else if head == json!([SEVEN_THREE, SEVEN_THREE_TABLES]) {
        (SEVEN_THREE, &TABLES[..SEVEN_THREE_TABLES])
    } else if head == json!([SEVEN_TWO, SEVEN_TABLES]) {
        (SEVEN_TWO, &TABLES[..SEVEN_TABLES])
    } else if head == json!([SEVEN_ONE, SEVEN_TABLES]) {
        (SEVEN_ONE, &TABLES[..SEVEN_TABLES])
    } else {
        return Err(INVALID);
    };
    db.execute_batch("DELETE FROM record_snapshots; DELETE FROM workspace;")?;
    if format != PRIOR {
        db.execute("DELETE FROM connection_control", [])?;
    }
    for &table in tables {
        let header = next(&mut input, &mut hash)?;
        let count = header[1].as_u64().ok_or(INVALID)?;
        if header != json!([label(format, table), count]) {
            return Err(INVALID);
        }
        let width = db
            .prepare(&format!("SELECT * FROM {table} LIMIT 0"))?
            .column_count();
        let slots = vec!["?"; width].join(",");
        let mut insert = db.prepare(&format!("INSERT INTO {table} VALUES ({slots})"))?;
        for _ in 0..count {
            let Value::Array(row) = next(&mut input, &mut hash)? else {
                return Err(INVALID);
            };
            if row.len() != width {
                return Err(INVALID);
            }
            let values = row.into_iter().map(value).collect::<Result<Vec<_>>>()?;
            insert.execute(rusqlite::params_from_iter(values))?;
        }
    }
    let digest = format!("{:x}", hash.finalize());
    let mut end = Vec::new();
    std::io::Read::take(input, 66)
        .read_to_end(&mut end)
        .map_err(|_| FAILED)?;
    if end != format!("{digest}\n").as_bytes()
        || write_format(db, std::io::sink(), format, tables)? != digest
    {
        return Err(INVALID);
    }
    Ok((digest, format))
}

#[test]
fn full_destination_does_not_change_the_source() {
    struct Limited(usize);
    impl Write for Limited {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            if self.0 == 0 {
                return Err(std::io::Error::from_raw_os_error(libc::ENOSPC));
            }
            let n = bytes.len().min(self.0);
            self.0 -= n;
            Ok(n)
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let tmp = tempfile::tempdir().unwrap();
    let store = Store::open(tmp.path()).unwrap();
    store.preview_workspace().unwrap();
    let db = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap();
    let digest = dump(&db, std::io::sink()).unwrap();
    for n in [0, 25, 230] {
        assert_eq!(dump(&db, Limited(n)), Err(FAILED))
    }
    assert_eq!(dump(&db, std::io::sink()).unwrap(), digest);
}

#[test]
fn prior_archive_preserves_identity_and_reports_original_format() {
    let source = tempfile::tempdir().unwrap();
    let store = Store::open(source.path()).unwrap();
    let original = store.preview_workspace().unwrap();
    let db = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap();
    for (format, count) in [
        (PRIOR, PRIOR_TABLES),
        (SIX, SIX_TABLES),
        (SEVEN_ONE, SEVEN_TABLES),
        (SEVEN_TWO, SEVEN_TABLES),
        (SEVEN_THREE, SEVEN_THREE_TABLES),
        (SEVEN_FOUR, SEVEN_FOUR_TABLES),
        (SEVEN_FIVE, SEVEN_FIVE_TABLES),
        (SEVEN_SIX, SEVEN_SIX_TABLES),
    ] {
        let file = tempfile::NamedTempFile::new().unwrap();
        let expected = write_format(&db, file.as_file(), format, &TABLES[..count]).unwrap();
        let target = tempfile::tempdir().unwrap();
        let copy = Store::open(target.path()).unwrap();
        copy.preview_workspace().unwrap();
        let mut db = copy
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
            .unwrap();
        let tx = db.transaction().unwrap();
        let result = load(&tx, file.reopen().unwrap()).unwrap();
        assert_eq!(result, (expected, format));
        tx.commit().unwrap();
        assert_eq!(copy.preview_workspace().unwrap(), original);
    }
}

/// Report a fingerprint for every exported record without copying body text,
/// request keys, credentials or binary data into diagnostic output.
pub(super) fn inventory(db: &Connection) -> Result<Value> {
    check_tables(db)?;
    let mut all = json!({});
    for &table in TABLES {
        let mut stmt = db.prepare(&format!(
            "SELECT {} FROM {table} ORDER BY rowid",
            projections(table)
        ))?;
        let columns = stmt.column_names().map(str::to_owned).collect::<Vec<_>>();
        let primary_key = db
            .prepare("SELECT name FROM pragma_table_info(?1) WHERE pk>0 ORDER BY pk")?
            .query_map([table], |row| row.get::<_, String>(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let key_offsets = primary_key
            .iter()
            .map(|key| columns.iter().position(|name| name == key).ok_or(INVALID))
            .collect::<Result<Vec<_>>>()?;
        let mut rows = stmt.query([])?;
        let mut records = Vec::new();
        while let Some(row) = rows.next()? {
            let mut keys = json!({});
            let mut digest = Sha256::new();
            for (i, name) in columns.iter().enumerate() {
                let value = field(row.get_ref(i)?)?;
                if matches!(
                    name.as_str(),
                    "id" | "seq"
                        | "actor"
                        | "task"
                        | "workspace"
                        | "original_id"
                        | "slot"
                        | "revision"
                        | "ordinal"
                        | "grant_id"
                        | "job"
                        | "project"
                        | "worker"
                        | "attempt"
                        | "edition"
                        | "generation"
                        | "version"
                        | "field"
                        | "item_id"
                ) || (table == "record_fields" && name == "name")
                    || matches!(name.as_str(), "status" | "held" | "state")
                {
                    keys[name] = value.clone();
                }
                let encoded = serde_json::to_vec(&value).map_err(|_| INVALID)?;
                digest.update((encoded.len() as u64).to_be_bytes());
                digest.update(encoded);
            }
            let record_key = key_offsets
                .iter()
                .map(|&offset| field(row.get_ref(offset)?))
                .collect::<Result<Vec<_>>>()?;
            records.push(json!({
                "keys": keys,
                "recordKey": if record_key.is_empty() { None } else { Some(json!(record_key).to_string()) },
                "sha256": format!("{:x}", digest.finalize()),
            }));
        }
        all[table] = json!({"columns": columns, "primaryKey": primary_key, "records": records});
    }
    Ok(all)
}
