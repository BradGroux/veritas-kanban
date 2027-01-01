//! A team can approve only the model IDs in the trusted host catalog. The
//! portable record contains names and revision only, never the transport.
use super::*;
use std::collections::BTreeSet;

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS native_provider_models (
    workspace TEXT PRIMARY KEY REFERENCES preview_workspace(id),
    revision INTEGER NOT NULL CHECK(revision > 0 AND revision <= 9007199254740991),
    approved TEXT NOT NULL CHECK(json_valid(approved) AND json_type(approved)='array')
) STRICT;
";

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ApprovedModels {
    pub revision: i64,
    pub approved: Option<Vec<String>>,
}

pub(in crate::task) fn selected(
    db: &Connection,
    workspace: Uuid,
) -> Result<ApprovedModels, TaskError> {
    let current: Option<(i64, String)> = db
        .query_row(
            "SELECT revision,approved FROM native_provider_models WHERE workspace=?1",
            [workspace.to_string()],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    match current {
        Some((revision, approved)) => {
            let approved: Vec<String> =
                serde_json::from_str(&approved).map_err(|_| crate::Error::InvalidIdentity)?;
            if !valid_names(&approved) {
                return Err(crate::Error::InvalidIdentity.into());
            }
            Ok(ApprovedModels {
                revision,
                approved: Some(approved),
            })
        }
        None => {
            // Previously restored copies may predate explicit restore policy.
            let restored = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM preview_team)
                 AND EXISTS(SELECT 1 FROM preview_identity_audit WHERE actor='operator' AND action='restore')",
                [],
                |row| row.get::<_, bool>(0),
            )?;
            Ok(ApprovedModels {
                revision: 0,
                approved: restored.then(Vec::new),
            })
        }
    }
}

pub(in crate::task) fn valid_names(names: &[String]) -> bool {
    names.len() <= 20
        && names.iter().collect::<BTreeSet<_>>().len() == names.len()
        && names.iter().all(|name| {
            (1..=128).contains(&name.len())
                && name.as_bytes()[0].is_ascii_alphanumeric()
                && name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"._:/-".contains(&byte))
        })
}

impl Store {
    pub fn provider_models(&self, claim: &Access<'_>) -> Result<ApprovedModels> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        access(&tx, claim)?;
        let current = selected(&tx, claim.workspace)?;
        tx.commit()?;
        Ok(current)
    }

    pub fn provider_approve_models(
        &self,
        claim: &Access<'_>,
        expected: i64,
        configured: &[String],
        approved: Vec<String>,
    ) -> Result<ApprovedModels> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let user = access(&tx, claim)?;
        let team: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM preview_team)", [], |row| {
            row.get(0)
        })?;
        if !team || !matches!(user.actor.role.as_str(), "owner" | "admin") {
            return Err(TaskError::Denied("Workspace model settings unavailable.").into());
        }
        if configured.is_empty()
            || !valid_names(configured)
            || !valid_names(&approved)
            || approved.iter().any(|model| !configured.contains(model))
        {
            return Err(TaskError::InvalidInput("Choose models configured on this host.").into());
        }
        let current = selected(&tx, claim.workspace)?;
        if current.revision != expected {
            return Err(Error::Conflict(
                "Model settings changed. Refresh and review the current settings.",
            ));
        }
        let revision = increment(current.revision)?;
        let json = serde_json::to_string(&approved)
            .map_err(|_| TaskError::InvalidInput("Choose models configured on this host."))?;
        tx.execute(
            "INSERT INTO native_provider_models (workspace,revision,approved) VALUES (?1,?2,?3)
             ON CONFLICT(workspace) DO UPDATE SET revision=excluded.revision,approved=excluded.approved",
            params![claim.workspace.to_string(), revision, json],
        )?;
        tx.execute(
            "UPDATE native_provider_attempts SET status='cancelled',reply=NULL,revision=revision+1
             WHERE workspace=?1 AND status='running' AND (engine='Workspace model' OR engine GLOB 'Workspace model:*')",
            [claim.workspace.to_string()],
        )?;
        tx.commit()?;
        Ok(ApprovedModels {
            revision,
            approved: Some(approved),
        })
    }
}
