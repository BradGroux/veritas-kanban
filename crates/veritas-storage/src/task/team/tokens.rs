//! Credentials an owner or admin issues to an agent.
use super::{agents::Scope, *};
use veritas_core::access::allowed;

pub enum TokenChange<'a> {
    Issue {
        label: &'a str,
        digest: &'a str,
        scope: Option<Scope>,
    },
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
        let mut stmt = tx
            .prepare("SELECT id,label,expires,project,reads,creates,comments FROM agent_tokens WHERE expires>?1 ORDER BY rowid")?;
        Ok(stmt.query_map([now],|r|{
            let mut token=json!({"id":r.get::<_,String>(0)?,"label":r.get::<_,String>(1)?,"expires":r.get::<_,i64>(2)?});
            if let Some(project)=r.get::<_,Option<i64>>(3)? {
                let mut permissions=Vec::new();
                for (at,name) in [(4,"read"),(5,"create"),(6,"comment")] {
                    if r.get::<_,bool>(at)? { permissions.push(name); }
                }
                token["project"]=json!(project);
                token["permissions"]=json!(permissions);
            }
            Ok(token)
        })?.collect::<Result<_,_>>()?)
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
        if tx.query_row("SELECT revision FROM workspace", [], |r| r.get::<_, i64>(0))? != revision {
            return Err(TaskError::AccountChanged(
                "Access or workspace changed. Refresh Settings.",
            ));
        }
        let (action, id) = match change {
            TokenChange::Revoke(id) => {
                if tx.execute("DELETE FROM agent_tokens WHERE id=?1", [id.to_string()])? != 1 {
                    return Err(TaskError::Missing("Token unavailable."));
                }
                ("revokeToken", id)
            }
            TokenChange::Issue {
                label,
                digest,
                scope,
            } => {
                let label = label.trim();
                if !(1..=60).contains(&label.encode_utf16().count()) {
                    return Err(TaskError::InvalidInput("Check the agent label."));
                }
                tx.execute("DELETE FROM agent_tokens WHERE expires<=?1", [now])?;
                let agent = scope
                    .as_ref()
                    .map(|scope| agents::register(&tx, &current, label, scope, now))
                    .transpose()?;
                let days = scope.as_ref().map_or(30, |scope| scope.days);
                let grants = |pick: fn(&Scope) -> bool| scope.as_ref().is_some_and(pick);
                let id = Uuid::new_v4();
                if tx.execute(
                    "INSERT INTO agent_tokens SELECT ?1,id,credential,?2,?3,?4,?6,?7,?8,?9,?10
                   FROM accounts WHERE id=?5 AND (SELECT count(*) FROM agent_tokens)<50",
                    params![
                        id.to_string(),
                        digest,
                        label,
                        now.saturating_add(days * identity::DAY),
                        actor.to_string(),
                        agent,
                        scope.as_ref().map(|scope| scope.project),
                        grants(|scope| scope.read),
                        grants(|scope| scope.create),
                        grants(|scope| scope.comment)
                    ],
                )? != 1
                {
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
        let (id,project):(String,Option<i64>)=tx.query_row("SELECT t.id,t.project FROM agent_tokens t JOIN accounts a ON a.id=t.issuer
             WHERE t.digest=?1 AND t.expires>?2 AND a.credential=t.credential AND a.role IN ('admin','owner')",
             params![digest,now],|r|Ok((r.get(0)?,r.get(1)?))).optional()?.ok_or(TaskError::Unauthenticated)?;
        let mut counts = [0_u64; 4];
        if let Some(board) = records::read(&tx)? {
            for task in board["tasks"].as_array().ok_or(Error::InvalidIdentity)? {
                if task["bin"] == "archive"
                    || project.is_some_and(|project| task["p"] != project)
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
            scope: None,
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
