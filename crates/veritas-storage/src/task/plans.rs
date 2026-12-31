//! Bind plan previews and writes to the account and discussions in this transaction.
use super::*;
use veritas_core::{delivery, library, planning};

const INVALID: TaskError = TaskError::InvalidInput("Check the plan and selected work.");

pub(super) struct Scope {
    workspace: String,
    directory: Vec<Value>,
    discussed: Vec<i64>,
}

impl Scope {
    pub fn read(db: &Connection, users: &[Actor]) -> Result<Self, TaskError> {
        let workspace = db.query_row("SELECT id FROM preview_workspace", [], |r| r.get(0))?;
        let directory = users.iter().map(|a| json!(a)).collect();
        let discussed = db
            .prepare("SELECT DISTINCT task FROM preview_room_messages WHERE task IS NOT NULL")?
            .query_map([], |r| r.get(0))?
            .collect::<Result<_, _>>()?;
        Ok(Self {
            workspace,
            directory,
            discussed,
        })
    }

    fn context(&self, actor: &Actor, now: i64) -> planning::Context<'_> {
        planning::Context {
            workspace: &self.workspace,
            actor_slot: actor.slot,
            accounts: &self.directory,
            personal: false,
            now,
            discussed: &self.discussed,
        }
    }

    pub fn change(
        &self,
        actor: &Actor,
        now: i64,
        old: Option<&Value>,
        command: &Command,
    ) -> Result<Value, TaskError> {
        let board = old.ok_or(TaskError::Conflict)?;
        let body = &command.body;
        let id = task(body)?;
        let context = self.context(actor, now);
        match body["action"].as_str() {
            Some("apply-plan") => {
                let edition = body["edition"]
                    .as_i64()
                    .filter(|id| (1..=MAX_NUMBER).contains(id))
                    .ok_or(INVALID)?;
                let choices = body["selected"]
                    .as_array()
                    .filter(|s| (1..=10_000).contains(&s.len()))
                    .ok_or(INVALID)?;
                let selected = choices
                    .iter()
                    .map(|s| {
                        s.as_str()
                            .filter(|v| (1..=64).contains(&v.encode_utf16().count()))
                            .map(str::to_owned)
                            .ok_or(INVALID)
                    })
                    .collect::<Result<Vec<_>, _>>()?;
                Ok(planning::apply_selection(
                    board,
                    id,
                    edition,
                    &selected,
                    &command.mutation.to_string(),
                    &context,
                )?)
            }
            Some("undo-plan") => {
                let receipt = body["receipt"]
                    .as_str()
                    .filter(|v| Uuid::parse_str(v).is_ok())
                    .ok_or(INVALID)?;
                Ok(planning::undo_selection(board, id, receipt, &context)?)
            }
            _ => Err(INVALID),
        }
    }

    pub fn validate(
        &self,
        actor: &Actor,
        now: i64,
        old: Option<&Value>,
        board: &mut Value,
        initial_brief: Option<i64>,
    ) -> Result<(), TaskError> {
        let id = actor.id.to_string();
        if old.and_then(|v| v.get("recurring")) != board.get("recurring") {
            return Err(TaskError::Denied("Manage recurring work from Settings."));
        }
        library::validate(
            old,
            board,
            library::Actor {
                id: &id,
                slot: actor.slot,
                role: &actor.role,
            },
        )
        .map_err(|e| TaskError::Board(e.status(), e.to_string()))?;
        delivery::invalidate_decisions(old, board);
        delivery::validate_at(old, board, &self.directory, &id, now)?;
        planning::validate_with_initial_brief(
            old,
            board,
            &self.context(actor, now),
            initial_brief,
        )?;
        let previous = old
            .and_then(|b| b["goalEvents"].as_array())
            .map_or(0, Vec::len);
        if !board["goalEvents"][previous]["run"].is_null() {
            return Err(TaskError::Denied("Agent attempt unavailable."));
        }
        Ok(())
    }
}

fn task(body: &Value) -> Result<i64, TaskError> {
    body["task"]
        .as_i64()
        .filter(|n| (0..=MAX_NUMBER).contains(n))
        .ok_or(INVALID)
}

impl Store {
    pub(super) fn plan_preview(
        &self,
        actor: Uuid,
        hash: &str,
        now: i64,
        input: &Value,
    ) -> Result<Value, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        let current = session(&tx, hash, now)?
            .filter(|a| a.id == actor)
            .ok_or(TaskError::Unauthenticated)?;
        let scope = Scope::read(&tx, &identity::accounts(&tx)?)?;
        let (revision,version)=tx.query_row("SELECT revision,version FROM preview_workspace CROSS JOIN preview_accounts WHERE preview_accounts.id=?1",[actor.to_string()],|r|Ok((r.get(0)?,r.get(1)?)))?;
        let board = records::read(&tx)?.ok_or(TaskError::Missing("Task unavailable."))?;
        Ok(planning::preview(
            &board,
            task(input)?,
            revision,
            version,
            &scope.context(&current, now),
        )?)
    }
}
