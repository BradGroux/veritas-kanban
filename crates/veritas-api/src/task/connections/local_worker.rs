//! Execute admitted checklist work without holding a blocking storage thread.
use super::*;
use crate::task::stopped;
use std::time::Duration;
use tokio::sync::OwnedSemaphorePermit;

pub(super) async fn run(preview: Preview, owner: Owner, doc: Value) -> Result<Value, ApiError> {
    let grant = connection_id(&doc, "grantId")?;
    let worker = preview.clone();
    let principal = owner.clone();
    let (mut result, slot) = tokio::task::spawn_blocking(move || {
        // Do not queue an unbounded number of requests waiting for a child.
        // Storage still checks for an exact replay if every slot is occupied.
        let slot = worker
            .connections
            .local_worker_slots
            .clone()
            .try_acquire_owned()
            .ok();
        let result = owner_request(&worker, &principal, doc, slot.is_some())?;
        Ok::<_, ApiError>((result, slot))
    })
    .await
    .map_err(stopped)??;
    let Some(payload) = result
        .as_object_mut()
        .and_then(|value| value.remove("_workerPayload"))
    else {
        return Ok(result);
    };
    let attempt = Attempt {
        store: preview.store,
        owner,
        grant,
        job: connection_id(&result["job"], "id")?,
        generation: result["_generation"].as_i64().ok_or(UNAVAILABLE)?,
        slot: Arc::new(slot.ok_or(UNAVAILABLE)?),
    };
    let deadline = result["job"]["deadline"].as_i64().ok_or(UNAVAILABLE)?;
    let output = if !attempt.active().await {
        None
    } else if result["_workerName"] == CHECKLIST_READER {
        let work = serde_json::from_value(payload).map_err(|_| UNAVAILABLE)?;
        veritas_worker::run_reviewed_checklist(attempt.job, work, deadline, attempt.monitor()).await
    } else {
        built_in(attempt.job, payload)
    };
    let receipt = tokio::task::spawn_blocking(move || {
        attempt.store.preview_connection_worker_finish(
            &attempt.owner,
            attempt.grant,
            attempt.job,
            attempt.generation,
            output,
            now(),
        )
    })
    .await
    .map_err(stopped)??;
    drop(attempt.slot);
    Ok(receipt)
}

#[derive(Clone)]
struct Attempt {
    store: Store,
    owner: Owner,
    grant: Uuid,
    job: Uuid,
    generation: i64,
    slot: Arc<OwnedSemaphorePermit>,
}

impl Attempt {
    async fn active(&self) -> bool {
        let attempt = self.clone();
        matches!(
            tokio::task::spawn_blocking(move || {
                // If the child exits while this read is pending, still bound
                // outstanding reads by holding its execution slot.
                let _slot = attempt.slot;
                attempt.store.preview_connection_worker_active(
                    &attempt.owner,
                    attempt.grant,
                    attempt.job,
                    attempt.generation,
                    now(),
                )
            })
            .await,
            Ok(Ok(true))
        )
    }

    async fn monitor(&self) {
        loop {
            tokio::time::sleep(Duration::from_millis(50)).await;
            if !self.active().await {
                return;
            }
        }
    }
}

fn built_in(job: Uuid, input: Value) -> Option<String> {
    let request = json!({"command":"execute","attempt":job,"input":input});
    let mut output = Vec::new();
    veritas_worker::run_stdio(request.to_string().as_bytes(), &mut output).ok()?;
    let answer = serde_json::from_slice::<Value>(&output).ok()?;
    if answer["attempt"] != job.to_string() {
        return None;
    }
    answer["output"].as_str().map(str::to_owned)
}
