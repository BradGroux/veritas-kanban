use super::*;

#[derive(Clone, Deserialize, Serialize)]
pub struct Restore {
    pub revision: i64,
    pub version: i64,
    pub mutation: Uuid,
    pub task: i64,
    pub seq: i64,
    pub field: String,
}

#[derive(Clone, Deserialize, Serialize)]
pub(super) struct ConnectionScope {
    pub grant: Uuid,
    pub generation: i64,
    pub task: i64,
    pub project: i64,
    pub change: ConnectionChange,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum ConnectionChange {
    Executor(String),
    InitialBrief,
}

pub(super) enum Edit {
    Save(Save),
    LocalSave(Save, Vec<String>),
    ConnectionSave(Save, ConnectionScope),
    Command(Command),
    Restore(Restore),
    Git(git::GitEdit, Uuid),
    Coding(Box<jobs::CodingEdit>),
    Agent(team::agents::Create),
}

impl Edit {
    pub(super) fn base(&self) -> (i64, i64, Uuid) {
        match self {
            Self::Command(v) => (v.revision, v.version, v.mutation),
            Self::Save(v) | Self::LocalSave(v, _) | Self::ConnectionSave(v, _) => {
                (v.revision, v.version, v.mutation)
            }
            Self::Coding(v) => v.base(),
            // An agent adds to whatever is saved, so it has no base to compare.
            Self::Agent(v) => (0, 0, v.mutation),
            Self::Git(v, id) => (v.revision, v.version, *id),
            Self::Restore(v) => (v.revision, v.version, v.mutation),
        }
    }
    pub(super) fn fingerprint(&self) -> Result<[u8; 32], TaskError> {
        // RS02 serialized Save in struct order with sorted nested JSON keys.
        // Preserve old receipts when retaining field order for the change feed.
        let bytes = match self {
            Self::Save(input) | Self::LocalSave(input, _) => {
                let mut normalized = input.clone();
                normalized.data.sort_all_objects();
                serde_json::to_vec(&normalized)
            }
            Self::ConnectionSave(input, scope) => {
                let mut normalized = input.clone();
                normalized.data.sort_all_objects();
                serde_json::to_vec(&("connection-save", normalized, scope))
            }
            Self::Command(input) => {
                let mut normalized = input.body.clone();
                normalized.sort_all_objects();
                serde_json::to_vec(&("board-command", normalized))
            }
            Self::Coding(input) => input.fingerprint(),
            Self::Agent(input) => input.fingerprint(),
            Self::Git(input, _) => serde_json::to_vec(&("git", input)),
            Self::Restore(input) => serde_json::to_vec(&("restore-field", input)),
        }
        .map_err(|_| Error::StoreUnavailable)?;
        Ok(Sha256::digest(bytes).into())
    }
}

impl Restore {
    pub(super) fn apply(
        self,
        db: &Connection,
        current: Option<&Value>,
    ) -> Result<Value, TaskError> {
        let denied = TaskError::InvalidInput("Field cannot be restored.");
        let delta: String = db
            .query_row(
                "SELECT delta FROM journal WHERE seq=?1 AND task=?2 AND created=0",
                params![self.seq, self.task],
                |r| r.get(0),
            )
            .optional()?
            .ok_or_else(|| denied.clone())?;
        let value = veritas_core::task::proposed(&decode_json(&delta)?, &self.field)
            .ok_or_else(|| denied.clone())?;
        let mut board = current.cloned().ok_or_else(|| denied.clone())?;
        let target = board["tasks"]
            .as_array_mut()
            .and_then(|rows| rows.iter_mut().find(|t| t["id"] == self.task))
            .ok_or_else(|| denied.clone())?;
        if target["s"] == 3 || target[&self.field] == value {
            return Err(denied);
        }
        target[&self.field] = value;
        Ok(board)
    }
}

impl Store {
    /// A lost response must be reconciled against this owner's durable mutation.
    pub fn migration_receipt(
        &self,
        actor: Uuid,
        hash: &str,
        now: i64,
        request: Uuid,
    ) -> Result<Option<i64>, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        let current = session(&tx, hash, now)?
            .filter(|a| a.id == actor)
            .ok_or(TaskError::Unauthenticated)?;
        if current.role != "owner" {
            return Err(TaskError::Denied("Owner access required."));
        }
        Ok(tx
            .query_row(
                "SELECT revision FROM mutations WHERE actor=? AND request=?",
                params![actor.to_string(), request.to_string()],
                |r| r.get(0),
            )
            .optional()?)
    }
}
