//! Read operator exports from the pre-release server. No source database
//! or Javascript runtime is opened. Every insert goes to an isolated store.
use super::*;
use std::{
    collections::HashSet,
    io::{BufRead, BufReader},
};
use veritas_core::migration::personal::{digest_json, json_bytes};

fn shape(v: &Value, required: &str, optional: &str) -> Result<()> {
    let map = v.as_object().ok_or(INVALID)?;
    ensure(
        required.split_whitespace().all(|k| map.contains_key(k))
            && map.keys().all(|k| {
                required
                    .split_whitespace()
                    .chain(optional.split_whitespace())
                    .any(|s| s == k)
            }),
    )
}
fn string(v: &Value) -> Result<&str> {
    v.as_str().ok_or(INVALID)
}
fn number(v: &Value) -> Result<i64> {
    v.as_i64()
        .filter(|n| (0..=MAX_NUMBER).contains(n))
        .ok_or(INVALID)
}
fn uuid(v: &Value) -> Result<&str> {
    let raw = string(v)?;
    ensure(Uuid::parse_str(raw).is_ok_and(|id| id.to_string() == raw))?;
    Ok(raw)
}
fn array(v: &Value) -> Result<&[Value]> {
    v.as_array().map(Vec::as_slice).ok_or(INVALID)
}
fn list<'a>(v: &'a Value, k: &str) -> Result<&'a [Value]> {
    v.get(k)
        .map(array)
        .transpose()
        .map(|x| x.unwrap_or_default())
}
fn parse(s: &str) -> Result<Value> {
    serde_json::from_str(s).map_err(|_| INVALID)
}
fn bounded(s: &str, max: usize) -> bool {
    !s.trim().is_empty() && s.encode_utf16().count() <= max
}

fn recordings(tx: &Transaction<'_>, input: &mut BufReader<File>) -> Result<Value> {
    let mut hash = Sha256::new();
    let (mut clips, mut links, mut history, mut bytes) = (0u64, 0u64, 0u64, 0u64);
    let mut line = Vec::new();
    loop {
        line.clear();
        input
            .by_ref()
            .take(6 * 1024 * 1024)
            .read_until(b'\n', &mut line)
            .map_err(|_| INVALID)?;
        if line == b"null],\n" {
            break;
        }
        let r: Value = serde_json::from_slice(line.strip_suffix(b",\n").ok_or(INVALID)?)
            .map_err(|_| INVALID)?;
        hash.update(json_bytes(&r));
        hash.update(b"\n");
        let id = string(&r["id"])?;
        ensure(
            id.len() == 64
                && id
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()),
        )?;
        match string(&r["table"])? {
            "clips" => {
                shape(&r, "table id type video", "")?;
                let raw = string(&r["video"])?;
                let video = STANDARD.decode(raw).map_err(|_| INVALID)?;
                bytes += video.len() as u64;
                ensure(bytes <= media::LIMIT && STANDARD.encode(&video) == raw)?;
                tx.execute(
                    "INSERT INTO preview_clips VALUES(?,?,?)",
                    params![id, string(&r["type"])?, video],
                )?;
                clips += 1;
            }
            "links" => {
                shape(&r, "table id task guide", "")?;
                let guide = if r["guide"].is_null() {
                    None
                } else {
                    Some(string(&r["guide"])?)
                };
                tx.execute(
                    "INSERT INTO preview_clip_links VALUES(?,?,?)",
                    params![number(&r["task"])?, id, guide],
                )?;
                links += 1;
            }
            "history" => {
                shape(&r, "table id task actor action at", "")?;
                tx.execute(
                    "INSERT INTO preview_clip_history VALUES(?,?,?,?,?)",
                    params![
                        uuid(&r["actor"])?,
                        string(&r["action"])?,
                        number(&r["task"])?,
                        id,
                        number(&r["at"])?
                    ],
                )?;
                history += 1;
            }
            _ => return Err(INVALID),
        }
    }
    Ok(
        json!({"clips":clips,"links":links,"history":history,"bytes":bytes,"sha256":format!("{:x}",hash.finalize())}),
    )
}

pub(super) fn load(tx: &Transaction<'_>, file: File) -> Result<Value> {
    const PREFIX: &[u8] = b"{\"recordings\":[\n";
    let mut input = BufReader::new(file);
    let mut buf = Vec::new();
    let media = if input.fill_buf().map_err(|_| INVALID)?.starts_with(PREFIX) {
        input.consume(PREFIX.len());
        tx.execute_batch("PRAGMA defer_foreign_keys=ON")?;
        buf.push(b'{');
        Some(recordings(tx, &mut input)?)
    } else {
        None
    };
    const LIMIT: u64 = 256 * 1024 * 1024;
    input
        .take(LIMIT + 1)
        .read_to_end(&mut buf)
        .map_err(|_| INVALID)?;
    ensure(buf.len() <= LIMIT as usize)?;
    let doc: Value = serde_json::from_slice(&buf).map_err(|_| INVALID)?;
    drop(buf);
    shape(&doc, "manifest payload", "")?;
    let (m, p) = (&doc["manifest"], &doc["payload"]);
    shape(
        p,
        "workspace revision data accounts audit pending",
        "team history roomMessages roomReads privateState",
    )?;
    let version = if media.is_some() { 2 } else { 1 };
    shape(
        m,
        "format version scope excluded counts sha256",
        if version == 2 { "recordings" } else { "" },
    )?;
    let mut excluded = json!([
        "sessions",
        "invites",
        "users.password",
        "users.recovery",
        "server environment and provider tokens"
    ]);
    let old = m["excluded"] == excluded;
    excluded
        .as_array_mut()
        .ok_or(INVALID)?
        .push(json!("agent_tokens"));
    ensure(
        m["format"] == "veritas-web-7"
            && m["version"] == version
            && (old || m["excluded"] == excluded)
            && m["scope"]
                == "All persisted workspace content and account profiles. Access must be reissued.",
    )?;
    let digest = if let Some(stats) = media {
        ensure(m["recordings"] == stats)?;
        let mut hash = Sha256::new();
        hash.update(b"{\"payload\":");
        hash.update(json_bytes(p));
        hash.update(b",\"recordings\":");
        hash.update(json_bytes(&stats));
        hash.update(b"}");
        format!("{:x}", hash.finalize())
    } else {
        digest_json(p)
    };
    ensure(m["sha256"] == digest)?;
    let id = uuid(&p["workspace"])?;
    let revision = number(&p["revision"])?;
    let data = if p["data"].is_null() {
        None
    } else {
        Some(string(&p["data"])?)
    };
    tx.execute("DELETE FROM preview_record_snapshots", [])?;
    tx.execute(
        "UPDATE preview_workspace SET id=?,revision=?,board=?",
        params![id, revision, data],
    )?;
    records::initialize(tx)?;
    tx.execute("UPDATE preview_workspace SET board=NULL", [])?;
    let board = records::read(tx)?.unwrap_or(Value::Null);
    ensure(data.is_none() || board == parse(data.ok_or(INVALID)?)?)?;
    let accounts = array(&p["accounts"])?;
    ensure(!accounts.is_empty())?;
    let mut people = HashSet::new();
    for (slot, a) in accounts.iter().enumerate() {
        shape(a, "slot id username name role prefs version", "")?;
        let who = uuid(&a["id"])?;
        let user = string(&a["username"])?;
        let name = string(&a["name"])?;
        ensure(
            number(&a["slot"])? == slot as i64
                && people.insert(who)
                && bounded(name, 100)
                && (2..=48).contains(&user.len())
                && user.bytes().enumerate().all(|(i, c)| {
                    c.is_ascii_lowercase() || c.is_ascii_digit() || (i > 0 && b"._-".contains(&c))
                }),
        )?;
        let raw = string(&a["prefs"])?;
        let prefs = parse(raw)?;
        ensure(
            prefs["notify"].is_boolean()
                && prefs["dark"].is_boolean()
                && prefs["views"].is_array()
                && prefs["alerts"].is_array(),
        )?;
        board::preferences(&prefs, &prefs).map_err(|_| INVALID)?;
        tx.execute("INSERT INTO preview_accounts(slot,id,username,name,role,prefs,version) VALUES(?,?,?,?,?,?,?)",params![slot as i64,who,user,name,string(&a["role"])?,raw,number(&a["version"])?])?;
    }
    if let Some(team) = p.get("team") {
        shape(team, "host name", "")?;
        let host = string(&team["host"])?;
        let name = string(&team["name"])?;
        ensure(veritas_core::access::valid_host(host) && bounded(name, 80))?;
        tx.execute(
            "INSERT INTO preview_team SELECT 1,?,?,username,id FROM preview_accounts WHERE slot=0",
            params![host, name],
        )?;
    }
    let tasks = rows(&board["tasks"]);
    ensure(
        m["counts"]
            == json!({"accounts":accounts.len(),"tasks":tasks.len(),"audit":array(&p["audit"])?.len(),"pending":array(&p["pending"])?.len()}),
    )?;
    history(tx, p, &board, &people, revision)?;
    if let Some(state) = p.get("privateState") {
        private(tx, id, state, &people)?;
    }
    reconcile(tx, id, &digest, &board)?;
    let mut report = checked(tx, &digest)?;
    report["format"] = json!(format!("veritas-web-7.{version}"));
    report["workflowActivation"] = json!("blocked");
    Ok(report)
}

fn history(
    tx: &Transaction<'_>,
    p: &Value,
    board: &Value,
    people: &HashSet<&str>,
    revision: i64,
) -> Result<()> {
    let projects = rows(&board["projects"]).len() as i64;
    let mut ids = HashSet::new();
    for task in rows(&board["tasks"]) {
        ensure(ids.insert(number(&task["id"])?))?;
        let mut seen = HashSet::new();
        for w in list(task, "watchers")? {
            ensure(people.contains(uuid(w)?) && seen.insert(string(w)?))?;
        }
    }
    for e in list(board, "goalEvents")? {
        ensure(people.contains(uuid(&e["actor"])?) && ids.contains(&number(&e["task"])?))?;
    }
    for r in list(board, "recurring")? {
        ensure(number(&r["actor"])? < people.len() as i64 && number(&r["project"])? < projects)?;
    }
    for r in list(p, "roomMessages")? {
        shape(r, "seq actor request project task body at", "")?;
        let proj = r["project"].as_i64().ok_or(INVALID)?;
        let task = if r["task"].is_null() {
            None
        } else {
            Some(number(&r["task"])?)
        };
        let body = string(&r["body"])?;
        ensure(
            number(&r["seq"])? > 0
                && (-1..projects).contains(&proj)
                && task.is_none_or(|n| proj >= 0 && ids.contains(&n))
                && bounded(body, 10000),
        )?;
        tx.execute("INSERT INTO preview_room_messages(seq,actor,request,project,task,body,at) VALUES(?,?,?,?,?,?,?)",params![number(&r["seq"])?,uuid(&r["actor"])?,uuid(&r["request"])?,proj,task,body,number(&r["at"])?])?;
    }
    for r in list(p, "roomReads")? {
        shape(r, "seq actor project", "task")?;
        let task = r.get("task").map(number).transpose()?.unwrap_or(-1);
        ensure(tx.execute("INSERT INTO preview_room_reads(actor,project,task,seq) SELECT ?1,project,?2,seq FROM preview_room_messages WHERE seq=?3 AND project=?4 AND (?2=-1 OR task=?2)",params![uuid(&r["actor"])?,task,number(&r["seq"])?,r["project"].as_i64().ok_or(INVALID)?])?==1)?;
    }
    let mut seq = 0;
    for r in list(p, "history")? {
        shape(r, "seq revision task actor at created delta", "origin")?;
        ensure(
            number(&r["seq"])? > seq
                && number(&r["revision"])? <= revision
                && veritas_core::task::valid_history_delta(&r["delta"]),
        )?;
        seq = number(&r["seq"])?;
        tx.execute("INSERT INTO preview_journal(seq,task,revision,actor,at,created,delta,origin) VALUES(?,?,?,?,?,?,?,?)",params![seq,number(&r["task"])?,number(&r["revision"])?,uuid(&r["actor"])?,number(&r["at"])?,r["created"].as_bool().ok_or(INVALID)?,r["delta"].to_string(),r.get("origin").map(string).transpose()?.unwrap_or("human")])?;
    }
    for kind in ["audit", "pending"] {
        for r in array(&p[kind])? {
            shape(r, "id workspace actor action target at", "")?;
            let actor = string(&r["actor"])?;
            let action = string(&r["action"])?;
            ensure(
                r["workspace"] == p["workspace"]
                    && (matches!(actor, "anonymous" | "operator") || uuid(&r["actor"]).is_ok()),
            )?;
            ensure("projects taskTypes taskOrder templates procedures actions goals helpers discussion workspaceCreated profile recurrence addSkill editSkill removeSkill addReference editReference removeReference setup login join recover issueToken revokeToken invite resetMember operatorReset role logout revoke-browser revoke restore denied remove password".split_whitespace().any(|v|v==action))?;
            let target = if r["target"].is_null() {
                None
            } else {
                Some(uuid(&r["target"])?)
            };
            identity::audit(tx, actor, action, target, number(&r["at"])?)?;
            tx.execute(
                "INSERT INTO preview_import_audit VALUES(?,?,?)",
                params![tx.last_insert_rowid(), uuid(&r["id"])?, kind == "pending"],
            )?;
        }
    }
    Ok(())
}

fn workflow_history(row: &Value, r: &Value, people: &HashSet<&str>) -> Result<()> {
    let request = &r["request"];
    let event = &request["event"];
    shape(event, "title units ready", "")?;
    ensure(
        event["title"].is_string() && event["units"].is_number() && event["ready"].is_boolean(),
    )?;
    uuid(&row["id"])?;
    uuid(&row["workflow"])?;
    number(&row["due"])?;
    number(&request["due"])?;
    for field in ["project", "task"] {
        if let Some(n) = request.get(field) {
            number(n)?;
        }
    }
    if let Some(approver) = request.get("approver") {
        ensure(people.contains(uuid(approver)?))?;
    }
    if let Some(hook) = request.get("webhook") {
        shape(hook, "grantId job", "")?;
        uuid(&hook["grantId"])?;
        uuid(&hook["job"])?;
    }
    ensure(people.contains(uuid(&row["actor"])?)
        && ["id","actor","workflow","status"].iter().all(|k|row[*k]==r[*k])
        && ["id","workflow","project","approver","liveAgent"].iter().all(|k|request.get(*k)==r.get(*k))
        && request.get("liveAgent").is_none_or(|v|v==true)
        && number(&request["edition"])? >0
        && r["definition"]["edition"]==request["edition"]
        && number(&r["revision"])?>0
        && !array(&r["events"])?.is_empty()
        && "scheduled armed wait approval complete cancelled expired rejected failed agent dispatching uncertain".split_whitespace().any(|s|s==r["status"]))?;
    if let Some(grant) = request.get("watchGrant") {
        uuid(grant)?;
        ensure(
            r["initiation"] == "arm"
                && r["definition"]["trigger"] == "webhook"
                && request.get("task").is_none()
                && request.get("project").is_some()
                && request.get("webhook").is_none()
                && r["watchGrant"] == *grant
                && number(&r["watchGeneration"])? > 0,
        )?;
        if let Some(hook) = r.get("webhook") {
            ensure(hook["grantId"] == *grant)?;
            uuid(&hook["job"])?;
            number(&r["task"])?;
        } else {
            ensure(r.get("task").is_none())?;
        }
    } else {
        ensure(r.get("task") == request.get("task") && r.get("watchGrant").is_none())?;
    }
    ensure(veritas_core::workflow::simulate(&r["definition"], &r["event"], &json!([]), &[]).is_ok())
}

fn private(tx: &Transaction<'_>, id: &str, state: &Value, people: &HashSet<&str>) -> Result<()> {
    shape(
        state,
        "rounds connection_stop connection_policies connection_jobs connection_inputs",
        "runs",
    )?;
    connections::import(tx, id, state)?;
    let mut seq = 0;
    let mut ids = HashSet::new();
    for row in array(&state["rounds"])? {
        shape(row, "id task seq data", "")?;
        ensure(number(&row["seq"])? > seq && ids.insert(uuid(&row["id"])?))?;
        seq = number(&row["seq"])?;
        let raw = string(&row["data"])?;
        let r = parse(raw)?;
        ensure(
            r["id"] == row["id"]
                && people.contains(uuid(&r["owner"])?)
                && people.contains(uuid(&r["author"])?)
                && number(&r["started"])? < number(&r["deadline"])?
                && r["edition"]["checks"].is_array()
                && r["resolutions"].is_array()
                && bounded(string(&r["question"])?, 10000),
        )?;
        let count = match string(&r["mode"])? {
            "choice" => 3,
            "result" => 2,
            "advice" => 0,
            _ => return Err(INVALID),
        };
        let mut seats = HashSet::new();
        for s in array(&r["seats"])? {
            ensure(
                people.contains(uuid(s)?)
                    && s != &r["author"]
                    && (count != 3 || s != &r["owner"])
                    && seats.insert(string(s)?),
            )?;
        }
        ensure(seats.len() == count)?;
        for w in array(&r["withdrawn"])? {
            ensure(seats.contains(string(w)?))?;
        }
        ensure(veritas_core::review::valid_archive(&r))?;
        tx.execute(
            "INSERT INTO preview_rounds(seq,workspace,task,id,data) VALUES(?,?,?,?,?)",
            params![seq, id, number(&row["task"])?, uuid(&row["id"])?, raw],
        )?;
    }
    for row in list(state, "runs")? {
        shape(row, "id workflow actor due status record", "")?;
        let r = parse(string(&row["record"])?)?;
        workflow_history(row, &r, people)?;
        tx.execute(
            "INSERT INTO preview_workflow_runs(id,record,due,held) VALUES(?,?,?,1)",
            params![
                uuid(&row["id"])?,
                string(&row["record"])?,
                number(&row["due"])?
            ],
        )?;
    }
    Ok(())
}
pub(super) fn board_inventory(board: &Value) -> Result<Value> {
    let mut items = Vec::new();
    for t in rows(&board["tasks"]) {
        let mut attachments = Vec::new();
        for (i, s) in rows(&t["sources"]).iter().enumerate() {
            if let Some(encoded) = s["bytes"].as_str() {
                let bytes = STANDARD.decode(encoded).map_err(|_| INVALID)?;
                attachments.push(json!({"index":i,"bytes":bytes.len(),"sha256":format!("{:x}",Sha256::digest(bytes))}));
            }
        }
        items.push(json!({"id":t["id"],"sha256":digest_json(t),"fields":t.as_object().ok_or(INVALID)?.keys().collect::<Vec<_>>(),"links":t["links"],"parent":t["parent"],"attachments":attachments}));
    }
    Ok(json!({"sourceBoard":digest_json(board),"tasks":items}))
}
fn reconcile(tx: &Transaction<'_>, id: &str, digest: &str, board: &Value) -> Result<()> {
    let report = json!({"board":board_inventory(board)?,"excluded":["credentials","sessions","invitations","agent tokens"],"runs":"history only","connections":"paused","pending":"retained locally"});
    tx.execute(
        "INSERT INTO preview_import_manifest VALUES(?,?,?)",
        params![id, digest, report.to_string()],
    )?;
    Ok(())
}
