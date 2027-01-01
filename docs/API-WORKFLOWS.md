# API workflows and 6.4 script migration

Use these examples on a disposable native 7.0 preview. Compare results with your current scripts before switching automation. See the [release plan](v7/rust/README.md).

Use a disposable server while porting. Keep 6.4 installed, take a [verified backup](MIGRATION.md) and stop scheduled writers. Start a [7.0 CLI session](CLI-GUIDE.md#start-in-a-private-session). Protect all captured output. The original [workflow guide](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-WORKFLOWS.md) remains available for comparison.

## Create an engineering task

Run these examples in the same zsh shell with jq and the `uuidgen` utility. Inspect the project and type indices first. This example assumes project zero is active and exactly one type is named **Engineering**. It stops if that type is missing or ambiguous, the project is unavailable or the two reads disagree on the workspace or version. Save the request outside the repository. If you lose the response, replay the saved request with its original mutation ID.

```sh
work=$(mktemp -d "${TMPDIR:-/tmp}/vk.XXXXXXXXXX") || return 1
(
  set -eo pipefail
  umask 077
  vk read projects | tee "$work/projects.json"
  vk read types > "$work/types.json"
  type_index=$(jq -er --slurpfile projects "$work/projects.json" '
    $projects[0] as $p |
    if ([.workspace,.revision,.version] != [$p.workspace,$p.revision,$p.version])
      then error("Workspace changed. Read both resources again.")
    elif (($p.data.projects[0] | not) or (($p.data.archived // []) | index(0)))
      then error("Check the destination project")
    else .data.types end | to_entries | map(select(.value=="Engineering")) |
    if length == 1 then .[0].key else error("Check the Engineering type") end' "$work/types.json")
  jq --arg mutation "$(uuidgen | tr '[:upper:]' '[:lower:]')" \
    --argjson type "$type_index" \
    '{workspace, revision, version, mutation:$mutation, project:0, type:$type,
      title:"Verify order pagination", priority:1,
      checks:["Load page two","Check for duplicate order IDs"]}' \
    "$work/types.json" > "$work/create.json"
  vk create < "$work/create.json"
  vk list | jq '.data.tasks[] | select(.title=="Verify order pagination") | {id,title,type,checks}'
)
```

Read the numeric task ID from the filtered `vk list` output. The create receipt returns versions. To distinguish matching titles, save `vk list` before you start and compare the IDs afterward. Re-read before editing. For example, to inspect task 1, use `vk show 1`. Use `vk add 1 dependsOn 2 REV VERSION UUID` with the current numbers and a fresh UUID only after verifying both tasks. An archived prerequisite may require a human decision.

## Read a task through HTTP

Use this loopback example in a private terminal. It reads a password silently, keeps session data in a private temporary directory and attempts to sign out on exit. The example assumes task 1 is active and the account already exists. Replace the username and ID as needed. For private team access use the configured HTTPS origin.

```zsh
(
  set -eo pipefail
  umask 077
  base=http://127.0.0.1:7030
  dir=$(mktemp -d "${TMPDIR:-/tmp}/vk.XXXXXXXXXX")
  trap 'rm -rf -- "$dir"' EXIT
  IFS= read -rs 'secret?Workspace password: '
  printf '%s' "$secret" | jq -Rs '{username:"samlee", password:.}' |
    curl -fsS -c "$dir/cookies" -H "Origin: $base" -H 'Content-Type: application/json' \
      --data-binary @- "$base/api/login" > "$dir/login"
  unset secret
  actor=$(jq -er .actor "$dir/login")
  headers=(-b "$dir/cookies" -H "Origin: $base" -H "X-Veritas-User: $actor" -H 'Content-Type: application/json')
  trap 'curl -fsS "${headers[@]}" -d "{}" "$base/api/logout" >/dev/null || true; rm -rf -- "$dir"' EXIT
  workspace=$(curl -fsS "${headers[@]}" "$base/api/state" | jq -er .workspace)
  jq -n --arg workspace "$workspace" '{workspace:$workspace,action:"list",task:1}' |
    curl -fsS "${headers[@]}" -H "X-Veritas-Workspace: $workspace" \
      --data-binary @- "$base/api/tasks"
)
```

## Reconcile a write

1. Save the original snapshot, requested values, actor, UUID and receipt in a protected location.
2. On a 409, read the latest snapshot and compare each affected field with the original. Keep unrelated teammate edits. If both writers changed a value differently, get an explicit decision before composing a new request.
3. Use the latest revision and account version with a fresh mutation ID for the resolved change. Verify the result and inspect `vk api changes since=0 limit=20`. Continue from the returned cursor while more entries remain.
4. After a timeout, use the identical request with the identical mutation ID for receipt-backed writes only. For a provider job, check status in the same session with the original `requestId` and `threadId` before deciding what to do.

## Port an existing 6.4 script

Inventory every caller, including scheduled jobs and agent configurations. For each script record the old method and path, auth source, expected output, destination, owner, rollback switch and last confirmed effect. Match it to the [legacy route inventory](v7/route-audit.csv) and [7.0 operations](API-REFERENCE.md#operation-directory). Treat an absent operation as a blocker when the caller still needs it.

| Old command families | Replacement or required decision |
| --- | --- |
| tasks, backlog, projects | Use list, show, read projects, create, update, backlog, board, archive and restore. Translate string IDs via the committed migration report or legacyId. Verify zero-based project and type indices. |
| comments, time, work-products | Preserve originals and historical versions. Comments imported as text have no editable comment ID. Use room for new conversations. Reconcile minute totals and reviewed outputs separately. |
| setup, workspaces, sqlite, snapshot, doctor | Use the new host, session and workspace identity, operator commands, backup verification and diagnostics. Never run old SQLite operations on 7.0 data. |
| agents, agent-status, admission, queue-monitors | Use agent/launch, agent/status, agent/capacity, agent/attempts, agent/monitor and agent/controls only on supported hosts. Review pending work manually before dispatch. |
| automation, scheduler, workflow | Review automation and procedures, recreate supported recurring work and test without live sends. Retire unsupported scheduler definitions. |
| acp, tool-servers, github | Reconfigure supported MCP tools and use reviewed GitHub JSON imports. There is no automatic conversion of connector credentials, polling jobs or external tool registrations. |
| prompts, goals, notifications | Review Library instructions and goals. Rebuild personal inbox settings and verify recipients. Keep old prompt history in the archive. |
| summary, usage, sprints | Compare metrics and read-only agent totals against the new definitions. Historical usage and sprint reports remain in 6.4. |

Example ID lookup after migrating tasks into a single workspace follows. Fail on zero or multiple matches.

```sh
vk list | jq -e --arg old 'task_example' \
  '[.data.tasks[] | select(.legacyId==$old) | .id] |
   if length == 1 then .[0] else error("Resolve the source ID") end'
```

Replace old headers and tokens with a fresh 7.0 identity. Compare output schemas before enabling writes. Rehearse repeated requests, denial after access changes, interrupted connections and rollback. Stop the old writer before enabling one new writer. Keep old credentials and secrets out of logs, diffs and issues. For rollback disable the new writer first and reconcile any side effects before resuming 6.4.

```mermaid
flowchart LR
  A[Inventory callers] --> B[Match IDs and operations]
  B --> C{Supported?}
  C -->|No| D[Archive or escalate]
  C -->|Yes| E[Read-only comparison]
  E --> F[Rehearse conflicts and retries]
  F --> G[Switch one writer]
  G --> H[Check output and history]
```

### Finish outstanding 6.4 automation jobs

Before cutover, pause the scheduler and list active jobs on the original host. Let each finish there or cancel it there. Keep the original database and CLI together until you reconcile every outstanding result. If you roll back, stop the 7.0 workers first and review any writes made since the backup before restarting 6.4.

The 6.4 command `vk automation:complete` and MCP tool `complete_automation` posted the result to `/api/automation/{task}/complete`. A task can have several attempts by the same agent. That request cannot identify which attempt produced the result. VERITAS 7 returns HTTP 410 for this retired POST. Older credentials or an unrecognized origin may be rejected before the route is reached. Stop retries. Never send the old result to the latest attempt.

For server chat, keep the original request and the ticket returned by `agent/launch` together. Poll `agent/status` from the same session using the four IDs from the original request and ticket. A queued reply means the server accepted the request for later dispatch. Keep polling that request instead of launching it again. Only the provider assigned by the server returns its result. Review the work separately before changing task status. Mac coding assignments use the local runner and attach their own patch and test output.

### Follow a queued request with vk

Sign in as the owner of a local server in non-team mode. Start the server with `VERITAS_NATIVE_LOOPBACK_CHAT=1`, `VERITAS_HARNESS_URL` set to your local chat completions endpoint and `VERITAS_HARNESS_NAME` set to its model. Use zsh with jq, uuidgen and an absolute `VERITAS_LINK_SESSION` path as in the [CLI guide](CLI-GUIDE.md#start-in-a-private-session). You may need to approve a queued request before it can start. Each run creates a private directory for one request. This example sends a fictional question to the configured **My harness** endpoint. Review its destination before sending. Keep the request file private because it includes your message.

```sh
umask 077
job=$(mktemp -d "${TMPDIR:-/tmp}/vk.XXXXXXXXXX") || return 1
(
set -eo pipefail
cd "$job"
request_id=$(uuidgen | tr '[:upper:]' '[:lower:]')
thread_id=$(uuidgen | tr '[:upper:]' '[:lower:]')
jq -n --arg requestId "$request_id" --arg threadId "$thread_id" '{
  $requestId, $threadId, engine: "My harness", mode: "start",
  messages: [{role: "user", content: "What should we check before changing a product price?"}]
}' > request.json
jq '{action: "preview", engine}' request.json | vk api agent/controls --stdin > preview.json
jq . request.json preview.json
)
```

Review the message and preview. Stop if either is wrong or the preview failed. To send once, run this in the same shell.

```sh
(
set -eo pipefail
cd "$job"
jq -es '.[0] + {previewRevision: .[1].revision, providerRevision: .[1].providerRevision}' request.json preview.json > launch.json
vk api agent/launch --stdin < launch.json > ticket.json
jq -es '.[0] as $r | .[1] | {requestId: $r.requestId, threadId: $r.threadId, queueId, attemptId}' launch.json ticket.json > pending.json
vk api agent/status --stdin < pending.json
)
```

If the status is `queued`, wait at least `retryAfterMs` before running `vk api agent/status --stdin < "$job/pending.json"` again. The server has reserved both IDs. A poll can go straight to `completed` if the job finishes before you see `running`. Verify the queue, attempt and thread IDs stay the same. A server restart can interrupt running work. Check the original ticket before deciding whether to submit a new request. To cancel pending work use `vk api agent/cancel --stdin < "$job/pending.json"`.

The same ticket format applies to `start`, `follow-up`, `resume`, `fork` and `acp`. Supply the intended thread ID for ongoing conversations. The server records the mode on the ticket and sends the supplied messages to its configured chat endpoint. Selecting `acp` here does not start a local coding agent or restore a provider session.

## Follow a local task attempt

On macOS, follow the [native Rex viewer setup](../crates/veritas-api/src/task/providers/README.md#local-rex-viewer) to enable local read-only status. The integration has passed a simulated terminal rehearsal. Verify your Rex installation separately. To compare the historical standalone behavior, use the [reference Rex qualification procedure](../standalone/README.md#rex-monitor-qualification) with disposable data. Use the same local owner session that submitted the request. Send `{"task":1}` to `POST /api/agent/attempts`. If `rex` is true, use the current attempt’s `ref` in the following request. Replace `task`, `ref` and `session` with your own values.

```sh
printf '%s' '{"task":1,"ref":"CURRENT_REF","session":"session:SESSION_UUID"}' | vk api agent/monitor --stdin
```

The response identifies the new Rex window and block. A stale attempt, invalid Rex session or duplicate viewer returns 409. An expired VERITAS session returns 401. Team and remote requests return 403. The viewer cannot launch or approve work.

## Bookmarks from 6.4

Each link opens the original 6.4 instructions. For 7.0, see the [migration guide](MIGRATION.md) and [script migration examples](API-WORKFLOWS.md#port-an-existing-64-script).

<a name="authentication"></a>
<a name="typescript-interfaces"></a>
<a name="error-responses"></a>
<a name="websocket-events"></a>

**Requests in 6.4** · [Authentication](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-WORKFLOWS.md#authentication) · [TypeScript Interfaces](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-WORKFLOWS.md#typescript-interfaces) · [Error Responses](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-WORKFLOWS.md#error-responses) · [WebSocket Events](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-WORKFLOWS.md#websocket-events)

<a name="workflow-crud"></a>
<a name="workflow-runs"></a>
<a name="task-dependencies"></a>
<a name="crash-recovery-checkpointing"></a>
<a name="gate-operations"></a>

**Workflows in 6.4** · [Workflow CRUD](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-WORKFLOWS.md#workflow-crud) · [Workflow Runs](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-WORKFLOWS.md#workflow-runs) · [Task Dependencies](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-WORKFLOWS.md#task-dependencies) · [Crash-Recovery Checkpointing](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-WORKFLOWS.md#crash-recovery-checkpointing) · [Gate Operations](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-WORKFLOWS.md#gate-operations)

<a name="agent-filter"></a>
<a name="observational-memory"></a>
<a name="sandbox-policies"></a>
<a name="tool-policies"></a>

**Agents in 6.4** · [Agent Filter](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-WORKFLOWS.md#agent-filter) · [Observational Memory](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-WORKFLOWS.md#observational-memory) · [Sandbox Policies](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-WORKFLOWS.md#sandbox-policies) · [Tool Policies](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-WORKFLOWS.md#tool-policies)
