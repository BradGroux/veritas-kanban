# Local Chat provider transport

By default, the service starts with no configured provider. For local verification, the operator can set `VERITAS_SYNTHETIC_CHAT=1` on an isolated task preview. The picker shows the synthetic Veritas route on a personal workspace or a synthetic Workspace model on a team. The preview identifies the fixture before sending. The fixture never calls an external endpoint, reads a credential, executes a tool or writes a task.

The browser first asks `/api/agent/controls` for the current provider preview. Launch uses that preview revision and the unchanged Chat send flow. The server binds the request to its browser session, workspace, conversation, selected provider generation and task. The stored signature also binds the messages. Chat replies go back to the same browser session for review. Saving or approving a task still uses the board or coding workflow and its own current revision checks.

Use `VERITAS_SYNTHETIC_CHAT_MODE` to select `reply`, `slow`, `timeout`, `failure` or `unavailable`. `VERITAS_SYNTHETIC_CHAT_MONTHLY_REQUESTS` sets the fixture allowance from 1 to 1,000. The default is 20.

## Local model endpoint

Set `VERITAS_NATIVE_LOOPBACK_CHAT=1` and configure the OpenAI-compatible endpoint on the host.

| Route | URL | Model name |
| --- | --- | --- |
| Personal Veritas | `VERITAS_MODEL_URL` | `VERITAS_MODEL_NAME` |
| Personal My harness | `VERITAS_HARNESS_URL` | `VERITAS_HARNESS_NAME` |
| Workspace model | `VERITAS_TEAM_MODEL_URL` | `VERITAS_TEAM_MODEL_NAME` |

Use HTTP with an explicit port and an exact loopback host. The adapter maps `localhost` to `127.0.0.1` without DNS and accepts IPv6 loopback. It sends one bounded request with streaming disabled. Responses stay private and have size and time limits. Credentials, TLS, redirects and external hosts are outside this adapter's scope. A local model host may have its own network behavior. Check it before sending private work.

Set `VERITAS_TEAM_MODEL_MONTHLY_REQUESTS` to a positive integer. Configure up to 20 distinct IDs by listing extra models in `VERITAS_TEAM_MODEL_EXTRA_MODELS`. The primary model is initially approved. Workspace owners and admins can change approvals in Settings. Members see only approved choices. All managed choices share the same monthly allowance. A stale change fails and an approval update cancels active managed work. The workflow scheduler can reuse the fixed host endpoint through `Service::workspace_endpoint` and `Endpoint::complete` after enforcing its own authority and budget.

## Personal connection fixtures

For isolated team tests, enable `VERITAS_SYNTHETIC_CHAT_CONNECTIONS=1` together with `VERITAS_SYNTHETIC_CHAT=1`. The API accepts only the fixed fictional keys used in the test. The connection belongs to that authenticated browser and expires at restart. The synthetic Google callback stays on the configured private host, accepts one matching browser request and makes no token exchange. The stock browser expects Google's actual authorization origin. Test the fixture callback through local HTTP.

## Pi and Rex fixtures

Set `VERITAS_SYNTHETIC_PI=1` together with `VERITAS_SYNTHETIC_CHAT=1` to expose Pi on an active task in a local personal workspace. `/api/pi/check` probes the simulated protocol, version and model. Set `VERITAS_SYNTHETIC_PI_MODE` to `missing-model`, `probe-only`, `unsupported` or `changed` to exercise unavailable states. The default `ready` mode streams status through the exact Pi turn contract. The server correlates the prompt and terminal event, returns usage without partial text and handles one abort. Reopening Chat watches the same attempt. An interrupted host records the attempt as interrupted.

Set `VERITAS_SYNTHETIC_REX=1` to offer the read-only fixture viewer. The local owner selects one of the simulated terminal sessions ending in `0001` or `0002` listed in `rex_adapter.rs`. `/api/agent/monitor` checks the latest attempt, browser session and exact terminal pane. A viewer can disconnect and resume the same pane, including after a service restart. It does not launch a terminal or restart an agent.

## Decisions and recovery

- Admission reserves one bounded attempt and charges its allowance in the same SQLite transaction. A linked task cannot have overlapping provider and checklist execution. A managed allowance spans all workspace members and models. A personal allowance applies to the authenticated actor.
- Status and cancellation require the current controlling browser session. A local owner can accept a handoff to another authenticated browser. The service changes control and the public attempt ID without sending a second prompt. Signing out of the old browser then leaves the new controller in charge. Run `node scripts/rust-reference/agent-handoff.mjs "$PWD/target/debug/vk"` from the checkout to verify this behavior. Cancellation also requires both queue and attempt IDs. An exact retry reports the existing receipt. Reusing an ID with changed content fails. Completion arriving after cancellation or loss of access cannot overwrite the terminal decision.
- Startup marks in-flight attempts interrupted. Backups save usage balances and approved model IDs without the private queue. Replies already saved as chat history follow the existing backup rules. A restored workspace has no pending provider attempt to replay. Task state and approved task effects remain in the board and its journal.
- External account credentials, Mac consent and Keychain setup, installed Pi process launch and Rex terminal resume require separate integration and qualification. The worker's Pi and Rex contracts have local fixture checks.

Run `node crates/veritas-api/src/task/providers/verify.mjs` after building the native `vk` binary with `cargo build --locked -p veritas-cli --bin vk`. The harness uses fictional input, disposable workspaces, simulated Pi and Rex peers and a loopback test model. It exercises private connection scoping, one-time callback handling, team model approval and the reviewed task save.
