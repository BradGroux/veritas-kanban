//! The agents people are responsible for. An agent is never an account: it has
//! no slot, can't be a task's owner or reviewer, and can't decide a review.
use super::*;
use crate::task::records;
use veritas_core::access::allowed;

/// What people type after `@`. Names without two plain letters have none.
pub(in crate::task) fn handle(name: &str) -> Option<String> {
    let mut handle = String::new();
    for c in name.trim().chars() {
        if c.is_ascii_alphanumeric() {
            handle.push(c.to_ascii_lowercase());
        } else if c.is_alphanumeric() {
            return None;
        } else if !handle.is_empty() && !handle.ends_with('-') {
            handle.push('-');
        }
    }
    handle.truncate(48);
    let handle = handle.trim_end_matches('-');
    (handle.len() >= 2).then(|| handle.to_owned())
}

/// A new person can't take the handle of an agent people already mention.
pub(in crate::task) fn check_username(db: &Connection, username: &str) -> Result<(), TaskError> {
    let mut names = db.prepare("SELECT name FROM agents WHERE removed IS NULL")?;
    for name in names.query_map([], |r| r.get::<_, String>(0))? {
        if handle(&name?).as_deref() == Some(username) {
            return Err(TaskError::InvalidInput(
                "An agent uses this name. Choose a different username.",
            ));
        }
    }
    Ok(())
}

/// End every token a person issued, as their access or sign-in changes.
pub(in crate::task) fn stop(db: &Connection, owner: Uuid) -> Result<(), TaskError> {
    db.execute(
        "DELETE FROM agent_tokens WHERE issuer=?1",
        [owner.to_string()],
    )?;
    db.execute("DELETE FROM app_keys WHERE issuer=?1", [owner.to_string()])?;
    db.execute(
        "DELETE FROM agent_wakes WHERE agent IN (SELECT id FROM agents WHERE owner=?1)",
        [owner.to_string()],
    )?;
    Ok(())
}

impl Store {
    /// Agents still in use, each with its owner and the projects it can work in.
    pub fn agents(&self, now: i64) -> Result<Vec<Value>, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let db = db.transaction()?;
        if !db.query_row(
            "SELECT EXISTS(SELECT 1 FROM agents WHERE removed IS NULL)",
            [],
            |r| r.get::<_, bool>(0),
        )? {
            return Ok(vec![]);
        }
        let asked = attention::assigned(&db, records::read(&db)?.as_ref())?;
        let mut statement = db.prepare(
            "SELECT g.id,g.name,a.slot,
                    (SELECT json_group_array(project) FROM (SELECT DISTINCT t.project FROM agent_tokens t
                     WHERE t.agent=g.id AND t.project IS NOT NULL AND t.expires>?1
                       AND t.credential=a.credential AND a.role IN ('admin','owner') ORDER BY t.project))
             FROM agents g JOIN accounts a ON a.id=g.owner
             WHERE g.removed IS NULL ORDER BY g.seq",
        )?;
        let rows = statement.query_map([now], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, String>(3)?,
            ))
        })?;
        rows.map(|row| {
            let (id, name, owner, projects) = row?;
            let tasks: Vec<_> = asked
                .iter()
                .filter(|(agent, _)| *agent == id)
                .map(|(_, task)| task)
                .collect();
            Ok(
                json!({"id":id,"tasks":tasks,"wake":wake::status(&db,&id,now)?,"handle":handle(&name),"name":name,"owner":owner,
                "projects":crate::task::decode_json(&projects)?}),
            )
        })
        .collect()
    }

    pub fn manage_agents(
        &self,
        actor: Uuid,
        hash: &str,
        now: i64,
        input: &Value,
    ) -> Result<(), TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let current = session(&tx, hash, now)?
            .filter(|a| a.id == actor)
            .ok_or(TaskError::Unauthenticated)?;
        if matches!(input["action"].as_str(), Some("assign" | "release")) {
            if !allowed(&current.role, "edit") {
                return Err(TaskError::Denied("Viewer access is read-only."));
            }
            attention::ask(&tx, actor, records::read(&tx)?.as_ref(), input, now)?;
            identity::touch(&tx, hash, now)?;
            identity::bump(&tx)?;
            tx.commit()?;
            return Ok(());
        }
        if !allowed(&current.role, "issueToken") {
            return Err(TaskError::Denied("Owner access required."));
        }
        if input["action"] == "wake" {
            wake::approve(&tx, actor, input, now)?;
            let agent = input["agent"].as_str();
            identity::audit(&tx, &actor.to_string(), "wakeAgent", agent, now)?;
            identity::bump(&tx)?;
            tx.commit()?;
            return Ok(());
        }
        let agent = input["agent"]
            .as_str()
            .filter(|_| input["action"] == "remove")
            .ok_or(TaskError::InvalidInput("Choose an agent to remove."))?;
        // A repeated request finds the agent already removed.
        if tx.execute(
            "UPDATE agents SET removed=?2 WHERE id=?1 AND removed IS NULL",
            params![agent, now],
        )? != 1
        {
            return Err(TaskError::Missing("This agent is already removed."));
        }
        for table in [
            "agent_tokens",
            "agent_requests",
            "agent_inbox",
            "agent_reads",
            "agent_wakes",
            "agent_runs",
        ] {
            tx.execute(&format!("DELETE FROM {table} WHERE agent=?1"), [agent])?;
        }
        identity::audit(&tx, &actor.to_string(), "removeAgent", Some(agent), now)?;
        identity::bump(&tx)?;
        tx.commit()?;
        Ok(())
    }
}
