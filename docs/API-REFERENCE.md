# VERITAS 7 server API

The tables describe the VERITAS 7 reference contract under `/api/`. For the native preview, check the [route comparison](v7/rust/routes.json) for observed differences and outstanding checks. Start with the [CLI](CLI-GUIDE.md) and [worked requests and 6.4 script migration](API-WORKFLOWS.md). The standalone [HTTP handler](../standalone/server.js) and [transaction code](../standalone/store.js) are available for comparison. The [6.4 contract](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md) applies only to existing 6.4 installations.

## Authentication

Connect to `http://127.0.0.1:7030` or the configured private HTTPS origin. Send the exact Origin and application/json for POST. Login takes username and password and returns the actor plus an HTTP-only session cookie. Preserve that cookie privately. Read state for the workspace ID and current account. For session requests, include `X-Veritas-User` with the actor and `X-Veritas-Workspace` with the workspace. The read-only bearer token accepted by agent/summary cannot authorize board writes.

For separate local clients, leave out the cookie. Send only the header for the client’s role along with the required request headers. A [reader](v7/CONNECTION-READER.md) uses `X-Veritas-Reader`. A [caller or subscriber](v7/CONNECTION-CALLER.md) uses `X-Veritas-Caller`. A [brief worker](v7/CONNECTION-CALLER.md#check-a-brief) uses `X-Veritas-Worker`. A [reviewer](v7/examples/README.md#connect-a-local-reviewer) uses `X-Veritas-Reviewer`. Keep each code private.

An app on another computer uses `X-Veritas-Caller` with a lasting key at a [separate HTTPS address](v7/HOSTED-APPS.md). That address answers only the named `/api/connections/caller/v1/` actions.

Setup, join and recovery can return sensitive recovery material. Store it privately before continuing. A team invitation may return accepted without a session. Sign in after acceptance. Password changes revoke older sessions and issue a replacement. A response containing login=true requires authentication even if the HTTP status is 200.

An owner or admin can request a token with `POST /api/issueToken`. Send `label` and the latest `revision` from state. The request also accepts `version`, `workspace` and `workspaceId`. Any other field returns HTTP 400 before issuance. A client that previously requested device control, task edits or review rights must stop and report the unsupported operation. Do not retry with a broader user credential.

## Workspace writes

POST `/api/workspace` with one action and the workspace UUID. Resource reads take action `read` and a resource key. They return workspace, revision, version, resource and data. Mutations additionally require the current integer board revision, current integer account version and a fresh UUID in mutation. Use a single snapshot for all three identity and version values.

| Action | Extra fields |
| --- | --- |
| preview-plan | `task` ID only, in addition to the workspace and action. This read needs no mutation UUID or versions. |
| apply-plan | `task`, accepted `edition` and a nonempty `selected` array of choice `key` values. |
| undo-plan | `task` and the application UUID in `receipt`. |
| initialize | Owner of an uninitialized installation supplies a project name and optional type name. |
| create | title and zero-based project. Optional type index, priority from 0 urgent to 3 low, desc, date in YYYY-MM-DD, checks as strings and backlog as a boolean. |
| archive, restore, backlog, board | Numeric task ID in task. Only active projects are eligible. |
| replace | resource and patch containing only keys from that resource. Each supplied array replaces its previous value in full. Unspecified keys remain. |

Successful writes return revision and version. Read back affected records. A matching mutation replay returns its original receipt. Reusing a UUID with different content or writing stale versions returns 409. Validation and role rules apply inside the existing board transaction. For focused edits prefer [tasks, assignments and links](../standalone/link-contract.js). Use `save` only with a complete browser-compatible snapshot including personal preferences.

```mermaid
sequenceDiagram
  participant A as CLI
  participant S as Workspace
  participant B as Teammate
  A->>S: Read task and revisions
  B->>S: Commit a change
  A->>S: Submit earlier revision
  S-->>A: 409 conflict
  A->>S: Read current record
  Note over A: Compare and resolve
  A->>S: Submit current versions and new UUID
  S-->>A: Committed revision and version
```

## Resource keys

| Resource | Shared fields |
| --- | --- |
| projects | projects, projectInfo, archived, demoIds |
| types | types, order, swatches |
| tasks | tasks |
| goals | goalEvents |
| notes | workNotes |
| gallery | gallery |
| deliveries | deliveries |
| templates | templates, templateArchive |
| procedures | sops |
| actions | actions, removedActions |
| references | resources, resourceArchive |
| automation | helperProfiles |
| messages | messages |

### Project appearance

Run `vk read projects`. Each entry in `data.projectInfo` corresponds to the same index in `data.projects`. An optional `icon` uses a [bundled icon key](../standalone/public/project-icons.js), such as `Flag` or `GitBranch`. Missing icons display as `FolderKanban`. The optional `color` accepts one of 12 case-sensitive names — Blue, Purple, Green, Amber, Rose, Cyan, Indigo, Coral, Teal, Lime, Gold or Slate. Hex values are rejected.

When replacing the projects resource, preserve the rest of the project metadata and array slots. Use the latest workspace, version, revision and a new mutation ID. On a conflict, read the projects again before reapplying the change.

## Operation directory

For local caller actions and subscriptions, the owner can send `command` set to `capabilities` to `POST /api/connections/owner`.

The [machine-readable directory](../standalone/operations.js) lists the server routes. Availability depends on role, deployment and configured tools. Personal browser storage, file pickers and local draft navigation stay on the device.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/operations` | Authenticated API directory and resource keys |
| GET | `/api/state` | Board snapshot, account version, permissions and personal preferences |
| GET | `/api/connections/capabilities` | [Discover change-reader access with `X-Veritas-Connection-Version: 1`](v7/CONNECTION-READER.md) |
| GET | `/api/changes` | [Change feed](features/polling.md). Use cursor or since with an optional limit of 1–200 |
| GET | `/api/personal` | Availability of the offline personal client |
| GET | `/api/agent/summary` | Read-only board totals using a scoped bearer token. Agents find, create and comment on tasks through [`/api/agent/tasks`](v7/AGENT-TOOLS.md#call-it-without-mcp) |
| POST | `/api/reviews` | [Read or participate in a review round](v7/planning/rounds.md) |
| POST | `/api/connections/worker` | [Exchange a worker code for one brief check](v7/CONNECTION-CALLER.md#check-a-brief) |
| POST | `/api/connections/owner` | [Manage local grants and review requests](v7/CONNECTION-CALLER.md) |
| POST | `/api/connections/reviewer` | [Read or answer an invitation with a separate reviewer key](v7/planning/rounds.md#invite-a-local-reviewer) |
| POST | `/api/connections/caller/v1/testReceipt` | [Check a paused workflow or task count connection](v7/CONNECTION-CALLER.md#use-named-actions-locally) |
| POST | `/api/connections/caller/v1/discover` | [Read granted access](v7/CONNECTION-CALLER.md#use-named-actions-locally) |
| POST | `/api/connections/caller/v1/task.create` | [Propose a task](v7/CONNECTION-CALLER.md#use-named-actions-locally) |
| POST | `/api/connections/caller/v1/task.update` | [Propose a task edit](v7/CONNECTION-CALLER.md#use-named-actions-locally) |
| POST | `/api/connections/caller/v1/prd.generate` | [Draft product requirements for owner review](v7/CONNECTION-CALLER.md#draft-product-requirements) |
| POST | `/api/connections/caller/v1/project.summary` | [Read task counts](v7/CONNECTION-CALLER.md#read-task-counts) |
| POST | `/api/connections/caller/v1/brief.review` | [Check a brief](v7/CONNECTION-CALLER.md#check-a-brief) |
| POST | `/api/connections/caller/v1/demo.record` | [Record a demo](v7/CONNECTION-CALLER.md#record-a-demo) |
| POST | `/api/connections/caller/v1/quorum.request` | [Request a quorum review](v7/CONNECTION-CALLER.md#request-a-quorum-review) |
| POST | `/api/connections/caller/v1/guide.generate` | [Generate a tutorial for owner review](v7/CONNECTION-CALLER.md#generate-a-tutorial) |
| POST | `/api/connections/caller/v1/workflow.start` | [Request a saved procedure](v7/CONNECTION-CALLER.md#use-named-actions-locally) |
| POST | `/api/connections/caller/v1/status` | [Read a receipt](v7/CONNECTION-CALLER.md#use-named-actions-locally) |
| POST | `/api/connections/caller/v1/decision` | [Read a decision](v7/CONNECTION-CALLER.md#use-named-actions-locally) |
| POST | `/api/connections/caller/v1/attachment` | [Read an approved file](v7/CONNECTION-CALLER.md#use-named-actions-locally) |
| POST | `/api/connections/caller/v1/attachment.link` | [Request a short-lived download link](v7/CONNECTION-CALLER.md#download-with-an-expiring-link) |
| POST | `/api/connections/caller/v1/attachment.download/{linkId}` | [Download the shared file](v7/CONNECTION-CALLER.md#download-with-an-expiring-link) |
| POST | `/api/connections/caller/v1/cancel` | [Cancel a request](v7/CONNECTION-CALLER.md#use-named-actions-locally) |
| POST | `/api/connections/caller/v1/history` | [List receipts](v7/CONNECTION-CALLER.md#use-named-actions-locally) |
| POST | `/api/connections/caller/v1/next` | [Poll for an event](v7/CONNECTION-CALLER.md#use-named-actions-locally) |
| POST | `/api/connections/caller/v1/ack` | [Confirm or defer delivery](v7/CONNECTION-CALLER.md#use-named-actions-locally) |
| POST | `/api/connections/caller` | [Send a request with an approved caller code](v7/CONNECTION-CALLER.md) |
| POST | `/api/recordings` | [List, save, link, play, seek, export or unlink a team task recording](v7/LOCAL-DEMO-STUDIO.md#attach-a-recording-on-a-team-server) |
| POST | `/api/connections/reader` | [Grant or revoke local change reads as an owner](v7/CONNECTION-READER.md) |
| POST | `/api/setup` | Create the first local account |
| POST | `/api/join` | Accept an invitation |
| POST | `/api/login` | Start a browser session |
| POST | `/api/recover` | Redeem a recovery code and rotate credentials |
| POST | `/api/logout` | Revoke the current session |
| POST | `/api/password` | Rotate credentials and invalidate other sessions |
| POST | `/api/browsers` | List signed-in browsers |
| POST | `/api/revoke-browser` | Revoke a browser by id |
| POST | `/api/invite` | Invite a teammate or resend an invitation |
| POST | `/api/revoke` | Revoke an invitation by id |
| POST | `/api/role` | Change a member role with id, previous and role |
| POST | `/api/remove` | Remove a member by id and previous role |
| POST | `/api/resetMember` | Reset another account by id |
| POST | `/api/issueToken` | Create an agent token with label and revision. Add project, permissions and days for task access |
| POST | `/api/revokeToken` | Revoke an agent token by id and revision |
| POST | `/api/workspace` | Read or replace a shared resource, initialize a board, manage tasks or [preview, apply or undo a plan](#planning-on-a-shared-board) |
| POST | `/api/tasks` | Read or edit title, description and due date |
| POST | `/api/links` | Read, add or remove a typed task relationship |
| POST | `/api/assignments` | Read or change human assignments |
| POST | `/api/save` | Commit a full browser snapshot including preferences |
| POST | `/api/history` | Read task history using task and optional before |
| POST | `/api/migration-receipt` | Check a migration save receipt for this workspace and owner |
| POST | `/api/restore-field` | Restore a previous task field using its journal sequence |
| POST | `/api/activity` | Browse workspace activity |
| POST | `/api/audit` | Read the access and change audit log |
| POST | `/api/metrics` | Read reporting data |
| POST | `/api/backups` | Check automatic backups or verify the latest copy |
| POST | `/api/recurring` | Manage recurring work |
| POST | `/api/workflow/runs` | [Schedule, watch, inspect or decide a saved workflow run](v7/WORKSPACE-CHAT-AND-WORKFLOWS.md#run-or-schedule-a-saved-workflow) |
| POST | `/api/save-inbox` | Persist personal notification state |
| POST | `/api/transfer-settings` | Import or export personal settings |
| POST | `/api/room` | Read, send or acknowledge project and task discussions. A task list request without `before` returns `firstUnread`, the sequence of the first unread reply from another member or `null` when caught up. |
| POST | `/api/squad` | Read recent agent conversations in a project |
| POST | `/api/git` | Attach local Git evidence |
| POST | `/api/defaultAgent` | Select the default agent |
| POST | `/api/pi/check` | Check the local Pi installation |
| POST | `/api/tailscale` | Check host connectivity |
| POST | `/api/agent` | Request a synchronous agent reply |
| POST | `/api/agent/launch` | Submit an agent request |
| POST | `/api/agent/status` | Inspect a request |
| POST | `/api/agent/cancel` | Cancel a request |
| POST | `/api/agent/handoff` | Transfer a request between sessions |
| POST | `/api/agent/attempts` | Read attempts for a task |
| POST | `/api/agent/monitor` | Open a Rex viewer for a local task attempt |
| POST | `/api/agent/capacity` | Inspect agent capacity |
| POST | `/api/agent/controls` | Manage agent admission controls |
| POST | `/api/chat/workspace-models` | Save approved workspace Chat models as owner or admin |
| POST | `/api/chat/oauth` | Start or disconnect the browser’s Google sign-in for Chat |
| POST | `/api/chat/connection` | Connect or disconnect the current session’s personal Chat key |

### Chat connections and workflow runs

Workspace owners and admins can send `revision` from `state.workspaceChatSettings` and `models` as an array of approved model IDs to `chat/workspace-models`. An empty array disables managed Chat. The operator configures the available IDs, endpoint and credentials on the host. If the revision changed, read the settings again before saving.

Use `chat/oauth` with `action` set to `begin` or `disconnect`. Complete the returned Google authorization URL in the browser that started it. Use `chat/connection` with `action` set to `connect` or `disconnect`. Supply `secret` only to connect. Omit `provider` for OpenAI or set it to `gemini`. Keep keys out of command arguments, shell history and logs. The browser’s provider settings offer the same controls.

Call `agent/controls` with `action: "preview"` and the chosen `engine` before submitting managed or personal team Chat. Include the returned `revision` as `previewRevision` and `providerRevision` as returned. Refresh the preview after changing a connection.

Send the current `workspace` to `workflow/runs`. Use `action: "list"` with the workflow UUID in `workflow` for visible receipts. To schedule a manual workflow, send `action: "schedule"` with a new run UUID in `id`, the `workflow` UUID, its current `edition`, a `due` time in Unix milliseconds and the previewed `event` input with a string `title`, number `units` and boolean `ready`. Use `arm` for an eligible task or event watch. Pass the run `id` and its current `revision` to cancel or, as the assigned owner or admin, approve or reject a waiting run. Reuse the original ID and exact input if a schedule response is lost. Read the receipt before trying a different request.

### Record an uncertain workflow outcome

On the Rust server, an owner or administrator can record whether the provider processed a request after VERITAS lost its reply or the reply arrived too late. The reply window closes at the earlier of the run’s one-hour deadline and two minutes after dispatch reservation. Transport timeouts can end the request sooner. First list the runs with `workflow/runs` and check the provider’s receipt against the run. Keep the receipt private. If the evidence is inconclusive, leave the run unchanged.

A cancellation before dispatch ends the run as `cancelled`. After dispatch, the cancellation response can still show `dispatching` with `cancelRequested` set to true. Refresh the run after the connection closes. It becomes `uncertain` even if a reply raced the cancellation. The provider may already have processed the request. A change in model approval, permission or source availability during the request also requires review.

Send `action` set to `reconcile` to `POST /api/workflow/runs` with the current `workspace`, run `id`, `revision`, `outcome` and `evidenceSha256`. Use `processed` or `notProcessed` for the outcome and the 64 lowercase hexadecimal digits of the receipt’s SHA-256 digest for the evidence. VERITAS records the operator’s statement. It cannot verify the provider’s records independently.

The run keeps its `uncertain` status and gains a `reconciliation` record and a history entry. No steps restart and the reserved request still counts against the budget. Repeating the same decision with the same account and original revision returns the saved receipt. A conflicting decision, stale revision or held restore returns 409.

## Errors and recovery

Inspect the HTTP status and JSON error. Correct invalid requests before resubmitting. For 401 check the token or connection code on routes that use them. For a session request, sign in again. For 403 check role and host, for 404 check the selected workspace and record, and for 409 compare current data before any new write. For 507 check both free disk space and the 1 GiB team recording limit. For 413 check [capacity](../standalone/README.md#large-workspaces). For 429 check the message. Ask the owner about exhausted allowances. For a temporary rate limit, wait before retrying and limit the number of attempts. A timeout leaves the outcome unknown. Check history and the original receipt before resubmitting. Never replay side effects such as invitations or launches blindly.

## Earlier integrations

### Review a task before moving it

Read tasks, requirements, current decision and links. Use the browser to obtain any missing human decision. Moving between the board, backlog and archive does not grant approval.

### Team Roster Manifests

Use state for the signed-in directory. Re-enroll identities through [team setup](TEAM-BROWSER.md). Legacy roster files cannot grant roles.

### Workspace Capability Discovery

Read operations and state, then check the workspace role and available engines. A listed route does not grant permission.

### Workspace Execution Trust

Configure allowed providers on the host, review access, and verify queue and approval settings before starting new work. Do not resume older jobs.

### User Feedback (`/api/feedback`)

This 6.4 endpoint is retired here. Preserve reports and create reviewed follow-up tasks where appropriate.

### Decision Audit Trail (`/api/decisions`)

Use activity, task history and access audit for 7.0 events. Preserve original decisions in the restricted archive.

### Behavioral Drift Detection (`/api/drift`)

No automatic mapping. Keep historical baselines and establish new comparisons independently.

### Agent Policy Engine (`/api/policies`)

Review agent controls and host permissions manually. Old policy objects have no direct endpoint.

### Output Evaluation & Scoring (`/api/scoring`)

Keep scoring records and profiles in the source archive. Task acceptance requires a separate review.

### Prompt Template Registry (`/api/prompt-registry`)

Recreate reviewed instructions in the Library. Do not replay prompt usage or restore credentials.

### System Health (`/api/v1/system/health`)

Check authenticated state, connection diagnostics and the owner’s backup status independently. The old route is unavailable.

## Bookmarks from 6.4

Each link opens the original 6.4 instructions. For 7.0, see the [migration guide](MIGRATION.md) and [script migration examples](API-WORKFLOWS.md#port-an-existing-64-script).

<a name="base-urls--environments"></a>
<a name="auth--diagnostics"></a>
<a name="identity--workspaces"></a>
<a name="rate-limits"></a>
<a name="versioning--deprecation"></a>

**Connection in 6.4** · [Base URLs & Environments](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#base-urls--environments) · [Auth & Diagnostics](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#auth--diagnostics) · [Identity & Workspaces](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#identity--workspaces) · [Rate Limits](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#rate-limits) · [Versioning & Deprecation](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#versioning--deprecation)

<a name="common-workflows"></a>
<a name="error-model"></a>
<a name="additional-endpoint-groups"></a>
<a name="websocket"></a>
<a name="external-tracker-introspection"></a>

**Requests in 6.4** · [Common Workflows](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#common-workflows) · [Error Model](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#error-model) · [Additional Endpoint Groups](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#additional-endpoint-groups) · [WebSocket](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#websocket) · [External Tracker Introspection](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#external-tracker-introspection)

<a name="tasks"></a>
<a name="task-subtasks"></a>
<a name="task-comments"></a>
<a name="attachments"></a>
<a name="task-deliverables"></a>
<a name="task-verification"></a>
<a name="task-archive"></a>
<a name="time-tracking"></a>

**Tasks in 6.4** · [Tasks](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#tasks) · [Task Subtasks](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#task-subtasks) · [Task Comments](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#task-comments) · [Attachments](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#attachments) · [Task Deliverables](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#task-deliverables) · [Task Verification](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#task-verification) · [Task Archive](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#task-archive) · [Time Tracking](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#time-tracking)

<a name="agent-permissions"></a>
<a name="agent-routing"></a>
<a name="agent-status"></a>
<a name="chat--squad"></a>
<a name="shared-run-sessions"></a>
<a name="execution-admission"></a>

**Agents in 6.4** · [Agent Permissions](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#agent-permissions) · [Agent Routing](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#agent-routing) · [Agent Status](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#agent-status) · [Chat & Squad](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#chat--squad) · [Shared Run Sessions](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#shared-run-sessions) · [Execution Admission](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#execution-admission)

<a name="run-approvals"></a>
<a name="run-scoped-tool-control-plane"></a>
<a name="run-terminal-control"></a>
<a name="sandbox-policies"></a>
<a name="tool-policies"></a>
<a name="ceremony-requirements-apiceremonies"></a>

**Controls in 6.4** · [Run Approvals](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#run-approvals) · [Run-scoped Tool Control Plane](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#run-scoped-tool-control-plane) · [Run Terminal Control](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#run-terminal-control) · [Sandbox Policies](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#sandbox-policies) · [Tool Policies](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#tool-policies) · [Ceremony Requirements (`/api/ceremonies`)](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#ceremony-requirements-apiceremonies)

<a name="lifecycle-hooks"></a>
<a name="queue-intake-monitors"></a>
<a name="recurring-work-scheduler"></a>
<a name="watcher-continuation-policies"></a>
<a name="durable-goals"></a>

**Automation in 6.4** · [Lifecycle Hooks](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#lifecycle-hooks) · [Queue Intake Monitors](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#queue-intake-monitors) · [Recurring Work Scheduler](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#recurring-work-scheduler) · [Watcher Continuation Policies](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#watcher-continuation-policies) · [Durable Goals](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#durable-goals)

<a name="skill-capability-profiles-apiskillscapabilities"></a>
<a name="skill-security-scanner-apiskillssecurity"></a>
<a name="knowledge-collections"></a>
<a name="shared-resources"></a>
<a name="doc-freshness"></a>

**Skills and resources in 6.4** · [Skill Capability Profiles (`/api/skills/capabilities`)](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#skill-capability-profiles-apiskillscapabilities) · [Skill Security Scanner (`/api/skills/security`)](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#skill-security-scanner-apiskillssecurity) · [Knowledge Collections](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#knowledge-collections) · [Shared Resources](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#shared-resources) · [Doc Freshness](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#doc-freshness)

<a name="error-learning"></a>
<a name="observations"></a>
<a name="reflection-to-memory-promotion"></a>

**Memory in 6.4** · [Error Learning](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#error-learning) · [Observations](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#observations) · [Reflection-to-Memory Promotion](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#reflection-to-memory-promotion)

<a name="analytics"></a>
<a name="audit"></a>
<a name="cost-prediction"></a>
<a name="governance-decision-traces-apigovernancetraces"></a>
<a name="telemetry"></a>
<a name="traces"></a>

**Reporting in 6.4** · [Analytics](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#analytics) · [Audit](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#audit) · [Cost Prediction](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#cost-prediction) · [Governance Decision Traces (`/api/governance/traces`)](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#governance-decision-traces-apigovernancetraces) · [Telemetry](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#telemetry) · [Traces](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#traces)

<a name="configuration"></a>
<a name="settings"></a>
<a name="health"></a>
<a name="maintenance-center-apiv1maintenance"></a>

**Server in 6.4** · [Configuration](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#configuration) · [Settings](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#settings) · [Health](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#health) · [Maintenance Center (`/api/v1/maintenance`)](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/API-REFERENCE.md#maintenance-center-apiv1maintenance)

## Migration receipts and deliveries

An owner can POST the original `workspace` and `mutation` UUIDs to `/api/migration-receipt`. A response of `{"receipt":{"revision":17}}` identifies the committed revision for that mutation. Other writes also have receipts. Check the mutation against the saved import request and compare the imported task IDs with the source inventory. A null receipt requires a separate comparison with the original inventory and current destination. This operation never applies an import.

Read the `deliveries` workspace resource before each transition. Use `replace` with the unchanged history plus one event. The server verifies the submitting account, previous history, allowed transition, selected work products and reviewer. A replay must keep the same mutation and body. See the [manual delivery walkthrough](v7/JOURNEYS.md#review-a-manual-delivery) and [event definitions](../standalone/public/deliveries.js).

For [Team Inbox delivery](v7/JOURNEYS.md#deliver-a-scheduled-report-to-a-teammate), include one item in the preview. Choose another owner, admin or member. Set `inbox` to their account ID, `inboxRole` to their current role, `target` to their username with the leading @ and `channel` to `Team Inbox`. Append an `approve` event and a separate `sent` event. Reuse the approved destination. After a lost response, check the delivery history before retrying. A second send to the same recipient for that task edition is rejected.

### Team recording requests

Send the workspace ID, numeric task ID and action in each authenticated request. Use `{"workspace":"example","task":1,"action":"list"}` to see the available bytes and linked items. Use the same IDs with these actions.

| Action | Additional fields | Result |
| --- | --- | --- |
| save | `type` (video/mp4 or video/webm), `data` (base64 video up to 4 MiB decoded), optional `guide` (matching guide.json object) | SHA-256 video ID and task number |
| link | Destination task in `task`, source task number in `source`, recording `id` and optional `start` matching a guide step time | Recording ID and destination task number. A conflicting link returns 409. |
| play or export | `id` from the list | Media type and base64 bytes |
| seek | `id` | Checks current access before the player seeks in its downloaded copy |
| unlink | `id` | Removes only this link and deletes the video after the last link goes away |

Only owners, admins and members can save, link or unlink. You can save the same video again to add a guide to a link without one. Omitting an existing guide keeps it. Replacing it with a different guide returns 409. Keep the original while you compare the guides. If the response is lost, list the task again before retrying. A repeated save of the same file and guide leaves one link. No operation changes the approval state.

### Planning on a shared board

POST to `/api/workspace` with `preview-plan`, `apply-plan` or `undo-plan` as the action. The body is the same JSON used by [vk](CLI-GUIDE.md#preview-apply-and-undo-a-shared-plan). Preview returns the brief edition, decision, progress, choices and applied receipts. Read `summary.rows` for the proposed work and its proof, `summary.stages` for tasks that can start together and `summary.openDecision` for the question and who can answer it. A missing baseline is `null`. The whole summary is `null` until you save a brief. Preview only works on an active board task. A backlog task, archived task or task in an archived project returns 404. Check `canApply` and each receipt’s `canUndo` flag. A receipt explains a discussion block in `reason`. Other unavailable undo actions may have a null reason. Apply and undo use the account and workspace revisions. Read again after a successful write to see the result. A viewer can preview but cannot apply or undo work. Conflicting changes return HTTP 409.

### Preview an agent invitation

Use `POST /api/reviews` as the assigned reviewer. Both agent modes require a result and 1–200 checks. For an agent panel send `command` set to `preview`, the workspace ID, `apiVersion` 1, the task number, current workspace revision in `revision`, previous round ID in `previous` (null for the first round), question, deadline in Unix milliseconds and mode. Use `advice` with empty `seats` for advice alone. Use `result` with two eligible human IDs in `seats` to check a result.

Set `panel.ids` to the selected profile IDs from `read`, `panel.required` to the required subset, `panel.minimum` to the minimum response count and `panel.diversity` to `identity`, `operator`, `model` or `both`. Choose 1–12 distinct reviewer identities. Every required ID must be in the panel. For advice only, set `panel.omitResult` to `true` to share the question and checks without the result text. Display the returned profiles, question, checks, result and deadline to the reviewer. Preview grants no access. After confirmation repeat the request with `command` set to `open` and the returned `consent` value. If the request conflicts, read the round again before previewing. A human-only round uses `open` without a panel or consent value.
