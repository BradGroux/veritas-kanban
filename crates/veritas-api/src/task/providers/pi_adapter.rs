//! The optional native Pi adapter and its activity journal. Only the explicitly configured native adapter launches an executable.
use super::*;
use veritas_worker::providers::pi;
#[cfg(feature = "fixtures")]
pub(super) mod fixture;
pub(super) mod native;
mod native_scratch;

pub(super) async fn check(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let (who, input) = caller_with_denial(&preview, &headers, body, LOCAL_OWNER).await?;
    if team(&who) || who.remote || who.principal.role != MemberRole::Owner {
        return Err(LOCAL_OWNER);
    }
    if !input.as_object().is_some_and(serde_json::Map::is_empty) {
        return Err(ApiError(
            StatusCode::BAD_REQUEST,
            "No probe parameters allowed.",
        ));
    }
    preview.auth.host_limit("pi-check", 6)?;
    if preview.providers.native_pi_configured {
        let report = if let Some(adapter) = &preview.providers.native_pi {
            adapter.probe().await
        } else {
            json!({"enabled":false,"executable":"invalid","version":null,
                "protocol":"unchecked","model":"unchecked","policy":"disabled","synthetic":false})
        };
        if browser_id(
            &preview.store,
            who.principal.workspace,
            who.principal.actor,
            &who.hash,
        )
        .await?
            != who.principal.session
        {
            return Err(SIGN_IN);
        }
        Ok(Json(report))
    } else {
        #[cfg(feature = "fixtures")]
        if preview.providers.fixtures.pi != fixture::ProbeMode::Disabled {
            return Ok(Json(preview.providers.fixtures.pi.report()));
        }
        Ok(Json(json!({
            "enabled":false,"executable":"missing","version":null,
            "protocol":"unchecked","model":"unchecked","policy":"disabled"
        })))
    }
}

pub(super) struct Journal {
    store: Store,
    owner: Caller,
    key: storage::Lookup,
    recorded: usize,
}

impl Journal {
    pub(super) fn new(store: Store, owner: Caller, key: storage::Lookup) -> Self {
        Self {
            store,
            owner,
            key,
            recorded: 0,
        }
    }

    async fn append(&self, update: storage::PiUpdate) -> bool {
        let store = self.store.clone();
        let owner = self.owner.clone();
        let key = self.key;
        provider_db(move || store.record_pi_activity(&owner.claim(), key, update))
            .await
            .unwrap_or(false)
    }

    async fn record_event(&mut self, progress: &pi::Progress) -> bool {
        let sequence = progress.events.len();
        if sequence == self.recorded {
            return true;
        }
        let (Some(&event), true) = (progress.events.last(), sequence == self.recorded + 1) else {
            return false;
        };
        let step = storage::PiStep {
            sequence,
            event,
            usage: progress.usage,
        };
        if !self.append(storage::PiUpdate::Event(step)).await {
            return false;
        }
        self.recorded = sequence;
        true
    }

    async fn finish(&self, progress: &pi::Progress) -> bool {
        match progress.status {
            Some(phase) => self.append(storage::PiUpdate::Terminal(phase)).await,
            None => false,
        }
    }
}
