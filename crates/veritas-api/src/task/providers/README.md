# Local Chat provider transport

By default, the service starts with no configured provider. For local verification, the operator can set `VERITAS_SYNTHETIC_CHAT=1` on an isolated task preview. The picker shows the synthetic Veritas route on a personal workspace or a synthetic Workspace model on a team. The preview identifies the fixture before sending. The fixture never calls an external endpoint, reads a credential, executes a tool or writes a task.

The browser first asks `/api/agent/controls` for the current provider preview. Launch uses that preview revision and the unchanged Chat send flow. The server binds the request to its browser session, workspace, conversation, selected provider generation and task. The stored signature also binds the messages. Chat replies go back to the same browser session for review. Saving or approving a task still uses the board or coding workflow and its own current revision checks.

Use `VERITAS_SYNTHETIC_CHAT_MODE` to select `reply`, `slow`, `timeout`, `failure` or `unavailable`. `VERITAS_SYNTHETIC_CHAT_MONTHLY_REQUESTS` sets the fixture allowance from 1 to 1,000. The default is 20.

For an operator-selected local model, enable `VERITAS_NATIVE_LOOPBACK_CHAT=1` only on the intended host. Set the model URL and name using `VERITAS_MODEL_URL` and `VERITAS_MODEL_NAME`. A team uses `VERITAS_TEAM_MODEL_URL`, `VERITAS_TEAM_MODEL_NAME` and a positive `VERITAS_TEAM_MODEL_MONTHLY_REQUESTS` allowance. The transport accepts loopback HTTP only. It refuses redirects and does not forward credentials. A local service may have its own network behavior. Check it before sending private work.

## Decisions and recovery

- Admission reserves one bounded attempt and charges its allowance in the same SQLite transaction. A linked task cannot have overlapping provider and checklist execution. A managed allowance spans all workspace members and models. A personal allowance applies to the authenticated actor.
- Status and cancellation require the original authenticated browser session. Cancellation also requires both queue and attempt IDs. An exact retry reports the existing receipt. Reusing an ID with changed content fails. Completion arriving after cancellation or loss of access cannot overwrite the terminal decision.
- Startup marks in-flight attempts interrupted. Backups save the usage balances without the private queue. Replies already saved as chat history follow the existing backup rules. A restored workspace has no pending provider attempt to replay. Task state and approved task effects remain in the board and its journal.
- The preview also supports explicit loopback HTTP model endpoints. Live managed and personal credentials, Mac consent and Keychain setup, a real provider task change, Pi process launch and Rex terminal resume require separate integration and qualification. The worker's pure Pi and Rex contracts have local fixture checks.

Run `node crates/veritas-api/src/task/providers/verify.mjs` after building the native `vk` binary with `cargo build --locked -p veritas-cli --bin vk`. The harness supplies fictional input over loopback and owns the disposable workspace and processes it stops.
