use rusqlite::{Connection, OpenFlags, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{audit, bump_after_revocations};
use crate::{
    Error, Store,
    task::{TaskError, read_uuid},
};

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct AccountFence {
    pub actor: Uuid,
    pub username: String,
    pub role: String,
    pub credential: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct AuthorityWatermark {
    pub workspace: Uuid,
    pub owner: Uuid,
    pub accounts: Vec<AccountFence>,
    pub audit: Vec<AuditOutcome>,
    /// The owner let access history through this entry expire.
    #[serde(default)]
    pub expired: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct AuditOutcome {
    pub seq: i64,
    pub actor: String,
    pub action: String,
    pub target: Option<String>,
    pub at: i64,
}

pub(super) fn check_username(db: &Connection, username: &str) -> Result<(), TaskError> {
    if db.query_row(
        "SELECT EXISTS(SELECT 1 FROM reserved_names WHERE username=?1)",
        [username],
        |row| row.get::<_, bool>(0),
    )? {
        return Err(TaskError::Denied(
            "Choose an eligible recipient and their current role.",
        ));
    }
    Ok(())
}

pub(in crate::task) fn authority(db: &Connection) -> Result<AuthorityWatermark, TaskError> {
    let workspace = read_uuid(db.query_row("SELECT id FROM workspace", [], |row| row.get(0))?)?;
    let owner = read_uuid(db.query_row(
        "SELECT id FROM accounts WHERE slot=0 AND role='owner'",
        [],
        |row| row.get(0),
    )?)?;
    let mut statement = db.prepare(
        "SELECT id,username,role,credential FROM accounts
         UNION ALL
         SELECT actor,username,'removed',credential FROM reserved_names
         WHERE NOT EXISTS(SELECT 1 FROM accounts WHERE accounts.username=reserved_names.username)
         ORDER BY username",
    )?;
    let mut rows = statement.query([])?;
    let mut accounts = Vec::new();
    while let Some(row) = rows.next()? {
        accounts.push(AccountFence {
            actor: read_uuid(row.get(0)?)?,
            username: row.get(1)?,
            role: row.get(2)?,
            credential: row.get(3)?,
        });
    }
    let audit = db
        .prepare("SELECT seq,actor,action,target,at FROM identity_audit ORDER BY seq")?
        .query_map([], |row| {
            Ok(AuditOutcome {
                seq: row.get(0)?,
                actor: row.get(1)?,
                action: row.get(2)?,
                target: row.get(3)?,
                at: row.get(4)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    Ok(AuthorityWatermark {
        workspace,
        owner,
        accounts,
        audit,
        expired: db.query_row("SELECT coalesce(max(audit),0) FROM retention", [], |row| {
            row.get(0)
        })?,
    })
}

fn rank(role: &str) -> Result<u8, TaskError> {
    match role {
        "removed" => Ok(0),
        "viewer" => Ok(1),
        "reviewer" => Ok(2),
        "member" => Ok(3),
        "admin" => Ok(4),
        "owner" => Ok(5),
        _ => Err(Error::InvalidIdentity.into()),
    }
}

/// Carry forward only restrictions and audit outcomes. The caller still owns
/// access lockdown and publication of the restored copy.
pub(in crate::task) fn apply_fences(
    tx: &Transaction<'_>,
    current: &AuthorityWatermark,
) -> Result<usize, TaskError> {
    let older = authority(tx)?;
    if older.workspace != current.workspace || older.owner != current.owner {
        return Err(Error::InvalidIdentity.into());
    }
    // Both copies must agree on every entry they still share. The older copy may
    // also hold entries that have since expired.
    let through = older.audit.last().map_or(0, |event| event.seq);
    let audit_prefix = current
        .audit
        .iter()
        .take_while(|event| event.seq <= through)
        .count();
    let held = &current.audit[..audit_prefix];
    let shared = older.audit.iter().filter(|old| {
        old.seq > current.expired
            || held
                .binary_search_by_key(&old.seq, |event| event.seq)
                .is_ok()
    });
    if !shared.eq(held) {
        return Err(Error::InvalidIdentity.into());
    }
    let mut names = std::collections::HashMap::new();
    let mut identities = std::collections::HashSet::new();
    for fence in &current.accounts {
        let role_rank = rank(&fence.role)?;
        if fence.credential <= 0
            || super::username(&fence.username).as_deref() != Ok(fence.username.as_str())
            || (role_rank == 5) != (fence.actor == current.owner)
            || names.insert(fence.username.as_str(), fence).is_some()
            || !identities.insert(fence.actor)
        {
            return Err(Error::InvalidIdentity.into());
        }
    }
    for stored in &older.accounts {
        let latest = names
            .remove(stored.username.as_str())
            .ok_or(Error::InvalidIdentity)?;
        if stored.actor != latest.actor || stored.credential > latest.credential {
            return Err(Error::InvalidIdentity.into());
        }
        let stale = stored.credential < latest.credential;
        let role = if rank(&latest.role)? < rank(&stored.role)? {
            &latest.role
        } else {
            &stored.role
        };
        let account = tx.execute(
            "UPDATE accounts SET role=?2,credential=?3,
             password_hash=CASE WHEN ?4 THEN NULL ELSE password_hash END,
             recovery_hash=CASE WHEN ?4 THEN NULL ELSE recovery_hash END
             WHERE id=?1",
            params![
                stored.actor.to_string(),
                role,
                latest.credential,
                stale || role == "removed"
            ],
        )?;
        if account == 0 {
            tx.execute(
                "UPDATE reserved_names SET credential=?2 WHERE username=?1 AND actor=?3",
                params![stored.username, latest.credential, stored.actor.to_string()],
            )?;
        }
    }
    for fence in names.into_values() {
        tx.execute(
            "INSERT INTO reserved_names(username,actor,credential) VALUES (?1,?2,?3)
             ON CONFLICT(username) DO UPDATE SET credential=max(credential,excluded.credential)",
            params![fence.username, fence.actor.to_string(), fence.credential],
        )?;
    }
    for event in &current.audit[audit_prefix..] {
        tx.execute(
            "INSERT INTO identity_audit(seq,actor,action,target,at) VALUES (?1,?2,?3,?4,?5)",
            params![event.seq, event.actor, event.action, event.target, event.at],
        )?;
    }
    Ok(audit_prefix)
}

impl Store {
    pub fn preview_authority_watermark(&self) -> Result<AuthorityWatermark, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        authority(&tx)
    }

    pub fn preview_actor_authority(&self, id: Uuid) -> Result<Option<AccountFence>, TaskError> {
        let db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let result: Option<(String, String, i64)> =
            rusqlite::OptionalExtension::optional(db.query_row(
                "SELECT username,role,credential FROM accounts WHERE id=?1",
                [id.to_string()],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            ))?;
        Ok(result.map(|(username, role, credential)| AccountFence {
            actor: id,
            username,
            role,
            credential,
        }))
    }

    /// Apply the current authority ledger to an independently restored copy.
    /// This never restores a session, password, key, invitation or promotion.
    pub fn preview_restore_authority(
        &self,
        current: &AuthorityWatermark,
        now: i64,
    ) -> Result<(), TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let audit_prefix = apply_fences(&tx, current)?;
        tx.execute("DELETE FROM sessions", [])?;
        tx.execute("DELETE FROM invitations WHERE accepted IS NULL", [])?;
        tx.execute("DELETE FROM agent_tokens", [])?;
        tx.execute(
            "UPDATE admissions SET state='revoked' WHERE state<>'revoked'",
            [],
        )?;
        crate::task::workflows::hold(&tx)?;
        crate::task::jobs::pause_restored(&tx, now)?;
        crate::task::connections::pause_restored(&tx, now)?;
        crate::task::providers::pause_restored(&tx)?;
        tx.execute("DELETE FROM provider_monitors", [])?;
        tx.execute(
            "UPDATE provider_transfers SET status='Expired',binding=NULL WHERE binding IS NOT NULL",
            [],
        )?;
        tx.execute("DELETE FROM provider_attempts", [])?;
        // A cursor from the previous database must not point into restored history.
        tx.execute(
            "UPDATE event_stream SET epoch=?1",
            [Uuid::new_v4().to_string()],
        )?;
        tx.execute("DELETE FROM pending_mutations", [])?;
        audit(
            &tx,
            "operator",
            "restore",
            Some(&current.workspace.to_string()),
            now,
        )?;
        let revoked = current.audit[audit_prefix..]
            .iter()
            .filter(|event| matches!(event.action.as_str(), "role" | "remove"))
            .filter_map(|event| Some((event.target.as_deref()?, event.actor.as_str(), event.at)));
        // Older audit events lack role direction. Fail closed even after re-promotion.
        for (target, _, _) in revoked.clone() {
            crate::task::reviews::withdraw(&tx, target)?;
        }
        bump_after_revocations(&tx, revoked, true)?;
        tx.commit()?;
        Ok(())
    }
}
