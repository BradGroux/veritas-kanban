use super::*;

pub(super) fn start(preview: &Preview) {
    let lifetime = Arc::downgrade(&preview.workspace);
    let store = preview.store.clone();
    let daily = preview.backups.clone();
    tokio::spawn(async move {
        let mut timer = tokio::time::interval(std::time::Duration::from_secs(900));
        timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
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
            if ready.is_err()
                || database(move || daily.check(&store, now(), false))
                    .await
                    .is_err()
            {
                eprintln!("Automatic backup check unavailable. Check the workspace directory.");
            }
        }
    });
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
