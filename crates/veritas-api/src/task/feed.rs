use axum::{
    extract::{Query, State, rejection::QueryRejection},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use sha2::{Digest, Sha256};
use veritas_storage::task::feed::FeedError;

use super::{ApiError, INVALID, Preview, SIGN_IN, UNAVAILABLE, auth, now, validate_request};

impl From<FeedError> for ApiError {
    fn from(error: FeedError) -> Self {
        match error {
            FeedError::Storage(error) => error.into(),
            FeedError::Unauthenticated => SIGN_IN,
            FeedError::AccountChanged => {
                ApiError(StatusCode::UNAUTHORIZED, "Account changed. Sign in again.")
            }
            FeedError::InvalidQuery => INVALID,
            FeedError::InvalidCursor => ApiError(StatusCode::BAD_REQUEST, "Invalid change cursor."),
            FeedError::ExpiredCursor => ApiError(
                StatusCode::GONE,
                "Expired change cursor. Read the workspace again.",
            ),
            FeedError::UnavailableCursor => {
                ApiError(StatusCode::GONE, "Change cursor no longer available.")
            }
        }
    }
}

pub(super) async fn changes(
    State(preview): State<Preview>,
    headers: HeaderMap,
    query: Result<Query<Vec<(String, String)>>, QueryRejection>,
) -> Result<Response, ApiError> {
    let workspace = validate_request(&preview, &headers, false).await?;
    if headers.contains_key(header::AUTHORIZATION) {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Agent access is limited to board totals.",
        ));
    }
    if headers.contains_key("x-veritas-worker") {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Use the local worker endpoint.",
        ));
    }
    if headers.contains_key("x-veritas-reviewer") {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Use the local review endpoint.",
        ));
    }
    if headers.contains_key("x-veritas-caller") {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Caller grants require the local caller endpoint.",
        ));
    }
    if headers.contains_key("x-veritas-reader") && headers.contains_key(header::COOKIE) {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Reader grants allow local change reads only.",
        ));
    }
    if headers
        .get("x-veritas-connection-version")
        .is_some_and(|version| version != "1")
    {
        return Err(ApiError(
            StatusCode::NOT_ACCEPTABLE,
            "Use connection version 1.",
        ));
    }
    let hash = auth::cookie_hash(&headers, workspace).ok_or(SIGN_IN)?;
    let requested_actor = headers
        .get("x-veritas-user")
        .map(|actor| actor.to_str().unwrap_or("invalid"))
        .map(str::to_owned);
    let Query(query) = query.map_err(|_| INVALID)?;
    let page = tokio::task::spawn_blocking(move || {
        preview
            .store
            .preview_feed(&hash, now(), requested_actor.as_deref(), query)
    })
    .await
    .map_err(|_| UNAVAILABLE)??;
    let bytes = serde_json::to_vec(&page).map_err(|_| UNAVAILABLE)?;
    let etag = format!("\"{:x}\"", Sha256::digest(&bytes));
    let mut response = if headers
        .get(header::IF_NONE_MATCH)
        .is_some_and(|tag| *tag == etag.as_str())
    {
        StatusCode::NOT_MODIFIED.into_response()
    } else {
        ([(header::CONTENT_TYPE, "application/json")], bytes).into_response()
    };
    response.headers_mut().insert(
        header::ETAG,
        HeaderValue::from_str(&etag).map_err(|_| UNAVAILABLE)?,
    );
    Ok(response)
}

#[cfg(test)]
mod tests {
    use std::{env, fs, path::PathBuf, sync::Arc};

    use axum::{body::to_bytes, http::Uri};
    use tokio::sync::{OnceCell, watch};
    use uuid::Uuid;
    use veritas_storage::Store;

    use super::*;

    struct Fixture(PathBuf);

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    async fn read(preview: &Preview, headers: HeaderMap, url: &str) -> Response {
        let uri: Uri = url.parse().unwrap();
        changes(State(preview.clone()), headers, Query::try_from_uri(&uri))
            .await
            .unwrap_or_else(IntoResponse::into_response)
    }

    #[tokio::test]
    async fn feed_etag_is_stable_and_never_authorizes_a_revoked_session() {
        let directory = Fixture(env::temp_dir().join(format!("vk-feed-api-{}", Uuid::new_v4())));
        let store = Store::open(&directory.0).unwrap();
        let workspace = store.preview_workspace().unwrap();
        let token = "a".repeat(64);
        let digest = format!("{:x}", Sha256::digest(token.as_bytes()));
        let (commits, _) = watch::channel(());
        let preview = Preview {
            origin: "http://127.0.0.1:7030".to_owned(),
            store: store.clone(),
            workspace: Arc::new(OnceCell::new()),
            save_limit: 8 * 1024 * 1024,
            auth: Default::default(),
            commits,
        };
        store
            .preview_setup(
                "feed-owner",
                "Feed Owner",
                "fixture-password-digest",
                &digest,
                now() + 30000,
            )
            .unwrap();
        let cookie = format!("vk7_preview_{}={token}", workspace.simple());
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, HeaderValue::from_static("127.0.0.1:7030"));
        headers.insert(header::COOKIE, HeaderValue::from_str(&cookie).unwrap());

        let response = read(&preview, headers.clone(), "/api/changes?limit=1").await;
        assert_eq!(response.status(), StatusCode::OK);
        let etag = response.headers()[header::ETAG].to_owned();
        let body = to_bytes(response.into_body(), 4096).await.unwrap();
        let expected = format!("\"{:x}\"", Sha256::digest(&body));
        assert_eq!(etag, expected.as_str());
        let content: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let cursor = content["cursor"].as_str().unwrap();
        assert_eq!(content["workspace"], workspace.to_string());
        assert_eq!(content["events"], serde_json::json!([]));
        assert_eq!(content["more"], false);

        headers.insert(header::IF_NONE_MATCH, etag.clone());
        let response = read(
            &preview,
            headers.clone(),
            &format!("/api/changes?cursor={cursor}"),
        )
        .await;
        assert_eq!(response.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(response.headers()[header::ETAG], etag);
        assert!(
            to_bytes(response.into_body(), 4096)
                .await
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            read(&preview, headers.clone(), "/api/changes?limit=1&limit=2")
                .await
                .status(),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            read(&preview, headers.clone(), "/api/changes?cursor=unknown")
                .await
                .status(),
            StatusCode::GONE
        );
        let mut wrong_version = headers.clone();
        wrong_version.insert(
            "x-veritas-connection-version",
            HeaderValue::from_static("2"),
        );
        assert_eq!(
            read(&preview, wrong_version, "/api/changes").await.status(),
            StatusCode::NOT_ACCEPTABLE
        );

        store.preview_logout(&digest).unwrap();
        let rejected = read(&preview, headers, &format!("/api/changes?cursor={cursor}")).await;
        assert_eq!(rejected.status(), StatusCode::UNAUTHORIZED);
        assert!(!rejected.headers().contains_key(header::ETAG));
    }
}
