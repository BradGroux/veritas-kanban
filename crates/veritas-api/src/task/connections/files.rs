//! File authority lives with the session that issued a local code, or with the
//! owner who holds a lasting key. Shares never outlive the server process.

use super::*;

#[derive(Clone)]
pub(super) struct Share {
    fingerprint: String,
    link: Option<Link>,
}

impl Share {
    pub(super) fn clear_link(&mut self) {
        self.link = None;
    }
}

#[derive(Clone)]
struct Link {
    id: Uuid,
    expires: i64,
}

pub(super) fn owner(
    preview: &Preview,
    codes: &mut Registry,
    issuer: &Owner,
    input: &Value,
    now: i64,
) -> Result<Value, ApiError> {
    let grant = connection_id(input, "grantId")?;
    let job = connection_id(input, "job")?;
    // A lasting key belongs to the owner's account, whichever browser they use.
    let lasting = preview
        .store
        .app_key(AppKey::Grant(grant), now)?
        .filter(|found| found.identity.owner.id == issuer.id);
    let code = match lasting {
        Some(found) => Some(hosted::code(&mut codes.hosted, found)),
        None => codes.callers.values_mut().find(|code| {
            code.identity.grant == grant
                && code.identity.owner.id == issuer.id
                && code.identity.owner.session == issuer.session
                && code.expires > now
        }),
    };
    let code = code.ok_or(ApiError(
        StatusCode::FORBIDDEN,
        "Use the session that issued the current connection code.",
    ))?;
    let command = input["command"].as_str().ok_or(SCHEMA)?;
    if command == "withdrawFile" {
        code.shares.remove(&job);
        return Ok(json!({"shared":null}));
    }
    let old = code
        .shares
        .get(&job)
        .map(|share| share.fingerprint.as_str());
    let mut session = preview
        .store
        .preview_connection_files(&code.identity, job, old, now)?;
    if command == "shareFile" {
        if input.get("previous") != Some(&json!(old)) {
            return Err(ApiError(
                StatusCode::CONFLICT,
                "File access changed. Open this request again.",
            ));
        }
        let requested = input["fingerprint"]
            .as_str()
            .filter(|value| {
                session.listing["files"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|file| file["fingerprint"] == *value)
            })
            .ok_or(ApiError(
                StatusCode::CONFLICT,
                "Files changed. Choose the file again.",
            ))?;
        if old != Some(requested) {
            code.shares.insert(
                job,
                Share {
                    fingerprint: requested.to_owned(),
                    link: None,
                },
            );
        }
        session.listing["shared"] = json!(requested);
    }
    Ok(session.listing)
}

pub(super) fn caller(
    preview: &Preview,
    code: &mut Code,
    input: &Value,
    command: &str,
    now: i64,
) -> Result<Value, ApiError> {
    let job = connection_id(input, "job")?;
    let selected = code
        .shares
        .get(&job)
        .map(|share| share.fingerprint.as_str());
    let session = preview
        .store
        .preview_connection_files(&code.identity, job, selected, now)
        .map_err(|error| {
            if error == TaskError::AccountChanged("Resume the current connection first.") {
                ApiError(StatusCode::FORBIDDEN, "Caller paused or revoked.")
            } else {
                error.into()
            }
        })?;
    let attachment = session.attachment.ok_or(ApiError(
        StatusCode::FORBIDDEN,
        "No current file shared for this receipt.",
    ))?;
    if command != "attachment" {
        let share = code.shares.get_mut(&job).ok_or(UNAVAILABLE)?;
        if command == "attachment.link" {
            let link = share.link.get_or_insert_with(|| Link {
                id: Uuid::new_v4(),
                expires: code.expires.min(now + 60_000),
            });
            if link.expires <= now {
                *link = Link {
                    id: Uuid::new_v4(),
                    expires: code.expires.min(now + 60_000),
                };
            }
            return Ok(
                json!({"url":format!("/api/connections/caller/v1/attachment.download/{}",link.id),"expires":link.expires}),
            );
        }
        if share
            .link
            .as_ref()
            .is_none_or(|link| input["linkId"] != link.id.to_string() || link.expires <= now)
        {
            return Err(ApiError(
                StatusCode::GONE,
                "Request a new download link for this receipt.",
            ));
        }
    }
    Ok(json!({"attachment":attachment}))
}
