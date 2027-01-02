# Engineering and operating standards for VERITAS 7

The [Rust release plan](rust/README.md) governs the replacement core, worker contracts and cutover. Use the sources below to reproduce current behavior and compare the replacement.

## Select the implementation first

Use the [native development guide](rust/NATIVE.md) for the Rust host and the [Node reference](../../standalone/README.md) to compare behavior. Run the relevant fixture with fictional data.

| Change | Source | Verify |
| --- | --- | --- |
| Personal browser storage and offline reopening | crates/veritas-browser, crates/veritas-core, standalone/public and standalone/personal-worker.js | Follow the [Personal module checks](rust/PERSONAL-CORE.md). Reopen at the same origin offline. Check a second profile stays separate. |
| Server data and collaboration | crates/veritas-api and crates/veritas-storage. Compare standalone/server.js, store.js, journal.js and live.js | Check [live access and recovery](rust/NATIVE.md#check-live-access-and-recovery) with two identities, stale revisions, disconnect and restart. Compare the saved revision with History. |
| Library and assignments | standalone/public, standalone/TERMS.md and [native Library](rust/LIBRARY.md) | Exercise read-only access, edit, removal and restoration. Reopen a pinned task after changing the source. |
| Agent requests | [Rust adapters](../../crates/veritas-api/src/task/providers/README.md), [workers](../../crates/veritas-worker/README.md) and standalone/admission.js | Verify owner scope, approval, cancellation and retry after a lost response. Use synthetic local responses. |
| Mac menus, sandbox and bundled client | mac/, crates/veritas-mac-bridge and standalone/public | Run the [Mac checks](../../mac/README.md). Test the actual signed packages separately. |

## Data and access

```mermaid
flowchart TD
  A[Editor sends a task change with a mutation ID] --> B[Server checks identity and access]
  B -->|Denied| X[Reject the change]
  B -->|Allowed| C{Stored receipt for this actor and ID?}
  C -->|Same request| D[Return the saved revision and version]
  C -->|Different request| E[409 · Mutation ID already used]
  C -->|None| F{Board and user versions current?}
  F -->|No| G[409 · Compare current state]
  F -->|Yes| H[Validate the change]
  H -->|Valid| I[Commit board, journal and receipt together in SQLite]
  H -->|Invalid| J[Reject the change]
  I --> K[Confirm saved revision]
```

Keep personal work scoped to its storage origin. Use separate data directories and ports for local accounts, team hosts and tests. Authenticate every shared change on the server. Treat browser controls as presentation. Preserve stable account IDs across name changes. Check active membership and role at the point of use. Revoke sessions independently of API tokens.

Use the [change contract](../../standalone/README.md#change-api) for writes. Keep the original revision and request identity through a retry. Verify a repeated identical request cannot add a second event. Require a comparison before applying competing edits. Preserve older work products and pinned procedures. Check a restored workspace with new credentials, counts and a known review record.

## UI and accessibility

Use the product’s existing labels, selected surfaces, switches and checkboxes. Keep focus visible. Test keyboard activation, Escape, Back, focus return, zoom, narrow layouts and long labels. Check error, empty, offline and permission states. A local draft, a submitted request and a confirmed server revision need distinct messages. Review [the settings inventory](../../standalone/GUIDE.md#find-settings) when navigation changes.

## Agents and reusable instructions

Start with [the example instruction file](examples/AGENTS.md). Specify the input, allowed actions, expected evidence, stopping conditions and reviewer. Treat uploaded files and remote content as untrusted input. Never copy credentials into a skill, reference or recording. Follow the [skill authoring standards](../../standalone/docs/agent-skills.md). Test a normal case, a missing prerequisite and a request beyond scope. Review the exported file independently because linked references stay in the workspace.

## Verification and release

Check workflow triggers before pushing, opening a PR or merging. Get maintainer approval before any remote test. Run checks locally. Verify CodeQL and Gitleaks in Security Gates for the current revision. Record the tested commit, commands, outcomes and exceptions on the pull request. A workflow file or a merged pull request alone does not establish a passing run. Compare the deployed Pages commit with the reviewed source before using the site as release evidence.

Use the relevant fixture above for each change. Follow [native build verification](rust/NATIVE.md#verify-a-build) and the [integrated verification plan](rust/PLAN.md#local-verification-and-capacity) before release. For the reference browser and server checks, use Node 24 or newer and the package lock in standalone/. Run the relevant test files with Node’s test runner. At integration, follow [the complete verification procedure](../../standalone/README.md#verification) including accessibility, zoom and the local walkthrough. Record browser, version, viewport, data source and actual result. Distinguish simulated providers, emulated phones and private HTTPS fixtures from live service checks.

For UI changes, update the relevant journey, transcript and media together. Use fictional work in fresh profiles and leave authentication outside the capture. Verify playback and links. Preserve the [media contract](../design/DOCUMENTATION-MEDIA-CONTRACT.md#veritas-7), [Mac distribution checks](../../mac/README.md) and [Store review checklist](../../mac/STORE.md). Keep review credentials out of source control. Coordinate the web, direct download and Store release only after approval and validation.

See [Mac acceptance and capture instructions](mac-acceptance.md) for the signed 7.0 rehearsal.

## Read committed task changes

Use `GET /api/changes` with a current team session. Each request checks membership, including conditional reads. The cursor records a position within one workspace and journal generation. It grants no access. The server commits each task delta with its board revision. One save can change several tasks, so consumers must keep the sequence number even when revisions match.

| Field | Meaning |
| --- | --- |
| `workspace` | Identifier of the workspace that owns the stream |
| `events` | Rows in ascending commit sequence |
| `events[].seq` | Unique position within this stream |
| `events[].revision` | Board revision committed with this row |
| `events[].task` | Numeric task ID in this workspace |
| `events[].actor` | Account UUID recorded with the change. Use History for origin when available. |
| `events[].at` | Epoch milliseconds. Two writes may share a timestamp or arrive after a clock adjustment. |
| `events[].kind` | `created` or `updated` |
| `events[].fields` | Changed field names only. Fetch current authorized task data separately. |
| `more` | Another page was available at read time |
| `cursor` | Opaque continuation after this page, including an empty page |

Start with `?limit=50` or an inclusive `since` in epoch milliseconds or ISO date format. The first matching timestamp sets the starting position. Later events follow commit order even if the clock moves back. Save the returned cursor only after processing the page. Continue with `?cursor=…&limit=50`. The limit ranges from 1 to 200. Track a local generation for each workspace. Deduplicate by workspace, generation and sequence. Treat the cursor as opaque. On 410, reload the workspace and start a new local generation. On 401, stop polling and sign back in. Use the ETag with If-None-Match for the same query. A 304 leaves the cursor unchanged.

The [journal field list](../../standalone/public/history.js) defines the scope of this feed. Account administration, private drafts and unrelated workspace settings do not generate task events. The check result field is derived from the appended goal record. File contents, comments, claims and local paths never belong in feed values. The workspace backup contains private board data and needs the same protection as the live database. Redaction of its history section does not sanitize the rest of the backup.

### Decisions inside the workspace

Keep application prompts in the active window. Use the Mac inspector for native permissions, credentials and connections. Use a workspace page for board actions and keep validation next to the affected field. Preserve the draft, scroll position and keyboard focus when returning. Escape cancels without sending or deleting. Never use an application alert, modal sheet, browser prompt or floating confirmation. System file selectors and operating system authorization remain under OS control.

Review each state at the smallest supported width and on desktop, in both themes. Use the board palette and spacing without colored edge highlights. Verify cancellation and failure states as well as successful actions.

### Shared interface rules

Use the existing screen header, content column, stack, field and action row components. Name classes in lowercase with hyphens. Use a component name for the block and a role for its parts, such as `review-page` and `review-body`. Keep behavior in data attributes and express selection, disclosure and disabled states through the corresponding native or ARIA attributes.

The board owns the type scale, spacing, control dimensions, theme colors and interaction states in `standalone/public/style.css`. The six approved highlight pairs live in `standalone/public/app.js`. Use those values in both themes. Keep focus visible and use a single continuous header divider. Inset the contents of the header only. Keep ordinary buttons sized to their labels. The About support link spans its content column and uses inverse ink and paper colors.

Run `node mac/script/design-tokens.mjs` after changing shared values. Commit the generated Swift file with the change. Run `node mac/script/design-tokens.mjs --check` to verify it. Mac assembly also checks it before bundling. Use the native style for credentials and permission controls so secrets stay out of the board.

Check the main header and inspector at the same time, including a 720-point window. Exercise Chat open, minimized and restored, keyboard navigation after closing a page, and a failed save with a long form. Confirm the primary action, cancel action and supporting text remain visible and distinct at narrow widths.
