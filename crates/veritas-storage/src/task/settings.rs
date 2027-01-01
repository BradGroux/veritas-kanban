//! Transactional settings changes and recurring-work advancement.
use super::*;
use rusqlite::Transaction;
use veritas_core::settings;

const PREFERENCES_CHANGED: TaskError =
    TaskError::AccountChanged("Preferences changed. Refresh Settings.");

impl Store {
    pub fn transfer_settings(
        &self,
        actor: Uuid,
        hash: &str,
        now: i64,
        request: &Value,
    ) -> Result<Value, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let user = session(&tx, hash, now)?
            .filter(|user| user.id == actor)
            .ok_or(TaskError::Unauthenticated)?;
        let id = actor.to_string();
        let settings = settings::transfer(&id, &user.role, request)?;
        let (version, prefs): (i64, String) = tx.query_row(
            "SELECT version,prefs FROM preview_accounts WHERE id=?1",
            [&id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        if request["version"].as_f64() != Some(version as f64) {
            return Err(PREFERENCES_CHANGED);
        }
        let mut prefs = decode_json(&prefs)?;
        let saved = prefs.as_object_mut().ok_or(Error::InvalidIdentity)?;
        let selected = settings.as_object().ok_or(Error::InvalidIdentity)?;
        saved.extend(selected.clone());
        let next = increment(version)?;
        if tx.execute(
            "UPDATE preview_accounts SET prefs=?1,version=?2 WHERE id=?3 AND version=?4",
            params![prefs.to_string(), next, id, version],
        )? != 1
        {
            return Err(PREFERENCES_CHANGED);
        }
        identity::touch(&tx, hash, now)?;
        tx.commit()?;
        Ok(json!({"version":next,"settings":settings}))
    }

    pub fn configure_recurring(
        &self,
        actor: Uuid,
        hash: &str,
        now: i64,
        request: &Value,
        routes: &[String],
    ) -> Result<(), TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let user = session(&tx, hash, now)?
            .filter(|user| user.id == actor)
            .ok_or(TaskError::Unauthenticated)?;
        if !matches!(user.role.as_str(), "owner" | "admin") {
            return Err(TaskError::Denied(
                "Ask an owner or admin to manage recurring work.",
            ));
        }
        let stale = TaskError::AccountChanged("Workspace changed. Refresh and retry.");
        let revision = revision(&tx)?;
        let mut board = records::read(&tx)?.ok_or_else(|| stale.clone())?;
        if request["revision"].as_f64() != Some(revision as f64) {
            return Err(stale);
        }
        let routes = if user.role == "owner" && identity::state_team(&tx)?.is_none() {
            routes
        } else {
            &[]
        };
        settings::configure_with_agents(
            &mut board,
            request,
            user.slot,
            now,
            Uuid::new_v4(),
            routes,
        )?;
        let next = increment(revision)?;
        identity::audit(&tx, &actor.to_string(), "recurrence", None, now)?;
        commit(&tx, next, &board)?;
        identity::touch(&tx, hash, now)?;
        tx.commit()?;
        Ok(())
    }

    pub fn run_recurring(&self, now: i64, routes: &[String]) -> Result<bool, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let Some(old) = records::read(&tx)? else {
            return Ok(false);
        };
        if old.get("recurring").is_none() {
            return Ok(false);
        }
        let users = identity::accounts(&tx)?;
        let roles = users
            .iter()
            .map(|user| user.role.clone())
            .collect::<Vec<_>>();
        let mut next_board = old.clone();
        let routes = if identity::state_team(&tx)?.is_none() {
            routes
        } else {
            &[]
        };
        if !settings::run_due_with_agents(&mut next_board, &roles, now, routes)? {
            return Ok(false);
        }
        let people = commands::people(&users);
        let owner = users
            .iter()
            .find(|u| u.role == "owner")
            .ok_or(Error::InvalidIdentity)?;
        board::validate_with_agents(
            Some(&old),
            &mut next_board,
            &people,
            owner.slot,
            now,
            board::TaskAgentAuthority::Local(routes),
        )?;
        let next = increment(revision(&tx)?)?;
        commit(&tx, next, &next_board)?;
        let new_tasks = next_board["tasks"]
            .as_array()
            .ok_or(Error::InvalidIdentity)?;
        let task_count = old["tasks"].as_array().ok_or(Error::InvalidIdentity)?.len();
        for task in &new_tasks[..new_tasks.len().saturating_sub(task_count)] {
            let slot = task["events"][0][0]
                .as_i64()
                .ok_or(Error::InvalidIdentity)?;
            let actor = users
                .iter()
                .find(|user| user.slot == slot)
                .ok_or(Error::InvalidIdentity)?;
            let actor = actor.id.to_string();
            for entry in changes(None, &json!({"tasks":[task]}), &actor, next, now)
                .map_err(|_| Error::StoreUnavailable)?
            {
                tx.execute(
                    "INSERT INTO preview_journal(task,revision,actor,at,created,delta,origin)
                     VALUES (?1,?2,?3,?4,1,?5,'system')",
                    params![
                        entry["task"].as_i64(),
                        next,
                        actor,
                        now,
                        entry["delta"].to_string()
                    ],
                )?;
            }
        }
        tx.commit()?;
        Ok(true)
    }
}

fn revision(tx: &Transaction<'_>) -> Result<i64, TaskError> {
    Ok(
        tx.query_row("SELECT revision FROM preview_workspace", [], |row| {
            row.get(0)
        })?,
    )
}

fn commit(tx: &Transaction<'_>, revision: i64, board: &Value) -> Result<(), TaskError> {
    tx.execute("UPDATE preview_workspace SET revision=?1", [revision])?;
    records::commit(tx, revision, board)
}

pub(super) fn pause_actor(
    tx: &Transaction<'_>,
    board: &mut Value,
    actor: &str,
) -> Result<(), TaskError> {
    if let Some(slot) = tx
        .query_row(
            "SELECT slot FROM preview_accounts WHERE id=?1",
            [actor],
            |row| row.get::<_, i64>(0),
        )
        .optional()?
    {
        settings::pause(board, Some(slot));
    }
    Ok(())
}

#[cfg(test)]
mod tests;
