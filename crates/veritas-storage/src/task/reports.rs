//! Reports and activity project a single authorized SQLite snapshot.
use super::*;

const INVALID: TaskError = TaskError::InvalidInput("Invalid request.");

impl Store {
    pub fn board_report(
        &self,
        actor: Uuid,
        hash: &str,
        now: i64,
        activity: Option<Value>,
    ) -> Result<Value, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        session(&tx, hash, now)?
            .filter(|user| user.id == actor)
            .ok_or(TaskError::Unauthenticated)?;
        let board = records::read(&tx)?.unwrap_or_default();
        let project = activity
            .as_ref()
            .and_then(|v| v.get("project"))
            .map_or(Ok(-1), |v| v.as_i64().ok_or(INVALID))?;
        let ids: Vec<_> = board["tasks"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|t| {
                board::visible_task(&board, t)
                    && (project == -1 || t["p"] == project)
                    && (activity.is_some() || t["bin"] == "")
            })
            .map(|t| &t["id"])
            .collect();
        let selection = json!(ids).to_string();
        if let Some(query) = activity {
            let actor = query
                .get("actor")
                .map_or(Ok(""), |v| v.as_str().ok_or(INVALID))?;
            if !matches!(actor, "" | "agent" | "system") && Uuid::parse_str(actor).is_err() {
                return Err(INVALID);
            }
            let bound = |key: &str| {
                if query["before"].is_null() {
                    Ok(MAX_NUMBER)
                } else {
                    query["before"][key]
                        .as_i64()
                        .filter(|n| *n >= 0)
                        .ok_or(INVALID)
                }
            };
            let mut statement = tx.prepare(
                "SELECT seq,actor,at,task,created,delta,origin,
                (SELECT g.name FROM agent_entries e JOIN agents g ON g.id=e.agent WHERE e.kind='task' AND e.entry=journal.seq)
                FROM journal WHERE (at,seq)<(?1,?2) AND task IN (SELECT value FROM json_each(?3))
                AND (?4='' OR (CASE WHEN origin IN ('agent','system') THEN origin ELSE actor END)=?4) ORDER BY at DESC,seq DESC LIMIT 26",
            )?;
            let mut rows =
                statement.query(params![bound("at")?, bound("seq")?, selection, actor])?;
            let mut items = Vec::new();
            while let Some(r) = rows.next()? {
                let delta = decode_json(&r.get::<_, String>(5)?)?;
                let fields = delta
                    .as_object()
                    .ok_or(Error::InvalidIdentity)?
                    .keys()
                    .collect::<Vec<_>>();
                let mut item = json!({"seq":r.get::<_,i64>(0)?,"actor":r.get::<_,String>(1)?,"origin":r.get::<_,String>(6)?,"at":r.get::<_,i64>(2)?,
                    "task":r.get::<_,i64>(3)?,"created":r.get::<_,bool>(4)?,"fields":fields});
                if let Some(agent) = r.get::<_, Option<String>>(7)? {
                    item["agent"] = json!(agent);
                }
                items.push(item);
            }
            let more = items.len() > 25;
            items.truncate(25);
            Ok(json!({"rows":items,"more":more}))
        } else {
            let revision: i64 = tx.query_row("SELECT revision FROM workspace", [], |r| r.get(0))?;
            let mut stmt = tx.prepare(
                "SELECT task,at,created,delta FROM journal
                WHERE task IN (SELECT value FROM json_each(?1))
                AND (json_type(delta,'$.s') IS NOT NULL OR json_type(delta,'$.started') IS NOT NULL)
                ORDER BY seq",
            )?;
            let mut rows = stmt.query([selection])?;
            let mut events = Vec::new();
            while let Some(r) = rows.next()? {
                let delta = decode_json(&r.get::<_, String>(3)?)?;
                let done = !r.get::<_, bool>(2)? && delta["s"][1] == 3;
                let start = &delta["started"][0];
                if done
                    || start
                        .as_i64()
                        .is_some_and(|v| (-MAX_NUMBER..=MAX_NUMBER).contains(&v))
                {
                    events.push(json!({"task":r.get::<_,i64>(0)?,"at":r.get::<_,i64>(1)?,"done":done,"start":start}));
                }
            }
            Ok(json!({"revision":revision,"events":events}))
        }
    }
}
