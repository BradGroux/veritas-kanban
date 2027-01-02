# VERITAS 7 command line

These examples use the native 7.0 preview. Rehearse with disposable data. Check [command compatibility](v7/rust/CLI.md) before replacing an existing script.

Use `vk` with a running 7.0 server for workspace commands. You can also [compare results, preview source excerpts and rehearse browser steps](v7/examples/README.md) offline. A personal board in browser or Mac storage has no server session. [Transfer approved projects](../standalone/GUIDE.md#transfer-work-between-boards) to a shared workspace if they need server automation. Keep the [old CLI reference](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/CLI-GUIDE.md) with your old installation.

## Start in a private session

Build and start the [native preview](../README.md#start-the-web-app) and create a disposable account in the browser. Open a second terminal at the repository root. Add the directory containing the executable to your search path. In automation use the full executable path. The login example uses zsh.

```zsh
export PATH="$PWD/target/debug:$PATH"
vk --version
vk --help
umask 077
vk_dir=$(mktemp -d "${TMPDIR:-/tmp}/vk.XXXXXXXXXX") || return 1
export VERITAS_LINK_SESSION="$vk_dir/session"
IFS= read -rs 'vkpassword?Workspace password: '
printf '%s' "$vkpassword" | vk login samlee
unset vkpassword
vk list
```

Replace `samlee` with your username. The default endpoint is loopback on port 7030. Set `PORT` for another port, or `VERITAS_TEAM_HOST` to a private hostname such as `server.example.ts.net`. Use exactly two lowercase labels before `.ts.net`. Leave out the scheme and slash. Use a separate session path per account and host. Login creates a new owner-only file containing a live account cookie. Never commit it, print it or share it with an agent. If the device is lost, revoke the session from another signed-in browser.

After your last command, run `vk logout` to revoke the session and remove the file. Use `rmdir "$vk_dir"` to remove the empty directory.

## Read and edit a task

```sh
vk read projects
vk read types
vk list
vk show 1
vk assignments 1
vk links 1
vk api changes since=0 limit=20
```

Use the returned numeric task ID. `vk list` includes archived and backlog tasks. `vk show` reads board and backlog tasks in active projects. For a task at revision 8 and personal version 5, the following example edits its description. Replace those numbers with your actual values. Save the mutation ID and exact input until you confirm the result.

```sh
mutation=$(uuidgen | tr '[:upper:]' '[:lower:]')
printf '%s' '{"desc":"Check the last page of orders."}' | vk update 1 8 5 "$mutation"
vk show 1
```

Data commands print JSON on standard output. Login and logout are silent on success. Help, version and `vk operator check-tailnet` print plain text. Diagnostics go to standard error. Exit 3 indicates a conflict. Re-read the task, compare the other change and confirm the resolution. Use a new mutation for a new decision. A lost response permits retrying only the original body with the same UUID. See the [worked workflow](API-WORKFLOWS.md) for a script that builds writes from a live snapshot.

## Commands

The offline examples use local files and need no session. Keep the output private.

| Command | Input and effect |
| --- | --- |
| `vk extract FILE` | [Preview source excerpts](v7/examples/README.md#add-evidence-to-a-library-reference) as JSON. See [file formats and limits](v7/rust/EXTRACT.md). |
| `vk compare-agents FILE` | [Compare recorded answers](v7/examples/README.md#compare-recorded-agent-results) from a JSON file up to 1 MiB. No agent runs. |
| `vk rehearse FILE [--confirm KEY]` | [Preview or run one offline step](v7/examples/README.md#rehearse-two-local-browser-steps) from a local test plan. Install the development dependencies and Chrome first. |

For workspace commands, check that your session belongs to the intended server before making changes.

| Command | Input and effect |
| --- | --- |
| `vk api` or `vk api operations` | Inspect the packaged directory or check the authenticated server directory. Compare them before changing versions. |
| `vk api NAME` | GET a listed operation. Only `changes` accepts query arguments. Use `since` or `cursor`, plus an optional `limit` from 1 to 200. |
| `vk api NAME --stdin` | Send one JSON object to a listed POST operation. Use dedicated login and logout commands. |
| `vk api agent/summary --stdin` | GET the agent summary. Pipe only the raw read-only token. |
| `vk initialize` | Owner only. On an uninitialized server, provide the [write envelope](API-REFERENCE.md#workspace-writes) with project and optional type names. Opening a board in the browser may already initialize it. |
| `vk create` | Pipe the envelope, zero-based project index and task title. Checklists, dates and priority are optional. |
| `vk replace` | Pipe the envelope, resource name and patch. Preserve unrelated entries when replacing an array. |
| `vk archive`, `vk restore`, `vk backlog`, `vk board` | Pipe the envelope and numeric task field. Restore moves an archived task to the board. |
| `vk add ID KIND TARGET REV VERSION UUID` or `vk remove ID KIND TARGET REV VERSION UUID` | Use dependsOn, verifies or related in the original direction. |
| `vk assign ID REV VERSION PATCH UUID` | PATCH is quoted JSON with owner or reviewer account UUIDs or null, or a watchers UUID array. |
| `vk mcp [--tasks] [--assignments]` | Start the local stdio server with links, optionally adding task field and assignment tools. [Setup and session limits](v7/MCP-MIGRATION.md). |
| `vk operator backup FILE`, `verify FILE`, `restore FILE NEW_DIRECTORY` | Run on the host using the correct VERITAS_DATA. See [native recovery](v7/rust/NATIVE.md#compare-an-existing-server-archive). |
| `vk operator plan-team DIR HOST NAME USER`, `enroll-team DIR HOST NAME USER ID`, `reset USER`, `check-tailnet` | Host administration. Follow the [team setup guide](TEAM-BROWSER.md) before enrollment. A reset revokes access and produces private recovery material. |

## GitHub Sync

Use a reviewed GitHub JSON export with **Projects → Import issues**. Repeated previews detect duplicates in the same project and repository. [Try the two-repository example](v7/demos/README.md#review-a-github-import). This is a file import. Leave old polling and bidirectional jobs disabled until you have verified a supported replacement.

See [MCP client migration](v7/MCP-MIGRATION.md) for the supported tools, opt-in flags and all 42 previous tool names.

## Bookmarks from 6.4

Each link opens the original 6.4 instructions. For 7.0, see the [migration guide](MIGRATION.md) and [script migration examples](API-WORKFLOWS.md#port-an-existing-64-script).

<a name="introduction"></a>
<a name="installation"></a>
<a name="configuration"></a>
<a name="quick-start"></a>
<a name="readwrite-smoke-check"></a>

**Setup in 6.4** · [Introduction](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/CLI-GUIDE.md#introduction) · [Installation](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/CLI-GUIDE.md#installation) · [Configuration](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/CLI-GUIDE.md#configuration) · [Quick Start](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/CLI-GUIDE.md#quick-start) · [Read/Write Smoke Check](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/CLI-GUIDE.md#readwrite-smoke-check)

<a name="project-management"></a>
<a name="task-commands"></a>
<a name="comments"></a>
<a name="time-tracking"></a>
<a name="durable-goal-commands"></a>

**Work in 6.4** · [Project Management](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/CLI-GUIDE.md#project-management) · [Task Commands](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/CLI-GUIDE.md#task-commands) · [Comments](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/CLI-GUIDE.md#comments) · [Time Tracking](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/CLI-GUIDE.md#time-tracking) · [Durable Goal Commands](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/CLI-GUIDE.md#durable-goal-commands)

<a name="agent-commands"></a>
<a name="agent-status"></a>
<a name="admission-commands"></a>
<a name="queue-monitor-commands"></a>

**Agents in 6.4** · [Agent Commands](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/CLI-GUIDE.md#agent-commands) · [Agent Status](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/CLI-GUIDE.md#agent-status) · [Admission Commands](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/CLI-GUIDE.md#admission-commands) · [Queue Monitor Commands](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/CLI-GUIDE.md#queue-monitor-commands)

<a name="automation-commands"></a>
<a name="scripting--automation"></a>
<a name="scheduler-commands"></a>
<a name="workflow-commands"></a>
<a name="workflow-commands-deep-dive"></a>

**Automation in 6.4** · [Automation Commands](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/CLI-GUIDE.md#automation-commands) · [Scripting & Automation](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/CLI-GUIDE.md#scripting--automation) · [Scheduler Commands](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/CLI-GUIDE.md#scheduler-commands) · [Workflow Commands](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/CLI-GUIDE.md#workflow-commands) · [Workflow Commands Deep Dive](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/CLI-GUIDE.md#workflow-commands-deep-dive)

<a name="command-reference"></a>
<a name="utilities"></a>
<a name="tips--tricks"></a>

**Reference in 6.4** · [Command Reference](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/CLI-GUIDE.md#command-reference) · [Utilities](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/CLI-GUIDE.md#utilities) · [Tips & Tricks](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/CLI-GUIDE.md#tips--tricks)

## Recover a migration or review a delivery

Before switching back to an earlier installation, stop writers and dispatch. Use [native rollback review](v7/rust/MIGRATION.md#reconcile-changes-before-rollback) to compare the archives and account for changes made since cutover. The review leaves both workspaces unchanged.

Run `vk read deliveries` to inspect the saved delivery attempts. Work from the current [workspace revision](API-REFERENCE.md#migration-receipts-and-deliveries). For an interrupted import, the workspace owner can check a saved operation with the UUIDs from its private record.

```sh
printf '%s' '{"workspace":"11111111-1111-4111-8111-111111111111","mutation":"22222222-2222-4222-8222-222222222222"}' | vk api migration-receipt --stdin
```

Replace both example values. A matching receipt contains only the committed revision. Compare it with the private import record. Run `vk list` and check each imported task’s `legacyId` against the original inventory. A null receipt does not establish that it is safe to retry. Keep the private record off public issue threads.

## Read local changes

Run `vk api connections/capabilities` after signing in to see the workspace ID and change-reader permissions. The CLI requests version 1.

On the server computer, leave `VERITAS_TEAM_HOST` unset. A local owner can pipe a [reader request](v7/CONNECTION-READER.md) to `vk api connections/reader --stdin`. Send the response directly to the reader. It contains a temporary access code. Keep it out of terminal history, logs and checkpoints. To revoke access, use the same command with the workspace ID, version 1 and the grant ID in `disconnect` in place of `scope`.

### Check team recordings

Run `printf '%s\n' '{"workspace":"example","task":1,"action":"list"}' | vk api recordings --stdin` with the workspace and task you need. See the [recording requests](API-REFERENCE.md#team-recording-requests) for each action. Playback and export return base64 video. Keep the output out of logs. Use the task player for chapter navigation.

### Preview, apply and undo a shared plan

Run `vk preview-plan 1` for task VK-1. Read `summary.rows` for the proposed work and its proof, `summary.stages` for tasks that can start together and `summary.openDecision` for the question and who can answer it. A missing baseline is `null`. The whole summary is `null` until you save a brief on an active board task. Backlog and archived tasks cannot be previewed. Check `canApply` and each receipt’s `canUndo`. A receipt explains a discussion block in `reason`. Other unavailable undo actions may have a null reason. Pipe the JSON for a change into `vk apply-plan` or `vk undo-plan`. The command supplies the action and signed-in workspace.

For the full request, use `vk api workspace --stdin` for each step below. Use the workspace ID from `vk list` and the task number from the board.

1. Send `{"action":"preview-plan","workspace":"WORKSPACE","task":1}`. Read the edition, last decision, progress and choices. A preview grants no permission. If no edition exists, prepare a brief in Plan.
2. After the assigned reviewer accepts the edition, send `apply-plan` with the same workspace and task, the returned `edition`, `version` and `revision`, a new UUID as `mutation` and the chosen keys in `selected`. The server checks ownership and the review again.
3. Preview again. Find the receipt under `applied` and check what undo would keep or archive. Send `undo-plan` with the workspace, task, current version and revision, a new mutation UUID and the receipt ID in `receipt`. A new discussion can prevent undo.

After a timeout, repeat the identical request with the same mutation ID. For a conflict (exit 3), preview again and review the changes before sending a new request. Older clients can use the web Plan tab. These commands cannot access a personal board.

Use `vk read notes` for shared feedback and `vk read gallery` for the collection history. These are workspace records. Use the gallery preview to export approved entries. Private round actions use `vk api reviews --stdin` with the [round rules](v7/planning/rounds.md).

If the server lacks a planning or review operation, open **Plan** or **Results** in the workspace. Check the current edition and receipts before another attempt. The client stops on an unavailable route. It never retries as a board replacement.

### Connect a local caller

Use `vk api connections/owner --stdin` on the local host with the signed-in owner. For example, send `{"workspace":"WORKSPACE","version":1,"command":"list"}`. Follow the [setup guide](v7/CONNECTION-CALLER.md) to grant access. A caller uses `vk api connections/caller --stdin` on the same host. Pipe a JSON object with the temporary code in `code` and the request body in `request`. Keep codes out of arguments and logs. This command sends no user session.

### Local connections

Pipe a JSON object with `code` and `request` to `vk api connections/caller/v1/discover --stdin`. The request contains the workspace ID. Use the same envelope for the other [named actions](v7/CONNECTION-CALLER.md#use-named-actions-locally). For `vk api connections/reviewer --stdin`, put the reviewer’s private key in `code`. Use the original random key whose digest the operator registered. For example, a 32-byte random key encoded as 64 hexadecimal characters works. The Rust CLI accepts up to 8,192 printable ASCII characters with no leading or trailing spaces. Set `request.version` to 1. Include the workspace, task number, round ID and command `read` or `submit`. Only a submission includes a reply. See the [reviewer example](v7/examples/README.md#connect-a-local-reviewer). Keep codes out of shell history and use the local host.

For a [short-lived file download](v7/CONNECTION-CALLER.md#download-with-an-expiring-link), use `vk api connections/caller/v1/attachment.link --stdin`. Put the workspace ID and receipt ID in `request.workspace` and `request.job`. Remove the leading `/api/` from the returned local download path. Supply that path to `vk api PATH --stdin` with the same input before the link expires.

### Give an agent its own task tools

`vk mcp --agent` runs the MCP server with one agent token in place of your login. The agent sees one project and only the tools its token permits. Keep the token in a private file named by `VERITAS_AGENT_TOKEN_FILE`. Follow [agent tools](v7/AGENT-TOOLS.md) to create a token and connect Claude Code or Codex. `vk agent wake -- COMMAND` starts your agent [when work arrives](v7/AGENT-TOOLS.md#start-your-agent-when-work-arrives).

### Check a brief with a separate worker

After the owner [approves the check](v7/CONNECTION-CALLER.md#check-a-brief), run the worker on the server computer. Leave `VERITAS_TEAM_HOST` unset. Use `vk api connections/worker --stdin` for both calls. Pipe a JSON object with the one-time worker code in `code` and the fields below in `request`. Keep the code and the returned brief private.

1. Send `{"version":1,"workspace":"WORKSPACE","command":"pull"}`. Save the returned `job`, `attempt` and `deadline`. You can claim the check only once.
2. Check the supplied brief. Before the deadline, send `{"version":1,"workspace":"WORKSPACE","command":"complete","job":"JOB","attempt":"ATTEMPT","missing":["proof"]}` with the actual IDs. Replace the example list with the distinct names of missing fields. Use `[]` if all fields are present.

If the completion reply is lost, repeat the identical completion before the deadline. If the first call fails, check the receipt with the owner before trying again. The [Python worker](v7/examples/brief-worker.py) performs both calls and checks the fields for you.
