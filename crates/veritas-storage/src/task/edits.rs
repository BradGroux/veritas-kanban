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

pub(super) enum Edit {
    Save(Save),
    Command(Command),
    Restore(Restore),
}

impl Edit {
    pub(super) fn base(&self) -> (i64, i64, Uuid) {
        match self {
            Self::Command(v) => (v.revision, v.version, v.mutation),
            Self::Save(v) => (v.revision, v.version, v.mutation),
            Self::Restore(v) => (v.revision, v.version, v.mutation),
        }
    }
    pub(super) fn fingerprint(&self) -> Result<[u8; 32], TaskError> {
        // RS02 serialized Save in struct order with sorted nested JSON keys.
        // Preserve old receipts when retaining field order for the change feed.
        let bytes = match self {
            Self::Save(input) => {
                let mut normalized = input.clone();
                normalized.data.sort_all_objects();
                serde_json::to_vec(&normalized)
            }
            Self::Command(input) => {
                let mut normalized = input.body.clone();
                normalized.sort_all_objects();
                serde_json::to_vec(&("board-command", normalized))
            }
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
                "SELECT delta FROM preview_journal WHERE seq=?1 AND task=?2 AND created=0",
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
