use rusqlite::{OpenFlags, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use super::session;
use crate::{
    Store,
    task::{TaskError, decode_json},
};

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
            return Err(TaskError::Denied("Owner access required."));
        }
        if !matches!(
            query.category.as_str(),
            "" | "access" | "workspace" | "tasks" | "messages"
        ) || (!matches!(query.actor.as_str(), "" | "operator" | "anonymous")
            && Uuid::parse_str(&query.actor).is_err())
            || query
                .before
                .as_ref()
                .is_some_and(|cursor| cursor.at < 0 || cursor.key.len() > 64)
        {
            return Err(TaskError::InvalidInput("Check the audit filters."));
        }
        let mut statement=tx.prepare(
            "WITH events AS (
                SELECT at,printf('a%020d',seq) AS key,actor,action,target,'access' AS category,
                  NULL AS revision,NULL AS origin,NULL AS delta,NULL AS project FROM preview_identity_audit
                UNION ALL
                SELECT at,printf('t%020d',seq),actor,CASE WHEN created THEN 'created' ELSE 'edited' END,
                  task,'tasks',revision,'human',delta,NULL FROM preview_journal
                UNION ALL
                SELECT at,printf('m%020d',seq),actor,'posted',task,'messages',NULL,NULL,NULL,project
                  FROM preview_room_messages
            )
            SELECT at,key,actor,action,target,category,revision,origin,delta,project FROM events
             WHERE (?1='' OR actor=?1) AND (?2='' OR category=?2)
               AND (?3 IS NULL OR (at,key)<(?3,?4))
             ORDER BY at DESC,key DESC LIMIT 26"
        )?;
        let mut rows = statement.query(params![
            query.actor,
            query.category,
            query.before.as_ref().map(|cursor| cursor.at),
            query.before.as_ref().map(|cursor| cursor.key.as_str()),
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
            if let Some(delta) = delta {
                let fields = decode_json(&delta)?;
                item["fields"] = json!(
                    fields
                        .as_object()
                        .map(|value| value.keys().collect::<Vec<_>>())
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
