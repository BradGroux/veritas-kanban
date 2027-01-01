//! Only owner-selected local loopback engines can resume private queued
//! messages. Never persist a cloud credential or revive an in-flight call.
use super::*;

pub(super) fn pending(
    backend: &Backend,
    team: bool,
    request: &worker::Request,
    legacy: bool,
) -> Result<Option<storage::Pending>, ApiError> {
    let Backend::Loopback(endpoint) = backend else {
        return Ok(None);
    };
    if team {
        return Ok(None);
    }
    let messages = request
        .messages
        .iter()
        .map(|message| json!({"role":message.role,"content":message.content}))
        .collect::<Vec<_>>();
    Ok(Some(storage::Pending {
        endpoint: endpoint.id(),
        payload: serde_json::to_string(&messages).map_err(|_| INVALID)?,
        legacy,
    }))
}

pub(in crate::task) fn start(preview: &Preview) {
    let service = preview.providers.clone();
    let alive = Arc::downgrade(&preview.workspace);
    let attempts = preview.attempts.clone();
    let store = preview.store.clone();
    let targets = service
        .engines(false)
        .into_iter()
        .filter_map(|engine| {
            let Backend::Loopback(endpoint) = service.backend(false, &engine)? else {
                return None;
            };
            Some((engine, endpoint.id()))
        })
        .collect::<Vec<_>>();
    let limit = service.limit(false);
    tokio::spawn(async move {
        while alive.upgrade().is_some() {
            let db = store.clone();
            let endpoints = targets.clone();
            match provider_db(move || db.provider_next(now(), &endpoints, limit)).await {
                Ok(Some(turn)) => {
                    dispatch(&store, &service, &attempts, turn).await;
                    continue;
                }
                Ok(None) => (),
                Err(_) => eprintln!("Local agent queue unavailable. Will retry."),
            }
            tokio::select! {
                _=service.ready.notified()=>(),
                _=tokio::time::sleep(Duration::from_secs(30))=>(),
            }
        }
    });
}

async fn dispatch(
    store: &Store,
    service: &Service,
    attempts: &watch::Sender<u64>,
    turn: storage::Dispatch,
) {
    let who = Caller {
        principal: Principal {
            workspace: turn.workspace,
            actor: turn.actor,
            session: turn.session,
            role: MemberRole::Owner,
            surface: Surface::PersonalWeb,
        },
        hash: turn.hash,
        remote: false,
    };
    let key = turn.key;
    let watch = turn.task.map(|_| attempts.clone());
    if let Some(signal) = &watch {
        live::invalidate(signal);
    }
    let prepare = || -> Result<(Backend, Authorized), ApiError> {
        let backend = service
            .backend(false, &turn.engine)
            .ok_or(UNAVAILABLE_AGENT)?;
        if !matches!(backend, Backend::Loopback(_)) {
            return Err(UNAVAILABLE_AGENT);
        }
        let request = worker::Request {
            binding: Attempt {
                workspace: turn.workspace,
                task: turn.task.unwrap_or(0) as u64,
                session: turn.session,
                attempt: key.attempt_id.ok_or(INVALID)?,
            },
            thread: key.thread_id,
            engine: turn.engine,
            purpose: Use::Chat,
            messages: serde_json::from_str(&turn.payload).map_err(|_| INVALID)?,
            context: String::new(),
        };
        let catalog = service.catalog(&who, &storage::ApprovedModels::default())?;
        let reviewed = catalog
            .preview(who.principal, &request)
            .map_err(map_worker)?;
        let authorized = catalog
            .authorize(who.principal, &request, &reviewed, true, |_| Ok(()))
            .map_err(map_worker)?;
        Ok((backend, authorized))
    };
    match prepare() {
        Ok((backend, authorized)) => {
            run(
                store.clone(),
                who,
                key,
                authorized,
                backend,
                service.clone(),
                watch,
            )
            .await
        }
        Err(_) => {
            finish_attempt(
                store.clone(),
                who,
                key,
                (storage::Outcome::Cancelled, None),
                (service.connections.clone(), None),
                watch.as_ref(),
                None,
            )
            .await
        }
    }
}
