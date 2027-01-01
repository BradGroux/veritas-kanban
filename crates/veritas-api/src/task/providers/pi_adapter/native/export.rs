//! A reviewed Pi reply may leave Chat through one explicit local owner action.
use super::*;
use rustix::{
    fs::{
        AtFlags, Mode, OFlags, RenameFlags, fchmod, fsync, open, openat, renameat_with, unlinkat,
    },
    io::Errno,
};
use serde::{Deserialize, Serialize};
use std::{collections::VecDeque, os::unix::fs::MetadataExt, sync::Mutex};

const FILE: &str = "VERITAS-review.txt";
const LIMIT: usize = 128;
const CONSENT_TTL: Duration = Duration::from_secs(60);
const STALE: ApiError = ApiError(
    StatusCode::CONFLICT,
    "Review the current Pi reply and checkout before saving.",
);
const CHANGED: storage::Error =
    storage::Error::Conflict("The review or checkout changed. Check the checkout privately.");
const EXISTS: storage::Error =
    storage::Error::Conflict("VERITAS-review.txt already exists. The existing file was preserved.");

#[derive(Clone, Copy, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::task::providers) struct Target {
    pub(in crate::task::providers) task: i64,
    pub(in crate::task::providers) thread_id: Uuid,
    pub(in crate::task::providers) attempt_id: Uuid,
}

impl Target {
    fn valid(self) -> bool {
        (0..=9_007_199_254_740_991).contains(&self.task)
            && !self.thread_id.is_nil()
            && !self.attempt_id.is_nil()
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Request {
    PreviewPiReview {
        task: i64,
        thread_id: Uuid,
        attempt_id: Uuid,
    },
    SavePiReview {
        task: i64,
        thread_id: Uuid,
        attempt_id: Uuid,
        consent: Uuid,
    },
}

#[derive(Clone, Eq, PartialEq)]
struct Review {
    owner: Principal,
    target: Target,
    worktree: Binding,
    reply: [u8; 32],
}

struct Consent {
    id: Uuid,
    deadline: Instant,
}

struct Entry {
    review: Review,
    consent: Option<Consent>,
}

#[derive(Default)]
pub(super) struct Exports(Mutex<VecDeque<Entry>>);

impl Native {
    pub(in crate::task::providers) fn remember_export(
        &self,
        owner: Principal,
        target: Target,
        qualified: &Qualification,
        reply: &str,
    ) {
        let (Some(worktree), Ok(mut entries)) = (&qualified.worktree, self.exports.0.lock()) else {
            return;
        };
        if entries
            .iter()
            .any(|entry| entry.review.target.attempt_id == target.attempt_id)
        {
            return;
        }
        if entries.len() == LIMIT {
            entries.pop_front();
        }
        entries.push_back(Entry {
            review: Review {
                owner,
                target,
                worktree: worktree.clone(),
                reply: Sha256::digest(reply).into(),
            },
            consent: None,
        });
    }

    pub(in crate::task::providers) fn available_exports(&self, owner: Principal) -> Vec<Target> {
        let Some(binding) = self.current().and_then(|qualified| qualified.worktree) else {
            return Vec::new();
        };
        self.exports
            .0
            .lock()
            .map(|entries| {
                entries
                    .iter()
                    .filter_map(|entry| {
                        let review = &entry.review;
                        (review.owner == owner && review.worktree == binding)
                            .then_some(review.target)
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    fn review(&self, owner: Principal, target: Target) -> Result<Review, ApiError> {
        self.exports
            .0
            .lock()
            .map_err(|_| UNAVAILABLE)?
            .iter()
            .find(|entry| entry.review.owner == owner && entry.review.target == target)
            .map(|entry| entry.review.clone())
            .ok_or(STALE)
    }

    fn issue(&self, review: &Review) -> Result<Uuid, ApiError> {
        let mut entries = self.exports.0.lock().map_err(|_| UNAVAILABLE)?;
        let entry = entries
            .iter_mut()
            .find(|entry| &entry.review == review)
            .ok_or(STALE)?;
        let id = Uuid::new_v4();
        entry.consent = Some(Consent {
            id,
            deadline: Instant::now() + CONSENT_TTL,
        });
        Ok(id)
    }

    fn take(
        &self,
        owner: Principal,
        target: Target,
        consent: Uuid,
    ) -> Result<(Review, Instant), ApiError> {
        let mut entries = self.exports.0.lock().map_err(|_| UNAVAILABLE)?;
        let index = entries
            .iter()
            .position(|entry| {
                entry.review.owner == owner
                    && entry.review.target == target
                    && entry.consent.as_ref().is_some_and(|pending| {
                        pending.id == consent && Instant::now() < pending.deadline
                    })
            })
            .ok_or(STALE)?;
        // Authorization is consumed before attempting any write. An error
        // or disconnection cannot replay this review's export.
        let entry = entries.remove(index).ok_or(STALE)?;
        Ok((entry.review, entry.consent.ok_or(STALE)?.deadline))
    }
}

pub(in crate::task::providers) async fn control(
    preview: &Preview,
    who: Caller,
    input: Value,
) -> Reply {
    if who.remote || team(&who) || who.principal.role != MemberRole::Owner {
        return Err(LOCAL_OWNER);
    }
    let (target, consent) = match serde_json::from_value(input).map_err(|_| INVALID)? {
        Request::PreviewPiReview {
            task,
            thread_id,
            attempt_id,
        } => (
            Target {
                task,
                thread_id,
                attempt_id,
            },
            None,
        ),
        Request::SavePiReview {
            task,
            thread_id,
            attempt_id,
            consent,
        } => (
            Target {
                task,
                thread_id,
                attempt_id,
            },
            Some(consent),
        ),
    };
    if !target.valid() {
        return Err(INVALID);
    }
    preview.auth.host_limit("pi-review-export", 20)?;
    let adapter = preview.providers.native_pi.as_ref().ok_or(STALE)?;
    let store = preview.store.clone();
    if let Some(consent) = consent {
        let (review, deadline) = adapter.take(who.principal, target, consent)?;
        let worktree = adapter.worktree.as_ref().ok_or(STALE)?;
        let destination = worktree
            .export_destination(&review.worktree)
            .await
            .map_err(|_| STALE)?;
        provider_db(move || {
            store.provider_pi_export(
                &who.claim(),
                target.attempt_id,
                target.thread_id,
                target.task,
                |reply| {
                    if Instant::now() >= deadline
                        || review.reply != <[u8; 32]>::from(Sha256::digest(reply))
                    {
                        return Err(CHANGED);
                    }
                    publish(&review.worktree, &destination, reply)
                },
            )
        })
        .await?;
        return Ok(Json(json!({"filename":FILE,"saved":true})));
    }
    let review = adapter.review(who.principal, target)?;
    if adapter.check_worktree().await.map_err(|_| STALE)?.as_ref() != Some(&review.worktree) {
        return Err(STALE);
    }
    let reply = provider_db(move || {
        store.provider_pi_review(
            &who.claim(),
            target.attempt_id,
            target.thread_id,
            target.task,
        )
    })
    .await?;
    if review.reply != <[u8; 32]>::from(Sha256::digest(&reply)) {
        return Err(STALE);
    }
    let consent = adapter.issue(&review)?;
    Ok(Json(
        json!({"filename":FILE,"reply":reply,"consent":consent,
        "expires":now().saturating_add(CONSENT_TTL.as_millis() as i64)}),
    ))
}

fn publish(
    binding: &Binding,
    destination: &worktree::Destination,
    reply: &str,
) -> storage::Result<()> {
    let directory = open(
        &binding.root,
        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
        Mode::empty(),
    )
    .map(File::from)
    .map_err(|_| CHANGED)?;
    let info = directory.metadata().map_err(|_| CHANGED)?;
    if binding.identity != format!("{}:{}", info.dev(), info.ino()) {
        return Err(CHANGED);
    }
    destination.check(binding).map_err(|_| CHANGED)?;
    let name = format!(".veritas-review-{}", Uuid::new_v4());
    let mode = Mode::RUSR | Mode::WUSR;
    let mut file = openat(
        &directory,
        name.as_str(),
        OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC,
        mode,
    )
    .map(File::from)
    .map_err(|_| CHANGED)?;
    let result = (|| {
        fchmod(&file, mode).map_err(|_| CHANGED)?;
        file.write_all(reply.as_bytes())
            .and_then(|()| file.sync_all())
            .map_err(|_| CHANGED)?;
        destination.check(binding).map_err(|_| CHANGED)?;
        // A checked, fully written file becomes visible in one operation.
        renameat_with(
            &directory,
            name.as_str(),
            &directory,
            FILE,
            RenameFlags::NOREPLACE,
        )
        .map_err(|error| {
            if error == Errno::EXIST {
                EXISTS
            } else {
                CHANGED
            }
        })
    })();
    if result.is_err() {
        let _ = unlinkat(&directory, name.as_str(), AtFlags::empty());
    }
    result?;
    fsync(directory).map_err(|_| storage::Error::Conflict(
        "The review file was published but could not be synced. Check the checkout before taking further action.",
    ))
}
