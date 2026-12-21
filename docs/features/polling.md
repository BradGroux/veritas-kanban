# Following task changes

> Legacy workspace reference. The commands and screens below apply to the earlier stack. See the [VERITAS 7 handbook](../README.md) for current instructions.

Use `GET /api/changes` with your existing authenticated client. Choose a cursor for an ordered stream of SQLite task revisions, or a timestamp for a snapshot of recent activity. Both require current task read access. Keep separate checkpoints for each installation, workspace and account.

## Start a connector

1. Request `GET /api/changes?cursor=latest` and hold the returned `nextCursor`.
2. Read the active task list once to establish a baseline. Save the baseline and the held cursor together. A task edited during setup may appear in both places.
3. Request `GET /api/changes?cursor=<nextCursor>&limit=50` using the saved value, URL encoded. Fetch the current authorized task for each changed ID you need. Several revisions may have accumulated for one task.
4. Apply events in order. Save the next cursor **after** committing the page, including empty pages. If `hasMore` is true, continue immediately. Otherwise wait before polling again. Back off on network errors and respect `Retry-After`.

For a short history, `cursor=start` replays recorded revisions from the beginning. Older tasks may predate revision tracking. Use the baseline procedure when you need a complete inventory. The optional page size is 1–100 and defaults to 50. Cursor requests accept only `cursor` and `limit`.

## What a page contains

The example shows the response data. When using the standard API envelope, read its `data` property. The cursor here is illustrative.

```json
{
  "version": 1,
  "workspaceId": "local",
  "events": [
    {
      "sequence": 42,
      "taskId": "task_20260531_abcd",
      "revision": 3,
      "operation": "update",
      "changedAt": "2026-05-31T15:34:10.000Z",
      "actor": "user"
    }
  ],
  "hasMore": false,
  "nextCursor": "<opaque position>"
}
```

The task edit, History entry and connector event share the same SQLite transaction and revision record. A rolled-back edit produces no event. Sequence gives commit order even when timestamps tie. Gaps are valid. Deduplicate retries by sequence within the same workspace generation, and ignore revisions already applied to that task. Treat actor as a category (`user`, `agent` or `other`), never as proof of identity. The feed omits names, field values, private paths, credentials and attempt keys.

Version 1 covers revisioned creates and updates of currently active tasks in the local workspace. Archive, restore, permanent deletion, bulk storage migration and non-task activity do not emit separate events. Archived and deleted tasks disappear from replay. Reconcile the active list after lifecycle changes, permission changes or restoring a backup. An inaccessible task must be removed from the local view. Recheck access before using cached content.

## Resume after an interruption

Retry a failed page with the same saved cursor. Each page rechecks access and reads the current workspace. A cursor only records a position.

| Response               | Action                                                                   |
| ---------------------- | ------------------------------------------------------------------------ |
| 400                    | Check the cursor, parameters and page size.                              |
| 401 or 403             | Stop consuming events. Reauthenticate and reconcile the authorized view. |
| 409 CURSOR_UNAVAILABLE | File storage supports timestamp polling.                                 |
| 410 CURSOR_EXPIRED     | Start again with `latest` and a fresh baseline.                          |

A cursor expires when it falls more than 10,000 revision positions behind, points past the database head or belongs to another workspace generation. This replay window does not delete task history.

## Inspect a position

Open Settings → General → Connection diagnostics. Paste a saved cursor into Last-seen position and select Resume feed. The preview shows up to 100 recent events in sequence order. Select a task ID to check access and open the current task. Hidden projects are excluded before paging. Reconcile the active list when project visibility changes.

Pause feed clears the rows and retains the current position while diagnostics stays open. Disconnected means the connection failed. Resume retries the saved position. The preview uses read requests and leaves your actual connector checkpoint untouched.

## Timestamp polling and ETags

Existing clients can keep using `GET /api/changes?since=2026-05-31T15:00:00Z&types=tasks,comments`. Supply an ISO timestamp and optionally a comma-separated subset of `tasks`, `comments`, `activity` and `broadcasts`. Omitting types requests all four. The legacy `full` flag is accepted. Treat this response as potentially containing full task and comment content.

Read `since`, `until`, `changes` and `summary`. Task snapshots are grouped under `changes.tasks.created` and `changes.tasks.updated`. A newly created task edited within the same interval appears once under created. The boundary is inclusive. Deduplicate by task ID and revision. Activity is limited to 5,000 entries and ephemeral broadcasts return an empty array.

Retain the ETag for the exact query and identity. Send it as `If-None-Match` when repeating that query. A 304 has no body. Keep your previous checkpoint. After processing a 200, use its `until` as the next `since` and discard the old ETag when changing the query. Cursor mode uses the saved position instead of conditional requests.

See the [API reference](../API-REFERENCE.md) for authentication and task endpoints.
