# Run a VERITAS 7.0 server

For a first task, use the [quick start](../../../README.md#quick-start). To run without building from source, use a [container](../CONTAINERS.md). While [7.0 is on hold](README.md), use disposable data.

| I want to… | Section |
| --- | --- |
| Start a server and choose its port and data | [Build and start](#build-and-start) |
| Update to a newer version, or go back | [Upgrade a workspace](#upgrade-a-workspace) |
| Back up, check and restore | [Recovery](#rehearse-native-server-recovery) |
| Move from a pre-release Node server | [Compare an archive](#compare-an-existing-server-archive) |
| See what happened and how long records stay | [Audit history](#check-the-audit-history) · [Retention](#how-long-records-stay) |
| Check how much load it supports | [Supported load](#supported-load-and-save-settings) |
| Find a command, setting or error | [Commands](CLI.md) · [Settings](SETTINGS.md) · [Errors](ERRORS.md) |

The remaining sections are for contributors who verify a change. Those checks compare with the [earlier Node server](../../../standalone/README.md) and create their own disposable data.

## Build and start

Use a host with Rust 1.100.1, Cargo and a C compiler for bundled SQLite. Standard rustup installations read [the pinned toolchain](../../../rust-toolchain.toml). The workspace uses edition 2024. Build from the repository root with the committed lockfile.

```sh
cargo build --locked -p veritas-cli
target/debug/vk --version
work=$(mktemp -d)
target/debug/vk serve --port 7030 --data "$work"
```

The comparison and provider scripts need test providers. Build for them with `cargo build --locked -p veritas-cli --features fixtures`. Packages never include test providers, and the packaging script stops if it finds them.

From another terminal run `curl --fail http://127.0.0.1:7030/health`. Expect status 200 and a JSON object containing `status` equal to `ok` and `version` equal to `7.0.0`. A failed read returns 503 without a path or database error. Press Control-C to stop. Keep the temporary directory if you want to check that the next run reopens the same store.

| Setting | Order and constraints |
| --- | --- |
| Port | `--port`, then `PORT`, then 7030. Use 0 to request a free port and read the bound address from stdout. Only the IPv4 loopback interface is used. |
| Data | `--data`, then `VERITAS_DATA`, then `.data` relative to the working directory. Use an owner-controlled location. |
| Save limit | `VERITAS_SAVE_MIB` accepts 8 through 64, default 8. The configured allowance applies to authenticated board saves and workspace writes. Other requests retain their own limits. See [request limits](#check-request-limits). |
| Host and credentials | The server accepts `VERITAS_TEAM_HOST` only for a matching enrolled team. Nonempty `VERITAS_ADMIN_KEY`, `VERITAS_API_KEYS` or `VERITAS_AUTH_LOCALHOST_BYPASS` stop startup. |

Flags override the corresponding environment setting. Unknown flags, repeated options, invalid values and legacy authentication settings fail before storage initialization. Configuration errors omit the supplied values. SIGINT and SIGTERM close the listener and allow three seconds for requests to drain. The runtime permits one more second for shutdown. A timed-out drain exits with an error.

The storage crate creates private directories and a new `veritas-rust.sqlite` in a staged transaction. It publishes the complete file with a hard link in the same directory. Use a filesystem supporting local SQLite locks and hard links. A second process cannot replace the first install. Earlier `veritas.sqlite` or `team-plan.json` files, unknown database identities, unsupported schema versions and unsafe file permissions block opening. Checks use a read-only connection and a 250 ms busy timeout. Keep earlier data and backups intact. [The cutover plan](PLAN.md#cutover-and-reversal) governs future conversion.

## Verify a build

The [Rust checks workflow](../../../.github/workflows/rust.yml) runs formatting, Clippy and the workspace tests on Linux and Apple silicon for pull requests that touch Rust. It doesn't block merging. Run `python3 scripts/check-rust-advisories.py` to compare `Cargo.lock` with the public OSV database. The script sends only public crate names and versions.

Run these commands from the root with the selected binary. The Python test launches the binary in a new process group with an empty search path, a temporary home and separate new and existing data directories. No Node installation is needed at runtime.

```sh
cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked -p veritas-storage -p veritas-core -p veritas-api -p veritas-cli --lib --bins
python3 scripts/rust-reference/native-smoke.py "$PWD/target/debug/vk"
```

Build targets are `aarch64-apple-darwin`, `x86_64-apple-darwin`, `aarch64-unknown-linux-musl` and `x86_64-unknown-linux-musl`. Use `cargo build --locked -p veritas-cli --target TARGET` with the corresponding Rust standard library, target C compiler, archiver and linker. Run the check on that platform with the absolute path to `target/TARGET/debug/vk`. Record translation or emulation explicitly. A cross-build alone cannot establish runtime support.

## Ownership and notices

The platform maintainer owns the compiler pin, dependency versions, lockfile and build target list. The storage maintainer owns the schema identity, SQLite version, upgrade and reversal evidence. The transport maintainer owns HTTP compatibility and lifecycle behavior. The release maintainer verifies distribution contents, licenses and notices against the exact locked build before packaging. Update the pin and lockfile together when changing the toolchain. Review changed dependencies and rerun affected target checks before accepting an upgrade.

The workspace uses the [MIT license](../../../LICENSE). Inspect all resolved packages with `cargo metadata --locked --format-version 1`. The lock includes packages offering MIT or Apache-2.0, plus additional or alternative terms including BSD, Unicode, Zlib, Boost and the LLVM exception. In particular, preserve both licenses for matchit and the Unicode terms for unicode-ident. Include bundled SQLite and each selected dependency's actual notices in the distribution review. Do not infer shipped components from the cross-platform lockfile alone.

## Upgrade a workspace

Starting a newer `vk serve` upgrades the workspace. Stop the earlier server first. VERITAS saves the original file as `before-schema-VERSION-ID.sqlite` in the data directory, then applies the missing steps in order. An interrupted upgrade keeps the last completed step. Start the server again to continue. Opening a current workspace changes nothing.

| Message | Next step |
| --- | --- |
| An earlier VERITAS saved this workspace | Run `vk serve` once, then repeat the operator command. |
| A newer VERITAS saved this workspace | Update VERITAS. This version leaves the file unchanged. |
| The upgrade history doesn't match this release | Open the workspace with the version that last used it, or restore a verified backup. |

Workspaces and archives from pre-release 7.0 builds upgrade the same way. Everyone signs in once more because the session cookie has a new name. The first two builds also recorded no idle expiry, so their saved sessions are removed.

To go back, stop the server and use the earlier `vk` with the saved original or an archive that version made. Work saved after the upgrade isn't in either copy. An earlier version refuses an upgraded workspace and newer archives.

To change the schema, add a numbered file to `crates/veritas-storage/schema` and list it in [schema.rs](../../../crates/veritas-storage/src/schema.rs). Record its checksum in the test. Never edit a released file. The tests upgrade workspaces saved by real builds of every earlier version and stop the upgrade at each point.

## Compare a task edit in Chrome

[RS02](https://github.com/BradGroux/veritas-kanban/issues/2609) adds the browser app and task API on loopback. Use disposable data only. Pass `--data` to choose the directory. Earlier builds needed a preview flag for the app. That flag is gone, so remove it from saved commands. The [build script](../../../crates/veritas-api/build.rs) embeds the shared browser files with native changes for offline retries, Chat, Pi, Library and accessibility. The [Personal module](PERSONAL-CORE.md) is optional for source builds. The comparison needs local Chrome and the [reference dependencies](../../../standalone/README.md) because it also starts the reference service.

```sh
cargo build --locked -p veritas-cli
results=$(mktemp -d)
node scripts/rust-reference/task-edit.mjs "$results/task.json" "$PWD/target/debug/vk"
```

The script sets up one owner through the API in each isolated service. It opens the existing UI, saves the starter board, drafts and creates a task, edits its title and submits competing changes from two tabs. The browser receives the conflict and downloads the losing draft. The test withholds the winning response, confirms the committed state, kills the service and restarts on the same port. Retry must send the original bytes and return the original receipt. Expect one task, three history entries, revision and version 5, one reconnect revision notification and no second update. Either title can win. The report preserves the observed winner and compares each outcome by role.

This proves a narrow path. The first native setup response omitted recovery. The updated comparison requires a one-use key from both services. Personal boards, complete field validation, other product routes, migrations and installed channels still need their own checks. The first RS02 preview accepted only a subset of fields. Use disposable workspaces until migration and rollback checks cover the entire candidate.

### First local comparison

On Apple silicon running macOS 27.2.1, Node 26.15.1 and a Rust 1.100.1 debug build, the first matching run observed the following. Durations are single samples in milliseconds. Memory is the maximum sampled service resident set in KiB. Startup ends at the listening announcement. Browser timings include scheduling. These numbers do not establish capacity or a speed advantage.

| Service | Start | Restart | Create | Edit | Retry | Memory |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Reference | 934.1 | 431.8 | 40.8 | 72.2 | 53.6 | 112016 |
| Native | 352.4 | 8.1 | 47.4 | 61.2 | 32.4 | 31536 |

The first comparison covered the draft receipt. Review then found the native store discarded the private task draft. The storage fix separates that draft from the board and clears it on creation. The test also checks that execution identifiers supplied inside task data never become authoritative.

## Shutdown and signed-out commands

On `SIGTERM` the native server finishes a clean shutdown with exit code 0. The Node process reported the signal. A signed-out CLI read exits with code 1 and explains that a private session file is required. Use `vk login USER` with the password on standard input to sign in. Scripts should check the exit status and avoid matching the old missing-file text.

## Transactions and recovery

A native restore advances the revision of an existing board by one, even when its task data stays the same. This prevents a new submission based on the archived revision from overwriting the recovered board. If you have an unsent edit, keep the draft, reload the board and review the change before saving. The original installation and its revision stay unchanged.

The audit log separates workspace changes from access decisions. Shared saves record workspace creation, changed settings and Library item IDs in the save transaction. The log omits resource contents, private drafts and preferences. Owners and administrators can filter the history by actor and category. Task history shows the source of a change and the names of the fields it affected.

[RS03](https://github.com/BradGroux/veritas-kanban/issues/2610) stores ordered fields and collection items with workspace and revision indexes. Unchanged records retain their content revision when moved. See [workspace upgrades](#upgrade-a-workspace) for schema changes.

The standalone reader accepts only a closed, checkpointed schema 9 copy named `veritas.sqlite` at an absolute path. It refuses journal sidecars. It reads workspace identity, revision and shared board without enrolling accounts or converting data. [Migration](PLAN.md#cutover-and-reversal) remains a separate release requirement.

A save checks the session and the actor's prior mutation receipt inside a write transaction. A changed payload with the same mutation ID fails. An exact retry returns the original counters. A stale new request returns 409. The existing browser can reapply independent changes against a fresh snapshot. A shared update advances revision and personal version. A private draft only advances personal version. A 250 ms SQLite lock wait can return a retryable failure without recording a partial edit.

The same commit stores the changed records, append-only task history, receipt and a pending wake-up. Delivery can combine wake-ups because subscribers fetch current authorized state. Reconnect sends current counters. Recovery retries pending notifications on startup and on later writes. Duplicate wake-ups cannot reapply a mutation. This mechanism is for state notifications only. External effects need separate delivery receipts.

With an active session, `GET /api/changes` returns the workspace, ordered events, a next cursor and a flag for more pages. Each event carries sequence, revision, task, actor, time in milliseconds, creation or update kind and changed field names. Values stay out of the feed. The default page size is 50 and the maximum is 200. Use an inclusive `since` timestamp in milliseconds or ISO format for the first read, then the opaque cursor. A cursor belongs to one workspace and journal generation. Refresh the snapshot on 410. An ETag can avoid retransmitting an unchanged page. Recheck authorization on every request. Reader grants and team access have separate gates.

The Chrome comparison also races a title against an independent date edit, requires the automatic retry, cancels a field restore by keyboard and confirms another restore. Both edits must survive the merge. Only the selected field may change on restore. Run the focused storage tests with `cargo test --locked -p veritas-storage task::`. The recovery fixtures compare every application table after failure before and after commit, including replay and reopening. They also verify schema rollback, lock exhaustion and immutable history.

## Exercise team access on loopback

[RS04](https://github.com/BradGroux/veritas-kanban/issues/2611) supports a separate team in an isolated native directory. Keep the service stopped during enrollment or operator reset. The service and operator commands take an exclusive directory lock.

```sh
export VERITAS_DATA="$(mktemp -d)/studio"
target/debug/vk plan-team "$VERITAS_DATA" machine.example.ts.net Studio samlee
```

Check the directory, host, name and username. Planning reserves a stable workspace and future owner without creating an account. Repeat the same command after an interruption. The server refuses to start an unfinished plan. Substitute the returned workspace ID for `WORKSPACE_ID` when confirming.

```sh
target/debug/vk enroll-team "$VERITAS_DATA" machine.example.ts.net Studio samlee WORKSPACE_ID
target/debug/vk serve --data "$VERITAS_DATA" --port 7031
```

The enrollment record describes an empty workspace. It cannot restore user data. Confirmation commits one owner and an audit event before creating the private key file. Only the first successful operator receives the key path. Use **Forgot password** on loopback with the reserved username and file contents. Keep the replacement recovery key offline and remove the spent file. If publication of the local file fails after commit, repeat the same confirmation to inspect status. Stop the service and run `target/debug/vk reset samlee` with the same data directory to rotate credentials. Never send a key in an argument, issue or report.

An enrolled service still binds to loopback. For private routing the configured host must match the enrolled DNS name. The private HTTPS proxy must preserve the host and origin, support socket upgrades and supply the HTTPS forwarding header. No command here enables a proxy or authorizes remote access.

The identity fixture compares two disposable workspaces. It simulates forwarded headers locally. Keep its files outside the checkout.

```sh
results=$(mktemp -d)
node scripts/rust-reference/identity.mjs reference > "$results/reference.json"
node scripts/rust-reference/identity.mjs native "$PWD/target/debug/vk" > "$results/native.json"
cmp "$results/reference.json" "$results/native.json"
```

Check all 12 directed changes between the four non-owner roles in each workspace. A role change ends the affected live subscription. Removal and password reset revoke the affected sessions. Elevated work checks the current session, role and credential generation before claiming work and accepting output. A later promotion cannot reactivate a withdrawn reservation. Agent tokens return only task counts and expire in 30 days.

The older-copy rehearsal uses the current identity and audit record to invalidate stale credentials, retire sessions, grants and pending invitations, and start a new cursor generation. It requires the same owner, workspace and audit prefix. For a native archive, use [the stopped current copy](MIGRATION.md#preserve-later-access-restrictions) to carry later restrictions into the locked restore. Without a trusted current record, reconcile later changes independently before granting access. Never start a raw backup as a live workspace.

## Compare board work and collaboration

[RS05](https://github.com/BradGroux/veritas-kanban/issues/2612) adds task edits, assignments, dependency links, workspace resources, reports, activity, rooms, task threads and inbox preferences. Use disposable data.

The existing browser and typed commands share the same revision, private version and mutation receipts. Board saves preserve omitted fields for older clients. A valid date must exist on the calendar. The task owner and reviewer are workspace members. Neither assignment enrolls a worker. Room messages have their own sequence. Live frames include the latest chat sequence once the first message exists. Session settings store coarse browser and platform labels.

Shared boards show active teammates’ profile pictures. Each member’s filters and notification settings remain private. Approval and requests for changes both require the assigned reviewer and the current work. Reopen approved work before editing it. A solo owner can still review an unassigned task when the task has no independent approval requirement.

On a local board the owner can assign an available configured helper. The host checks live capacity, project limits, task status and suspended helpers when saving. Assigning a helper does not start a request. A Caller still needs an approved request for its own new task.

Run the comparisons from the repository root after building the CLI and installing the reference dependencies.

```sh
node scripts/rust-reference/board.mjs "$PWD/target/debug/vk"
node scripts/rust-reference/collaboration.mjs "$PWD/target/debug/vk"
```

The first comparison checks five roles on the same fictional board, including a cross-project move, inaccessible links, assignment, archive, restore, private draft, reports, replay and reopening. The second checks message visibility, mentions, unread state, role changes and retries. These are development checks. They do not qualify production data or an installed client.

## Exercise worker supervision

[RS10](https://github.com/BradGroux/veritas-kanban/issues/2617) adds [the checklist worker](../../../crates/veritas-worker/README.md). The service starts with dispatch paused for new or restored workspaces. An ordinary restart retains the operator's choice. The owner must resume dispatch and confirm a preview before submitting work. Use only fictional input in this preview.

```sh
printf '%s\n' '{"command":"discover"}' | target/debug/vk worker stdio
node scripts/rust-reference/jobs.mjs "$PWD/target/debug/vk"
```

Send version 1 JSON with `workspace`, `version` and a `command` object to the following local POST endpoints. Include the matching local origin. The [test client](../../../scripts/rust-reference/jobs.mjs) shows the exact request and response shapes.

| Endpoint | Authorization | Actions |
| --- | --- | --- |
| `/api/native/jobs` | Current local owner session and actor | Inspect capabilities, enroll or revoke a worker, pause or resume, preview, submit, pump a local worker, inspect runs and attempts, manage handoffs, cancel or reconcile |
| `/api/native/worker` | One separately enrolled worker key in `x-veritas-worker`, without cookies or a browser identity | Claim, begin, check activity, finish, report unavailability before starting, inspect and answer pending handoffs. A coding worker also offers its repository and returns its patch |
| `/api/native/coding` | Any current session, including over the team address | View a task's coding work. Editors connect their own computer, approve work and cancel it. The owner can cancel any run and allow or pause workers |

Use [the enrolled worker command](../../../crates/veritas-worker/README.md#run-one-enrolled-checklist) to claim one checklist job with a separate worker identity. Keep the remote enrollment key private. The service returns it once and stores its digest. The relay accepts local requests only. It does not open an external listener. A local pump processes one eligible job. Only the built-in checklist reader and the bundled adapter using `/usr/bin/python3` can run locally. Worker requests cannot supply programs or arguments.

Each request permits at most 8,000 UTF-16 input units, 16,000 output bytes, five seconds and zero cents. The queue permits 32 pending jobs and two simultaneous leases. Consent expires after one minute. A job expires after 15 minutes. An unstarted lease can retry with backoff up to three attempts. On loss of a started attempt, inspect the result before recording confirmation, cancellation or proof of no effect. An uncertain attempt never retries on its own. A handoff request leaves the current holder in place until one recipient accepts.

See [Clear a blocked task](../../../crates/veritas-worker/README.md#clear-a-blocked-task) for owner recovery. A local owner’s non-team state includes `checklistHolds` keyed by task ID. The board sends `resolve-task-hold` with the task, run, attempt and observed status. An uncertain outcome also requires a resolution with 1 to 512 UTF-16 units of evidence. A stale attempt returns HTTP 409. Read the state again before deciding.

Run `node scripts/rust-reference/checklist-holds.mjs "$PWD/target/debug/vk"` with the standalone Playwright dependencies and Chrome installed. The fixture uses an isolated local workspace and a simulated enrolled worker. It checks keyboard cancellation, a rejected late result, evidence entry and release of the task at desktop and phone widths. It expects zero provider calls.

For a local recipient, the owner sends `answer-local-handoff` to `/api/native/jobs` with the recipient’s `worker` ID, enrolled `kind` (`builtin` or `python`), the `handoff` ID and a Boolean `accept`. Acceptance queues the same job for the recipient. Use `pump` separately to run it. A remote recipient must answer with its own key through `/api/native/worker`. Moving or archiving a task invalidates affected work during the save. Returning it to its original location cannot revive a lease.

These limits apply to the preview checklist operation. Installed worker controls, external worker hosts and live providers still need their own checks. For isolated patch review, use the [local coding worker](../../../crates/veritas-worker/README.md). Release remains on hold.

## Exercise planning and Library records

[RS06](https://github.com/BradGroux/veritas-kanban/issues/2613) handles brief editions, preview, selection and undo in the workspace transaction. Changing a source or its evidence can invalidate a decision. A new task with a shared discussion cannot be undone by archiving it. A demoted administrator's grant stays withdrawn after promotion. A restored identity history reapplies intervening withdrawals. A goal check can cite a completed local agent turn. The [evidence check](../../../crates/veritas-storage/src/task/providers/evidence.rs) requires the current controlling owner session, a visible task and its active conversation in the same project. A task status notice can also report a verified failure. Team sessions cannot add either kind of local reference.

On a local native installation without an enrolled team, open `/personal/` and wait for **Ready to reopen offline**. Bookmark that address in the same browser profile. An older `/?personal` bookmark moves to the new path while the server is available. The board, its history and unsent drafts stay in the same browser storage. Older complete caches can still open the old bookmark offline. Anyone using the browser profile can open its Personal board. Team accounts and native SQLite do not store it.

To compare the offline cases and browser behavior, run these commands from the repository root.

```sh
cargo build --locked -p veritas-core --example skill-check
node scripts/rust-reference/skills.mjs "$PWD/target/debug/examples/skill-check"
node scripts/rust-reference/planning.mjs "$PWD/target/debug/vk"
node scripts/rust-reference/board-browser.mjs "$PWD/target/debug/vk"
```

The [planning fixture](../../../scripts/rust-reference/planning.mjs) applies the five shared case descriptions, changes the evidence, rejects stale decisions and compares the next edition across restart. It exercises the sixth case in a disconnected Chrome profile. The [skill fixture](../../../scripts/rust-reference/skills.mjs) compares all 44 pairs and checks missing or repeated evidence. It uses synthetic scores. Neither result replaces the original participant trials or a live provider decision.

The standalone browser test launcher accepts `VERITAS_TEST_NATIVE` for tests that use HTTP and browser state only. Leave it unset for Node and any test that opens the reference database directly. For example, to exercise both archive orders and import behavior with the Rust executable, use a subshell.

```sh
(
  cd standalone
  VERITAS_TEST_NATIVE="$PWD/../target/debug/vk" node --test --test-concurrency=1 test/library-archive.test.js test/library-source.test.js
)
```

A legacy save without a mutation ID still checks the two counters. An older client cannot recover the receipt by replaying a lost request without its ID. Published task links now preserve supported tab and proof parameters after sign-in. A retired task-only completion route returns 410 and cannot select an active attempt. Full compatibility tracking remains under [RS08](https://github.com/BradGroux/veritas-kanban/issues/2615).

## Check independent reviews

[RS07](https://github.com/BradGroux/veritas-kanban/issues/2614) keeps private rounds in separate tables inside the native workspace database. Treat the entire file and all copies as private. A browser export excludes private rounds. Reopening an older authority record retires affected approvals, closes old sessions and pauses schedules. If a role changed in the interval, review the result again.

In a disposable workspace, assign a reviewer other than the author. Open Results as that reviewer. A choice needs three independent responses. A result needs two human responses and any agreed panel requirements. Advice cannot approve work. A changed edition or withdrawn approval blocks completion and delivery. Private drafts, invitations and replies have no place in the shared change feed.

The optional local reviewer endpoint reads the operator's version 1 file from `VERITAS_REVIEWERS` for each request. Use an absolute path to a regular file outside the workspace, limited to 64 KiB. Missing, invalid, ambiguous or foreign configuration grants no access. Holds follow provider and identity even when a key changes. An entry whose `path` is `hosted` works only at the [hosted address](../HOSTED-APPS.md#invite-a-hosted-reviewer). The [reviewer fixture](../../../standalone/test/reviewer-host.test.js) uses synthetic callers. No provider is enabled by these checks.

```sh
node scripts/rust-reference/reviews.mjs "$PWD/target/debug/vk"
(
  cd standalone
  VERITAS_TEST_NATIVE="$PWD/../target/debug/vk" node --test --test-concurrency=1 \
    --test-name-pattern='assigned reviewer starts|temporary loss|personal Results|two independent local clients' \
    test/review-rounds.test.js test/reviewer-host.test.js
)
```

The first comparison checks restart during choice and result collection, a busy database, a replayed receipt, simultaneous decisions and participant-only history. The second exercises Chrome, lost access, sealed advice across restart and the reference validator for a native round.

## Use Chat and Library in the native browser

[Task work from Chat](CHAT-WORK.md) explains who can run a checklist action, which text reaches the worker and where to find its receipt. [Library editors](LIBRARY.md) covers all six tabs, including read views, restoration and execution limits. For personal API keys and workspace approval, see [Chat provider transport](../../../crates/veritas-api/src/task/providers/README.md).

## Compare clients and live updates

See the [Personal core guide](PERSONAL-CORE.md) for the optional local WebAssembly build. The additional JavaScript and WebAssembly assets are available only in that build on a local Personal host.

From the repository root, use the same absolute path to a WebAssembly-enabled preview for both disposable browser checks. Install Chrome and the matching Playwright WebKit browser before running these checks.

```sh
node scripts/rust-reference/personal-recovery-faults.mjs /absolute/path/to/vk
node scripts/rust-reference/personal-recovery-faults.mjs /absolute/path/to/vk --webkit
node scripts/rust-reference/personal-recovery-faults.mjs /absolute/path/to/vk --in-place
node scripts/rust-reference/personal-recovery-faults.mjs /absolute/path/to/vk --webkit --in-place
node scripts/rust-reference/personal-recovery-faults.mjs /absolute/path/to/vk \
  --webkit --legacy-vk=/absolute/path/to/previous-vk
```

The fixture cuts off the module response during a worker update and checks that the complete previous cache stays usable. A synthetic quota error aborts a real IndexedDB transaction. The fixture checks that retry saves once and that a separate profile restores the task history and unsent draft. Physical storage exhaustion and operating-system eviction remain separate checks.

The `--in-place` check keeps the original tab open, chooses **Settings → Access → Retry offline update**, and verifies the board across two cold offline restarts. The cold-reopen check closes the browser after the interrupted install. It confirms that the previous shell works offline, then reopens the same profile online and activates the corrected shell at the exact `/personal/` scope. The optional `--legacy-vk` check starts from an older build with the `/?personal` bookmark and checks the online move, the legacy address offline, unchanged browser data and the retained deep-link destination. Use a previous WASM-enabled build that still served Personal at `/?personal` for that check.

The [authorized route checks](ROUTES.md) distinguish recorded responses from cases that still need a current result. The [RS08 inventory](routes.json) records each route and the observed differences. A mapped handler still needs matching behavior. The operation directory describes the public contract, including operations still in development. Keep disabled providers off. These commands use disposable loopback services.

```sh
node scripts/rust-reference/operations.mjs "$PWD/target/debug/vk"
node scripts/rust-reference/presence.mjs "$PWD/target/debug/vk"
python3 -B scripts/rust-reference/routes.py --check
```

The operations comparison checks authenticated discovery, a migration receipt after restart and the exact offline worker. The live comparison pauses a reader, changes another member to Viewer, reconnects and resumes from a saved cursor. An expired cursor requires a refresh. A paused socket does not establish the maximum sustainable send rate. Local reader grants expire on restart. A restored workspace starts a new feed epoch.

Personal settings transfers use the current account, role and private version. Recurring work uses the schedule's time zone. History identifies scheduled changes as system activity while preserving the responsible account. Recheck paused schedules before resuming on a restored copy. Extended years use a matching 400-year Gregorian cycle for recurring time-zone rules. The stored instant and event timestamp keep the original year. The comparison covers the year 10000 boundary, daylight saving changes and dates near the browser limit.

A local owner can assign a recurring task to a configured Veritas or My harness route. When the task comes due, the scheduler checks the owner’s access, route, project workload, suspension and budget hold again. Tasks created earlier in the same check count toward the workload limit. Review the schedule receipt for any skipped assignment. Start the agent manually from the task. Creating the task sends no model request.

The local owner can link a Git commit from a host-configured project in `VERITAS_GIT_REPOSITORIES`. The browser supplies a task and abbreviated or full object ID. A link records the full commit, original timestamp, project and optional public repository name. The host path stays local. The [Git test](../../../standalone/test/git-evidence.test.js) runs against a disposable checkout and uses an online SQLite copy on native. Operator recovery needs its own rehearsal.

## Rehearse native server recovery

[RS09](https://github.com/BradGroux/veritas-kanban/issues/2616) includes the following commands for a disposable native workspace. Use a directory you control. Keep the original service and files until you have verified all restored work and reconciled newer writes. Never run two copies with active dispatch.

```sh
export VERITAS_DATA="$work"
copies=$(mktemp -d)
target/debug/vk backup "$copies/before.vknative"
target/debug/vk verify "$copies/before.vknative"
target/debug/vk restore "$copies/before.vknative" "$copies/recovered"
```

The backup command reads one committed snapshot and refuses to replace a file. Verification loads every record into an isolated database and compares the complete export digest. It checks SQLite integrity, foreign keys, workspace identity, tasks and links. Keep the original digest separately. The digest detects corruption. It does not authenticate an untrusted file.

A native archive contains shared work, private preferences, discussions, review history and job records in clear text. It excludes authentication credentials, live sessions, invitations and worker grants. Keep it private with owner-only permissions. The 7.1 archive retains handoff history without active control or pending provider replies. It includes private recordings, guide links, connection history, model allowances and workflow records. The reader also accepts the 5.1 and 6.1 formats. Keep personal browser data, operator settings, coding scratch directories, original server archives and external media separately. This rehearsal alone cannot authorize cutover.

Restore builds a private copy beside the destination. It publishes the verified directory in one rename that refuses to replace an existing path. If two commands choose the same path, only one can publish. The filesystem must support an exclusive rename. If the command reports a directory sync failure after publication, inspect the destination before retrying. An older restore with a `.restoring` marker is incomplete. Preserve it for investigation and retry to another new directory.

A successful restore locks accounts, resets active non-owners to Viewer, pauses schedules and dispatch, and starts a fresh change feed. A running job may require manual reconciliation. The restore report identifies the owner for the local `reset` command. Use the restored directory as `VERITAS_DATA` for that command, then sign in through recovery and reissue access individually. Never reuse an old login or worker key.

Local agent profiles and owner controls belong to the installation. A portable restore omits the profile text and starts with agents paused. Review the provider, reapply instructions and spending limits, and resume from the local owner account. The monthly usage counter travels with the archive.

A native team archive preserves explicit managed model approvals. If a team archive has no approval record, the restored team starts with no approved models. Ask an owner or admin to review the configured models in Settings before enabling them. To preserve approved model IDs from a standalone team, use the stopped-source option in the [migration guide](MIGRATION.md#preserve-managed-model-approvals).

The server checks daily backups on startup and every 15 minutes. Once the workspace has an owner, the first check of a UTC day writes or verifies that day's copy. The server retains seven dated copies under `automatic-backups`. The owner's verification action checks the current copy again. A damaged file stays in place and the check reports an error.

Run `node scripts/rust-reference/recovery.mjs "$PWD/target/debug/vk"` to create two test accounts, compare automatic and manual backups, verify without the source directory, race two restores to one new destination and recover the owner. The test checks that prior access fails and that the original migration receipt survives. The storage fixtures separately inject a full destination and compare both editions after a later source write.

## How long records stay

The server removes expired records once a day, after it has verified that day's backup. It works in batches of up to 100 records, so edits can continue. Owners can see the database size and change the history limit in **Settings → Maintenance**.

| Record | Kept | What to know |
| --- | --- | --- |
| Tasks, comments, messages, files and settings | Until someone deletes them | Cleanup never touches these |
| Task history and access history | Forever, unless an owner chooses 1, 2, 3, 5 or 7 years | Setup, restore and history limit entries always stay. Once a task change expires, you can't restore a field from it |
| Finished connection requests and worker jobs, with their output | 365 days | Jobs with an uncertain result stay until someone resolves them |
| Edit receipts | 90 days | A receipt lets a browser repeat a lost request without making the change twice |
| Daily backups | Seven copies | Deleted history also leaves the backups after seven days |

An expired request can't run twice. Every edit names the version it changes, so an old edit gets a conflict. When a job expires, the database keeps its request ID and refuses a new job with the same one.

To keep a copy, choose **Download history** before you set a limit. The JSON file holds task history, access history and job results. Keep it private. It can't restore a workspace, so keep a full backup as well.

Deleting records frees space inside the database for new ones. The file itself doesn't shrink.

A connection that reads changes must check in before its last position expires. After that, the server answers 410 Gone and the reader starts again from the current board.

We measured a simulated year on January 1, 2027: 100 edits, 40 connection requests and 10 worker jobs with 15 KB results on each of 250 working days. The database reached 64 MB and a full backup 61 MB. Worker results used 42 MB, connection requests 12 MB, task history 6 MB and edit receipts 1.4 MB. Jobs and receipts then level off, and history adds about 6 MB a year. While cleanup ran, 241 edits all succeeded. Half finished within 8 ms, 95% within 52 ms and the slowest took 157 ms. Repeat the measurement with:

```bash
cargo test --release -p veritas-storage simulated_year -- --ignored --nocapture
```

## Check the audit history

VERITAS can't edit audit entries. It removes old ones only after an owner sets a history limit. Someone who can write to the database file can still change them. A digest you keep elsewhere shows that.

Save a digest. The server can stay running.

```bash
VERITAS_DATA=/path/to/data vk audit digest audit-2027-01.json
```

Move the file to a computer or account that the server's account can't write to. Write down the `sha256` it prints. Later, copy the file back and compare:

```bash
VERITAS_DATA=/path/to/data vk audit compare audit-2027-01.json
```

Check first that `digestSha256` is the value you wrote down. Exit 0 means every entry in the digest still matches. Exit 2 means something differs. The report covers access history, task history and messages, and gives the entry numbers:

| Result | Meaning |
| --- | --- |
| `changed` | The entry no longer says what it did |
| `missing` | The entry is gone, and no history limit explains it |
| `added` | An entry appeared among older ones |
| `expired` | Cleanup removed the entry under an owner's history limit. Check that limit in the audit log |
| `newer` | The entry was made after the digest, so this digest can't check it |

Restoring an older backup also shows as missing entries. The digest holds fingerprints and no history text. Keep it private, because someone could test a guess against it.

## Compare an existing server archive

Use only a trusted backup on an isolated host. The reader accepts pre-release 7.0 operator archives in versions 1 and 2. It streams video rows separately and limits the remaining JSON to 256 MiB. A recording can occupy up to 4 MiB, with a total of 1 GiB. Allow space for the source, the temporary database, the retained copy and a new independent backup. Verification needs owner-only file permissions.

```sh
target/debug/vk migration server "$copies/original.json" "$copies/before-report.json"
target/debug/vk restore "$copies/original.json" "$copies/trial"
VERITAS_DATA="$copies/trial" target/debug/vk backup "$copies/trial.vknative"
target/debug/vk migration server "$copies/trial.vknative" "$copies/trial-report.json"
```

Compare the private reports before switching writers. Match workspace, task IDs, links, file digests, editions, journal entries and recording links. Account locks, a new revision, access changes and a restore audit entry are expected. Imported pending audit IDs remain local. Old server mutation receipts are absent from the source archive. Reconcile pending work with the original operator before repeating any request. Keep the original application, its data directory and a copy of subsequent writes. A native backup cannot be loaded directly by the older application. Stop the switch if later work has no verified path back.

Run `node scripts/rust-reference/recovery.mjs "$PWD/target/debug/vk" --standalone` to generate both pre-release formats with the existing server, check its verifier and restore into disposable directories. The rehearsal includes a shared video, private draft, room message, binary attachment, damaged input and a later task edit. It compares the later native backup with an independent second restore. See [other migration commands](MIGRATION.md) for 6.4, personal and portable copies.

See [document extraction](EXTRACT.md) for local source excerpts and [connection controls](../../../crates/veritas-api/src/task/connections/README.md) for Caller approvals and delivery receipts.

## Schedule a workflow

Save a Library workflow and select an edition. Owners, administrators and members can schedule runs. Members see their own runs. Approval steps require an assigned owner or administrator. A schedule can be up to 30 days ahead. A task watch expires after 30 days and a started run has one hour to finish. The scheduler checks up to 50 due records every 15 seconds. The workspace permits 200 active runs. A restart checks overdue records. Runs recovered from an archive stay on hold.

Model calls are disabled by default. For isolated model tests, configure the [loopback adapter](../../../crates/veritas-api/src/task/providers/README.md) and set a positive `VERITAS_WORKFLOW_AGENT_DAILY_REQUESTS` allowance. The workflow must explicitly request a model step. Only an owner or administrator can start one. The model receives the step instruction and selected input. Cancelling after dispatch stops the host waiting for a response. The run keeps its slot until the connection closes or the recovery deadline passes. Check the outcome before repeating work, even if the host discarded a late reply. A changed model policy prevents an old run from sending a request or saving a late reply. A model step cannot extend the one-hour run limit. If its reply window closes before a confirmed result, the run becomes uncertain. The scheduler keeps the budget reservation and never repeats the call automatically. Check the provider’s receipt and [record the outcome](../../API-REFERENCE.md#record-an-uncertain-workflow-outcome) before starting new work. Leave the run unresolved when the evidence is inconclusive.

Run `node scripts/rust-reference/workflows.mjs "$PWD/target/debug/vk"` to compare both servers in Chrome. The storage checks use a controlled clock for competing schedulers, approval expiry, an exhausted model allowance, lost replies and held copies. Run `node scripts/rust-reference/workflow-reconcile.mjs "$PWD/target/debug/vk"` to exercise a dropped reply, a member’s denied decision, a restart and replay of the original request, then cancellation of a separate local request while the provider holds the response open.

## Reproduce compatibility and load checks

The [native package](../../../packaging/native/RUNTIME.md) includes the client and worker. The minimal image omits optional recording and provider tools. Use a native host for [local connections and recording](../../../crates/veritas-api/src/task/connections/README.md) and [provider qualification](../../../crates/veritas-api/src/task/providers/README.md).

After installing the reference test dependencies, run `node scripts/rust-reference/client-cases.mjs` at the repository root. Save the inventory outside the checkout. It lists the exact source location, browser profile and prerequisites of each test and companion file. On a Mac, use the following commands with an absolute path to the local WebKit test executable and a clean candidate build.

```sh
umask 077
evidence=$(mktemp -d)
node scripts/rust-reference/client-cases-run.mjs --native "$PWD/target/debug/vk" --webkit "$TEST_WEBKIT" --scope paired --output "$evidence/paired.jsonl"
node scripts/rust-reference/client-cases-run.mjs --webkit "$TEST_WEBKIT" --scope reference --output "$evidence/reference.jsonl"
node scripts/rust-reference/client-evidence.mjs "$PWD/target/debug/vk" "$TEST_WEBKIT" "$evidence/paired.jsonl" "$evidence/reference.jsonl" >"$evidence/clients.json"
```

The paired run executes both hosts. The reference run covers remaining local cases. An absent host marker, skip, missing nested case, interruption or changed binary invalidates the affected evidence. Account for installed tools, archive variants and companion programs separately. Compare authorized response bodies and event order with the reference traces before signing off.

The last command checks saved runs offline. It exits with a nonzero status while local cases remain missing. Read the counts and each report’s list of unverified cases. Keep raw output private. For a partial run without WebKit, use `-` as the second argument. This cannot qualify a WebKit result.

After diagnosing a failure, find the case ID and check `missingEngines`. Replace the scope option with the selection below. Keep the original WebKit executable when applicable.

| Missing result | Selection | Host option |
| --- | --- | --- |
| Both sides of a pair | `--case "$id"` | Keep `--native` and its path |
| Rust only | `--case "$id" --native-only` | Keep `--native` and its path |
| Node only | `--case "$id" --reference-only` | Omit `--native` and its path |

Use a new output file and append its path to the evidence command. The original failure remains in the report. A single-host retry counts toward a pair only if the original completed stream verified the other host. Discard interrupted streams. Keep different revisions, inventories and host binaries in separate reports.

For connection storage on Darwin, build with `cargo test --release --locked -p veritas-storage --lib --no-run --message-format=json`. Use the executable reported for the veritas_storage test target. Set `TEST_BINARY` to its absolute path and follow [Compare connection timings](../../../standalone/CAPACITY.md#compare-connection-timings). The two engines need the same idle Darwin host. Save all raw latency files, both restore reports and the storage executable. The optional `--preflight` checks just 12 requests and cannot establish capacity.

## Supported load and save settings

VERITAS 7.0 supports 10 connection requests a second, sustained, in one workspace. Receipts must arrive within two seconds for 95% of requests. The capacity check also runs 100 a second to show where delays start. That rate isn't supported because it depends on the disk and on other work on the host.

- **Journal:** SQLite's rollback journal with full syncs. A saved change survives a power loss on a disk that honors sync requests. Every save syncs the disk several times, which is most of its cost.
- **Write-ahead logging:** not used. It was faster in the same comparison. It also adds two live files beside the database, needs shared memory, and fails or corrupts data on network file systems.
- **Where to keep data:** use a local disk or a local Docker volume. NFS, SMB and synced folders such as iCloud Drive or Dropbox are not supported because their file locks are unreliable.
- **Connections:** the server keeps up to 8 checked connections open and reuses them. It checks the folder, file permissions, file identity and schema version on every use.
- **Too much work:** a request waits up to 250 ms for another writer. At most 128 operations can use the database at once. Anything more gets [`busy`](ERRORS.md) at once, with `Retry-After`. Nothing was saved, so send the same request again.

## Check request limits

The default JSON limit is 8 MiB. `VERITAS_SAVE_MIB` accepts whole numbers from 8 through 64. Only `POST /api/save` and `POST /api/workspace` with a current session can use the higher limit. Caller requests, including named operations, are limited to 128 KiB. Oversized bodies return HTTP 413.

Run `node scripts/rust-reference/body-limits.mjs "$PWD/target/debug/vk"` after the local build. The fixture compares both hosts with a 9 MiB allowance, exact and over-limit bodies, fixed lengths and streamed input. It checks that a rejected write leaves the revision unchanged and a replay returns the same receipt.

## Record a local walkthrough

The [Studio guide](../LOCAL-DEMO-STUDIO.md) covers the editable launch plan and a separate fictional form. Run `vk studio` with Chrome, FFmpeg and ffprobe available locally. The planner and player use separate temporary browser profiles. The planner runs only the embedded app. The player can load a declared local fixture. Neither needs a listening VERITAS server. The team capture command remains limited to its two fixed scenes.

A walkthrough can have up to 100 steps. It stops at 30,000 images, one hour of encoded playback or a 512 MiB video. Keep free disk space for the JPEG frames as well as the movie. Each encoder or duration check has a three-minute timeout. Verified frames live in `~/.veritas-demo-recovery` until saved, recovered or discarded. A forced process termination can leave hidden staging files. Keep the original plan and check recovery before removing any files.

For the desktop fixture run `cargo test --locked --offline -j 2 -p veritas-cli --bin vk studio:: -- --include-ignored --test-threads=1`. The launch-plan test checks three caption cues in the player, the exported video and repeat save. The dark form test stops after one verified step and checks the recovered video and caption. These use disposable destinations. They do not certify a signed Mac app or a recording of the desktop.

## Check live access and recovery

Run these comparisons with a local executable. Both servers use disposable workspaces and synthetic accounts.

```sh
node scripts/rust-reference/live-wire.mjs "$PWD/target/debug/vk"
node scripts/rust-reference/live-attempts.mjs "$PWD/target/debug/vk"
node scripts/rust-reference/live-recovery.mjs "$PWD/target/debug/vk"
```

The wire check covers the exact workspace path, account, origin, protocol versions 8 and 13, malformed requests and the 128-byte message boundary including fragments. The attempt check uses a loopback provider. A task launch, completion or cancellation tells owner tabs to refresh without broadcasting task details. Detached chat stays private. The recovery check compares two clients after a forced restart and verifies that restore expires the old cursor and preserves the private draft. Use the capacity rehearsal for sustained slow-reader measurements.
