use std::{env, fs, path::PathBuf};

use axum::http::HeaderValue;

use super::*;

struct Fixture {
    directory: PathBuf,
    store: Store,
    readers: Readers,
    workspace: Uuid,
    owner: Uuid,
    session: String,
}

impl Fixture {
    fn new() -> Self {
        let directory = env::temp_dir().join(format!("vk-reader-{}", Uuid::new_v4()));
        let store = Store::open(&directory).unwrap();
        let workspace = store.preview_workspace().unwrap();
        let session = "reader-fixture-session".to_owned();
        let owner = store
            .preview_setup_with_recovery(
                "reader-owner",
                "Reader Owner",
                "test password hash",
                "test recovery hash",
                &session,
                now(),
                now() + 30_000,
            )
            .unwrap()
            .id;
        Self {
            directory,
            store,
            readers: Readers::default(),
            workspace,
            owner,
            session,
        }
    }

    fn manage(&self, command: Manage) -> Result<Value, ApiError> {
        self.readers.manage(
            &self.store,
            self.workspace,
            self.owner,
            self.session.clone(),
            command,
        )
    }

    fn request(&self, headers: &HeaderMap) -> Result<ChangePage, ApiError> {
        self.readers.request(
            &self.store,
            self.workspace,
            headers,
            |store, session, authority, at| granted_page(store, session, authority, at, Vec::new()),
        )
    }

    fn headers(&self, issued: &Value) -> HeaderMap {
        [
            ("x-veritas-workspace", self.workspace.to_string()),
            ("x-veritas-user", self.owner.to_string()),
            ("x-veritas-connection-version", "1".into()),
            ("x-veritas-reader", issued["code"].as_str().unwrap().into()),
        ]
        .into_iter()
        .map(|(key, value)| (key.parse().unwrap(), value.parse().unwrap()))
        .collect()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.directory);
    }
}

#[test]
fn reader_rotation_is_single_use_and_pause_preserves_remaining_budget() {
    let fixture = Fixture::new();
    let issued = fixture.manage(Manage::Issue).unwrap();
    let id = issued["id"].as_str().unwrap().to_owned();
    let headers = fixture.headers(&issued);
    assert!(fixture.request(&headers).is_ok());
    fixture.manage(Manage::Pause(id.clone())).unwrap();
    assert_eq!(
        fixture.request(&headers).unwrap_err().status,
        StatusCode::FORBIDDEN
    );
    let listed = fixture.manage(Manage::List).unwrap();
    assert_eq!(listed["readers"][0]["remaining"], GRANT_REQUESTS - 1);
    assert!(listed["readers"][0].get("code").is_none());

    fixture.manage(Manage::Resume(id.clone())).unwrap();
    fixture.manage(Manage::PauseAll).unwrap();
    assert_eq!(
        fixture.request(&headers).unwrap_err().status,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        fixture.manage(Manage::Issue).unwrap_err().status,
        StatusCode::FORBIDDEN
    );
    fixture.manage(Manage::ResumeAll).unwrap();

    let rotated = fixture.manage(Manage::Rotate(id.clone())).unwrap();
    assert_eq!(rotated["id"], issued["id"]);
    assert_eq!(rotated["expires"], issued["expires"]);
    assert_eq!(rotated["remaining"], GRANT_REQUESTS - 1);
    assert_ne!(rotated["code"], issued["code"]);
    assert_eq!(
        fixture.request(&headers).unwrap_err().status,
        StatusCode::UNAUTHORIZED
    );
    let headers = fixture.headers(&rotated);
    fixture.readers.0.lock().unwrap().current[0].remaining = 1;
    let outcomes = std::thread::scope(|scope| {
        let first = scope.spawn(|| fixture.request(&headers));
        let second = scope.spawn(|| fixture.request(&headers));
        [first.join().unwrap(), second.join().unwrap()]
    });
    assert_eq!(outcomes.iter().filter(|outcome| outcome.is_ok()).count(), 1);
    assert_eq!(
        outcomes.into_iter().find_map(Result::err).unwrap().status,
        StatusCode::TOO_MANY_REQUESTS
    );
    fixture.manage(Manage::Disconnect(id.clone())).unwrap();
    fixture.manage(Manage::Disconnect(id)).unwrap();
    assert_eq!(
        fixture.request(&headers).unwrap_err().status,
        StatusCode::UNAUTHORIZED
    );
}

#[test]
fn credentials_are_scoped_and_revoked_on_expiry_restart_and_restore() {
    let fixture = Fixture::new();
    let issued = fixture.manage(Manage::Issue).unwrap();
    let headers = fixture.headers(&issued);
    for (name, status) in [
        ("x-veritas-user", StatusCode::UNAUTHORIZED),
        ("x-veritas-workspace", StatusCode::FORBIDDEN),
        ("x-veritas-connection-version", StatusCode::NOT_ACCEPTABLE),
    ] {
        let mut missing = headers.clone();
        missing.remove(name);
        assert_eq!(fixture.request(&missing).unwrap_err().status, status);
    }
    let mut mixed = headers.clone();
    mixed.insert(header::COOKIE, HeaderValue::from_static("vk7=unrelated"));
    assert_eq!(
        fixture.request(&mixed).unwrap_err().status,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        Readers::default()
            .request(
                &fixture.store,
                fixture.workspace,
                &headers,
                |_, _, _, _| Ok(())
            )
            .unwrap_err()
            .status,
        StatusCode::UNAUTHORIZED,
    );
    fixture.readers.0.lock().unwrap().current[0].expires = now();
    assert_eq!(
        fixture.request(&headers).unwrap_err().status,
        StatusCode::UNAUTHORIZED
    );

    let issued = fixture.manage(Manage::Issue).unwrap();
    let headers = fixture.headers(&issued);
    let watermark = fixture.store.preview_authority_watermark().unwrap();
    fixture
        .store
        .preview_restore_authority(&watermark, now())
        .unwrap();
    assert_eq!(
        fixture.request(&headers).unwrap_err().status,
        StatusCode::UNAUTHORIZED
    );
}
