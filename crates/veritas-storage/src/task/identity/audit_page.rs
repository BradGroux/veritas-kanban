use rusqlite::{OpenFlags, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::{Uuid, Variant};

use super::session;
use crate::{
    Store,
    task::{MAX_NUMBER, TaskError, decode_json, workspace_audit},
};

#[cfg(test)]
mod tests;

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
pub struct AuditQuery {
    pub category: String,
    pub actor: String,
    pub before: Option<AuditCursor>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct AuditCursor {
    pub at: i64,
    pub key: String,
}

#[derive(Debug, Serialize)]
pub struct AuditPage {
    pub items: Vec<Value>,
    pub before: Option<AuditCursor>,
}

const PAGE: usize = 25;
const BAD_FILTERS: TaskError = TaskError::InvalidInput("Could not process this request.");

fn valid_actor(actor: &str) -> bool {
    matches!(actor, "" | "operator" | "anonymous")
        || Uuid::parse_str(actor).is_ok_and(|id| {
            id.hyphenated().to_string().eq_ignore_ascii_case(actor)
                && (id.is_nil()
                    || id.is_max()
                    || (id.get_variant() == Variant::RFC4122
                        && (1..=8).contains(&id.get_version_num())))
        })
}

impl Store {
    pub fn preview_audit(
        &self,
        actor: Uuid,
        hash: &str,
        now: i64,
        query: AuditQuery,
    ) -> Result<AuditPage, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        let active = session(&tx, hash, now)?
            .filter(|user| user.id == actor)
            .ok_or(TaskError::Unauthenticated)?;
        if !veritas_core::access::allowed(&active.role, "invite") {
            return Err(TaskError::Denied("Owner or admin access required."));
        }
        if !matches!(
            query.category.as_str(),
            "" | "access" | "workspace" | "tasks" | "messages"
        ) || !valid_actor(&query.actor)
            || query.before.as_ref().is_some_and(|cursor| {
                !(0..=MAX_NUMBER).contains(&cursor.at) || cursor.key.encode_utf16().count() > 64
            })
        {
            return Err(BAD_FILTERS);
        }
        let workspace_actions = json!(workspace_audit::actions().collect::<Vec<_>>()).to_string();
        let mut statement=tx.prepare(
            "WITH events AS (
                SELECT a.at,'a'||coalesce(imported.original_id,printf('%020d',a.seq)) AS key,a.actor,a.action,a.target,
                  CASE WHEN a.action IN (SELECT value FROM json_each(?5)) THEN 'workspace' ELSE 'access' END AS category,
                  NULL AS revision,NULL AS origin,NULL AS delta,NULL AS project,NULL AS agent FROM identity_audit a
                  LEFT JOIN import_audit imported ON imported.seq=a.seq
                UNION ALL
                SELECT at,printf('t%020d',seq),actor,CASE WHEN created THEN 'created' ELSE 'edited' END,
                  task,'tasks',revision,origin,delta,NULL,
                  (SELECT g.name FROM agent_entries e JOIN agents g ON g.id=e.agent WHERE e.kind='task' AND e.entry=journal.seq) FROM journal
                UNION ALL
                SELECT at,printf('m%020d',seq),actor,'posted',task,'messages',NULL,NULL,NULL,project,
                  (SELECT g.name FROM agent_entries e JOIN agents g ON g.id=e.agent WHERE e.kind='comment' AND e.entry=room_messages.seq)
                  FROM room_messages
            )
            SELECT at,key,actor,action,target,category,revision,origin,delta,project,agent FROM events
             WHERE (?1='' OR actor=?1) AND (?2='' OR category=?2)
               AND (?3 IS NULL OR (at,key)<(?3,?4))
             ORDER BY at DESC,key DESC LIMIT 26"
        )?;
        let mut rows = statement.query(params![
            query.actor,
            query.category,
            query.before.as_ref().map(|cursor| cursor.at),
            query.before.as_ref().map(|cursor| cursor.key.as_str()),
            workspace_actions,
        ])?;
        let mut items = Vec::new();
        let mut last = None;
        while let Some(row) = rows.next()? {
            if items.len() == PAGE {
                return Ok(AuditPage {
                    items,
                    before: last,
                });
            }
            let at: i64 = row.get(0)?;
            let key: String = row.get(1)?;
            let delta: Option<String> = row.get(8)?;
            let target = match row.get_ref(4)? {
                rusqlite::types::ValueRef::Integer(value) => json!(value),
                _ => json!(row.get::<_, Option<String>>(4)?),
            };
            let mut item = json!({
                "at":at,"key":key,"actor":row.get::<_,String>(2)?,"action":row.get::<_,String>(3)?,
                "target":target,"category":row.get::<_,String>(5)?,"revision":row.get::<_,Option<i64>>(6)?,
                "origin":row.get::<_,Option<String>>(7)?,"project":row.get::<_,Option<i64>>(9)?
            });
            if let Some(agent) = row.get::<_, Option<String>>(10)? {
                item["agent"] = json!(agent);
            }
            if let Some(delta) = delta {
                let fields = decode_json(&delta)?;
                item["fields"] = json!(
                    fields
                        .as_object()
                        .map(|value| value
                            .keys()
                            .filter(|key| veritas_core::task::is_history_field(key))
                            .collect::<Vec<_>>())
                        .unwrap_or_default()
                );
            }
            items.push(item);
            last = Some(AuditCursor { at, key });
        }
        Ok(AuditPage {
            items,
            before: None,
        })
    }
}
