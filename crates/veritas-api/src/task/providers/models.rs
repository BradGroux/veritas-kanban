//! Managed team Chat configuration. The host endpoint stays outside this
//! editable catalog. An owner or admin can only select configured model IDs.
use super::*;
use std::collections::BTreeSet;

pub(super) fn extra_endpoints(
    primary: &loopback::Endpoint,
    extra: &str,
) -> Result<Vec<loopback::Endpoint>, loopback::Failure> {
    let mut seen = BTreeSet::from([primary.model()]);
    let mut endpoints = Vec::new();
    for name in extra
        .split(',')
        .map(str::trim)
        .filter(|item| !item.is_empty())
    {
        if seen.len() >= 20 || !seen.insert(name) {
            return Err(loopback::Failure::Configuration);
        }
        endpoints.push(primary.with_model(name)?);
    }
    Ok(endpoints)
}

fn configured(service: &Service) -> Vec<(String, String)> {
    service
        .engines(true)
        .into_iter()
        .filter_map(|engine| {
            let target = service.backend(true, &engine)?;
            Some((engine, target.model().to_owned()))
        })
        .collect()
}

pub(super) fn approved(policy: &storage::ApprovedModels, engine: &str, model: &str) -> bool {
    policy.approved.as_ref().map_or_else(
        || engine == "Workspace model",
        |names| names.iter().any(|name| name == model),
    )
}

pub(super) fn visible(
    service: &Service,
    policy: &storage::ApprovedModels,
) -> Vec<(String, String)> {
    configured(service)
        .into_iter()
        .filter(|(engine, model)| approved(policy, engine, model))
        .collect()
}

pub(super) fn settings(service: &Service, policy: &storage::ApprovedModels) -> Value {
    let configured = configured(service);
    let revision = configuration_revision(policy.revision, &configured);
    let models: Vec<_> = configured
        .into_iter()
        .map(|(engine, model)| json!({"model":model,"approved":approved(policy, &engine, &model)}))
        .collect();
    json!({"revision":revision,"monthlyLimit":service.limit(true),"models":models})
}

fn configuration_revision(revision: i64, configured: &[(String, String)]) -> String {
    let values: Vec<_> = configured.iter().map(|(_, model)| model).collect();
    digest(serde_json::to_vec(&(revision, values)).expect("bounded model configuration is JSON"))
}

pub(super) async fn read(
    store: &Store,
    workspace: Uuid,
    actor: Uuid,
    hash: &str,
) -> Result<storage::ApprovedModels, ApiError> {
    let store = store.clone();
    let hash = hash.to_owned();
    provider_db(move || {
        store.provider_models(&storage::Access {
            workspace,
            actor,
            hash: &hash,
            now: now(),
        })
    })
    .await
}

pub(super) async fn current(
    store: &Store,
    who: &Caller,
) -> Result<storage::ApprovedModels, ApiError> {
    if team(who) {
        read(
            store,
            who.principal.workspace,
            who.principal.actor,
            &who.hash,
        )
        .await
    } else {
        Ok(storage::ApprovedModels::default())
    }
}

const CHANGED: ApiError = ApiError(
    StatusCode::CONFLICT,
    "Model settings changed. Refresh and review the current settings.",
);

pub(super) async fn update(
    State(preview): State<Preview>,
    headers: HeaderMap,
    body: Input,
) -> Reply {
    const ADMIN_REQUIRED: ApiError =
        ApiError(StatusCode::FORBIDDEN, "Workspace administrator required.");
    let (who, input) = caller_with_denial(&preview, &headers, body, ADMIN_REQUIRED).await?;
    if !team(&who) || !matches!(who.principal.role, MemberRole::Owner | MemberRole::Admin) {
        return Err(ADMIN_REQUIRED);
    }
    let configured = configured(&preview.providers);
    if configured.is_empty() {
        return Err(ADMIN_REQUIRED);
    }
    preview.auth.host_limit(
        &format!("chat-workspace-models:{}", who.principal.actor),
        20,
    )?;
    let policy = current(&preview.store, &who).await?;
    if input["revision"].as_str() != Some(&configuration_revision(policy.revision, &configured)) {
        return Err(CHANGED);
    }
    let model_ids = configured
        .into_iter()
        .map(|(_, model)| model)
        .collect::<Vec<_>>();
    let approved: Vec<String> =
        serde_json::from_value(input["models"].clone()).map_err(|_| INVALID)?;
    let store = preview.store.clone();
    let policy = provider_db(move || {
        store.provider_approve_models(&who.claim(), policy.revision, &model_ids, approved)
    })
    .await?;
    live::invalidate(&preview.attempts);
    Ok(Json(settings(&preview.providers, &policy)))
}
