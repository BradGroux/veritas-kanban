//! The change feed projects committed journal rows without exposing field values.

use rusqlite::{OpenFlags, params};
use serde::Serialize;
use time::{Date, OffsetDateTime, PrimitiveDateTime, format_description::well_known::Iso8601};
use uuid::Uuid;

use super::{MAX_NUMBER, TaskError, decode_json, session};
use crate::{Error, Store};

#[derive(Debug, PartialEq, Eq)]
pub enum FeedError {
    Storage(TaskError),
    Unauthenticated,
    AccountChanged,
    InvalidQuery,
    InvalidCursor,
    ExpiredCursor,
    UnavailableCursor,
}

impl From<TaskError> for FeedError {
    fn from(value: TaskError) -> Self {
        Self::Storage(value)
    }
}

impl From<rusqlite::Error> for FeedError {
    fn from(value: rusqlite::Error) -> Self {
        TaskError::from(value).into()
    }
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct ChangePage {
    workspace: String,
    events: Vec<ChangeEvent>,
    more: bool,
    cursor: String,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
struct ChangeEvent {
    seq: i64,
    revision: i64,
    task: i64,
    actor: String,
    at: i64,
    kind: &'static str,
    fields: Vec<String>,
}

struct FeedQuery {
    cursor: Option<String>,
    since: Option<String>,
    limit: i64,
}

impl FeedQuery {
    fn parse(params: Vec<(String, String)>) -> Result<Self, FeedError> {
        let (mut cursor, mut since, mut limit) = (None, None, None);
        for (key, value) in params {
            let target = match key.as_str() {
                "cursor" => &mut cursor,
                "since" => &mut since,
                "limit" => &mut limit,
                _ => return Err(FeedError::InvalidQuery),
            };
            if target.replace(value).is_some() {
                return Err(FeedError::InvalidQuery);
            }
        }

        if cursor.as_ref().is_some_and(|value| !value.is_empty())
            && since.as_ref().is_some_and(|value| !value.is_empty())
        {
            return Err(FeedError::InvalidQuery);
        }

        Ok(Self {
            cursor,
            since,
            limit: limit.as_deref().map_or(Ok(50), parse_limit)?,
        })
    }
}

fn parse_limit(value: &str) -> Result<i64, FeedError> {
    let value = value.trim();
    let prefixed = value.get(..2).and_then(|prefix| match prefix {
        "0x" | "0X" => Some(16),
        "0b" | "0B" => Some(2),
        "0o" | "0O" => Some(8),
        _ => None,
    });
    let number = if let Some(base) = prefixed {
        u64::from_str_radix(&value[2..], base)
            .map(|number| number as f64)
            .ok()
    } else {
        value.parse::<f64>().ok()
    };
    number
        .filter(|n| n.fract() == 0.0 && (1.0..=200.0).contains(n))
        .map(|n| n as i64)
        .ok_or(FeedError::InvalidQuery)
}

fn safe_integer(raw: &str) -> Option<i64> {
    if raw.is_empty() || !raw.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    raw.parse::<i64>().ok().filter(|n| *n <= MAX_NUMBER)
}

fn timestamp(raw: &str) -> Result<i64, FeedError> {
    if !raw.is_empty() && raw.bytes().all(|byte| byte.is_ascii_digit()) {
        return safe_integer(raw).ok_or(FeedError::InvalidQuery);
    }

    let raw = raw.trim();
    let value = OffsetDateTime::parse(raw, &Iso8601::DEFAULT)
        .or_else(|_| PrimitiveDateTime::parse(raw, &Iso8601::DEFAULT).map(|date| date.assume_utc()))
        .or_else(|_| Date::parse(raw, &Iso8601::DEFAULT).map(|date| date.midnight().assume_utc()))
        .or_else(|_| {
            Date::parse(&format!("{raw}-01"), &Iso8601::DEFAULT)
                .map(|date| date.midnight().assume_utc())
        })
        .map_err(|_| FeedError::InvalidQuery)?;
    let ms = value.unix_timestamp_nanos().div_euclid(1_000_000);
    if (0..=i128::from(MAX_NUMBER)).contains(&ms) {
        Ok(ms as i64)
    } else {
        Err(FeedError::InvalidQuery)
    }
}

fn cursor_position(cursor: &str, prefix: &str, tail: i64) -> Result<i64, FeedError> {
    let raw = cursor
        .strip_prefix(prefix)
        .ok_or(FeedError::ExpiredCursor)?;
    let position = safe_integer(raw).ok_or(FeedError::InvalidCursor)?;
    if position > tail {
        return Err(FeedError::UnavailableCursor);
    }
    Ok(position)
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReaderAuthority {
    pub actor: Uuid,
    pub epoch: String,
}

impl Store {
    /// Return the exact owner credential and stream generation behind a grant.
    pub fn preview_reader_authority(
        &self,
        session_hash: &str,
        now: i64,
    ) -> Result<Option<ReaderAuthority>, TaskError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        let Some(owner) = session(&tx, session_hash, now)?.filter(|actor| actor.role == "owner")
        else {
            return Ok(None);
        };
        let epoch = tx.query_row("SELECT epoch FROM event_stream", [], |row| row.get(0))?;
        Ok(Some(ReaderAuthority {
            actor: owner.id,
            epoch,
        }))
    }

    /// Read an authorized page from one SQLite snapshot, in commit order.
    /// The cursor identifies a workspace and stream position, never a principal.
    pub fn preview_feed(
        &self,
        session_hash: &str,
        now: i64,
        requested_actor: Option<&str>,
        params: Vec<(String, String)>,
    ) -> Result<ChangePage, FeedError> {
        self.read_feed(session_hash, now, requested_actor, None, params)
    }

    /// Revalidate both the owner's session and the grant epoch in the same
    /// read snapshot as the journal page.
    pub fn preview_reader_feed(
        &self,
        session_hash: &str,
        now: i64,
        authority: &ReaderAuthority,
        params: Vec<(String, String)>,
    ) -> Result<ChangePage, FeedError> {
        self.read_feed(session_hash, now, None, Some(authority), params)
    }

    fn read_feed(
        &self,
        session_hash: &str,
        now: i64,
        requested_actor: Option<&str>,
        grant: Option<&ReaderAuthority>,
        params: Vec<(String, String)>,
    ) -> Result<ChangePage, FeedError> {
        let mut db = self.preview_connection(OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let tx = db.transaction()?;
        let actor = session(&tx, session_hash, now)?.ok_or(FeedError::Unauthenticated)?;
        if requested_actor.is_some_and(|id| !id.is_empty() && id != actor.id.to_string()) {
            return Err(FeedError::AccountChanged);
        }
        let (workspace, epoch) = tx.query_row(
            "SELECT workspace.id, event_stream.epoch
             FROM workspace CROSS JOIN event_stream",
            [],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )?;
        if grant.is_some_and(|grant| {
            grant.actor != actor.id || actor.role != "owner" || grant.epoch != epoch
        }) {
            return Err(FeedError::Unauthenticated);
        }
        let query = FeedQuery::parse(params)?;
        let prefix = format!("{workspace}.{epoch}.");
        let mut position = 0;
        if let Some(cursor) = query.cursor.as_ref() {
            let tail = tx.query_row("SELECT coalesce(max(seq), 0) FROM journal", [], |row| {
                row.get(0)
            })?;
            position = cursor_position(cursor, &prefix, tail)?;
            let expired: i64 = tx.query_row(
                "SELECT coalesce(max(journal),0) FROM retention",
                [],
                |row| row.get(0),
            )?;
            if position < expired {
                return Err(FeedError::ExpiredCursor);
            }
        }
        if let Some(since) = query.since.as_ref() {
            // A timestamp locates the first qualifying sequence. All later
            // sequences are returned even when the wall clock moved backward.
            position = tx.query_row(
                "SELECT coalesce(min(CASE WHEN at >= ?1 THEN seq END) - 1, max(seq), 0)
                 FROM journal",
                [timestamp(since)?],
                |row| row.get(0),
            )?;
        }

        let mut statements = tx.prepare(
            "SELECT seq, revision, task, actor, at, created, delta
             FROM journal WHERE seq > ?1 ORDER BY seq LIMIT ?2",
        )?;
        let mut rows = statements.query(params![position, query.limit + 1])?;
        let mut events = Vec::with_capacity(query.limit as usize);
        while events.len() < query.limit as usize {
            let Some(row) = rows.next()? else { break };
            let delta = decode_json(&row.get::<_, String>(6)?)?;
            let fields = delta
                .as_object()
                .ok_or(TaskError::Storage(Error::InvalidIdentity))?;
            events.push(ChangeEvent {
                seq: row.get(0)?,
                revision: row.get(1)?,
                task: row.get(2)?,
                actor: row.get(3)?,
                at: row.get(4)?,
                kind: if row.get(5)? { "created" } else { "updated" },
                fields: fields.keys().cloned().collect(),
            });
        }
        let more = rows.next()?.is_some();
        let cursor = format!(
            "{prefix}{}",
            events.last().map_or(position, |event| event.seq)
        );
        Ok(ChangePage {
            workspace,
            events,
            more,
            cursor,
        })
    }
}

#[cfg(test)]
mod tests {
    use std::{sync::mpsc, thread, time::Duration};

    use serde_json::json;
    use uuid::Uuid;

    use super::*;
    use crate::task::{Edit, Save};

    fn save(revision: i64, version: i64, title: &str) -> Save {
        Save {
            revision,
            version,
            mutation: Uuid::new_v4(),
            name: "Feed Owner".to_owned(),
            data: json!({
                "projects":["Feed"],"types":["Task"],"messages":[],"templates":[],
                "tasks":[{
                    "id":1,"p":0,"title":title,"desc":"Local work only",
                    "owner":-1,"reviewer":-1,"s":0,"type":0,"minutes":0,"date":"",
                    "bin":"","checks":[],"events":[]
                }]
            }),
        }
    }

    fn params(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs
            .iter()
            .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
            .collect()
    }

    #[test]
    fn time_and_position_inputs_follow_the_feed_contract() {
        assert_eq!(timestamp("1000"), Ok(1000));
        assert_eq!(timestamp("1970-01-01T00:00:01.000Z"), Ok(1000));
        assert_eq!(timestamp("1970-01-01T01:00:01.000+01:00"), Ok(1000));
        assert_eq!(timestamp("1970-01-01"), Ok(0));
        assert_eq!(timestamp("1970-01"), Ok(0));
        assert_eq!(timestamp("2000-01-01T00:00:00.1234Z"), Ok(946_684_800_123));
        assert!(timestamp("1969-12-31T23:59:59Z").is_err());
        assert!(timestamp("9007199254740992").is_err());
        assert!(timestamp("not a date").is_err());
        assert_eq!(parse_limit("0xc8"), Ok(200));
        assert_eq!(parse_limit("2e2"), Ok(200));
        assert_eq!(parse_limit("1.00"), Ok(1));
        assert_eq!(parse_limit("201"), Err(FeedError::InvalidQuery));
        assert!(FeedQuery::parse(params(&[("limit", "1"), ("limit", "1")])).is_err());
        assert!(FeedQuery::parse(params(&[("since", "1"), ("cursor", "a.b.1")])).is_err());
        assert_eq!(cursor_position("a.b.002", "a.b.", 2), Ok(2));
        assert_eq!(
            cursor_position("ref.b.2", "a.b.", 2),
            Err(FeedError::ExpiredCursor)
        );
        assert_eq!(
            cursor_position("a.b.-1", "a.b.", 2),
            Err(FeedError::InvalidCursor)
        );
        assert_eq!(
            cursor_position("a.b.3", "a.b.", 2),
            Err(FeedError::UnavailableCursor)
        );
    }

    #[test]
    fn feed_resumes_after_concurrent_commit_clock_rollback_and_restart() {
        let directory = tempfile::tempdir().unwrap();
        let store = Store::open(directory.path()).unwrap();
        let workspace = store.preview_workspace().unwrap();
        let actor = store
            .preview_setup(
                "owner",
                "Feed Owner",
                "fixture-password-digest",
                "fixture-session",
                20000,
            )
            .unwrap();

        let create = save(1, 0, "Original title");
        let baseline = store
            .preview_save(actor.id, "fixture-session", 1000, create)
            .unwrap();
        let beginning = store
            .preview_feed(
                "fixture-session",
                1001,
                Some(&actor.id.to_string()),
                params(&[("limit", "1")]),
            )
            .unwrap();
        assert_eq!(beginning.workspace, workspace.to_string());
        assert_eq!(beginning.events.len(), 1);
        assert_eq!(beginning.events[0].kind, "created");
        assert_eq!(beginning.events[0].actor, actor.id.to_string());
        assert!(
            !serde_json::to_string(&beginning)
                .unwrap()
                .contains("Original title")
        );
        assert!(!beginning.more);
        let future = store
            .preview_feed("fixture-session", 1001, None, params(&[("since", "2000")]))
            .unwrap();
        assert!(future.events.is_empty());
        assert_eq!(future.cursor, beginning.cursor);

        let edit = save(baseline.revision, baseline.version, "Updated title");
        let another_store = store.clone();
        let (entered, waiting) = mpsc::sync_channel(0);
        let (finish, held) = mpsc::sync_channel(0);
        let writer = thread::spawn(move || {
            another_store.apply_edit(
                actor.id,
                "fixture-session",
                990,
                Edit::Save(edit),
                |committed| {
                    if !committed {
                        entered.send(()).unwrap();
                        held.recv_timeout(Duration::from_secs(2)).unwrap();
                    }
                    Ok(())
                },
            )
        });
        waiting.recv_timeout(Duration::from_secs(2)).unwrap();
        let request = params(&[("cursor", &future.cursor)]);
        let before = store
            .preview_feed("fixture-session", 1001, None, request.clone())
            .unwrap();
        assert_eq!(before, future);
        finish.send(()).unwrap();
        let updated = writer.join().unwrap().unwrap();
        let after = store
            .preview_feed("fixture-session", 1001, None, request.clone())
            .unwrap();
        assert_eq!(after.events.len(), 1);
        assert_eq!(after.events[0].seq, beginning.events[0].seq + 1);
        assert_eq!(after.events[0].revision, updated.revision);
        assert_eq!(after.events[0].at, 990);
        assert_eq!(after.events[0].fields, ["title"]);
        assert_eq!(after.events[0].kind, "updated");
        let page = store
            .preview_feed(
                "fixture-session",
                1001,
                None,
                params(&[("since", "1970-01-01T00:00:01Z"), ("limit", "1")]),
            )
            .unwrap();
        assert_eq!(page.events, beginning.events);
        assert!(page.more);
        assert_eq!(page.cursor, beginning.cursor);

        let reopened = Store::open(directory.path()).unwrap();
        assert_eq!(reopened.preview_workspace().unwrap(), workspace);
        assert_eq!(
            reopened.preview_feed("fixture-session", 1001, None, request.clone()),
            Ok(after)
        );
        assert_eq!(
            reopened.preview_feed(
                "fixture-session",
                1001,
                Some("another-actor"),
                request.clone()
            ),
            Err(FeedError::AccountChanged)
        );
        assert_eq!(
            reopened.preview_feed("fixture-session", 20000, None, request.clone()),
            Err(FeedError::Unauthenticated)
        );
        reopened.preview_logout("fixture-session").unwrap();
        assert_eq!(
            reopened.preview_feed("fixture-session", 1001, None, request.clone()),
            Err(FeedError::Unauthenticated)
        );

        let second = tempfile::tempdir().unwrap();
        let isolated = Store::open(second.path()).unwrap();
        isolated.preview_workspace().unwrap();
        isolated
            .preview_setup(
                "owner",
                "Feed Owner",
                "fixture-password-digest",
                "fixture-session",
                20000,
            )
            .unwrap();
        assert_eq!(
            isolated.preview_feed("fixture-session", 1001, None, request),
            Err(FeedError::ExpiredCursor)
        );
    }
}
