use rusqlite::{
    Connection, OpenFlags, OptionalExtension, Transaction, TransactionBehavior, params,
};
use serde::Serialize;
use uuid::Uuid;

use super::{
    DAY, account, account_by_id, audit, bump, replace_credentials, session, team, username,
};
use crate::{
    Store,
    task::{Actor, TaskError, display_name, read_uuid},
};
use veritas_core::access::allowed;

pub enum Admin {
    Invite {
        label: String,
        username: Option<String>,
        role: Option<String>,
        verified: bool,
        replace: Option<Uuid>,
        digest: String,
    },
    RevokeInvite {
        id: Uuid,
    },
    SetRole {
        id: Uuid,
        role: String,
        previous: Option<String>,
    },
    Remove {
        id: Uuid,
        previous: Option<String>,
    },
    ResetMember {
        id: Uuid,
        recovery_hash: String,
    },
    RevokeSession {
        id: Uuid,
    },
}

#[derive(Serialize)]
pub struct Invitation {
    pub id: Uuid,
    pub label: String,
    pub expires: i64,
    pub username: Option<String>,
    pub role: Option<String>,
    pub accepted: Option<i64>,
}

#[derive(Serialize)]
pub struct BrowserSession {
    pub id: Uuid,
    pub current: bool,
    pub user: Uuid,
    pub username: String,
    pub client: String,
    pub last: i64,
    pub expires: i64,
}

const OWNER: TaskError = TaskError::Denied("Owner access required.");
const INVITATION: TaskError = TaskError::Missing("Invitation unavailable.");
const BROWSER: TaskError = TaskError::Missing("Browser session unavailable.");

pub(in crate::task) fn invitations(
    db: &Connection,
    role: &str,
    now: i64,
) -> Result<Vec<Invitation>, TaskError> {
    if !allowed(role, "invite") {
        return Ok(Vec::new());
    }
    let mut statement = db.prepare(
        "SELECT id,label,expires,username,role,accepted FROM preview_invitations
         WHERE accepted IS NOT NULL OR expires>?1 ORDER BY rowid DESC",
    )?;
    let mut rows = statement.query([now])?;
    let mut result = Vec::new();
    while let Some(row) = rows.next()? {
        result.push(Invitation {
            id: read_uuid(row.get(0)?)?,
            label: row.get(1)?,
            expires: row.get(2)?,
            username: row.get(3)?,
            role: row.get(4)?,
            accepted: row.get(5)?,
        });
    }
    Ok(result)
}

fn browser_access(actor: &Actor, user: Uuid, role: &str) -> bool {
    actor.id == user
        || actor.role == "owner"
        || (actor.role == "admin" && matches!(role, "member" | "reviewer" | "viewer"))
}

fn method(command: &Admin) -> &'static str {
    match command {
        Admin::Invite { .. } => "invite",
        Admin::RevokeInvite { .. } => "revoke",
        Admin::SetRole { .. } => "role",
        Admin::Remove { .. } => "remove",
        Admin::ResetMember { .. } => "resetMember",
        Admin::RevokeSession { .. } => "revoke-browser",
    }
}

fn member(
    tx: &Transaction<'_>,
    actor: Uuid,
    id: Uuid,
    previous: Option<&str>,
) -> Result<Actor, TaskError> {
    let member = account_by_id(tx, id)?;
    if previous.is_some() && member.as_ref().map(|member| member.role.as_str()) != previous {
        return Err(TaskError::AccountChanged(
            "Role changed. Refresh and retry.",
        ));
    }
    member
        .filter(|member| member.id != actor && member.slot > 0 && member.role != "removed")
        .ok_or(TaskError::InvalidInput("Choose an active member."))
}

struct InvitationRequest {
    label: String,
    username: Option<String>,
    role: Option<String>,
    verified: bool,
    replace: Option<Uuid>,
    digest: String,
}

fn invite(tx: &Transaction<'_>, now: i64, input: InvitationRequest) -> Result<Uuid, TaskError> {
    tx.execute(
        "DELETE FROM preview_invitations WHERE accepted IS NULL AND expires<=?1",
        [now],
    )?;
    let (label, username, role, recipient) = if team(tx)?.is_some() {
        let (label, username, role, reserved) = if let Some(replace) = input.replace {
            let row = tx
                .query_row(
                    "SELECT label,username,role,recipient FROM preview_invitations
                 WHERE id=?1 AND accepted IS NULL AND username IS NOT NULL",
                    [replace.to_string()],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, String>(2)?,
                            row.get::<_, String>(3)?,
                        ))
                    },
                )
                .optional()?
                .ok_or(INVITATION)?;
            tx.execute(
                "DELETE FROM preview_invitations WHERE id=?1",
                [replace.to_string()],
            )?;
            (row.0, row.1, row.2, Some(read_uuid(row.3)?))
        } else {
            if !input.verified {
                return Err(TaskError::InvalidInput(
                    "Verify this recipient before inviting.",
                ));
            }
            let user = username(input.username.as_deref().unwrap_or_default())?;
            let role = input
                .role
                .filter(|role| matches!(role.as_str(), "member" | "reviewer" | "viewer"))
                .ok_or(TaskError::InvalidInput(
                    "Choose a role for this invitation.",
                ))?;
            if tx.query_row("SELECT EXISTS(SELECT 1 FROM preview_invitations WHERE username=?1 AND accepted IS NULL)",
                [&user],|row|row.get::<_,bool>(0))? {
                return Err(TaskError::AccountChanged("Resend the pending invitation instead."));
            }
            (display_name(&input.label)?.to_owned(), user, role, None)
        };
        let recipient = match account(tx, &username)? {
            Some(account)
                if account.actor.role == role
                    && reserved.is_none_or(|id| id == account.actor.id) =>
            {
                account.actor.id
            }
            Some(_) => {
                return Err(TaskError::Denied(
                    "Choose an eligible recipient and their current role.",
                ));
            }
            None => {
                super::watermark::check_username(tx, &username)?;
                reserved.unwrap_or_else(Uuid::new_v4)
            }
        };
        (
            label,
            Some(username),
            Some(role),
            Some(recipient.to_string()),
        )
    } else {
        (display_name(&input.label)?.to_owned(), None, None, None)
    };
    let id = Uuid::new_v4();
    tx.execute(
        "INSERT INTO preview_invitations(id,digest,label,expires,username,recipient,role)
         VALUES (?1,?2,?3,?4,?5,?6,?7)",
        params![
            id.to_string(),
            input.digest,
            label,
            now.saturating_add(DAY),
            username,
            recipient,
            role
        ],
    )?;
    Ok(id)
}

impl Store {
    pub fn preview_admin(
        &self,
        id: Uuid,
        session_hash: &str,
        now: i64,
        command: Admin,
    ) -> Result<(), TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let actor = session(&tx, session_hash, now)?
            .filter(|actor| actor.id == id)
            .ok_or(TaskError::Unauthenticated)?;
        let action = method(&command);
        if action != "revoke-browser" && !allowed(&actor.role, action) {
            return Err(OWNER);
        }
        let target = match command {
            Admin::Invite {
                label,
                username,
                role,
                verified,
                replace,
                digest,
            } => invite(
                &tx,
                now,
                InvitationRequest {
                    label,
                    username,
                    role,
                    verified,
                    replace,
                    digest,
                },
            )?,
            Admin::RevokeInvite { id } => {
                tx.execute(
                    "DELETE FROM preview_invitations WHERE id=?1 AND accepted IS NULL",
                    [id.to_string()],
                )?;
                id
            }
            Admin::SetRole { id, role, previous } => {
                if !matches!(role.as_str(), "admin" | "member" | "reviewer" | "viewer") {
                    return Err(TaskError::InvalidInput("Choose a workspace role."));
                }
                let current = member(&tx, actor.id, id, previous.as_deref())?;
                tx.execute(
                    "UPDATE preview_accounts SET role=?2 WHERE id=?1",
                    params![id.to_string(), role],
                )?;
                if role == "viewer" && current.role != "viewer" {
                    crate::task::collaboration::prune_member_inbox(&tx, id)?;
                    crate::task::reviews::withdraw(&tx, &id.to_string())?;
                }
                if current.role == "admin" && role != "admin" {
                    super::bump_after_revocations(
                        &tx,
                        [(id.to_string().as_str(), actor.id.to_string().as_str(), now)],
                        false,
                    )?;
                } else {
                    bump(&tx)?;
                }
                id
            }
            Admin::Remove { id, previous } => {
                member(&tx, actor.id, id, previous.as_deref())?;
                crate::task::reviews::withdraw(&tx, &id.to_string())?;
                replace_credentials(&tx, id, None, None, false)?;
                tx.execute(
                    "UPDATE preview_accounts SET role='removed',
                     prefs=json_set(json_remove(prefs,'$.pins','$.notices','$.mutedTasks','$.taskDraft'),'$.alerts',json('[]'))
                     WHERE id=?1",
                    [id.to_string()],
                )?;
                tx.execute(
                    "DELETE FROM preview_invitations WHERE recipient=?1 AND accepted IS NULL",
                    [id.to_string()],
                )?;
                super::bump_after_revocations(
                    &tx,
                    [(id.to_string().as_str(), actor.id.to_string().as_str(), now)],
                    false,
                )?;
                id
            }
            Admin::ResetMember { id, recovery_hash } => {
                member(&tx, actor.id, id, None)?;
                replace_credentials(&tx, id, None, Some(&recovery_hash), false)?;
                id
            }
            Admin::RevokeSession { id } => {
                let row = tx
                    .query_row(
                        "SELECT s.digest,a.id,a.role FROM preview_sessions s
                     JOIN preview_accounts a ON a.id=s.actor AND a.credential=s.credential
                     WHERE s.id=?1 AND s.idle>?2 AND s.expires>?2 AND a.role<>'removed'",
                        params![id.to_string(), now],
                        |row| {
                            Ok((
                                row.get::<_, String>(0)?,
                                row.get::<_, String>(1)?,
                                row.get::<_, String>(2)?,
                            ))
                        },
                    )
                    .optional()?
                    .ok_or(BROWSER)?;
                let user = read_uuid(row.1)?;
                if !browser_access(&actor, user, &row.2) {
                    return Err(BROWSER);
                }
                if row.0 == session_hash {
                    return Err(TaskError::AccountChanged("Use Sign out for this browser."));
                }
                tx.execute("DELETE FROM preview_sessions WHERE id=?1", [id.to_string()])?;
                user
            }
        };
        audit(
            &tx,
            &actor.id.to_string(),
            action,
            Some(&target.to_string()),
            now,
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn preview_browser_sessions(
        &self,
        id: Uuid,
        session_hash: &str,
        now: i64,
    ) -> Result<Vec<BrowserSession>, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        let actor = session(&tx, session_hash, now)?
            .filter(|actor| actor.id == id)
            .ok_or(TaskError::Unauthenticated)?;
        let mut statement=tx.prepare(
            "SELECT s.id,s.digest,a.id,a.role,a.username,s.client,s.idle,s.expires FROM preview_sessions s
             JOIN preview_accounts a ON a.id=s.actor AND a.credential=s.credential
             WHERE s.idle>?1 AND s.expires>?1 AND a.role<>'removed' ORDER BY s.idle DESC,s.rowid DESC",
        )?;
        let mut rows = statement.query([now])?;
        let mut list = Vec::new();
        while let Some(row) = rows.next()? {
            let user = read_uuid(row.get(2)?)?;
            let role: String = row.get(3)?;
            if !browser_access(&actor, user, &role) {
                continue;
            }
            let digest: String = row.get(1)?;
            let idle: i64 = row.get(6)?;
            let expires: i64 = row.get(7)?;
            list.push(BrowserSession {
                id: read_uuid(row.get(0)?)?,
                current: digest == session_hash,
                user,
                username: row.get(4)?,
                client: row.get(5)?,
                last: idle.saturating_sub(DAY),
                expires: expires.min(idle),
            });
        }
        Ok(list)
    }
}
