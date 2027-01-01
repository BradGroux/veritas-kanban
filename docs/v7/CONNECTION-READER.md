# Read change records from a shared workspace

Version 1 lets a client read changes without editing tasks. Offline personal boards do not offer this interface. Choose how to connect. The JavaScript client examples use Node. The [native connection guide](../../crates/veritas-api/src/task/connections/README.md) describes the Rust host and paired checks. The standalone tests below exercise the reference implementation unless you explicitly select a native fixture.

- **Inside a trusted process**, use `openReader` from `standalone/connection-reader.js`. Keep the signed-in member’s session in the host. Give client code only `reader.read`.
- **In a separate local process**, ask the owner for a temporary reader code. The client sends the code with each read. Keep the owner’s session on the host.

## Connect a separate local reader

With explicit owner consent, send a same-origin authenticated POST to /api/connections/reader with JSON `{"workspace":"example","version":1,"scope":"changes.read"}`. Replace example with the current workspace ID. Include the owner’s session cookie, the exact local `Origin`, `Content-Type: application/json` and the owner ID in `X-Veritas-User`. The owner receives the grant ID, expiry in Unix milliseconds, actor, workspace and one temporary code. Supply only the code to the reader as X-Veritas-Reader along with the three identification headers below. Set `X-Veritas-User` to the returned `actor`. Do not pass cookies or log the code. The reader can only discover capabilities and read the change feed on this local host. This covers all change metadata in the workspace.

To revoke it, the owner posts `{"workspace":"example","version":1,"disconnect":"grant-id"}` to the same endpoint. Expiry after 15 minutes, server restart and sign-out also invalidate the grant. Request a new grant only with permission. Never retry a rejected version as a different operation.

## Discover operations

Use the [OpenAPI file for version 1](connection-v1.openapi.json) to build a reader. It covers the two requests a reader can make. Only the owner can manage grants.

Send GET /api/connections/capabilities with the existing authenticated transport and headers X-Veritas-Workspace and X-Veritas-User set to the selected workspace and member IDs. Set X-Veritas-Connection-Version to 1.

```json
{"version":1,"workspace":"example","direction":"read","caller":["changes.read"],"subscriber":[],"worker":[],"reviewer":[],"changes":{"path":"/api/changes","maxPage":200}}
```

The `caller` list names the read operation. A separate reader uses its own reader code. It needs no task Caller grant. Empty lists grant no capabilities. Check version and operation before every page. For discovery and temporary reader codes, version 0, an unknown version or a missing version returns HTTP 406 with `{"error":"Use connection version 1."}`. An existing signed-in client can still use `/api/changes` without the version header. Keep that client on its existing interface until it can discover version 1. Never infer additional rights from a new version.

## Read a page and resume

Send GET /api/changes?limit=1 with the same headers. This example abbreviates the IDs and opaque cursor.

```json
{"workspace":"example","cursor":"example.epoch.1","more":true,"events":[{"seq":1,"task":7,"revision":1,"actor":"member","at":1780000000000,"kind":"created","fields":["title"]}]}
```

Use example-connection.js with connection-reader.js. Call nextPage(reader.read, null, 1). Upsert each record under its workspace and task ID within the connection. Commit the checkpoint in the same transaction. Pass that checkpoint to nextPage on reconnect. Continue while more is true. An empty page ends the current read. The client schedules no polling. task is a number within this workspace. Fields identify what changed without exposing the values.

## Recover from failures

Stop on 401 or 403. Reconnect only after the owner restores access. A 410 means the cursor expired. Read from the start into a fresh projection and replace the old one only after reconciliation. Never use a cursor from another workspace. On a malformed page, a sequence gap or timeout, keep the last committed checkpoint. Retry 429 and 503 at most twice after 250 and 500 milliseconds or a longer Retry-After delay up to ten seconds. Stop for other delays. The example reader sets a ten-second timeout on each request.

Call `reader.disconnect()` to stop current and future reads through that reader. If you issued a temporary code, revoke it separately. Signing out revokes the session. The legacy tracker adapter reads audit history. The GitHub adapter reads sync status. Both use an existing service instance. Neither starts a second synchronization loop. Use `legacyReader(service, "tracker")` for the existing `listAudits()` method or `legacyReader(service, "github")` for `getSyncState()`. Each reader shares an in-flight call and gives each caller its own copy. Disconnecting drops pending replies and stops future reads through that reader. It leaves the service running. These local adapters do not establish live compatibility.

For the Node reference, run `node --test test/connection.test.js test/history.test.js` in `standalone` to exercise the local server and independent client.

## Keep a local checkpoint

Use a separate client database for each connection. Keep it in a private directory. The example stores the workspace, task ID, sequence, revision and cursor. It never stores the reader code. Use this snippet in an ES module in `standalone/` with an authorized `reader` and its `workspace` ID in scope.

```js
import { DatabaseSync } from 'node:sqlite';
import { importPage } from './example-connection.js';

const db = new DatabaseSync('local-reader.sqlite');
try {
  const { count, more } = await importPage(db, reader.read, workspace, 50);
  console.log({ count, more });
} finally {
  db.close();
}
```

Call again with the same file to resume. A failed commit leaves both tables at their previous position. If another process advanced the checkpoint, read again. A page contains change metadata. You cannot rebuild the task text from it.

A rejected version returns HTTP 406 with `{"error":"Use connection version 1."}`. Stop the old client and disconnect it. Check the supported roles before opting in again. If the cursor format changes, start a separate database and compare the two sets of records before switching. Do not add permissions during migration.

## Pause or disconnect a local reader

On the host, open Settings → Access → View readers as the local owner. Pause an individual reader, pause all local readers, or disconnect one. Resuming all readers preserves individual pauses. Disconnecting a reader invalidates its code. Refresh the list after an interruption to check what happened.

These grants cover change metadata across the entire workspace. Do not grant one if the reader should see only one project. They allow no spending, task edits, agent execution or callbacks. Each grant lasts up to 15 minutes and allows 1,000 requests. Discovery and each feed read count separately, including retries. Rotation preserves the remaining allowance and expiration. A request already answered cannot be recalled.

To manage the reader programmatically, use the same owner session and POST endpoint as for creation. Send the workspace and version with one of these operations.

| Operation | Additional field | Result |
| --- | --- | --- |
| `"manage":"list"` | None | Current grants and overall pause state, without codes |
| `"manage":"pause"` or `"manage":"resume"` | `id` | Updated individual state |
| `"manage":"pauseAll"` or `"manage":"resumeAll"` | None | Updated state for this host process |
| `"manage":"rotate"` | `id` | One replacement code. The prior code stops working immediately. |

If the rotation reply is lost, disconnect the grant by ID. Obtain fresh permission before granting access again. A restart drops both the grants and pause state. It never reconnects a previous reader.

## Check an interrupted import

Run `node --test test/connection.test.js` in `standalone`. The example starts a disposable local workspace. It reads one page, closes the client database and resumes with a new connection. It also checks permission loss, expired cursors and retry limits.

To run the example above on both hosts, follow [Verify a change reader](../../crates/veritas-api/src/task/connections/README.md#verify-a-change-reader). The check interrupts the database write, reopens the database and resumes from the last saved page.

The `importPage` example applies an identical event once. If two copies of a sequence number disagree within a page, the sequence skips a number or a task revision goes backwards, the reader stops. The previous checkpoint stays in place. Check the source before retrying. Never edit the cursor to skip the failed page.

## Review a local task request

Owners of a local shared workspace can open **Settings → Access → Local task requests**. Choose **View connections** and **View requests**. Compare the caller, destination, revision and task text. **Create task** adds one task. Choose **Return for changes** or **Reject** to end the request without changing the project. If the board changed, ask the caller to prepare a new request against the current revision.

Choose **Pause all requests** to stop new requests and approvals. Resuming all requests preserves individual pauses. Revoking a connection ends its access. If a reply was lost, refresh **View requests** with the original owner account. For a running or uncertain task request, choose **Check workspace receipt**. A missing receipt requires investigation. Do not submit a second request to try to recover it.

A [task connection](CONNECTION-CALLER.md) can propose a new task, an edit or a saved procedure. Each grant covers one action. A change reader cannot submit work. The local caller cannot approve its own work, spend money or start an agent. The personal board has no caller endpoint.

From standalone, run `node --test test/connection-host.test.js` for a complete local HTTP example with fictional data. The owner posts to `/api/connections/owner`. Create starts paused and returns a temporary code once. Resume the grant explicitly. The caller posts to `/api/connections/caller` with the local Origin, JSON content type and X-Veritas-Caller. Send the workspace ID, version 1 and a command. Discover reports the current revision and permitted fields. Submit returns a receipt. For `status`, send the receipt ID in `job`. For `history`, omit `before` on the first page. On later pages, set `before` to the previous page’s last sequence number. Reuse the same request key and unchanged fields after a lost reply.

Codes expire within 15 minutes. Restart or sign-out ends access. Rotation requires the owner to resume the connection. The Rust preview stores local jobs and grants in `veritas-rust.sqlite` with the board. The Node reference uses `connection-runs.sqlite` beside the board database. Use the [backup procedure for your server](../MIGRATION.md#5-acceptance-and-handoff). Operator backups include request data and receipts. Restores pause active grants and flag running requests as uncertain. Check the workspace receipt before you resume. A board export alone leaves out this history.
