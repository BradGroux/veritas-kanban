# Chat provider transport

Test providers exist only in builds made with `cargo build -p veritas-cli --features fixtures`. Packages leave them out.

By default, the service starts with no configured provider. For local verification, the operator can set `VERITAS_SYNTHETIC_CHAT=1` on an isolated server. The picker shows the synthetic Veritas route on a personal workspace or a synthetic Workspace model on a team. The preview identifies the fixture before sending. The fixture never calls an external endpoint, reads a credential, executes a tool or writes a task.

The browser first asks `/api/agent/controls` for the current provider preview. When the panel is closed, Send opens the preview before saving any provider turn. Launch requires the current settings and provider revisions, including for a local task sent to My harness. The server binds the request to its browser session, workspace, conversation, selected provider generation and task. The stored signature also binds the messages. Chat replies go back to the same browser session for review. Saving or approving a task still uses the board or coding workflow and its own current revision checks.

Use `VERITAS_SYNTHETIC_CHAT_MODE` to select `reply`, `slow`, `timeout`, `failure` or `unavailable`. `VERITAS_SYNTHETIC_CHAT_MONTHLY_REQUESTS` sets the fixture allowance from 1 to 1,000. The default is 20.

## Local model endpoint

Set `VERITAS_NATIVE_LOOPBACK_CHAT=1` and configure the OpenAI-compatible endpoint on the host.

| Route | URL | Model name | Optional bearer token |
| --- | --- | --- | --- |
| Personal Veritas | `VERITAS_MODEL_URL` | `VERITAS_MODEL_NAME` | `VERITAS_MODEL_TOKEN` |
| Personal My harness | `VERITAS_HARNESS_URL` | `VERITAS_HARNESS_NAME` | `VERITAS_HARNESS_TOKEN` |
| Workspace model | `VERITAS_TEAM_MODEL_URL` | `VERITAS_TEAM_MODEL_NAME` | `VERITAS_TEAM_MODEL_TOKEN` |

Use HTTP or HTTPS with an exact loopback host. The default ports are 80 and 443 respectively. A fixed path and query are supported. Keep secrets out of URLs. The adapter maps `localhost` to `127.0.0.1` without DNS and accepts IPv6 loopback. It sends one bounded request with streaming disabled. Responses stay private and have size and time limits. Each route sends its own operator-configured token only to its loopback endpoint. Do not set tokens for untrusted local endpoints. An invalid token disables the corresponding route. The adapter rejects redirects and external hosts. A local model host may have its own network behavior. Check it before sending private work.

For HTTPS, the server certificate must match the configured name or IP address. For a private certificate authority, set `VERITAS_NATIVE_LOOPBACK_CA` to the absolute path of a PEM certificate bundle up to 1 MiB. Restart after changing trust settings. This adds trust only for these loopback endpoints. The service never falls back to HTTP. Use `node crates/veritas-api/src/task/providers/verify.mjs /absolute/path/to/vk --loopback-tls` with OpenSSL to check trusted and rejected local connections.

Set `VERITAS_TEAM_MODEL_MONTHLY_REQUESTS` to a positive integer. Configure up to 20 distinct IDs by listing extra models in `VERITAS_TEAM_MODEL_EXTRA_MODELS`. A new team starts with the primary model approved. Use `node crates/veritas-api/src/task/providers/verify.mjs /absolute/path/to/vk --managed` to check approval changes, cancellation and the shared allowance with an inert local model. When restoring a team, check its saved approvals. Without an approval record, all models stay off until an owner or admin selects them. Workspace owners and admins can change approvals in Settings. Members see only approved choices. All managed choices share the same monthly allowance. A stale change fails and an approval update cancels active managed work. The workflow scheduler can reuse the fixed host endpoint through `Service::workspace_endpoint` and `Endpoint::complete` after enforcing its own authority and budget.

## Owner admission and restart

Personal Veritas and My harness loopback calls share one running slot and up to 20 waiting turns. A configured monthly cap can reduce available space. The oldest eligible turn runs first. A pending turn reserves its task and thread. The service rechecks the controlling browser, task, model endpoint, approval and budget before starting it. Starting a turn removes the queued messages and charges usage in one transaction.

The local owner can require approval, reject a waiting turn or pause agents. Pausing cancels active work and retains spent usage. Changing an engine's instructions discards its waiting turns. Accepting a waiting handoff requires a fresh approval when approval is enabled. A running handoff keeps one executor. The old browser loses control. The new browser receives the reply.

During a restart, interrupted calls stay interrupted. Waiting local turns can resume on the same configured endpoint. Removing the endpoint, changing its address or model, signing out or losing the task cancels the waiting turn. After every restart, a personal route with a token requires a fresh review. Its waiting turns are cancelled and keep their receipts. This prevents an old approved message from starting with a replacement token. No waiting payload is included in a portable archive. Private cloud, team and Pi adapters do not enter this local queue.

The original five-field My harness ticket can run only on the explicitly enabled personal loopback adapter, without a linked task and before any profile changes. Explicit review fields always take precedence. Modern browser launches still require the reviewed settings and provider revisions.

## Personal API keys on a team

The Rust team preview accepts personal API keys over its configured private HTTPS origin. This is opt-in. Keep credentials out of environment variables, logs and issue reports. In particular, disable request body logging at the proxy. The team host can see the submitted key and the reviewed context.

- Enable OpenAI with `VERITAS_TEAM_PERSONAL_OPENAI=1`. The preview uses the same `gpt-4.1-mini` selection as the reference.
- Enable Gemini with `VERITAS_TEAM_PERSONAL_GEMINI=1`. Set `VERITAS_TEAM_GOOGLE_MODEL` to the Gemini model ID. The reference default is `gemini-3.8-flash`. To use the Google Cloud route, set `VERITAS_TEAM_GEMINI_CLOUD_PROJECT` to its project ID. A malformed project or model disables this option.
- Restart the host. Owners, admins and members open **My provider** in team Chat. Connect a key and choose **My OpenAI** or **My Gemini API**. Check the provider, model, account charges, message and context in the preview. Send only after approval. **Disconnect** removes this browser's connection. The connection form checks key format. The provider can still decline a request.

Connections are scoped to the workspace, signed-in member and browser session. The server holds keys in memory for up to eight hours of use. Replacement invalidates pending reviews. Sign-out, role changes, revocation and server restart require a new connection. A failed request never switches accounts or retries automatically. Disconnecting stops local processing but cannot recall a request already sent to a provider.

Private API keys and Google sign-in use the same generation check at admission and completion. Replacement or expiry requires a fresh review and cancels work that still uses the old connection. The service acquires the SQLite write transaction before checking the current connection and holds that check through commit. This keeps a late reply out of the receipt if the connection changed first. An exact retry still reads any receipt that already committed.

The service accepts up to ten connection changes per member per minute and up to 128 concurrent connections. The default personal request budget is 20 starts per account and billing category per UTC month. Replacing a key does not reset the budget. The workspace limit is separate. The host requests up to 1,024 output tokens and waits up to 30 seconds. Set spending controls with the provider as well.

Use `node crates/veritas-api/src/task/providers/verify.mjs /absolute/path/to/vk --personal-keys` from the repository root for the isolated account checks. The fixture uses fictional values. Only its loopback workspace model receives a valid launch. Run `cargo test --locked -p veritas-api --lib providers::cloud::tests` to check request and response handling over in-memory streams. The synthetic mode excludes live key transport. These tests do not establish live model availability, charges or signed Mac behavior.

## Google sign-in on a team

Register `https://<team-host>/chat/oauth/google` on a Google OAuth web client. Set `VERITAS_TEAM_GOOGLE_CLIENT_ID`, `VERITAS_TEAM_GOOGLE_CLIENT_SECRET`, `VERITAS_TEAM_GOOGLE_PROJECT` and `VERITAS_TEAM_GOOGLE_MODEL` on the enrolled private team host. Provide the client secret through the host's private configuration. An incomplete or malformed configuration leaves this option unavailable. Restart to load the configuration. Keep request headers, callback query strings and token bodies out of proxy and service logs.

Owners, admins and members on the private team origin can connect through **My provider → Connect Google** in a regular browser. The one-time sign-in uses PKCE and expires after five minutes. It is bound to the originating workspace, account and browser session. Google must grant both the Cloud Platform and Gemini permissions. The access token stays in memory for its issued lifetime, capped at one hour. A disconnect, sign-out, role change, revocation or host restart clears the connection. Another sign-in invalidates a pending sign-in, and a replacement token requires a new Chat preview.

Choose **My Gemini** in Chat to use the browser's Google account and the configured quota project. Gemini API-key connections still use **My Gemini API** and their own configuration. The Google sign-in uses the fixed Google authorization, token and Gemini endpoints. The service does not request refresh tokens or follow redirects. Existing personal request limits apply.

Run `cargo test --locked -p veritas-api --lib providers::google` and `cargo test --locked -p veritas-api --lib providers::connections` for the in-memory fictional transport and browser binding tests. They cover state and verifier binding, token validation, expiry, and cancellation. Run `node crates/veritas-api/src/task/providers/verify.mjs /absolute/path/to/vk --google-oauth` for the local authorization URL, role and error callback checks. The fixture does not open Google or send a token request. Live Google access, quota billing and signed Mac behavior require separate qualification.

## Personal connection fixtures

For isolated team tests, enable `VERITAS_SYNTHETIC_CHAT_CONNECTIONS=1` together with `VERITAS_SYNTHETIC_CHAT=1`. The API accepts only the fixed fictional keys used in the test. The connection belongs to that authenticated browser and expires at restart. The synthetic Google callback stays on the configured private host, accepts one matching browser request and makes no token exchange. The stock browser expects Google's actual authorization origin. Test the fixture callback through local HTTP.

## Local Pi executable

On macOS, run VERITAS as a regular user and set `VERITAS_NATIVE_PI=1`, `VERITAS_NATIVE_PI_EXECUTABLE` to the absolute path of a reviewed Mach-O executable, `VERITAS_NATIVE_PI_SHA256` to its lowercase SHA-256 and `VERITAS_NATIVE_PI_MODEL` to the selected model ID. The executable must support Pi's version flag and newline-delimited RPC. The host uses the `local` model provider. If inference needs an operator-managed local model endpoint, set `VERITAS_NATIVE_PI_MODEL_PORT` to its explicit loopback port. The probe has no network access. A turn can reach only that configured local port. The adapter does not load account credentials or contact hosted providers.

Open Providers and check Pi to qualify the executable and selected model for RPC on this service instance. Pi 1.8.0 supplies discovery only. Versions 1.10.0 and 1.12.0 may appear in a local workspace’s task Chat after a matching probe. The native service rejects quarantined files and verifies a private copy of the pinned executable before each spawn. It uses a private scratch directory, explicit runtime settings and macOS's sandbox. Pi runs with tools, extensions, sessions and startup resources disabled. It receives reviewed task context through its input pipe. The sandbox grants the directory metadata Darwin needs and restricts regular-file data to the executable, scratch and system runtime. A reply remains private for review and cannot change the board.

For a read-only checkout review, set both `VERITAS_NATIVE_PI_WORKTREE` to the canonical path of a clean, registered, detached Git worktree and `VERITAS_NATIVE_PI_REVISION` to its full lowercase commit ID. Choose a dedicated checkout outside the workspace data directory. Keep `.agents/skills` present, empty and unlinked. Remove modified, untracked and ignored files before selecting the checkout. The only ignored entry allowed is the empty skills boundary. Leave both variables unset to keep Pi in its private scratch directory.

Discovery stays in scratch. A reviewed turn starts in the approved worktree and can read its files. Git registration metadata stays outside Pi’s read scope. Only the private scratch directory is writable. Keep the checkout unchanged throughout the turn. The service checks the worktree at discovery, before starting Pi, before sending the prompt and before accepting advice. A changed checkout blocks the request or discards the advice. These checks do not lock out an operator making concurrent Git changes.

In task Chat, the original local owner browser can review a completed Pi reply and explicitly save it once as `VERITAS-review.txt`. The host writes the exact reply with owner-only permissions and never replaces an existing file. Approval expires after one minute and is consumed on a save attempt. Restarting VERITAS clears export eligibility. If a save is interrupted, inspect the checkout before taking further action. The Pi process never writes to the checkout.

Browsers that check Pi at the same time share one probe. The service checks each browser’s session again before returning its result. A later check runs a fresh probe. After a crash, the next Pi-enabled start reclaims abandoned scratch files in that workspace’s private `.pi-runtime` directory. Live hosts retain their own locked directories. A portable backup excludes this scratch space.

The native Providers panel reports the executable, version, RPC status, model and read-only policy separately. A successful check updates Pi's availability for the current browser without changing its default provider. If the selected model is unavailable, check the host's configured model and optional loopback port. The probe does not confirm that inference succeeds. Task Run describes the same scope as Providers and Chat. The Mac offline and Node reference keep their own installation guidance.

The legacy standalone and Mac-action installation instructions still apply to their Node Pi bundles. The native service requires the standalone Mac build, up to 256 MiB. Keep its `package.json` in the same directory. The service copies the name and version from that file so Pi can report its version. Shell launchers and installed JavaScript bundles do not qualify through this adapter. Platforms without the macOS sandbox keep this route unavailable.

Closing or reopening Chat does not resend a prompt. Stop sends one correlated abort and then closes input, waits briefly, and kills the peer if needed. Service restart records the durable attempt as interrupted. The sandbox prevents subprocess creation. A separate local supervisor owns each sandboxed process. It stops the process if the host disappears, even when Pi ignores closed input. If both the host and supervisor are killed together, check for a surviving process before restarting. A review reply requires a correlated prompt, agent settlement, stdout EOF and a clean exit within the cleanup limit. The host rejects output after settlement. We chose to check the end of the pipe so an unexpected frame cannot be ignored after text has already been collected. The server drops partial replies and child diagnostics.

The local owner can read a Pi attempt’s latest phase, cumulative token counts and ordered activity in the browser session that started it. After a server restart, use the same ticket with `agent/status`. Each entry in `progress.events` has a sequence number, an event name and token totals. A request interrupted during restart stays interrupted. Only the attempt receipt can establish completion.

SQLite stores up to 1,024 events per attempt. Streaming updates record the start of each message without copying its text. Tool refusals and provider errors use fixed names. Prompts, replies, arguments and raw errors stay out of the journal. Starting a new journal removes older completed activity beyond the most recent 127 completed attempts. Active attempts and the underlying receipts remain intact. Portable backups omit this installation’s Pi activity.

For the owner approval flow, run `node scripts/rust-reference/pi-reply-export.mjs /absolute/path/to/vk` on macOS with Chrome. This uses an inert executable. It checks keyboard focus, cancellation and reopening the saved thread. It also checks the exact file on desktop and rejection after a checkout change at phone width.

Run `node crates/veritas-api/src/task/providers/pi_adapter/verify-pi-executable.mjs /absolute/path/to/vk --browser` on macOS. Omit `--browser` for the RPC-only fixture. The fixture compiles an inert Mach-O and uses disposable files and a detached worktree to check sandbox boundaries. It verifies discovery, missing executable and model, scoped review, rejected checkout writes, an outside link, attached or changed checkouts, a prompt handled without a run, retry and compaction usage, provider errors, refused tools, malformed and late frames, active cancellation, duplicate and concurrent requests, restart and pin drift. The browser check uses Chrome at phone and desktop widths in both themes. It checks Providers and Run, preserves the default route and reaches the review preview without starting a run. The fixture uses no model endpoint or real agent account. It does not qualify a real Pi executable, a signed app or a live model.

## Pi and Rex fixtures

Set `VERITAS_SYNTHETIC_PI=1` together with `VERITAS_SYNTHETIC_CHAT=1` to expose Pi on an active task in a local personal workspace. `/api/pi/check` probes the simulated protocol, version and model. Set `VERITAS_SYNTHETIC_PI_MODE` to `missing-model`, `probe-only`, `unsupported` or `changed` to exercise unavailable states. The default `ready` mode streams status through the exact Pi turn contract. The server correlates the prompt and terminal event, returns usage without partial text and handles one abort. Reopening Chat watches the same attempt. An interrupted host records the attempt as interrupted.

Set `VERITAS_SYNTHETIC_REX=1` to offer the read-only fixture viewer. The local owner selects one of the simulated terminal sessions ending in `0001` or `0002` listed in `rex_adapter.rs`. `/api/agent/monitor` checks the latest attempt, browser session and exact terminal pane. A viewer can disconnect and resume the same pane, including after a service restart. It does not launch a terminal or restart an agent.

## Decisions and recovery

- Starting execution marks one attempt running and charges its allowance in the same SQLite transaction. A linked task cannot have overlapping provider and checklist execution. A managed allowance spans all workspace members and models. A personal allowance applies to the authenticated actor.
- Status and cancellation require the current controlling browser session. A local owner can accept a handoff to another authenticated browser. The service changes control and the public attempt ID without sending a second prompt. Signing out of the old browser then leaves the new controller in charge. Run `node scripts/rust-reference/agent-handoff.mjs "$PWD/target/debug/vk"` from the checkout to verify this behavior. Cancellation also requires both queue and attempt IDs. An exact retry reports the existing receipt. Reusing an ID with changed content fails. Completion arriving after cancellation or loss of access cannot overwrite the terminal decision.
- Startup marks in-flight attempts interrupted. Backups save usage balances and approved model IDs without the private queue. Replies already saved as chat history follow the existing backup rules. A restored workspace has no pending provider attempt to replay. Task state and approved task effects remain in the board and its journal.
- External account credentials, Mac consent and Keychain setup, Gemini and OpenAI keys require separate qualification. A live Pi 1.12.0 and Rex 1.1.0-preview.5 passed on January 1, 2027. The inert executable and simulated peers do not establish live-provider availability.

Run `node crates/veritas-api/src/task/providers/verify.mjs` after building a test `vk` with `cargo build --locked -p veritas-cli --bin vk --features fixtures`. The harness uses fictional input, disposable workspaces, simulated Pi and Rex peers and a loopback test model. It exercises private connection scoping, one-time callback handling, team model approval and the reviewed task save.

## Local Rex viewer

Rex is off by default. On macOS, set `VERITAS_NATIVE_REX=1` and configure the local host before starting the service.

| Environment variable | Value |
| --- | --- |
| `VERITAS_NATIVE_REX_EXECUTABLE` | Canonical absolute path to the reviewed Rex CLI |
| `VERITAS_NATIVE_REX_SHA256` | Lowercase SHA-256 of the CLI |
| `VERITAS_NATIVE_REX_SOCKET` | Canonical path to the same-user Rex socket |
| `VERITAS_NATIVE_REX_RELAY` | Dedicated socket path for this VERITAS instance in a canonical, same-user directory with mode `0700` |
| `VERITAS_NATIVE_REX_WORKTREE` | Canonical path to the reviewed detached Git worktree |
| `VERITAS_NATIVE_REX_REVISION` | Full lowercase commit ID of that checkout |

Use the existing Rex installation guidance for the terminal. The host checks its window flags, the Git checkout and the local sockets. In the Personal Board, the local owner selects their current task attempt and enters the existing Rex session ID. Each attempt can open one viewer pane. The command creates the pane with `--shell=none` and runs the fixed native status viewer. The CLI cannot choose a session or run a repository script on the owner's behalf.

A queued attempt shows “Permission needed in VERITAS” when the current rule requires approval and the owner has yet to approve that attempt. Other waiting work shows “Blocked”. The viewer reads the current rule and approval on each poll. Approve work in VERITAS. The viewer cannot approve or dispatch it.

The private relay accepts the read-only viewer from the same user. It serves fixed status text and a loopback link to the selected task. Before serving status it checks the current attempt, original browser session, terminal session, pane and reviewed checkout. The supported terminal protocol can restore the viewer process in the same pane. If the pane closes or moves, the browser loses access, or the checkout changes, the relay closes the view. Launch records survive service restart and are excluded from portable backups. A temporary change in task access during launch cannot erase a known pane or keep a failed start reserved. Each launch has a private reservation ID. A late response cannot replace another launch. Reopening still requires current access and a verified pane. If the service stops before recording the new pane, the reserved attempt stays unavailable to prevent a duplicate launch.

Run `node crates/veritas-api/src/task/providers/rex_adapter/verify-rex-executable.mjs` after building `vk`. The check uses an inert terminal fixture and disposable Git worktrees. It exercises the native relay and console viewer, including reconnect, interruption and revocation.

If Rex restarts, it reopens a program by itself only when its owner trusts that program. Without a rule, the pane returns as a plain shell. To bring the viewer back, add this to Rex’s `init.lua` with your own paths:

```lua
rex.set("resume.trust.veritas", { command = { "/path/to/vk", "rex-viewer", "/path/to/relay.sock", { match = "uuid" } } })
```

Run `rex config check` to confirm the rule. To test an installed Rex, run `node scripts/rust-reference/live-rex.mjs /path/to/vk /path/to/rex`. It starts a separate Rex server and leaves your sessions alone.
