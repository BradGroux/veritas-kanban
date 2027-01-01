// One bounded checklist over an operator-provided private loopback forward.
// This process never loads a browser identity, spawns a program or opens a listener.
use super::*;
mod serve;
use serde::Deserialize;
pub(super) use serve::serve;
use veritas_storage::task::jobs::{Outcome, Packet, VERSION, valid_work};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Enrollment {
    workspace: Uuid,
    worker: Uuid,
    token: String,
}

const UNCONFIRMED: &str =
    "Worker response unconfirmed. Check the attempt on the host before retrying.";

pub(super) fn once(client: &Client) -> Result<Value> {
    let enrollment: Enrollment = serde_json::from_str(&stdin(1024)?).map_err(|_| BAD)?;
    let Enrollment {
        workspace,
        worker,
        token,
    } = enrollment;
    if workspace.is_nil() || worker.is_nil() || !transport::secret(&token) {
        return Err(BAD.into());
    }
    let call = |command: Value| -> Result<Value> {
        let body = json!({"workspace":workspace,"version":VERSION,"command":command});
        let mut reply = client
            .request("native/worker", Some(&body), None, Some(&token))
            .map_err(|_| Failure::from(UNCONFIRMED))?
            .data;
        if reply["version"] != VERSION || reply.get("data").is_none() {
            return Err(UNCONFIRMED.into());
        }
        Ok(reply["data"].take())
    };
    let claim = call(json!({"action":"claim","worker":worker}))?;
    if claim.is_null() {
        return Ok(json!({"status":"idle"}));
    }
    let Packet { lease, request } = serde_json::from_value(claim).map_err(|_| UNCONFIRMED)?;
    if lease.version != VERSION
        || lease.workspace != workspace
        || lease.worker != worker
        || request.worker != worker
        || lease.attempt.is_nil()
        || lease.run.is_nil()
        || lease.generation <= 0
        || !valid_work(&request)
    {
        return Err(UNCONFIRMED.into());
    }
    // The service owns the deadline clock. A missed begin or an expired
    // lease cannot be recovered by dispatching again from this process.
    if !call(json!({"action":"begin","lease":lease}))?.is_null()
        || call(json!({"action":"active","lease":lease}))? != true
    {
        return Err(UNCONFIRMED.into());
    }
    let output = veritas_worker::open_items(&request.input.text);
    let outcome = if output.len() <= request.limits.max_bytes as usize {
        Outcome::Succeeded { output, cents: 0 }
    } else {
        Outcome::Uncertain
    };
    let receipt = call(json!({"action":"finish","lease":lease,"outcome":outcome}))?;
    let (expected, result) = match &outcome {
        Outcome::Succeeded { output, .. } => ("succeeded", json!(output)),
        Outcome::Uncertain => ("uncertain", Value::Null),
    };
    if receipt["id"] != json!(lease.run)
        || receipt["attempt"] != json!(lease.attempt)
        || receipt["status"] != expected
        || receipt.get("result") != Some(&result)
        || receipt["cents"] != 0
    {
        return Err(UNCONFIRMED.into());
    }
    Ok(json!({"run":lease.run,"attempt":lease.attempt,"status":expected}))
}
