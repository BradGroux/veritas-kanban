# Following task changes in VERITAS 7

Use the [server API](../API-REFERENCE.md#authentication) with a signed-in workspace session. The feed tells you which fields changed. To see the new values, read the current task.

## Read a page

1. Start with `GET /api/changes?limit=50`. Omit the cursor on the first request. To start at a known time, add `&since=2026-01-01T00:00:00Z`. The server accepts ISO dates and epoch milliseconds.
2. Check the returned `workspace` against the expected workspace. Process `events` in sequence order. Each event includes `seq`, `revision`, `task`, `actor`, `at`, `kind` and `fields`. Several tasks can share a revision.
3. Save the returned `cursor` with the processed page, even when the page is empty. Keep separate checkpoints for each installation, workspace and account.
4. Request `GET /api/changes?cursor=<encoded-cursor>&limit=50` using the URL-encoded value. While `more` is true, fetch the next page immediately. Otherwise wait before checking again.

The default page size is 50. Valid sizes range from 1 to 200. The first event at or after the requested timestamp starts the page. Subsequent events follow commit order even if the clock moves backward. Use the cursor alone to resume and deduplicate retries by sequence within that stream.

## Recover a reader

An unchanged request with a matching `If-None-Match` can return 304 with no body. Keep the checkpoint. On 400, check the parameters and send each once. On 401, sign in again. On 410, read the workspace again and restart the feed for that workspace. A restore can invalidate a saved position.

For a [6.4 connector](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/features/polling.md), replace the old starting request and response field names. VERITAS 7 rejects `cursor=latest` with 410. Read `cursor` and `more` directly from the JSON response.
