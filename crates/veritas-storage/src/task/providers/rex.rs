use super::*;

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS native_rex_views (
    attempt TEXT PRIMARY KEY REFERENCES native_provider_attempts(attempt) ON DELETE CASCADE,
    terminal_session TEXT NOT NULL, checkout TEXT NOT NULL, window TEXT, block TEXT,
    CHECK((window IS NULL) = (block IS NULL))
) STRICT;
";

const UNAVAILABLE: Error =
    Error::Conflict("Viewer unavailable. Check the Rex session and current attempt.");
// Keep the existing private pane row and archive exclusion. Older readers
// reject a tagged ID, and only a confirmed (plain UUID) pair reaches a viewer.
const OPENED: &str = "opened:";
const PENDING: &str = "pending:";

pub struct RexReservation {
    attempt: Uuid,
    identity: Uuid,
}

pub enum RexLaunchOutcome {
    Opened(Uuid, Uuid),
    NotStarted,
}

pub struct RexView {
    pub attempt: Uuid,
    pub workspace: Uuid,
    pub actor: Uuid,
    pub browser: Uuid,
    pub task: i64,
    pub terminal: Uuid,
    pub checkout: String,
    pub pane: Option<(Uuid, Uuid)>,
    pub opened: Option<(Uuid, Uuid)>,
    pub reservation: Option<RexReservation>,
    pub status: String,
}

// Derive the viewer label without changing the durable queue receipt.
// Recheck the live approval policy on every poll, including after reconnect.
pub(super) fn monitor_status(db: &Connection, attempt: &str, status: String) -> Result<String> {
    if status != "queued" {
        return Ok(status);
    }
    let needs_approval: bool = db
        .query_row(
            "SELECT COALESCE(c.approve,0)=1 AND q.approved=0
        FROM native_provider_attempts p JOIN native_provider_pending q USING(request)
        LEFT JOIN native_provider_controls c ON c.workspace=p.workspace WHERE p.attempt=?1",
            [attempt],
            |row| row.get(0),
        )
        .optional()?
        .ok_or(UNAVAILABLE)?;
    Ok(if needs_approval {
        "permission"
    } else {
        "blocked"
    }
    .into())
}

fn read(tx: &rusqlite::Transaction<'_>, attempt: Uuid, now: i64) -> Result<RexView> {
    let row = tx
        .query_row(
            "SELECT p.workspace,p.actor,p.session,p.task,p.thread,v.terminal_session,v.checkout,
                v.window,v.block,p.status
         FROM native_rex_views v JOIN native_provider_attempts p ON p.attempt=v.attempt
         JOIN preview_workspace w ON w.id=p.workspace
         JOIN preview_sessions s ON s.id=p.session AND s.actor=p.actor
         JOIN preview_accounts a ON a.id=p.actor AND a.credential=s.credential
         WHERE p.attempt=?1 AND a.role='owner' AND s.idle>?2 AND s.expires>?2
         AND NOT EXISTS(SELECT 1 FROM preview_team)
         AND p.rowid=(SELECT max(rowid) FROM native_provider_attempts
             WHERE workspace=p.workspace AND task=p.task)",
            params![attempt.to_string(), now],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, Option<String>>(7)?,
                    row.get::<_, Option<String>>(8)?,
                    row.get::<_, String>(9)?,
                ))
            },
        )
        .optional()?
        .ok_or(UNAVAILABLE)?;
    let (workspace, actor, browser, task, thread, terminal, checkout, window, block, status) = row;
    let actor = read_uuid(actor)?;
    check_task(tx, actor, read_uuid(thread)?, task)?;
    let (pane, opened) = match (window, block) {
        (None, None) => (None, None),
        (Some(window), Some(block)) if window == block && window.starts_with(PENDING) => {
            read_uuid(window[PENDING.len()..].to_owned())?;
            (None, None)
        }
        (Some(window), Some(block)) => {
            match (window.strip_prefix(OPENED), block.strip_prefix(OPENED)) {
                (Some(window), Some(block)) => (
                    None,
                    Some((read_uuid(window.to_owned())?, read_uuid(block.to_owned())?)),
                ),
                (None, None) => (Some((read_uuid(window)?, read_uuid(block)?)), None),
                _ => return Err(crate::Error::InvalidIdentity.into()),
            }
        }
        _ => return Err(crate::Error::InvalidIdentity.into()),
    };
    Ok(RexView {
        attempt,
        workspace: read_uuid(workspace)?,
        actor,
        browser: read_uuid(browser)?,
        task,
        terminal: read_uuid(terminal)?,
        checkout,
        pane,
        opened,
        reservation: None,
        status: monitor_status(tx, &attempt.to_string(), status)?,
    })
}

pub enum RexOperation {
    Reserve,
    Confirm(Uuid, Uuid),
    Read,
}

impl Store {
    pub fn provider_rex_browser(
        &self,
        claim: &Access<'_>,
        task: i64,
        reference: &str,
        terminal: Uuid,
        checkout: &str,
        operation: RexOperation,
    ) -> Result<RexView> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let user = access(&tx, claim)?;
        if user.actor.role != "owner" || tx.prepare("SELECT 1 FROM preview_team")?.exists([])? {
            return Err(TaskError::Denied("Local viewer unavailable.").into());
        }
        refresh(&tx, claim.now)?;
        let attempt = tx.query_row(
            "SELECT attempt FROM native_provider_attempts
             WHERE workspace=?1 AND task=?2 AND actor=?3 AND session=?4 ORDER BY rowid DESC LIMIT 1",
             params![claim.workspace.to_string(),task,claim.actor.to_string(),user.session],
             |row| row.get::<_,String>(0),
        ).optional()?.ok_or(UNAVAILABLE)?;
        if reference != format!("{:x}", Sha256::digest(attempt.as_bytes())) {
            return Err(UNAVAILABLE);
        }
        let attempt_id = read_uuid(attempt.clone())?;
        let reservation = if matches!(operation, RexOperation::Reserve) {
            let identity = Uuid::new_v4();
            let pending = format!("{PENDING}{identity}");
            let inserted = tx.execute(
                "INSERT OR IGNORE INTO native_rex_views(attempt,terminal_session,checkout,window,block)
                 VALUES (?1,?2,?3,?4,?4)",
                params![attempt, terminal.to_string(), checkout, pending],
            )?;
            (inserted == 1).then_some(RexReservation {
                attempt: attempt_id,
                identity,
            })
        } else {
            None
        };
        let mut view = read(&tx, attempt_id, claim.now)?;
        if view.terminal != terminal || view.checkout != checkout {
            return Err(UNAVAILABLE);
        }
        match operation {
            RexOperation::Reserve
                if reservation.is_none() && view.pane.is_none() && view.opened.is_none() =>
            {
                return Err(UNAVAILABLE);
            }
            RexOperation::Confirm(window, block) if view.pane != Some((window, block)) => {
                if view.opened != Some((window, block)) {
                    return Err(UNAVAILABLE);
                }
                tx.execute(
                    "UPDATE native_rex_views SET window=?1,block=?2 WHERE attempt=?3",
                    params![window.to_string(), block.to_string(), attempt],
                )?;
                view.opened = None;
                view.pane = Some((window, block));
            }
            _ => {}
        }
        view.reservation = reservation;
        tx.commit()?;
        Ok(view)
    }

    /// Record the original launch outcome even when task or session access
    /// changed during the host call. A recorded pane still needs confirmation.
    pub fn provider_rex_launch_outcome(
        &self,
        reservation: &RexReservation,
        outcome: RexLaunchOutcome,
    ) -> Result<()> {
        let db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let attempt = reservation.attempt.to_string();
        let pending = format!("{PENDING}{}", reservation.identity);
        let changed = match outcome {
            RexLaunchOutcome::Opened(window, block) => db.execute(
                "UPDATE native_rex_views SET window=?3,block=?4
                 WHERE attempt=?1 AND window=?2 AND block=?2",
                params![
                    attempt,
                    pending,
                    format!("{OPENED}{window}"),
                    format!("{OPENED}{block}")
                ],
            )?,
            RexLaunchOutcome::NotStarted => db.execute(
                "DELETE FROM native_rex_views WHERE attempt=?1 AND window=?2 AND block=?2",
                params![attempt, pending],
            )?,
        };
        if changed != 1 {
            return Err(UNAVAILABLE);
        }
        Ok(())
    }

    pub fn provider_rex_peer(&self, attempt: Uuid, now: i64) -> Result<RexView> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        refresh(&tx, now)?;
        let view = read(&tx, attempt, now)?;
        tx.commit()?;
        Ok(view)
    }
}
