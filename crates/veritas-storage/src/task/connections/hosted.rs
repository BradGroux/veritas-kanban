//! Lasting keys for apps that run on another computer.
//!
//! A key belongs to one connection and one owner. It outlives the browser
//! session, so every use checks the owner's current account instead.

use super::*;

pub(super) const LONGEST: i64 = 90 * 86_400_000;
const MOST_KEYS: i64 = 32;

/// Which key to read: the one an app presented, or the one a connection holds.
pub enum AppKey<'a> {
    Digest(&'a str),
    Grant(Uuid),
}

pub struct HostedCaller {
    pub identity: Caller,
    pub expires: i64,
    /// What the owner allowed, for describing it to the app.
    pub policy: Value,
}

pub(super) fn is(policy: &Policy) -> bool {
    policy.extra.get("hosted") == Some(&json!(true))
}

/// The owner behind a request, checked again each time.
pub(super) fn issuer(tx: &Connection, identity: &Caller, now: i64) -> Result<Actor, TaskError> {
    let Some(digest) = &identity.key else {
        return owner(tx, &identity.owner, now);
    };
    let found = read(tx, &AppKey::Digest(digest), now)?.ok_or(TaskError::Unauthenticated)?;
    if found.identity.grant != identity.grant || found.identity.owner.id != identity.owner.id {
        return Err(TaskError::Unauthenticated);
    }
    crate::task::identity::account_by_id(tx, identity.owner.id)?.ok_or(TaskError::Unauthenticated)
}

fn read(tx: &Connection, by: &AppKey<'_>, now: i64) -> Result<Option<HostedCaller>, TaskError> {
    let (digest, grant) = match by {
        AppKey::Digest(digest) => (Some(*digest), None),
        AppKey::Grant(grant) => (None, Some(grant.to_string())),
    };
    let row = tx
        .query_row(
            "SELECT k.digest,k.grant_id,k.issuer,k.generation,k.receipt,g.policy
             FROM app_keys k JOIN accounts a ON a.id=k.issuer AND a.credential=k.credential
             JOIN connection_grants g ON g.id=k.grant_id AND g.generation=k.generation
             WHERE (k.digest=?1 OR k.grant_id=?2) AND a.role='owner' AND g.state<>'revoked'
               AND json_extract(g.policy,'$.hosted')=1 AND json_extract(g.policy,'$.expires')>?3",
            params![digest, grant, now],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get::<_, String>(5)?,
                ))
            },
        )
        .optional()?;
    let Some((digest, grant, issuer, generation, test_receipt, policy)) = row else {
        return Ok(None);
    };
    let policy: Value = serde_json::from_str(&policy).map_err(|_| crate::Error::InvalidIdentity)?;
    let uuid = |value: &str| Uuid::parse_str(value).map_err(|_| crate::Error::InvalidIdentity);
    Ok(Some(HostedCaller {
        identity: Caller {
            owner: Owner {
                id: uuid(&issuer)?,
                session: String::new(),
            },
            grant: uuid(&grant)?,
            generation,
            test_receipt,
            pairing: None,
            // The owner gave this key to the service, so there is no second
            // number to compare as there is for an app on this computer.
            confirmed: true,
            key: Some(digest),
        },
        expires: policy["expires"]
            .as_i64()
            .ok_or(crate::Error::InvalidIdentity)?,
        policy,
    }))
}

/// Save the new key with the connection it opens, replacing any earlier one.
pub(super) fn save(
    tx: &Connection,
    actor: Uuid,
    grant: &Grant,
    key: &Value,
    now: i64,
) -> Result<(), TaskError> {
    let digest = key["digest"].as_str().ok_or(INVALID)?;
    // Only these connections have a setup check before they start.
    let tested =
        grant.policy.action == "project.summary" || grant.policy.extra.contains_key("workflow");
    tx.execute(
        "DELETE FROM app_keys WHERE grant_id=?1 OR grant_id IN (SELECT id FROM connection_grants
           WHERE state='revoked' OR json_extract(policy,'$.expires')<=?2)",
        params![grant.id.to_string(), now],
    )?;
    let held: i64 = tx.query_row("SELECT count(*) FROM app_keys", [], |row| row.get(0))?;
    if held >= MOST_KEYS {
        return Err(TaskError::Board(429, "Disconnect an unused caller.".into()));
    }
    tx.execute(
        "INSERT INTO app_keys SELECT ?1,?2,id,credential,?3,?4 FROM accounts WHERE id=?5",
        params![
            grant.id.to_string(),
            digest,
            grant.generation,
            key["receipt"].as_str().filter(|_| tested),
            actor.to_string()
        ],
    )?;
    Ok(())
}

/// End the test receipt on resume, and the key itself once access is revoked.
pub(super) fn settle(tx: &Connection, grant: Uuid, command: &str) -> Result<(), TaskError> {
    let change = match command {
        "resume" => "UPDATE app_keys SET receipt=NULL WHERE grant_id=?1",
        "revoke" => "DELETE FROM app_keys WHERE grant_id=?1",
        _ => return Ok(()),
    };
    tx.execute(change, [grant.to_string()])?;
    Ok(())
}

impl Store {
    /// Find a current key. Any reason it stopped working gives the same answer.
    pub fn app_key(&self, by: AppKey<'_>, now: i64) -> Result<Option<HostedCaller>, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        read(&tx, &by, now)
    }
}
