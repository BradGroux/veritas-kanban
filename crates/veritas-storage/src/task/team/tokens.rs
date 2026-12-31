//! Agent credentials can read aggregate counts only.
use super::*;
use veritas_core::access::allowed;

pub(super) fn initialize(db: &Connection) -> Result<(), TaskError> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS preview_agent_tokens (
      id TEXT PRIMARY KEY, issuer TEXT NOT NULL REFERENCES preview_accounts(id),
      credential INTEGER NOT NULL,digest TEXT UNIQUE NOT NULL,label TEXT NOT NULL,expires INTEGER NOT NULL
    ) STRICT;
    CREATE TRIGGER IF NOT EXISTS withdraw_tokens AFTER UPDATE OF credential,role ON preview_accounts
    WHEN OLD.credential!=NEW.credential OR NEW.role NOT IN ('admin','owner')
    BEGIN DELETE FROM preview_agent_tokens WHERE issuer=NEW.id; END;")?;
    Ok(())
}

pub enum TokenChange<'a> {
    Issue { label: &'a str, digest: &'a str },
    Revoke(Uuid),
}

impl Store {
    pub fn agent_tokens(&self, actor: Uuid, hash: &str, now: i64) -> Result<Vec<Value>, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        let current = session(&tx, hash, now)?
            .filter(|a| a.id == actor)
            .ok_or(TaskError::Unauthenticated)?;
        if !allowed(&current.role, "issueToken") {
            return Ok(vec![]);
        }
        let mut stmt = tx.prepare(
            "SELECT id,label,expires FROM preview_agent_tokens WHERE expires>?1 ORDER BY rowid",
        )?;
        Ok(stmt.query_map([now],|r|Ok(json!({"id":r.get::<_,String>(0)?,"label":r.get::<_,String>(1)?,"expires":r.get::<_,i64>(2)?})))?.collect::<Result<_,_>>()?)
    }
    pub fn change_agent_token(
        &self,
        actor: Uuid,
        hash: &str,
        now: i64,
        revision: i64,
        change: TokenChange<'_>,
    ) -> Result<(), TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let current = session(&tx, hash, now)?
            .filter(|a| a.id == actor)
            .ok_or(TaskError::Unauthenticated)?;
        if !allowed(&current.role, "issueToken") {
            return Err(TaskError::Denied("Owner access required."));
        }
        if tx.query_row("SELECT revision FROM preview_workspace", [], |r| {
            r.get::<_, i64>(0)
        })? != revision
        {
            return Err(TaskError::AccountChanged(
                "Access or workspace changed. Refresh Settings.",
            ));
        }
        let (action, id) = match change {
            TokenChange::Revoke(id) => {
                if tx.execute(
                    "DELETE FROM preview_agent_tokens WHERE id=?1",
                    [id.to_string()],
                )? != 1
                {
                    return Err(TaskError::Missing("Token unavailable."));
                }
                ("revokeToken", id)
            }
            TokenChange::Issue { label, digest } => {
                let label = label.trim();
                if !(1..=60).contains(&label.encode_utf16().count()) {
                    return Err(TaskError::InvalidInput("Check the agent label."));
                }
                tx.execute("DELETE FROM preview_agent_tokens WHERE expires<=?1", [now])?;
                let id = Uuid::new_v4();
                if tx.execute("INSERT INTO preview_agent_tokens SELECT ?1,id,credential,?2,?3,?4
                   FROM preview_accounts WHERE id=?5 AND (SELECT count(*) FROM preview_agent_tokens)<50",
                   params![id.to_string(),digest,label,now.saturating_add(30*identity::DAY),actor.to_string()])?!=1{
                    return Err(TaskError::InvalidInput("Revoke an unused token first."));
                }
                ("issueToken", id)
            }
        };
        identity::audit(&tx, &actor.to_string(), action, Some(&id.to_string()), now)?;
        identity::bump(&tx)?;
        tx.commit()?;
        Ok(())
    }
    pub fn agent_summary(&self, digest: &str, now: i64) -> Result<Value, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        let id:String=tx.query_row("SELECT t.id FROM preview_agent_tokens t JOIN preview_accounts a ON a.id=t.issuer
             WHERE t.digest=?1 AND t.expires>?2 AND a.credential=t.credential AND a.role IN ('admin','owner')",
             params![digest,now],|r|r.get(0)).optional()?.ok_or(TaskError::Unauthenticated)?;
        let mut counts = [0_u64; 4];
        if let Some(board) = records::read(&tx)? {
            for task in board["tasks"].as_array().ok_or(Error::InvalidIdentity)? {
                if task["bin"] == "archive"
                    || board["archived"]
                        .as_array()
                        .is_some_and(|a| a.contains(&task["p"]))
                {
                    continue;
                }
                let status = task["s"].as_u64().ok_or(Error::InvalidIdentity)?;
                *counts
                    .get_mut(status as usize)
                    .ok_or(Error::InvalidIdentity)? += 1;
            }
        }
        Ok(json!({"agent":id,"counts":counts}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task::Save;
    #[test]
    fn summaries_hide_content_and_expire_even_if_a_session_remains() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::open(directory.path()).unwrap();
        store.preview_workspace().unwrap();
        let owner = store
            .preview_setup("owner", "Owner", "phc", "session", 5000)
            .unwrap()
            .id;
        let tasks = (0..4)
            .map(|index| {
                json!({
                    "id":index,"p":if index==3 {1}else{0},"type":0,"title":"never export","s":index,
                    "owner":-1,"reviewer":-1,"minutes":0,"date":"","checks":[],
                    "bin":(["","backlog","archive",""][index])
                })
            })
            .collect::<Vec<_>>();
        let save = Save {
            revision: 1,
            version: 0,
            mutation: Uuid::new_v4(),
            name: "Owner".into(),
            data: json!({
                "tasks":tasks,"projects":["Live","Archived"],"archived":[1],"types":["Task"],"templates":[],"messages":[],
                "dark":false,"notify":true,"views":[],"alerts":[]
            }),
        };
        store.preview_save(owner, "session", 1, save).unwrap();
        let issue = || TokenChange::Issue {
            label: "Counts",
            digest: "test digest",
        };
        assert!(
            store
                .change_agent_token(owner, "session", 2, 1, issue())
                .is_err()
        );
        store
            .change_agent_token(owner, "session", 2, 2, issue())
            .unwrap();
        let list = store.agent_tokens(owner, "session", 3).unwrap();
        assert_eq!(list.len(), 1);
        let id = list[0]["id"].as_str().unwrap();
        assert_eq!(
            store.agent_summary("test digest", 3).unwrap(),
            json!({"agent":id,"counts":[1,1,0,0]})
        );
        assert!(
            store
                .agent_summary("test digest", 2 + 30 * identity::DAY)
                .is_err()
        );
        store
            .change_agent_token(
                owner,
                "session",
                4,
                3,
                TokenChange::Revoke(Uuid::parse_str(id).unwrap()),
            )
            .unwrap();
        assert!(store.agent_summary("test digest", 5).is_err());
    }
}
