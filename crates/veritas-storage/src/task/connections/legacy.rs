use std::collections::{BTreeMap, HashMap};

use serde::Deserialize;

use super::*;

#[derive(Deserialize)]
struct PolicyRow {
    id: Uuid,
    policy: String,
    state: String,
    generation: i64,
    used: i64,
    cents: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct JobRow {
    seq: i64,
    grant_id: Uuid,
    id: Uuid,
    request_key: String,
    fingerprint: String,
    edition: String,
    status: String,
    created: i64,
    deadline: Option<i64>,
    cents: i64,
    result: Option<String>,
}

#[derive(Deserialize)]
struct InputRow {
    job: Uuid,
    payload: String,
}

fn invalid() -> TaskError {
    crate::Error::InvalidIdentity.into()
}

fn rows<T: serde::de::DeserializeOwned>(state: &Value, name: &str) -> Result<Vec<T>, TaskError> {
    serde_json::from_value(state.get(name).ok_or_else(invalid)?.clone()).map_err(|_| invalid())
}

pub(crate) fn import(
    tx: &Transaction<'_>,
    workspace: &str,
    state: &Value,
) -> Result<(), TaskError> {
    let stops: Vec<Value> = rows(state, "connection_stop")?;
    let policies: Vec<PolicyRow> = rows(state, "connection_policies")?;
    let jobs: Vec<JobRow> = rows(state, "connection_jobs")?;
    let mut inputs = HashMap::new();
    for row in rows::<InputRow>(state, "connection_inputs")? {
        if inputs.insert(row.job, row.payload).is_some() {
            return Err(invalid());
        }
    }
    if stops.len() > 1
        || stops
            .iter()
            .any(|row| !matches!(row["paused"].as_i64(), Some(0 | 1)))
    {
        return Err(invalid());
    }
    if !policies.is_empty() || !stops.is_empty() {
        tx.execute("UPDATE preview_connection_control SET paused=1", [])?;
    }
    let mut counts = HashMap::new();
    for row in &policies {
        let policy: Policy = serde_json::from_str(&row.policy).map_err(|_| invalid())?;
        if !matches!(row.state.as_str(), "active" | "paused" | "revoked")
            || row.generation < 1
            || row.used < 0
            || row.cents < 0
            || policy.max_requests < 1
            || policy.max_cents < 0
        {
            return Err(invalid());
        }
        let deliveries = policy
            .extra
            .get("subscription")
            .and_then(|value| value["history"].as_array())
            .map_or(0, |history| history.len() as i64);
        if counts.insert(row.id, (deliveries, 0_i64, policy)).is_some() {
            return Err(invalid());
        }
        let status = if row.state == "revoked" {
            "revoked"
        } else {
            "paused"
        };
        tx.execute(
            "INSERT INTO preview_connection_grants(id,workspace,policy,state,generation,used,cents) VALUES(?1,?2,?3,?4,?5,?6,?7)",
            params![row.id.to_string(), workspace, row.policy, status, row.generation, row.used, row.cents],
        )?;
    }
    let mut last = 0;
    for row in jobs {
        let Some((count, cents, grant)) = counts.get_mut(&row.grant_id) else {
            return Err(invalid());
        };
        let raw = inputs.remove(&row.id).ok_or_else(invalid)?;
        let mut request: Value = serde_json::from_str(&raw).map_err(|_| invalid())?;
        let fields: BTreeMap<String, String> =
            serde_json::from_value(request["fields"].clone()).map_err(|_| invalid())?;
        let fingerprint =
            model::fingerprint(&grant.project, &grant.action, &grant.edition, &fields);
        let hex = fingerprint
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>();
        if row.seq <= last
            || row.created < 0
            || row.cents < 0
            || row.edition != grant.edition
            || request["key"] != row.request_key
            || request["action"] != grant.action
            || request["project"] != grant.project
            || request["edition"] != grant.edition
            || !fields.keys().all(|key| grant.fields.contains(key))
            || row.fingerprint != hex
            || !matches!(
                row.status.as_str(),
                "pending approval"
                    | "queued"
                    | "running"
                    | "uncertain"
                    | "cancelled"
                    | "succeeded"
                    | "failed"
            )
        {
            return Err(invalid());
        }
        last = row.seq;
        *count = count.checked_add(1).ok_or_else(invalid)?;
        *cents = cents.checked_add(row.cents).ok_or_else(invalid)?;
        let decision = request
            .as_object_mut()
            .ok_or_else(invalid)?
            .remove("decision")
            .map(|value| value.to_string());
        let status = if row.status == "running" {
            "uncertain"
        } else {
            &row.status
        };
        tx.execute(
            "INSERT INTO preview_connection_jobs(seq,id,grant_id,request_key,fingerprint,edition,status,created,deadline,cents,result,request,decision)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)",
            params![row.seq,row.id.to_string(),row.grant_id.to_string(),row.request_key,fingerprint.as_slice(),row.edition,status,
                row.created,row.deadline,row.cents,row.result,request.to_string(),decision],
        )?;
    }
    if !inputs.is_empty()
        || policies.iter().any(|row| {
            counts
                .get(&row.id)
                .is_none_or(|(used, cents, _)| row.used != *used || row.cents != *cents)
        })
    {
        return Err(invalid());
    }
    Ok(())
}
