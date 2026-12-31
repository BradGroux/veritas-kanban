//! Bind an outstanding operation to an active principal and session. A
//! capability is invalidated on role or credential change, even if reversed.
use super::*;
use veritas_core::access::allowed;

pub(super) fn initialize(db: &Connection) -> Result<(), TaskError> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS preview_admission (
        operation TEXT PRIMARY KEY, workspace TEXT NOT NULL, actor TEXT NOT NULL,
        session TEXT NOT NULL, capability TEXT NOT NULL, role TEXT NOT NULL,
        credential INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','claimed','revoked'))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS admission_actor ON preview_admission(actor,state);
    CREATE INDEX IF NOT EXISTS admission_session ON preview_admission(session,state);
    CREATE TRIGGER IF NOT EXISTS invalidate_authority AFTER UPDATE OF role,credential ON preview_accounts
      WHEN OLD.role != NEW.role OR OLD.credential != NEW.credential
      BEGIN UPDATE preview_admission SET state='revoked' WHERE actor=OLD.id AND state!='revoked'; END;
    CREATE TRIGGER IF NOT EXISTS invalidate_session AFTER DELETE ON preview_sessions
      BEGIN UPDATE preview_admission SET state='revoked' WHERE session=OLD.id AND state!='revoked'; END;")?;
    Ok(())
}

#[derive(Clone, Copy)]
pub enum Capability {
    LocalWorker,
    ManageInvitations,
}

impl Capability {
    fn key(self) -> &'static str {
        match self {
            Self::LocalWorker => "local-worker",
            Self::ManageInvitations => "invite",
        }
    }
}

#[derive(Clone, Copy)]
pub struct Admission {
    pub workspace: Uuid,
    pub actor: Uuid,
    pub operation: Uuid,
    pub capability: Capability,
}

const DENIED: TaskError = TaskError::Denied("Access changed. Review the request again.");

impl Store {
    /// Call only from the authenticated transport. Never trust a client-supplied
    /// location flag. Private team sessions cannot dispatch local workers.
    pub fn reserve_operation(
        &self,
        input: Admission,
        session_hash: &str,
        remote: bool,
        now: i64,
    ) -> Result<(), TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let actor = session(&tx, session_hash, now)?.ok_or(TaskError::Unauthenticated)?;
        if actor.id != input.actor {
            return Err(DENIED);
        }
        match input.capability {
            Capability::LocalWorker if remote || actor.role != "owner" || read(&tx)?.is_some() => {
                return Err(DENIED);
            }
            Capability::ManageInvitations if !allowed(&actor.role, "invite") => return Err(DENIED),
            _ => {}
        }
        let n = tx.execute(
            "INSERT OR IGNORE INTO preview_admission
          SELECT ?1,w.id,s.actor,s.id,?2,?3,s.credential,'pending'
          FROM preview_workspace w CROSS JOIN preview_sessions s
          WHERE w.id=?4 AND s.digest=?5",
            params![
                input.operation.to_string(),
                input.capability.key(),
                actor.role,
                input.workspace.to_string(),
                session_hash
            ],
        )?;
        if n != 1 {
            return Err(DENIED);
        }
        tx.commit()?;
        Ok(())
    }

    /// Atomically consume a reservation once. Recheck it before returning
    /// worker output so a later downgrade also invalidates work in flight.
    pub fn claim_operation(&self, input: Admission, now: i64) -> Result<(), TaskError> {
        self.check_operation(input, now, true)
    }
    pub fn recheck_operation(&self, input: Admission, now: i64) -> Result<(), TaskError> {
        self.check_operation(input, now, false)
    }
    fn check_operation(&self, input: Admission, now: i64, claim: bool) -> Result<(), TaskError> {
        let db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let n = db.execute(
            "UPDATE preview_admission AS p SET state='claimed'
          WHERE operation=?1 AND workspace=?2 AND actor=?3 AND capability=?4 AND state=?5
          AND EXISTS (SELECT 1 FROM preview_accounts a JOIN preview_sessions s ON a.id=s.actor
            JOIN preview_workspace w ON w.id=p.workspace
            WHERE s.id=p.session AND a.id=p.actor AND a.role=p.role AND a.credential=p.credential
              AND s.credential=a.credential AND s.idle>?6 AND s.expires>?6 AND a.role!='removed')",
            params![
                input.operation.to_string(),
                input.workspace.to_string(),
                input.actor.to_string(),
                input.capability.key(),
                if claim { "pending" } else { "claimed" },
                now
            ],
        )?;
        if n != 1 {
            return Err(DENIED);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn demotion_blocks_queued_and_inflight_work_even_after_promotion() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();
        let workspace = store.preview_workspace().unwrap();
        let owner = store
            .preview_setup("owner", "Owner", "phc", "session", 10000)
            .unwrap();
        let local = Admission {
            workspace,
            actor: owner.id,
            operation: Uuid::new_v4(),
            capability: Capability::LocalWorker,
        };
        assert!(store.reserve_operation(local, "session", true, 1).is_err());
        store.reserve_operation(local, "session", false, 1).unwrap();
        assert!(
            store
                .claim_operation(
                    Admission {
                        workspace: Uuid::new_v4(),
                        ..local
                    },
                    2
                )
                .is_err()
        );
        store.claim_operation(local, 2).unwrap();
        assert!(store.claim_operation(local, 3).is_err());
        store.recheck_operation(local, 3).unwrap();
        store.preview_logout("session").unwrap();
        assert!(store.recheck_operation(local, 4).is_err());

        let db = store
            .preview_connection(OpenFlags::SQLITE_OPEN_READ_WRITE)
            .unwrap();
        let actor = Uuid::new_v4();
        db.execute("INSERT INTO preview_accounts(slot,id,username,name,role,prefs) VALUES (1,?1,'admin','Admin','admin','{}')",[actor.to_string()]).unwrap();
        db.execute("INSERT INTO preview_sessions(digest,id,actor,credential,idle,expires) VALUES ('digest','id',?1,1,100,200)",[actor.to_string()]).unwrap();
        let queued = Admission {
            workspace,
            actor,
            operation: Uuid::new_v4(),
            capability: Capability::ManageInvitations,
        };
        let active = Admission {
            operation: Uuid::new_v4(),
            ..queued
        };
        for input in [active, queued] {
            store.reserve_operation(input, "digest", false, 10).unwrap();
        }
        store.claim_operation(active, 11).unwrap();
        db.execute_batch("UPDATE preview_accounts SET role='member' WHERE slot=1;UPDATE preview_accounts SET role='admin' WHERE slot=1;").unwrap();
        assert!(store.claim_operation(queued, 12).is_err());
        assert!(store.recheck_operation(active, 12).is_err());
    }
}
