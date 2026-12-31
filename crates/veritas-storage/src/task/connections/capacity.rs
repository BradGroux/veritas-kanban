//! Local storage-only companion to standalone/test/{connection,recovery}-capacity.js.
//! The synthetic action is absent from production compilation and cannot be
//! created with the public policy validator, even in this test executable.

use std::{
    env, fs,
    path::{Path, PathBuf},
    thread::sleep,
    time::{Duration, Instant},
};

use super::*;

pub(in crate::task::connections) const ACTION: &str = "fixture";
const SECONDS: usize = 600;
const RESTORE_ROWS: usize = 60_000;
const DESTINATIONS: usize = 3;
const BODY_BYTES: usize = 1_024;
const INPUT_BYTES: usize = 4_096;
const DEADLINE_MS: i64 = 30_000;
const FIRST_RESTORE_KEY: usize = 100_000;
const RECOVERY_AT: i64 = 700_000;

fn caller(fixture: &Fixture, count: usize) -> Caller {
    let grant = Uuid::new_v4();
    let policy = json!({
        "caller": "local", "project": "0", "action": ACTION, "edition": "1",
        "fields": ["revision", "text"], "expires": 3_600_000,
        "maxRequests": count, "maxConcurrent": 1, "maxMillis": DEADLINE_MS,
        "maxCents": 0, "approval": false,
    });
    assert!(
        fixture
            .manage(json!({"command":"create","policy":policy}), 2)
            .is_err()
    );
    // In the Node fixture, registration bypasses the production proposal
    // catalog. Seed the same storage-only allowance without widening it.
    fixture.store.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE).unwrap()
        .execute(
            "INSERT INTO preview_connection_grants(id,workspace,policy,state,generation) VALUES(?1,?2,?3,'paused',1)",
            params![grant.to_string(), fixture.workspace.to_string(), policy.to_string()],
        )
        .unwrap();
    fixture
        .manage(json!({"command":"resume","grantId":grant}), 2)
        .unwrap();
    Caller {
        owner: fixture.owner.clone(),
        grant,
        generation: 1,
        test_receipt: None,
        pairing: None,
        confirmed: true,
    }
}

fn request(index: usize, revision: &str) -> Value {
    let mut proposal = json!({
        "key": index.to_string(), "project": "0", "action": ACTION, "edition": "1",
        "fields": {"revision":revision,"text":""},
    });
    let initial = proposal.to_string().len();
    proposal["fields"]["text"] = json!("x".repeat(INPUT_BYTES - initial));
    assert_eq!(proposal.to_string().len(), INPUT_BYTES);
    proposal
}

fn call(store: &Store, identity: &Caller, body: Value, now: i64) -> Result<Value, TaskError> {
    store.preview_connection_call(identity, body, "local capacity fixture", now)
}

fn submit(store: &Store, identity: &Caller, body: &Value, now: i64) -> Result<Value, TaskError> {
    call(
        store,
        identity,
        json!({"command":"submit","request":body}),
        now,
    )
}

fn start(store: &Store, identity: &Caller, receipt: &Value, now: i64) {
    assert_eq!(receipt["status"], "queued");
    let mut db = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    let grant = grant(&tx, identity.grant).unwrap();
    assert_eq!(grant.state, "active");
    assert_eq!(active(&tx, Some(grant.id)).unwrap(), 0);
    let deadline = (now + grant.policy.max_millis).min(grant.policy.expires);
    assert_eq!(
        tx.execute(
            "UPDATE preview_connection_jobs SET status='running',deadline=?3 WHERE grant_id=?1 AND id=?2 AND status='queued'",
            params![grant.id.to_string(), receipt["id"].as_str().unwrap(), deadline],
        )
        .unwrap(),
        1
    );
    tx.commit().unwrap();
}

fn finish(store: &Store, identity: &Caller, receipt: &Value, now: i64) {
    let id = receipt["id"].as_str().unwrap();
    assert_eq!(
        store.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE).unwrap().execute(
            "UPDATE preview_connection_jobs SET status='succeeded',result=?2 WHERE grant_id=?1 AND id=?2 AND status='running' AND deadline>?3",
            params![identity.grant.to_string(), id, now],
        ).unwrap(),
        1
    );
}

fn effects(path: &Path) -> Connection {
    let db = Connection::open(path).unwrap();
    db.execute_batch(
        "CREATE TABLE effects(job TEXT PRIMARY KEY,request_key TEXT NOT NULL UNIQUE);
         CREATE TABLE deliveries(job TEXT NOT NULL REFERENCES effects(job),target INTEGER NOT NULL,
           body TEXT NOT NULL,PRIMARY KEY(job,target));",
    )
    .unwrap();
    db
}

fn deliver(db: &mut Connection, receipt: &Value, key: &str) {
    let id = receipt["id"].as_str().unwrap();
    let body = format!("{id:BODY_BYTES$}");
    let tx = db.transaction().unwrap();
    tx.execute("INSERT INTO effects VALUES(?1,?2)", params![id, key])
        .unwrap();
    for destination in 0..DESTINATIONS {
        tx.execute(
            "INSERT INTO deliveries VALUES(?1,?2,?3)",
            params![id, i64::try_from(destination).unwrap(), body],
        )
        .unwrap();
    }
    tx.commit().unwrap();
}

fn bytes(root: &Path) -> u64 {
    fs::read_dir(root)
        .unwrap()
        .map(|item| {
            let item = item.unwrap();
            let metadata = item.metadata().unwrap();
            if metadata.is_dir() {
                bytes(&item.path())
            } else {
                metadata.len()
            }
        })
        .sum()
}

fn reopen_after_restore(fixture: &Fixture, snapshot: &Path) -> Store {
    let restored = fixture.dir.path().join("restored");
    crate::task::backup::restore(snapshot, &restored, RECOVERY_AT).unwrap();
    Store::open(&restored).unwrap()
}

fn resume(store: &Store, identity: &Caller, initial: &Value) -> Caller {
    assert_eq!(
        submit(store, identity, initial, RECOVERY_AT).unwrap_err(),
        reconnect()
    );
    store
        .preview_reset_credentials("owner", "fixture recovery", RECOVERY_AT)
        .unwrap();
    let actor = store
        .preview_recover(
            "owner",
            "fixture recovery",
            "fixture password",
            "replacement recovery",
            "restored fixture session",
            RECOVERY_AT,
            3_600_000,
        )
        .unwrap();
    assert_eq!(identity.owner.id, actor.id);
    let owner = Owner {
        id: actor.id,
        session: "restored fixture session".into(),
    };
    let mut caller = Caller {
        owner: owner.clone(),
        ..identity.clone()
    };
    assert_eq!(
        submit(store, &caller, initial, RECOVERY_AT).unwrap_err(),
        PAUSED
    );
    store
        .preview_connection_owner(&owner, json!({"command":"resumeAll"}), RECOVERY_AT)
        .unwrap();
    let grant = store
        .preview_connection_owner(
            &owner,
            json!({"command":"resume","grantId":identity.grant}),
            RECOVERY_AT,
        )
        .unwrap();
    assert_eq!(
        submit(store, &caller, initial, RECOVERY_AT).unwrap_err(),
        PAUSED
    );
    caller.generation = grant["generation"].as_i64().unwrap();
    assert_eq!(caller.generation, identity.generation + 1);
    caller
}

fn history(store: &Store, caller: &Caller, mut inspect: impl FnMut(&Value)) {
    let mut before = MAX_NUMBER;
    loop {
        let page = call(
            store,
            caller,
            json!({"command":"history","before":before,"limit":200}),
            RECOVERY_AT,
        )
        .unwrap();
        let rows = page["receipts"].as_array().unwrap();
        if rows.is_empty() {
            break;
        }
        for row in rows {
            let sequence = row["seq"].as_i64().unwrap();
            assert!(sequence < before);
            inspect(row);
            before = sequence;
        }
    }
}

fn milliseconds(elapsed: Duration) -> f64 {
    elapsed.as_secs_f64() * 1000.0
}

fn stats(times: &mut [f64]) -> Value {
    times.sort_by(f64::total_cmp);
    json!({
        "count":times.len(),
        "p95ms":times[(times.len() * 95).div_ceil(100) - 1],
        "maxMs":times.last().unwrap(),
    })
}

fn phase(name: &str) {
    let Some(directory) = env::var_os("VERITAS_CAPACITY_MARKERS").map(PathBuf::from) else {
        return;
    };
    fs::write(directory.join(name), "").unwrap();
    let limit = Instant::now() + Duration::from_secs(10);
    while !directory.join(format!("{name}.ack")).exists() {
        assert!(
            Instant::now() < limit,
            "Capacity observer did not acknowledge {name}"
        );
        sleep(Duration::from_millis(5));
    }
}

fn connections(rate: usize, preflight: bool) -> Value {
    let count = if preflight { 12 } else { SECONDS * rate };
    let fixture = Fixture::new();
    let source = fixture.dir.path().join("workspace");
    let mut store = fixture.store.clone();
    let identity = caller(&fixture, count);
    let revision = fixture.revision();
    let mut worker = effects(&fixture.dir.path().join("effects.sqlite"));
    let (mut receipt_times, mut queue_times, mut delivery_times) = (
        Vec::with_capacity(count),
        Vec::with_capacity(count),
        Vec::with_capacity(count),
    );
    phase("load-start");
    let began = Instant::now();
    for index in 0..count {
        let target = began + Duration::from_secs_f64(index as f64 / rate as f64);
        if !preflight {
            sleep(target.saturating_duration_since(Instant::now()));
        }
        let due = if preflight { Instant::now() } else { target };
        let at = 10 + i64::try_from(began.elapsed().as_millis()).unwrap();
        let input = request(index, &revision);
        let receipt = submit(&store, &identity, &input, at).unwrap();
        let received = Instant::now();
        receipt_times.push(milliseconds(received - due));
        start(&store, &identity, &receipt, at);
        queue_times.push(milliseconds(received.elapsed()));
        deliver(&mut worker, &receipt, input["key"].as_str().unwrap());
        delivery_times.push(milliseconds(received.elapsed()));
        let done = 10 + i64::try_from(began.elapsed().as_millis()).unwrap();
        finish(&store, &identity, &receipt, done);
        if index % rate == 0 {
            let replay = submit(&store, &identity, &input, done).unwrap();
            assert_eq!(replay["id"], receipt["id"]);
            assert_eq!(replay["status"], "succeeded");
        }
        if index == count / 2 {
            store = Store::open(&source).unwrap();
        }
    }
    let elapsed = milliseconds(began.elapsed());
    phase("load-end");
    assert_eq!(
        submit(&store, &identity, &request(count, &revision), RECOVERY_AT).unwrap_err(),
        conflict("Request limit reached.")
    );
    let storage_bytes = bytes(fixture.dir.path());
    let recovery = Instant::now();
    let snapshot = fixture.dir.path().join("connections.vk");
    store.backup(&snapshot).unwrap();
    let restored = reopen_after_restore(&fixture, &snapshot);
    let recovery_ms = milliseconds(recovery.elapsed());
    let initial = request(0, &revision);
    let caller = resume(&restored, &identity, &initial);
    let mut select = worker
        .prepare(
            "SELECT e.request_key,count(d.target) FROM effects e JOIN deliveries d ON d.job=e.job
         WHERE e.job=?1 AND length(d.body)=?2 AND substr(d.body,1,36)=e.job
           AND d.target IN(0,1,2) GROUP BY e.request_key",
        )
        .unwrap();
    let mut verified = 0;
    let mut deliveries = 0;
    history(&restored, &caller, |row| {
        let id = row["id"].as_str().unwrap();
        let (key, received): (String, i64) = select
            .query_row(params![id, i64::try_from(BODY_BYTES).unwrap()], |value| {
                Ok((value.get(0)?, value.get(1)?))
            })
            .unwrap();
        assert_eq!(key, (count - 1 - verified).to_string());
        assert_eq!(row["requestKey"], key);
        assert_eq!(row["result"], id);
        assert_eq!(row["status"], "succeeded");
        assert_eq!(row["cents"], 0);
        assert_eq!(received, i64::try_from(DESTINATIONS).unwrap());
        verified += 1;
        deliveries += usize::try_from(received).unwrap();
    });
    assert_eq!(verified, count);
    assert_eq!(deliveries, count * DESTINATIONS);
    for (sql, expected) in [
        ("SELECT count(*) FROM effects", count),
        ("SELECT count(*) FROM deliveries", count * DESTINATIONS),
    ] {
        assert_eq!(
            worker
                .query_row(sql, [], |row| row.get::<_, i64>(0))
                .unwrap(),
            i64::try_from(expected).unwrap()
        );
    }
    assert_eq!(
        submit(&restored, &caller, &initial, RECOVERY_AT).unwrap()["result"],
        call(
            &restored,
            &caller,
            json!({"command":"lookup","request":initial}),
            RECOVERY_AT
        )
        .unwrap()["receipt"]["id"]
    );
    restored
        .preview_connection_owner(
            &caller.owner,
            json!({"command":"revoke","grantId":caller.grant}),
            RECOVERY_AT,
        )
        .unwrap();
    assert_eq!(
        call(
            &restored,
            &caller,
            json!({"command":"history"}),
            RECOVERY_AT
        )
        .unwrap_err(),
        PAUSED
    );
    if let Some(directory) = env::var_os("VERITAS_CAPACITY_MARKERS").map(PathBuf::from) {
        let file = fs::File::create(directory.join("latency.json")).unwrap();
        let writer = std::io::BufWriter::new(file);
        serde_json::to_writer(writer, &(&receipt_times, &queue_times, &delivery_times)).unwrap();
    }
    let receipt = stats(&mut receipt_times);
    let threshold = receipt["p95ms"].as_f64().unwrap();
    let report = json!({
        "case":"connections","preflight":preflight,"rate":rate,
        "seconds":if preflight {0} else {SECONDS},
        "elapsed": elapsed,"verified":verified,"deliveries":deliveries,
        "bytes":storage_bytes,"recoveryMs":recovery_ms,
        "receipt":receipt,"queue":stats(&mut queue_times),"delivery":stats(&mut delivery_times),
        "receiptBudgetMs":(rate <= 10).then_some(2_000),"billedUnits":0,"cents":0,
    });
    if !preflight && rate <= 10 && threshold >= 2_000.0 {
        println!("CAPACITY {report}");
        panic!("Receipt budget exceeded");
    }
    report
}

fn restore_only(preflight: bool) -> Value {
    let count = if preflight { 12 } else { RESTORE_ROWS };
    let fixture = Fixture::new();
    let identity = caller(&fixture, count);
    let revision = fixture.revision();
    let initial = request(FIRST_RESTORE_KEY, &revision);
    let receipt = submit(&fixture.store, &identity, &initial, 10).unwrap();
    start(&fixture.store, &identity, &receipt, 10);

    // Like the Node recovery-only case, bulk-create synthetic settled rows
    // outside the measured restore. Do not simulate 60,000 external effects.
    let mut db = fixture
        .store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    {
        let mut insert = tx.prepare(
            "INSERT INTO preview_connection_jobs(id,grant_id,request_key,fingerprint,edition,status,created,deadline,result,request)
             VALUES(?1,?2,?3,?4,'1','succeeded',10,30010,?1,?5)",
        ).unwrap();
        let first = model::parse::<model::Proposal>(initial.clone()).unwrap();
        let fingerprint =
            model::fingerprint(&first.project, &first.action, &first.edition, &first.fields);
        for index in 1..count {
            let key = FIRST_RESTORE_KEY + index;
            insert
                .execute(params![
                    Uuid::new_v4().to_string(),
                    identity.grant.to_string(),
                    key.to_string(),
                    fingerprint.as_slice(),
                    request(key, &revision).to_string(),
                ])
                .unwrap();
        }
    }
    tx.execute(
        "UPDATE preview_connection_grants SET used=?2 WHERE id=?1",
        params![identity.grant.to_string(), i64::try_from(count).unwrap()],
    )
    .unwrap();
    tx.commit().unwrap();
    drop(db);

    let snapshot = fixture.dir.path().join("connections.vk");
    fixture.store.backup(&snapshot).unwrap();
    assert_eq!(
        call(
            &fixture.store,
            &identity,
            json!({"command":"status","job":receipt["id"]}),
            11
        )
        .unwrap()["status"],
        "running"
    );
    let start = Instant::now();
    let restored = reopen_after_restore(&fixture, &snapshot);
    let elapsed = milliseconds(start.elapsed());
    let caller = resume(&restored, &identity, &initial);
    let mut verified = 0;
    history(&restored, &caller, |row| {
        assert_eq!(
            row["requestKey"],
            (FIRST_RESTORE_KEY + count - 1 - verified).to_string()
        );
        assert_eq!(row["cents"], 0);
        if verified == count - 1 {
            assert_eq!(row["id"], receipt["id"]);
            assert_eq!(row["status"], "uncertain");
            assert_eq!(row["deadline"], 30_010);
            assert!(row["result"].is_null());
        } else {
            assert_eq!(row["status"], "succeeded");
            assert_eq!(row["result"], row["id"]);
        }
        verified += 1;
    });
    assert_eq!(verified, count);
    assert_eq!(
        submit(&restored, &caller, &initial, RECOVERY_AT).unwrap()["status"],
        "uncertain"
    );
    let archive_bytes = snapshot.metadata().unwrap().len();
    json!({"case":"recovery","preflight":preflight,"count":count,"verified":verified,
        "restoreMs":elapsed,"bytes":archive_bytes,"uncertain":1,"billedUnits":0,"cents":0})
}

#[test]
#[ignore = "local capacity fixture; use the separately timed runner"]
fn run() {
    let mode = env::var("VERITAS_CAPACITY_CASE").unwrap();
    let preflight = env::var_os("VERITAS_CAPACITY_PREFLIGHT").is_some();
    let report = if mode == "recovery" {
        restore_only(preflight)
    } else {
        let rate = mode.parse().unwrap();
        assert!([1, 10, 100].contains(&rate));
        connections(rate, preflight)
    };
    println!("CAPACITY {report}");
}
