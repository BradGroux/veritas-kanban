# RS08 authorized route coverage

The ledger turns the route inventory into a list of checks for the unchanged
Node service and the Rust candidate. It covers all 221 canonical route rows,
including 88 HTTP API or service routes, the WebSocket upgrade, its plain HTTP
fallback, redirects, and static and generated assets.

```sh
python3 scripts/rust-reference/authorized-test.py
python3 scripts/rust-reference/authorized-bodies-test.py
python3 scripts/rust-reference/authorized-collector-test.py
python3 scripts/rust-reference/authorized-roles-test.py
python3 scripts/rust-reference/authorized-rate-test.py
python3 scripts/rust-reference/authorized-ledger.py --summary
python3 scripts/rust-reference/authorized-ledger.py > "$VK_PRIVATE_EVIDENCE/authorized-plan.json"
```

Run these commands from the repository root. Use the complete ledger to filter
by route, actual method, actor, scenario or category. The historical inventory
has status observations for 1,006 cases. The fixture registry binds 199 cases to
existing assertions. It records the source SHA-256 and preserves the engine
scope of each fixture. The loopback collector supports 3,712 cases by default.
Include the four optional Personal module cases with `--wasm-enabled` to cover all 3,716.
Every case has a runner. The ledger still starts with all results pending.
Only recorded observations count toward verification.

An empty owner request is a dispatch and validation probe. An HTTP 200 there
does not prove the operation worked with valid input. A synthetic credential
string likewise cannot prove that an issued grant was rejected. A saved status
does not satisfy a current case. The 17 differing historical observations are
leads for the next comparison. They include native additions, and some may
already have changed since the recorded executable.

## How to collect the integrated evidence

1. Generate the plan after the final route inventory and fixture sources are
   current. Record the artifact digest for each engine. Use a pinned reference
   source archive or manifest and the exact candidate executable. Use temporary
   workspaces, loopback ports and disposable browser profiles.
2. Run the loopback collector for anonymous dispatch, wrong methods, and
   transport checks. It verifies the owner, admin, member, reviewer and viewer
   sessions on each engine before testing access. Shared POST guards use a
   different real actor ID, an unknown workspace ID, or the original session
   cookie after logout. Selected read and edit commands use real fixture records.
   The collector checks that authorized changes took effect and that issued
   invites, tokens and browser sessions stop working after revocation. It also
   checks each role's own inbox and settings and separates access to review and
   recurring work. Role denials use real disposable records. The scoped checks
   cover archived tasks and projects, private notices, unrelated review seats,
   cross-task history receipts, workflow ownership, and native worker settings.
   The fixture checks that denied operations leave those records unchanged.
   Reader pause, reader disconnect and token revocation happen before browser
   logout so each failure can be tied to the intended event. The collector
   reuses `routes.py` for isolated service startup and request exchange. It
   records an upgrade separately from WebSocket frame and close checks.
   For machine access it issues local Caller grants, claims an owner-approved
   brief worker ticket, and opens a review round against a temporary registry.
   It checks named Caller operations, approval prerequisites, signed event
   delivery, and explicitly shared attachments. Stale or revoked grant tests
   replay the original credential after invalidation.
   Request size checks use separate servers with 8 MiB and 9 MiB settings.
   A padded JSON array must reach object validation at the exact limit.
   One byte over must fail with the size error, including chunked transfers.
   Keep the valid full-size object tests in `body-limits.mjs` as a separate
   positive check. The Caller budget is 128 KiB. The higher save limit only
   applies to authenticated save and workspace requests.
   For team requests the collector uses the existing private HTTPS proxy,
   a one-day certificate trusted by that client alone and two fresh team
   installations. It checks secure cookies, a signed-in owner read, and the
   rejection of foreign workspace IDs without changing the board revision.
   The team-scope observation records the rejection status. Agent, Personal
   and owner connection cases also require denial on the correct team.
   Supply OpenSSL on the local system path for this fixture.
3. Follow the exact source anchors in `authorized-fixtures.json` for the
   existing browser, storage and provider fixtures. Use the existing client
   case manifest to select retained tests. Some source bindings cover one
   engine. Keep the counterpart open until the same assertion runs on the other
   engine. The collector records measured responses from live subscriptions,
   recovery, owner attempts and native job fixtures after the full scenario
   succeeds. The other named assertions remain separate checks. A route
   observation alone cannot establish full client behavior.
4. Check the paired results for each role, action and limit.
   Exercise accepted and denied operations with valid fixtures for that
   operation. A real grant case should use a grant issued inside the fixture.
   For inclusive byte limits, run the exact-size and over-limit inputs on the
   same route with the stated credential, and use a chunked body where listed.
   For throttle cases, make the allowed attempts and the first rejected attempt
   in a fresh process. Reset the environment between unrelated limits.
5. Check status, response shape, stable error contract, and cookie behavior
   where the case calls for them. Keep bodies and issued credentials in fixture
   memory. Capture only the resulting status and assertion result. Use fixed
   scenario labels for scope, fallback and lifecycle checks. For the WebSocket,
   capture the status of the upgrade and include frame and close assertions in
   the fixture contract.
6. Use synthetic loopback providers and a private HTTPS fixture. Never point
   these checks at existing accounts, service profiles, repositories or
   credentials. For routes with an optional runtime, record either an observed
   synthetic contract or a pending check. The WASM asset cases identify the
   WASM-enabled candidate explicitly. Use separate evidence for a build without
   WASM. Review the relevant worker asset list and cache revision for each build
   without comparing different feature sets.
7. Reconcile the traces in the private evidence directory. Retain each missing,
   partial or differing case and its artifact identifiers. Decide whether a
   difference requires an implementation fix or a narrowly documented product
   expectation. Update the ledger for approved engine-specific contracts and
   verify the cases against the new plan.

Use `--list` to see the automatic case IDs without starting any processes.
Repeat `--route` for a route smoke run or `--case` for specific operations.
Include `--wasm-enabled` when checking
a candidate that embeds the optional Personal core. The collector reads the built
module from `target/wasm32-unknown-unknown/release/veritas_browser.wasm`.
For another build location, also pass `--wasm-file` with the absolute path to
the module used for that build. Each asset body must match the source for its
host. The [asset check](../../../scripts/rust-reference/authorized-assets.py)
reconstructs the native browser changes, the scoped Personal page and its worker.
It checks content types, cache policy and the remaining response headers. The
native-only `/personal/` and `/personal/worker.js` are available on local
installations without an enrolled team. Team requests receive 403. The worker
requires its exact path without a query. The legacy `/?personal` entry and
`/personal-worker.js` remain available for existing offline bookmarks.

Run the complete collector
on macOS with Git, OpenSSL and the standalone dependencies installed. The
private team, Chat and host checks use macOS process restrictions. Use
`--case` to run a supported subset on another platform.

A `valid` request has a well-formed payload. Read `category` and
`expect_status` before interpreting it. For example, a viewer can send a
well-formed launch request but must receive 403. The team fixture holds a
fictional model request open, checks who can read and cancel it, then verifies
the terminal status and the number of calls. Other fixtures check that a
HEAD request cannot use a Google consent link and that a proposal stays
pending without changing the board. The local availability check moves only
a disposable store, expects 503, restores the directory and checks recovery.

The WebSocket fixtures cover role changes, a rejected attempt to change the
owner's fixed role, a paused client, reconnection after a crash and invalid
cursors following restore. A paused client proves another session can keep
working. Sustained backpressure still needs the separate capacity run.

```sh
python3 scripts/rust-reference/authorized-collect.py --list
python3 scripts/rust-reference/authorized-collect.py \
  --native /absolute/path/to/vk \
  --case 'POST /api/connections/caller|owner|wrong-credential-class' \
  --case 'POST /api/connections/caller|caller-grant|mixed-browser-credential' \
  > "$VK_PRIVATE_EVIDENCE/authorized-smoke.json"
python3 scripts/rust-reference/authorized-collect.py --all \
  --native /absolute/path/to/vk \
  > "$VK_PRIVATE_EVIDENCE/authorized-observations.json"
```

Run `--all` once during integrated verification. The collector writes a
sanitized envelope for the cases it exercised. For additional fixtures using
the same artifact digests and plan SHA-256, append their observations to the
private envelope. The ledger rejects duplicates and outdated plans.

```sh
python3 scripts/rust-reference/authorized-ledger.py \
  --observations "$VK_PRIVATE_EVIDENCE/authorized-observations.json" \
  --require-complete \
  > "$VK_PRIVATE_EVIDENCE/authorized-result.json"
```

The reconciliation command exits with status 1 for any unresolved case. Invalid trace
input returns status 2 and omits the input contents from the error message.

## Rate boundaries

The rate collector reads the limits in `routes.json`. It uses a fresh process
for each route and budget and checks every response through the last allowed
request and the first HTTP 429. The name-based authentication cases alternate
the case of one fictional username. The installation cases use distinct
usernames and count the fixture setup as the first attempt.

Password changes use their own eight-attempt budget per actor. Legacy agent
submit, agent launch, and handoff share a 20-attempt budget per actor. The
fixture interleaves those routes and uses a nonexistent task and a loopback
sentinel. Team checks use fictional settings. They disconnect local state
or update the approval list without following a Google sign-in link or
submitting to a model. The collector routes Git, Pi, Rex and Tailscale to
separate fixtures. Git runs against disposable commits. Pi and Rex use inert
programs. The reference Rex host runs its own Git sandbox, so it cannot run
inside a second macOS sandbox. The fixture checks that no terminal command
or model request occurs. Tailscale discovery and execution are blocked on
the test host. Connected Tailscale behavior needs separate evidence.

```sh
python3 scripts/rust-reference/authorized-collect.py \
  --native /absolute/path/to/vk \
  --case 'POST /api/password|owner|rate-boundary' \
  --case 'POST /api/password|owner|rate-over' \
  > "$VK_PRIVATE_EVIDENCE/authorized-password-rate.json"
```

## Trace format

One JSON object holds `format` (1), the `planSha256` from the generated plan,
`artifacts` with exactly `node` and `native` SHA-256 strings, and an
`observations` array. Each observation has these fields.

| Field | Value |
| --- | --- |
| `case` | Exact generated case identifier, such as `POST /api/room\|viewer\|scoped-denied` |
| `engine` | `node` or `native` |
| `method` | Planned request method, which can differ from the route's canonical method |
| `httpStatus` | Actual HTTP status from 100 through 599 |
| `loopbackCalls` | Required only for the valid owner handoff. Count the requests received by the local provider fixture. |
| `contract` | Boolean result of the case's assertions about the response and effects |
| `fixture` | Bound fixture filename, `authorized-collect.py` for automatic probes, `routes.py` for a rerun of a mapped probe, or `authorized-fixture` for a new narrow fixture |

Record one observation per case and engine, after checking the full case. Mark
a failed assertion as `false` when a response was observed. Leave a missing
response pending or partial. This format excludes captured bodies, error text,
URLs, cookies, credentials, user-supplied identifiers, timestamps, and hashes
of personal data. Placeholder route parameters come from the inventory. Keep
the plan and trace tied to the same artifact and source digests.

## Owner controls and handoff

Run `node scripts/rust-reference/owner-controls.mjs "$PWD/target/debug/vk"` with a local build. The test holds one fictional response while the owner pauses dispatch. It checks the exact profile sent, stale settings, peer denial, idle expiry, cancellation, and the monthly limit after resume. Run `node scripts/rust-reference/owner-queue.mjs "$PWD/target/debug/vk"` for the five local launch modes, restart, held approvals, rejection, logout and quota. Queued receipts use HTTP 201 and keep the original queue and attempt IDs through promotion.

Run `node scripts/rust-reference/owner-notices.mjs "$PWD/target/debug/vk"` to check a reserved task while it waits and while it runs. Move and archive must fail. Only the controlling local owner can append a verified completion or failure. Journal entries include the status alone. The fixture checks replay, duplicate entries, replacements, deletion and other browser sessions.

The [handoff fixture](../../../scripts/rust-reference/authorized-handoff.mjs) transfers control between two browsers owned by the same account. It counts model requests as well as checking the response, former browser denial and recipient access. Both hosts returned 200 on acceptance. Node requeued the running request and sent it twice. Rust kept the original call and moved control to the recipient. The maintainer approved a single provider call for Rust. This prevents an extra charge when the original provider keeps working after a disconnect. The ledger records `approved-reference-difference` only when both hosts return 200, all control and reply checks pass, and the observed counts are exactly two on Node and one on Rust. Missing evidence or any other count blocks completion. See [the browser steps](../PROVIDERS.md#transfer-a-running-request).

## Decision record

| Decision | Alternatives and rationale |
| --- | --- |
| Generate the coverage matrix from the existing inventory | A second route list would drift. Generate the shared checks and keep a small list of action-specific fixture bindings. |
| Keep saved and current results separate | Copying older matching statuses forward would hide a candidate change. Retain only their sanitized status projections as historical evidence. |
| Use the existing board messages for workspace role denials | Ordinary workspace changes use the viewer read-only message or the reviewer assignment message. Task, assignment, link and plan commands use their own editing denial. The collector compares the status and error text and checks that denied writes leave the board unchanged. |
| Distinguish a missing Caller grant from mixed credentials | A browser cookie alone cannot authorize a Caller operation. After scope and version checks, a missing grant returns 401. Combining a Caller grant with a browser cookie is rejected at ingress with 403. This matches standalone and keeps the credential boundary in place. |
| Use separate owner and peer cases | A single successful owner call cannot establish how another role or credential is constrained. Keep action-specific denials next to valid operations. |
| Keep application data out of the trace | Raw exchanges and error messages can include private content. Check them inside each fixture and keep only controlled observations. |
| Treat first-party native additions as engine-specific | A button or wire route that only exists on one engine has its own contract. An unexpected difference in a shared route still requires review. |
| Check request parsing on separate temporary hosts | Sending full-size action objects could change the workspace. A rejected array tests the inclusive parser boundary without triggering actions or invalidating later sessions. Keep separate tests for successful full-size saves. |
| Reuse the reference HTTPS proxy for both team hosts | Forwarded headers alone cannot establish TLS. Verify the local TLS connection and secure cookies while limiting trust to one disposable client. |
