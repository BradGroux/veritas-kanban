use super::*;

pub(super) fn start(preview: &Preview) {
    let lifetime = Arc::downgrade(&preview.workspace);
    let store = preview.store.clone();
    let daily = preview.backups.clone();
    tokio::spawn(async move {
        let mut timer = tokio::time::interval(std::time::Duration::from_secs(900));
        timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        let mut cleaned = None;
        loop {
            timer.tick().await;
            let Some(id) = lifetime.upgrade() else { break };
            let store = store.clone();
            let daily = daily.clone();
            let ready = id
                .get_or_try_init(|| {
                    let db = store.clone();
                    async move { database(move || db.preview_workspace()).await }
                })
                .await;
            let db = store.clone();
            let saved = match ready {
                Ok(_) => database(move || daily.check(&db, now(), false)).await.ok(),
                Err(_) => None,
            };
            let Some(saved) = saved else {
                eprintln!("Automatic backup check unavailable. Check the workspace directory.");
                continue;
            };
            // Old history goes only after today's copy has been verified.
            let today = saved["last"].as_str().map(str::to_owned);
            if saved["error"] != false || today.is_none() || cleaned == today {
                continue;
            }
            if clean(&store).await {
                cleaned = today;
            } else {
                eprintln!("History cleanup unavailable. It will try again in 15 minutes.");
            }
        }
    });
}

/// Remove expired rows in small batches, and let edits run between them.
async fn clean(store: &Store) -> bool {
    loop {
        let db = store.clone();
        match database(move || db.clean_history(now())).await {
            Ok(true) => tokio::time::sleep(std::time::Duration::from_millis(100)).await,
            result => return result.is_ok(),
        }
    }
}

/// Database size, history export and how long history stays. Owner only.
pub(super) async fn history(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let workspace = validate_request(&preview, &headers).await?;
    let document = input(body, workspace, preview.save_limit)?;
    let (actor, hash) = super::authorize_session(&preview, &headers, workspace, false).await?;
    if actor.role != "owner" {
        return Err(ApiError(StatusCode::FORBIDDEN, "Owner access required."));
    }
    let store = preview.store.clone();
    database(move || store.history_settings(actor.id, &hash, now(), &document))
        .await
        .map(Json)
}

pub(super) async fn check(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    let workspace = validate_request(&preview, &headers).await?;
    let doc = input(body, workspace, preview.save_limit)?;
    let (member, hash) = authorize(&preview, &headers, workspace).await?;
    if member.role != "owner" {
        return Err(ApiError(StatusCode::FORBIDDEN, "Owner access required."));
    }
    let store = preview.store.clone();
    let daily = preview.backups.clone();
    let result = database(move || daily.check(&store, now(), doc["verify"] == true)).await?;
    if actor(&preview, &hash)
        .await?
        .is_none_or(|a| a.id != member.id || a.role != "owner")
    {
        return Err(SIGN_IN);
    }
    Ok(Json(result))
}
