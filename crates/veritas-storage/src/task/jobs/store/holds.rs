use super::*;
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};
use veritas_core::board::visible_task;

const LOCAL_OWNER: TaskError = TaskError::Denied("Use the local owner workspace.");
const STALE_HOLD: TaskError = TaskError::AccountChanged("Worker hold changed. Refresh the task.");

#[derive(Serialize)]
struct Hold {
    run: Uuid,
    attempt: Uuid,
    status: Status,
    kind: String,
}

fn local_workspace(tx: &Transaction<'_>, owner: Owner<'_>, now: i64) -> Result<Uuid, TaskError> {
    authorize_owner(tx, owner, now)?;
    if tx.prepare("SELECT 1 FROM team")?.exists([])? {
        return Err(LOCAL_OWNER);
    }
    workspace_id(tx)
}

fn holds(
    tx: &Transaction<'_>,
    workspace: Uuid,
    task: Option<i64>,
) -> Result<BTreeMap<i64, Hold>, TaskError> {
    let mut stmt = tx.prepare(
        "SELECT j.task,j.id,j.attempt,j.status,w.kind FROM worker_jobs j
         JOIN workers w ON w.workspace=j.workspace AND w.id=j.worker
         WHERE j.workspace=?1 AND j.task IS NOT NULL AND (?2 IS NULL OR j.task=?2)
           AND j.status IN ('leased','running','uncertain')
           AND json_extract(j.work,'$.input.action')='checklist.open'
         ORDER BY j.task,j.seq",
    )?;
    let mut rows = stmt.query(params![workspace.to_string(), task])?;
    let mut current = rows.next()?;
    if current.is_none() {
        return Ok(BTreeMap::new());
    }
    let Some(board) = records::read(tx)? else {
        return Ok(BTreeMap::new());
    };
    let visible: HashSet<i64> = board["tasks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|task| visible_task(&board, task))
        .filter_map(|task| task["id"].as_i64())
        .collect();
    let mut result = BTreeMap::new();
    while let Some(row) = current {
        let task = row.get(0)?;
        if visible.contains(&task)
            && let std::collections::btree_map::Entry::Vacant(entry) = result.entry(task)
        {
            entry.insert(Hold {
                run: crate::task::read_uuid(row.get(1)?)?,
                attempt: crate::task::read_uuid(row.get(2)?)?,
                status: Status::parse(&row.get::<_, String>(3)?).ok_or(INVALID)?,
                kind: row.get(4)?,
            });
        }
        current = rows.next()?;
    }
    Ok(result)
}

impl Store {
    /// The Run panel receives only the identity of work that blocks a visible task.
    pub fn job_task_holds(&self, owner: Owner<'_>, now: i64) -> Result<Value, TaskError> {
        {
            let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            let tx = db.transaction()?;
            let workspace = local_workspace(&tx, owner, now)?;
            // A terminal or uncertain receipt cannot expire a lease. The common
            // board read should never compete for the SQLite write lock.
            let active = tx
                .prepare(
                    "SELECT 1 FROM worker_jobs WHERE workspace=?1 AND task IS NOT NULL
                   AND status IN ('leased','running','uncertain') AND status<>'uncertain'",
                )?
                .exists([workspace.to_string()])?;
            if !active {
                return Ok(json!(holds(&tx, workspace, None)?));
            }
        }
        self.jobs_transaction(|tx| {
            let workspace = local_workspace(tx, owner, now)?;
            refresh(tx, now)?;
            Ok(json!(holds(tx, workspace, None)?))
        })
    }

    pub fn job_resolve_task_hold(
        &self,
        owner: Owner<'_>,
        now: i64,
        expected: TaskHold,
        resolution: Option<Reconcile>,
    ) -> Result<Receipt, TaskError> {
        self.jobs_transaction(|tx| {
            let workspace = local_workspace(tx, owner, now)?;
            if !matches!(
                (expected.status, &resolution),
                (Status::Leased | Status::Running, None) | (Status::Uncertain, Some(_))
            ) {
                return Err(INVALID);
            }
            refresh(tx, now)?;
            let mut holds = holds(tx, workspace, Some(expected.task))?;
            let hold = holds.remove(&expected.task).ok_or(STALE_HOLD)?;
            if (hold.run, hold.attempt, hold.status)
                != (expected.run, expected.attempt, expected.status)
            {
                return Err(STALE_HOLD);
            }
            let job = fetch(tx, hold.run)?;
            let receipt = match resolution {
                None => invalidate(tx, &job, now)?,
                Some(resolution) => reconcile(tx, &job, now, resolution)?,
            };
            handoff::expire(tx, now)?;
            Ok(receipt)
        })
    }
}

#[cfg(test)]
mod tests;
