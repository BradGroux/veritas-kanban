use super::*;
use crate::task::tests::{save, setup};

use std::time::{Duration, Instant};

const HASH: &str = "year session";
const START: i64 = 1_800_000_000_000;

fn open() -> (tempfile::TempDir, Store, Uuid, Uuid) {
    let (dir, store, workspace, actor) = setup();
    store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap()
        .execute(
            "INSERT INTO sessions(digest,id,actor,credential,idle,expires,client)
             SELECT ?1,?2,id,credential,?3,?3,'fixture' FROM accounts",
            params![HASH, Uuid::new_v4().to_string(), MAX_NUMBER],
        )
        .unwrap();
    (dir, store, workspace, actor)
}
fn clean(store: &Store, now: i64) -> usize {
    (1..).find(|_| !store.clean_history(now).unwrap()).unwrap()
}
fn write(store: &Store, sql: &str) -> rusqlite::Result<usize> {
    store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap()
        .execute(sql, [])
}
fn count(store: &Store, sql: &str) -> i64 {
    store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap()
        .query_row(&format!("SELECT count(*) FROM {sql}"), [], |r| r.get(0))
        .unwrap()
}

#[test]
fn an_expired_receipt_never_repeats_its_edit() {
    let (_dir, store, _, actor) = open();
    let first = save(1, 0, "First");
    store
        .preview_save(actor, HASH, START, first.clone())
        .unwrap();
    store
        .preview_save(actor, HASH, START, save(2, 1, "Second"))
        .unwrap();
    store.publish_pending(|| {}).unwrap();
    clean(&store, START);
    assert_eq!(
        store
            .preview_save(actor, HASH, START, first.clone())
            .unwrap(),
        Receipt {
            revision: 2,
            version: 1
        }
    );
    clean(&store, START + (RECEIPT_DAYS - 1) * DAY);
    assert_eq!(count(&store, "mutations"), 2);

    let later = START + RECEIPT_DAYS * DAY;
    clean(&store, later);
    // The newest receipt stays, so its row number is never given out again.
    assert_eq!(count(&store, "mutations"), 1);
    assert_eq!(
        store.preview_save(actor, HASH, later, first),
        Err(TaskError::Conflict)
    );
    let board = store.preview_state(actor).unwrap();
    assert_eq!(board.revision, 3);
    assert_eq!(board.shared.unwrap()["tasks"][0]["title"], "Second");
    // A receipt written after the quiet period keeps its own full term.
    store
        .preview_save(actor, HASH, later, save(3, 2, "Third"))
        .unwrap();
    store.publish_pending(|| {}).unwrap();
    clean(&store, later + (RECEIPT_DAYS - 1) * DAY);
    assert_eq!(count(&store, "mutations WHERE rowid=3"), 1);
}

fn seed_jobs(store: &Store, workspace: Uuid, actor: Uuid) {
    let db = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
        .unwrap();
    db.execute(
        "INSERT INTO connection_grants(id,workspace,policy,state,generation) VALUES('grant',?1,'{}','active',1)",
        [workspace.to_string()],
    )
    .unwrap();
    db.execute(
        "INSERT INTO workers(id,workspace,kind,enabled) VALUES('worker',?1,'builtin',1)",
        [workspace.to_string()],
    )
    .unwrap();
    for (key, state) in [
        ("done", "succeeded"),
        ("unsure", "uncertain"),
        ("last", "failed"),
    ] {
        db.execute(
            "INSERT INTO connection_jobs(id,grant_id,request_key,fingerprint,edition,status,created,request)
             VALUES(?1,'grant',?1,x'00','1',?2,?3,'{}')",
            params![key, state, START],
        )
        .unwrap();
        db.execute(
            "INSERT INTO worker_jobs(id,workspace,worker,actor,session,request,fingerprint,consent,work,destination,expires,available,status)
             VALUES(?1,?2,'worker',?3,'s',?1,x'00','c','{}','Launch',?4,?4,?5)",
            params![key, workspace.to_string(), actor.to_string(), START, state],
        )
        .unwrap();
        db.execute(
            "INSERT INTO worker_job_events(job,status,at) VALUES(?1,?2,?3)",
            params![key, state, START],
        )
        .unwrap();
        db.execute(
            "INSERT INTO worker_job_attempts(id,job,generation,deadline,status) VALUES(?1,?1,1,?2,?3)",
            params![key, START, state],
        )
        .unwrap();
    }
}

#[test]
fn a_removed_job_cannot_run_again() {
    let (_dir, store, workspace, actor) = open();
    seed_jobs(&store, workspace, actor);
    clean(&store, START + JOB_DAYS * DAY);
    assert_eq!(count(&store, "connection_jobs"), 3);
    clean(&store, START + JOB_DAYS * DAY + 1);
    for table in [
        "connection_jobs",
        "worker_jobs",
        "worker_job_events",
        "worker_job_attempts",
    ] {
        // The uncertain job and the newest row stay.
        assert_eq!(count(&store, table), 2, "{table}");
    }
    let db = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap();
    for scope in ["grant".to_owned(), actor.to_string()] {
        assert_eq!(
            reject_used(&db, &scope, "done"),
            Err(TaskError::MutationUsed)
        );
        assert_eq!(reject_used(&db, &scope, "other"), Ok(()));
    }
    for sql in [
        "INSERT INTO connection_jobs(id,grant_id,request_key,fingerprint,edition,status,created,request)
         VALUES('again','grant','done',x'00','1','queued',1,'{}')",
        "INSERT INTO worker_jobs(id,workspace,worker,actor,session,request,fingerprint,consent,work,destination,expires,available,status)
         SELECT 'again',workspace,worker,actor,session,'done',fingerprint,consent,work,destination,expires,available,'queued' FROM worker_jobs LIMIT 1",
    ] {
        assert!(write(&store, sql).unwrap_err().to_string().contains("request already used"));
    }
}

#[test]
fn history_stays_until_the_owner_sets_a_limit_and_older_backups_still_restore() {
    let (dir, store, _, actor) = open();
    for n in 0..5 {
        store
            .preview_save(
                actor,
                HASH,
                START + n * DAY,
                save(n + 1, n, &format!("Edit {n}")),
            )
            .unwrap();
    }
    store.publish_pending(|| {}).unwrap();
    let older = dir.path().join("older.vknative");
    store.backup(&older).unwrap();
    let (tasks, access) = (count(&store, "journal"), count(&store, "identity_audit"));
    let cursor = store
        .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap()
        .query_row(
            "SELECT w.id||'.'||e.epoch||'.1' FROM workspace w,event_stream e",
            [],
            |r| r.get::<_, String>(0),
        )
        .unwrap();

    let later = START + 20 * 365 * DAY;
    clean(&store, later);
    assert_eq!(count(&store, "journal"), tasks);
    assert_eq!(count(&store, "identity_audit"), access);
    for table in ["journal", "identity_audit"] {
        assert!(write(&store, &format!("DELETE FROM {table}")).is_err());
    }
    for value in [json!(0), json!(4), json!("1"), json!(1.5)] {
        assert!(
            store
                .history_settings(actor, HASH, later, &json!({"years":value}))
                .is_err()
        );
    }
    let page = store
        .history_settings(actor, HASH, later, &json!({"export":"tasks"}))
        .unwrap();
    assert_eq!(page["rows"].as_array().unwrap().len() as i64, tasks);
    assert_eq!(page["rows"][1]["changes"]["title"][1], "Edit 1");

    // Everything older than a year goes, except the newest entry of each kind.
    let saved = store
        .history_settings(actor, HASH, later, &json!({"years":1}))
        .unwrap();
    assert_eq!(saved["years"], 1);
    clean(&store, later);
    assert_eq!(count(&store, "journal"), 1);
    assert_eq!(
        count(
            &store,
            "identity_audit WHERE action NOT IN ('setup','retention')"
        ),
        0
    );
    assert_eq!(count(&store, "identity_audit WHERE action='setup'"), 1);
    assert!(write(&store, "DELETE FROM journal").is_err());
    assert!(matches!(
        store.preview_feed(HASH, later, None, vec![("cursor".to_owned(), cursor)]),
        Err(feed::FeedError::ExpiredCursor)
    ));

    // The next edit continues the numbering.
    store
        .preview_save(actor, HASH, later, save(6, 5, "After"))
        .unwrap();
    store.publish_pending(|| {}).unwrap();
    assert_eq!(
        count(&store, &format!("journal WHERE seq={}", tasks + 1)),
        1
    );

    std::fs::set_permissions(
        dir.path(),
        std::os::unix::fs::PermissionsExt::from_mode(0o700),
    )
    .unwrap();
    // A trusted current copy still carries its later entries into the archive.
    let fresh = tempfile::tempdir().unwrap();
    let path = fresh.path().join("carried");
    backup::restore_with_options(
        &older,
        &path,
        later,
        backup::RestoreOptions {
            authority_from: Some(dir.path()),
            ..Default::default()
        },
    )
    .unwrap();
    let copy = Store::open(&path).unwrap();
    assert_eq!(count(&copy, "identity_audit WHERE action='retention'"), 1);

    let newer = dir.path().join("newer.vknative");
    store.backup(&newer).unwrap();
    let path = fresh.path().join("newer");
    backup::restore(&newer, &path, later).unwrap();
    let copy = Store::open(&path).unwrap();
    assert_eq!(count(&copy, "retention WHERE years=1"), 1);
}

#[test]
fn only_a_signed_in_owner_can_read_export_or_change_history() {
    let (_dir, store, _, actor) = open();
    let requests = [json!({}), json!({"export":"access"}), json!({"years":1})];
    for request in &requests {
        assert!(store.history_settings(actor, HASH, START, request).is_ok());
        assert_eq!(
            store.history_settings(actor, "other session", START, request),
            Err(TaskError::Unauthenticated)
        );
        assert_eq!(
            store.history_settings(Uuid::new_v4(), HASH, START, request),
            Err(TaskError::Unauthenticated)
        );
    }
    for role in ["admin", "member", "viewer"] {
        // Keep the session current, so only the role decides.
        write(&store, &format!("UPDATE accounts SET slot=1,role='{role}'")).unwrap();
        write(
            &store,
            "UPDATE sessions SET credential=(SELECT credential FROM accounts)",
        )
        .unwrap();
        for request in &requests {
            assert_eq!(
                store.history_settings(actor, HASH, START, request),
                Err(OWNER),
                "{role}"
            );
        }
    }
}

/// Prints table sizes for a simulated year. Run it in release mode:
/// `cargo test --release -p veritas-storage simulated_year -- --ignored --nocapture`
#[test]
#[ignore = "measures a year of team use"]
fn simulated_year() {
    // Set DAYS to measure a shorter period.
    let days: i64 = std::env::var("DAYS").map_or(250, |days| days.parse().unwrap());
    const EDITS: i64 = 100;
    let (dir, store, workspace, actor) = open();
    let note = "Agreed the next step with the customer and added the open questions. ".repeat(8);
    let mut board = save(1, 0, "Task").data;
    let task = board["tasks"][0].clone();
    let tasks = |board: &mut Value, n: i64| {
        let mut next = task.clone();
        next["id"] = json!(n);
        next["title"] = json!(format!("Prepare the customer handover for site {n}"));
        next["desc"] = json!(note);
        board["tasks"].as_array_mut().unwrap().push(next);
    };
    for n in 2..=150 {
        tasks(&mut board, n);
    }
    let (mut revision, mut version) = (1, 0);
    let mut spent = Duration::ZERO;
    let size = |label: &str| {
        let db = store
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)
            .unwrap();
        let tables = db
            .prepare("SELECT coalesce(m.tbl_name,s.name),sum(s.pgsize) FROM dbstat s LEFT JOIN sqlite_schema m ON m.name=s.name GROUP BY 1 HAVING sum(s.pgsize)>100000 ORDER BY 2 DESC")
            .unwrap()
            .query_map([], |r| Ok(json!([r.get::<_, String>(0)?, r.get::<_, i64>(1)?])))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        println!("{label} {} {}", status(&db).unwrap(), json!(tables));
    };
    // Disk syncs do not change any size. Leave them on for the timed cleanup.
    let sync = |mode: &str| {
        store
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
            .unwrap()
            .pragma_update(None, "synchronous", mode)
            .unwrap();
    };
    sync("OFF");
    for day in 0..days {
        // A working year spreads over 365 calendar days.
        let now = START + day * 365 * DAY / 250;
        for edit in 0..EDITS {
            let at = now + edit * 60_000;
            let index = ((day * 31 + edit * 7) % 150) as usize;
            match edit % 10 {
                0 => board["tasks"][index]["desc"] = json!(format!("{note} Update {day}.{edit}.")),
                1..=4 => {
                    board["tasks"][index]["s"] =
                        json!((board["tasks"][index]["s"].as_i64().unwrap() + 1) % 3)
                }
                5..=6 => board["tasks"][index]["priority"] = json!((day + edit) % 4),
                7 => board["tasks"][index]["minutes"] = json!(day * 10 + edit),
                _ => {
                    board["tasks"][index]["title"] =
                        json!(format!("Prepare the customer handover, step {day}.{edit}"))
                }
            }
            let mut input = save(revision, version, "");
            input.data = board.clone();
            let began = Instant::now();
            let receipt = store.preview_save(actor, HASH, at, input).unwrap();
            spent += began.elapsed();
            (revision, version) = (receipt.revision, receipt.version);
        }
        store.publish_pending(|| {}).unwrap();
        let mut db = store
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
            .unwrap();
        let tx = db.transaction().unwrap();
        if day == 0 {
            tx.execute("INSERT INTO connection_grants(id,workspace,policy,state,generation) VALUES('grant',?1,'{}','active',1)", [workspace.to_string()]).unwrap();
            tx.execute(
                "INSERT INTO workers(id,workspace,kind,enabled) VALUES('worker',?1,'builtin',1)",
                [workspace.to_string()],
            )
            .unwrap();
        }
        // Forty connection requests, ten agent runs and sixteen sign-ins a day.
        for n in 0..40 {
            let id = Uuid::new_v4().to_string();
            tx.execute("INSERT INTO connection_jobs(id,grant_id,request_key,fingerprint,edition,status,created,result,request) VALUES(?1,'grant',?1,zeroblob(32),'1','succeeded',?2,'VK-10@200',?3)",
                params![id, now + n, json!({"key":id,"project":"0","action":"task.create","edition":"1","fields":{"title":"Follow up","desc":note}}).to_string()]).unwrap();
        }
        for n in 0..10 {
            let id = Uuid::new_v4().to_string();
            tx.execute("INSERT INTO worker_jobs(id,workspace,worker,actor,session,request,fingerprint,consent,work,destination,expires,available,status,result) VALUES(?1,?2,'worker',?3,'s',?1,zeroblob(32),?1,?4,'Launch',?5,?5,'succeeded',?6)",
                params![id, workspace.to_string(), actor.to_string(), json!({"text":note}).to_string(), now + n, "+ changed line\n".repeat(1000)]).unwrap();
            for state in ["queued", "leased", "running", "succeeded"] {
                tx.execute("INSERT INTO worker_job_events(job,attempt,status,at,evidence) VALUES(?1,?1,?2,?3,'sha256:0000000000000000000000000000000000000000000000000000000000000000')", params![id, state, now]).unwrap();
            }
            tx.execute("INSERT INTO worker_job_attempts(id,job,generation,deadline,status) VALUES(?1,?1,1,?2,'succeeded')", params![id, now]).unwrap();
        }
        for _ in 0..16 {
            identity::audit(&tx, &actor.to_string(), "login", None, now).unwrap();
        }
        tx.commit().unwrap();
        if day == 0 || day == days / 2 {
            size(&format!("day {}", day + 1));
        }
        if std::env::var_os("KEEP").is_none() {
            loop {
                if !store.clean_history(now).unwrap() {
                    break;
                }
            }
        }
    }
    size("year");
    sync("FULL");
    let archive = dir.path().join("year.vknative");
    store.backup(&archive).unwrap();
    println!("backup {}", std::fs::metadata(&archive).unwrap().len());
    store
        .history_settings(actor, HASH, START, &json!({"years":1}))
        .unwrap();
    let later = START + 3 * 365 * DAY;
    // Keep editing while another thread cleans, as a running server would.
    let worker = {
        let store = store.clone();
        std::thread::spawn(move || {
            let mut batches = Vec::new();
            loop {
                let began = Instant::now();
                let more = store.clean_history(later).unwrap();
                batches.push(began.elapsed());
                if !more {
                    return batches;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
        })
    };
    let mut waits = Vec::new();
    while !worker.is_finished() {
        board["tasks"][0]["minutes"] = json!(waits.len() + 1);
        let mut input = save(revision, version, "");
        input.data = board.clone();
        let began = Instant::now();
        let receipt = store.preview_save(actor, HASH, later, input).unwrap();
        waits.push(began.elapsed());
        (revision, version) = (receipt.revision, receipt.version);
        std::thread::sleep(Duration::from_millis(10));
    }
    let mut batches = worker.join().unwrap();
    for (label, times) in [
        ("batches", &mut batches),
        ("edits during cleanup", &mut waits),
    ] {
        times.sort();
        let at = |part: usize| times[(times.len() - 1) * part / 100];
        println!(
            "{label}: {} median {:?} p95 {:?} slowest {:?}",
            times.len(),
            at(50),
            at(95),
            at(100)
        );
    }
    size("cleaned");
    println!("mean edit {:?}", spent / (days * EDITS) as u32);
}
