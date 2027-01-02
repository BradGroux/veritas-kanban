# Use the native command line in a disposable workspace

This guide covers the [RS16](https://github.com/BradGroux/veritas-kanban/issues/2623) command line. 7.0 is on hold. Keep existing hosts and their data intact. Build the [native server](NATIVE.md) and use an absolute path to the resulting `vk`. Use a separate terminal for the client. Choose a new directory for each test.

```sh
export VK="$PWD/target/debug/vk"
umask 077
export VERITAS_DATA="$(mktemp -d)"
export PORT=7030
export VERITAS_LINK_SESSION="$VERITAS_DATA/client"
"$VK" serve --data "$VERITAS_DATA" --port "$PORT"
```

In the second terminal, set the same variables to the existing paths and port. Create the first account through the local browser. Pipe a password from a private source into `"$VK" login USER`. Check `"$VK" status`, `"$VK" diagnostics` and `"$VK" list`. Run `"$VK" logout` before deleting the test workspace. Never share the session, password, setup or recovery response, backup, API payload or private report.

## Move an existing script

Replace the leading `node vk.js` with `vk` for the following forms. The directory comes from `vk api`. Use JSON objects on standard input for writes unless the table specifies a different input. Parse JSON on standard output. Read human errors and mutation IDs on standard error. Match the revision and version from the latest read. On a lost reply check state, then retry with the identical mutation and payload if necessary.

| Command or option | Input and result |
| --- | --- |
| No arguments, `help`, `-h`, `--help` | Print text. `--version` prints `vk 7.0.0`. Scripts expecting a bare version should strip the leading `vk `. |
| `login USER`, `logout` | Login takes a password on stdin. Both are silent on success. Choose a new private session path per origin and account. Sign in again when switching servers. |
| `api NAME`, `api NAME --stdin` | GET or POST. Only `changes` accepts query arguments such as `since=0 limit=10` or `cursor=VALUE`. Pipe a raw scoped token for `api agent/summary --stdin`. Pipe a JSON object with code and request for scoped connection calls. Setup, join, recover and password changes handle the session file. |
| `list`, `read RESOURCE`, `show ID`, `links ID`, `assignments ID` | Print the requested resource or task data. `task` aliases `show`. |
| `initialize`, `create`, `archive`, `restore`, `backlog`, `board`, `replace`, `apply-plan`, `undo-plan` | Pipe versioned workspace input with mutation ID. A bare restore acts on board content. `preview-plan ID` reads the proposed change. |
| `update ID REVISION VERSION [UUID]` | Pipe a task patch. `edit` is an alias. Use an explicit UUID for retryable automation. |
| `add` or `remove` followed by `ID KIND TARGET REVISION VERSION [UUID]` | Change a task link. For assignments use `assign ID REVISION VERSION PATCH [UUID]` with one quoted JSON patch argument. |
| `mcp [--tasks] [--assignments]` | Use newline-delimited JSON-RPC. Initialize, send the initialized notification, then list or call tools. Link tools are on by default. Errors appear in the protocol. Each input line is limited to 1 MiB. |
| `extract FILE`, `compare-agents FILE`, `rehearse FILE [--confirm KEY]` | Return [excerpts](EXTRACT.md), a [recorded comparison](../examples/agent-comparison.json) or a [browser preview](../examples/browser-rehearsal.json). Review the exact step before using its one-use confirmation. Chrome uses an isolated profile. Preserve the private receipts under `$HOME/.veritas-browser-work`. |
| `studio [MANIFEST]` | Open the [local planner](../LOCAL-DEMO-STUDIO.md) in Chrome. Rehearse and record a bundled example or declared static files. Requires local FFmpeg with libx264 and ffprobe. Review and save in the planner. |
| `demo-capture SCENE THEME` | Rehearse and record a fictional example with Chrome and FFmpeg. Select `review` or `skills` and `light` or `dark`. Output is JSON with a base64 MP4 and a guide. Only the [owner-approved recording flow](../CONNECTION-CALLER.md#record-a-demo) can attach the result through a Caller request. |
| `rex-viewer SOCKET ATTEMPT` | Internal [read-only Rex viewer](../../../crates/veritas-api/src/task/providers/README.md#local-rex-viewer) for an owner-selected local attempt. Open it through the task. A disconnected viewer can resume only in its original pane. |
| `automation:complete` | Retired. Finish 6.4 jobs on the original host. For a 7.0 launch pipe the ticket to `vk api agent/status --stdin`. |

Replace `node workspace.js` with `vk operator`. The same arguments work directly after `vk`. Existing `vk operator` scripts keep their prefix.

| Old arguments | Native behavior |
| --- | --- |
| `backup FILE`, `verify FILE`, `restore FILE NEW_DIRECTORY` | Return JSON metadata. A restored copy starts locked. For an older native archive, use [`--authority-from STOPPED_SOURCE_COPY`](MIGRATION.md#preserve-later-access-restrictions) to preserve newer restrictions. For a standalone team archive, use `restore FILE NEW_DIRECTORY --model-approvals-from STOPPED_SOURCE_COPY` to preserve approved model IDs from the same stopped source. See [archive recovery](NATIVE.md#compare-an-existing-server-archive). |
| No earlier command | Use `vk operator audit digest NEW_FILE` and `vk operator audit compare FILE` to [check the audit history](NATIVE.md#check-the-audit-history). |
| `plan-team DIRECTORY HOST NAME USER`, `enroll-team DIRECTORY HOST NAME USER WORKSPACE_ID` | Review the plan before enrollment. Preserve the workspace ID and protect the recovery key file. |
| `node server.js reset USER` | Use `vk operator reset USER`. Read the key file path from the private JSON result. |
| `node server.js check-tailnet` | Use `vk operator check-tailnet`. Read the diagnostic text. Check connectivity separately. |
| `node server.js` | Use `vk serve`. It starts the app, first-owner setup and the API. Use the printed port when choosing `--port 0`. |
| `node server.js --container` | The [Linux image](../../../packaging/native/RUNTIME.md) runs `vk serve --container --data /data/workspace`. Publish only on host loopback. Use `vk health` inside the container for a silent local status and version check. Keep the previous image and volume isolated until both architectures pass [RS19](https://github.com/BradGroux/veritas-kanban/issues/2626). |

Successful processes exit 0. A blocked rollback review exits 2. So does `audit compare` when it finds a difference. HTTP client conflicts exit 3. Other command failures exit 1. A successful diagnostics command can report an unavailable server. Use `status` for health. Treat any unexpected exit during a write as an unknown outcome.

## Session compatibility and queued work

Use a different private session file for each origin and account. Both clients accept the original personal cookie and the workspace cookie. Session files from pre-release 7.0 builds are rejected. A scoped cookie must name the exact workspace in the file. If the file is rejected, sign in again with a new file. Never copy a session between hosts.

Keep the original request, thread, queue and attempt IDs while work waits. A queued launch returns HTTP 201. An exact retry returns the existing ticket. After a restart, inspect the same ticket. An interrupted request may have reached the provider. Check its outcome before deciding whether to send new work.

From the checkout, run `node scripts/rust-reference/queue-cli.mjs "$PWD/target/debug/vk"` to check all four command line and server combinations. The fixture uses disposable accounts and a local model stub. It exercises every launch mode, cancellation, reply ordering and restart recovery.

## Additional native commands

- Pipe a schedule, arm or webhook object to `vk run`. The client supplies the authenticated workspace and refuses mismatches. Read status and decide approvals through `vk api workflow/runs --stdin`.
- Pipe one worker packet such as `{"command":"discover"}` to `vk worker stdio`. Use [`vk worker once --stdin`](../../../crates/veritas-worker/README.md#run-one-enrolled-checklist) for one enrolled checklist attempt. Use `vk worker serve REPOSITORY PRIVATE_FOLDER` to run [coding work approved in Task chat](CHAT-WORK.md#run-coding-work-from-task-chat). See `vk worker coding help` for the separate, reviewed Git workflow.
- Use `vk migrate --help` or `vk migration --help` for read-only [migration reports](MIGRATION.md). Choose a new private output path. Most commands print a text acknowledgment. [Rollback review](MIGRATION.md#reconcile-changes-before-rollback) prints JSON with `status` and `unreviewed`. Exit 2 means the report still needs evidence. Exit 1 means the check failed. Exit 0 confirms complete dispositions and safeguards, without switching writers.

## Settings and limits

[Every environment setting](SETTINGS.md) is listed in one place. The notes below explain how they work together.

- Explicit server `--data` and `--port` win over `VERITAS_DATA` and `PORT`. Defaults are `.data` under the working directory and 7030. Pass `--data` or set `VERITAS_DATA` so the same workspace opens from any directory. Set `VERITAS_SAVE_MIB` from 8 through 64. Remove `VERITAS_ADMIN_KEY`, `VERITAS_API_KEYS` and `VERITAS_AUTH_LOCALHOST_BYPASS` before startup.
- `VERITAS_TEAM_HOST` selects an enrolled private host and takes precedence over loopback in the client. Protect `VERITAS_LINK_SESSION` with owner-only permissions. The client refuses links, redirects and inherited proxies. Its request timeout is ten seconds. Use `VERITAS_REVIEWERS` for the review registry and `VERITAS_GIT_REPOSITORIES` for local Git evidence.
- [Model settings](../../../crates/veritas-api/src/task/providers/README.md) cover the URL and NAME suffixes of `VERITAS_MODEL`, `VERITAS_HARNESS` and `VERITAS_TEAM_MODEL`, plus `VERITAS_TEAM_MODEL_EXTRA_MODELS` and `VERITAS_TEAM_MODEL_MONTHLY_REQUESTS`. Only explicitly enabled loopback endpoints work. The managed route accepts a host-only bearer token through `VERITAS_TEAM_MODEL_TOKEN`. These custom endpoints cannot use remote URLs. Workflows need their own `VERITAS_WORKFLOW_AGENT_DAILY_REQUESTS` allowance.
- [Personal API keys](../../../crates/veritas-api/src/task/providers/README.md#personal-api-keys-on-a-team) use separate opt-ins for OpenAI and Gemini. Enable them only on a trusted private team host. A submitted request can incur charges.
- [Google sign-in](../../../crates/veritas-api/src/task/providers/README.md#google-sign-in-on-a-team) requires an enrolled private team host and four valid settings: `VERITAS_TEAM_GOOGLE_CLIENT_ID`, `VERITAS_TEAM_GOOGLE_CLIENT_SECRET`, `VERITAS_TEAM_GOOGLE_PROJECT` and `VERITAS_TEAM_GOOGLE_MODEL`. Register the exact HTTPS callback for that host. The native preview uses fixed Google TLS endpoints. Synthetic mode never exchanges a Google token.
- Keep `VERITAS_PI_REVIEW` and `VERITAS_REX_VIEWER` off the preview. Use the documented [native Pi and Rex settings](../../../crates/veritas-api/src/task/providers/README.md) for local qualification.
- Ordinary operations can run with an empty `PATH`. Optional tools have separate requirements. Set `VERITAS_CHROME` to an absolute Chrome executable when needed. See [connections](../../../crates/veritas-api/src/task/connections/README.md) for `VERITAS_CHECKLIST_PY`.

Run `node scripts/rust-reference/cli.mjs "$PWD/target/debug/vk"` for the isolated client and server rehearsal. Node drives the checks. Both native processes run with an empty executable search path.

On macOS, run `node scripts/rust-reference/cli-examples.mjs "$PWD/target/debug/vk"` with Node, zsh, jq, curl and uuidgen available. This check runs examples from the [CLI guide](../../CLI-GUIDE.md) and [API workflows](../../API-WORKFLOWS.md) against a temporary workspace with a fictional account and a local model fixture. It uses the workspace’s actual revision and version for the edit. It checks session permissions on login and file removal on logout.
