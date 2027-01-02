# VERITAS from Digital Meld

The [release plan](../docs/v7/rust/README.md) requires a Rust server and workers before 7.0 ships. This folder currently contains the Node reference implementation.

Verifiable Execution, Reasoning, Intelligence, Task Automation & Strategy · [Digital Meld](https://digitalmeld.io)

[![Version](https://img.shields.io/badge/version-7.0.0-blue.svg)](../CHANGELOG.md) [Support Q&A](https://github.com/BradGroux/veritas-kanban/discussions/categories/q-a) · [First project and settings guide](GUIDE.md) · [Capacity test plan](CAPACITY.md) · [Agent skill recommendations](docs/agent-skills.md)

This standalone application has its own Node server, SQLite database, browser client and tests. The visual baseline is the approved Veritas design prototype. There are no runtime dependencies on the prototype, the existing web app or the existing Mac app. A new board includes a starter project and templates. It starts with no tasks. VERITAS imports no accounts or work automatically.

## Selection and emphasis

Use checkboxes for checklist completion and switches for settings. Use surface fills and text weight for selection. Keep keyboard focus rings visible. Never highlight an edge of an icon, navigation item, task row, notice or card. Keep project glyphs centered on a flat color fill. Neutral dividers can separate panes.

## Run locally

Use Node.js 24 or newer and npm in this folder.

```sh
npm ci
npm start
```

Open [Veritas](http://127.0.0.1:7030) and choose how to work.

- [Open personal board](http://127.0.0.1:7030/?personal) skips account setup. Tasks, preferences and conversations stay in IndexedDB for this browser profile and address. Open it once with the local server running. Settings → Access shows when the browser can reopen the bookmarked personal board offline. The cache holds the app files only. If the browser blocks offline storage or evicts the cache, start the local server to reopen the board. Anyone using the same browser profile can access it. Clearing site data deletes it. Server backups exclude browser-only work.
- For a password-protected local workspace, create the first owner on the host computer and keep the single-use recovery key offline. Sign out under Settings → Access. An uninitialized workspace is available to the first local user, so finish setup before sharing the host.
- Select your name in the sidebar or Switch workspace in Settings → Access. Finish saving and clear unsent chat before switching. Enter only the private team hostname supplied by your operator. Opening a different workspace does not sign you out of the current one or transfer your work. Team installations have no personal board entry.

Select the VERITAS wordmark to open About without leaving the current form. Select the Lady Justice icon in the sidebar to collapse or expand navigation. To explore the board, select Demo Projects. Loading examples adds them to the shared workspace. To try examples separately, start a second instance with a separate data path and port.

```sh
PORT=7031 VERITAS_DATA="$HOME/veritas-sandbox" npm start
```

## Small teams

- On an enrolled team server, the owner or an admin verifies the recipient directly, then uses Settings → People → New invitation. Reserve a unique username and choose Member, Reviewer or Read-only. This creates a pending identity in that workspace before the person has a password. Choose Copy link and send it privately to the verified person. The page warns when the link only works on your computer. No public registration or email is needed.
- The link opens the join page with the username and code filled in. In the Mac app, connect to the team, choose Join workspace and enter them. New users add a display name and a new password. Save the recovery key and sign in separately. Existing members can accept with their existing username, password and current role. Their account and password stay the same. Removed users cannot rejoin with the old identity.
- Invitations expire after 24 hours. Use Replace link to stop the old link and share its replacement privately. Revoke cancels a pending invitation. An accepted invitation shows the acceptance time. Manage the account under People after acceptance. Revoke any older team invitations without a reserved username and issue verified invitations.
- On a local installation without team enrollment, invitations use the original local flow. Recipients choose their username and start as Members. Personal browser boards have no sign-in or invitations.
- Each account has a permanent ID. Display names can change. Everyone can see all projects. Members edit tasks, participate in discussions and review work. Admins can also issue and revoke invitations. The sole Owner controls role changes, recovery and removal. Confirm each role change or removal under Settings → People.
- Reviewers can post comments and board messages and decide active tasks assigned to them for review. Read-only users can view shared work and keep personal preferences. Account roles are separate from agent access.
- Forgot password accepts the username and recovery key. It replaces the key and signs out existing sessions. There is no email recovery. If the owner loses their key, the host operator can run `node server.js reset username` from this directory with the same data path. This revokes sessions and disables the previous password immediately. Deliver the resulting key privately.
- Settings → Access → Browser sessions shows the browser family, platform, last activity and expiry. Confirm End session to sign out a single browser. Members can manage their own sessions. Admins can also end sessions for members, reviewers and viewers. The owner can manage all sessions. Use Sign out for this browser.
- Settings → Access → Change password keeps the current browser signed in and signs out other sessions. The owner can remove another member under People. Removal preserves previous authorship and disables sign-in and recovery for that ID. Sessions expire after 24 hours without activity or 14 days from login. Board refresh, presence and automatic agent status checks do not count as activity.
- In the password-protected local app, Settings → Access → Check Tailscale reads the host status and checks for a route targeting the personal port. Keep this port private.

### Separate team installation

Use a dedicated data directory and port per team server. Never proxy the personal instance. The commands below are for a host operator preparing an approved team installation. Replace the example private DNS name, workspace name and owner username. Keep the server stopped until enrollment completes.

```sh
export VERITAS_DATA="$HOME/veritas-studio"
export PORT=7031
node workspace.js plan-team "$VERITAS_DATA" machine.example.ts.net Studio samlee
```

Check the returned directory, host, name, owner and workspace ID. Planning reserves the future owner ID in an empty database with no accounts or keys. Repeat the plan for an older unfinished installation to reserve its ID. Confirmation inserts only the owner and audit record in one exclusive transaction. Repeating the same plan returns the same ID. The server refuses to run an unfinished team. To confirm, replace WORKSPACE_ID with the returned ID.

```sh
node workspace.js enroll-team "$VERITAS_DATA" machine.example.ts.net Studio samlee WORKSPACE_ID
npm start
```

If two operators confirm the same plan, only one receives a key file path. If you see `already enrolled`, check with the other operator before resetting access. If the database is busy, wait for the first command to finish and repeat the same confirmation.

The command records the empty state before enrollment and prints a path to a private single-use key file. Empty snapshots are evidence only. If interrupted, repeat the plan and enrollment with the same arguments. The owner and audit record commit before the key file is written. If setup stops after that commit, the next enrollment reports `already enrolled`. If the original key is missing or the write failed, correct the storage problem, stop the server and run `node server.js reset samlee` with the same `VERITAS_DATA` and the actual owner username. Use the new reset file and discard any incomplete enrollment file. Do not create another workspace. Select Forgot password on loopback and enter the username, key from the file and a new password. Save the replacement key offline and remove the spent file. Verify the owner and workspace before inviting anyone.

Remote access requires separate approval and a private HTTPS proxy to this team port. Stop the local team process before setting `VERITAS_TEAM_HOST` to the exact planned hostname. With the same data path and port, `node server.js check-tailnet` reads host and Serve status. The proxy must preserve Host, Origin and WebSocket upgrades and set X-Forwarded-Proto to https. Start with `npm start` only when ready. Verify login and logout on an authorized second device. No commands above enable Serve or Funnel. The app listens on loopback. Team accounts cannot operate the host or use personal model connections.

## Chat

Open **Chat** at the top right. On a personal board the button is **Ask AI**. Chat appears beside the board in a wide window. In a smaller window it can fill the work area. Escape minimizes it. Enter sends and Shift+Enter inserts a line break. Opening Chat from a task links that task by ID. Draft text stays in this tab when you close or minimize the panel. Switching between private and shared conversations keeps separate drafts. Refreshing restores unsent text in the same tab. Check the conversation and selected agent before sending.

- **Ask AI** stores conversations for this account or browser profile. Board tools summarize work, identify blockers and build editable SOP drafts. History lists conversations for the selected project or workspace. A linked task narrows the context to that task and the project description.
- **Team chat** shares messages with all signed-in workspace members, including viewers. Viewers have read access only. Each project has its own conversation and unread count. Outside a project, Team chat opens the workspace conversation. You can also search for “Team chat” with Command+K or Control+K. Follow a task link from a message to open that task. A personal board has no shared conversation.
- **Task chat** is the same shared conversation narrowed to one task. Open it from the task.
- Existing Inbox discussions remain available separately. Private agent prompts do not include shared messages. Workspace operators with database or backup access can read saved content.

In **Ask AI**, select a provider and expand the preview above the message. A local server shows the ordered messages, including saved instructions. Mac Personal Board shows the prompt with the selected skill. If the server settings change after preview, review the updated instructions before trying again. Opening the preview sends nothing to the provider.

Linked context includes only the selected task and its project summary. VERITAS omits repository and runbook fields and withholds automatic fields that look like local file paths or credentials. Review the content before sending. The filter cannot identify every secret, and your messages, earlier replies, saved instructions and skills pass through as written.

Open Chat on a task or use `#task/1?tab=chat` with its numeric ID. Next and Previous switch the linked conversation. Drafts and scroll positions stay in the open browser session. Each task has its own unread count. Reading a task leaves siblings unread. The project conversation still includes all linked messages, and reaching its bottom marks the full feed read. Task threads share the project audience. Detach the task to write to the whole board.

Each shared send has a request ID. Retry uses the same ID if the acknowledgement is lost. A matching live message also confirms delivery. A reopened conversation fetches the latest 50 messages. Use Earlier messages to page back. Read positions advance per member and conversation at the bottom of the log. These writes leave the task revision unchanged. The personal JSON download excludes team chat. The operator backup contains all board messages and read positions.

For optional agent replies, configure a loopback OpenAI-compatible endpoint, then select the provider in Ask AI. The selected provider receives board context and recent conversation text. The app requests plain text replies and does not run commands returned by an agent.

```sh
VERITAS_MODEL_URL=http://127.0.0.1:8080/v1/chat/completions VERITAS_MODEL_NAME=local npm start
```

A second endpoint uses VERITAS_HARNESS_URL and VERITAS_HARNESS_NAME. Optional VERITAS_MODEL_TOKEN and VERITAS_HARNESS_TOKEN stay on the server. No model is bundled.

In a task, open Run to inspect the selected text provider and prepare a private draft. Sending the draft to a provider starts a session. Results shows one reply at a time for this browser session. Recording a check shares the note with the workspace. Keep private information out of the note.

### Waiting for a local agent

Chat sends one request at a time for the personal server owner. Up to 20 additional messages can wait across threads. Reopen the conversation in the same session to check progress. Cancel removes waiting work or stops listening for the active reply. A provider may still finish processing a request it received. After a restart Veritas resumes waiting work only for the same owner session, endpoint and model. Check interrupted work before sending again.

For a task-linked chat, Board, List and Run show the local owner a short reference for the latest attempt. The human owner and reviewer stay separate. Queued means the task is reserved, Working means the provider request has started, and Waiting means the response has started but its body is still arriving. Expired indicates a deadline or interruption at restart. Released means the attempt finished, failed or was cancelled. Open Chat for the outcome. The reference grants no control over the attempt.

Only one queued or running turn can reserve a task across all owner sessions and threads. Finish or cancel it before archiving the task, moving it to another project or placing it in the backlog. A saved board cannot renew or release the reservation. The server checks the saved task and thread when accepting a request and again before dispatch and completion.

On a local host, open the same task in another signed-in owner browser and choose More → Run → Request control. Compare the browser references before accepting. Requests expire after one minute. The requester can cancel and the holder can deny. Accept and restart moves control to one requester and resends the saved input to the same configured agent. The original provider may still process its copy, but only the replacement attempt can deliver a reply. Open the linked Chat to see it. No shared workspace execution is enabled.

If the holder is disconnected, after 30 seconds the requesting owner can choose Holder disconnected? → Stop and release. This cancels the reservation without sending anything. Check the provider before retrying. Run shows the latest 12 transfer records, including unresolved requests. The private queue retains outcomes and browser references across sign-out without keeping an active session credential in the audit.

Keep admission.sqlite private alongside the workspace database. It holds pending message text and context, clears the input on terminal transitions and retains replies for reconnecting clients until session cleanup. The workspace backup excludes this operational queue. It includes saved chat history. Restoring a workspace never submits an old prompt.

The browser saves the message first, then posts a request ID, thread ID, engine and messages to /api/agent/launch. A 201 response with status queued includes queueId, attemptId, limitingScopes and retryAfterMs. Poll /api/agent/status with the same request and thread IDs. Include both returned IDs for /api/agent/cancel. A lost launch response can be checked by request and thread without launching again. The original /api/agent route waits for a reply and returns the existing reply object. All routes require local owner access. These requests never run task commands.

### Reconnect and client compatibility

During a connection loss, Chat shows **Reconnecting** with the last confirmed queue or attempt ID. Wait for the next status check. A queued request keeps its queue ID until the server confirms work has begun. A restart interrupts running work and resumes eligible waiting requests. Check the outcome before resending.

The standalone web server accepts both browser contracts. Earlier clients send only `engine` and `messages` to `/api/agent` and receive `{ reply }`. They cannot look up an uncertain submission without a request ID. Avoid automatically retrying a one-shot request after a disconnect. Current clients use the launch and status routes above. Repeating an identical launch with the same IDs in the same session returns the recorded state. Changing the message under the same request ID returns a conflict.

For a browser rollback, let outstanding work finish or cancel it first. Keep the server and its data directory in place. Reload the previous standalone browser assets, check saved conversations, then send a test message. Return to the current assets the same way. Downgrading a database or replaying a pending turn is outside this procedure.

The dispatcher binds each provider callback to the original queue ID, attempt ID, agent and revision. A reply-only provider does not need to supply these fields. A completion with missing or stale identity is rejected internally. There is no public completion endpoint.

## Storage and limits

The server uses .data by default. Settings → System downloads a partial personal JSON copy. Its manifest lists omissions and it cannot restore the server.

### Recover a personal board

1. Wait for saving to finish. In **Settings → Personal → Backups**, choose **Download personal backup**. Save the file in private storage outside this browser or app. The file is unencrypted. Keep it away from public repositories, tickets and chats.
2. Choose **Check a backup** and select the saved `.json` or `.vkbackup` file. Review the date and counts for projects, tasks, history and recordings. A checksum catches accidental changes. Only restore a file you trust. A download request alone cannot prove the file was saved.
3. Use a fresh browser profile or a new personal installation. Open the personal board once and allow the app to finish preparing offline access. Before changing anything, open the same settings, check the file and choose **Restore on this fresh board**. If someone edits the destination after preview, start again on a fresh board.
4. After reload, check every project including Archive and Backlog. Compare task history, dependencies, source files, conversations, Library versions and preferences. Play the recordings, review paused schedules and test offline reopening. The original and restored boards are independent. Keep the original until the restored copy is verified.

Version 1 stores the personal board and journal as JSON. Version 2 bundles recordings with the JSON. Restore recordings in a browser with Web Locks support. The 128 MiB limit applies to compact JSON. The backup can include an unfinished new task. Other unsaved forms, device preferences, retry receipts and the offline app cache stay on the old device. Restore creates a new workspace ID while preserving the owner and task IDs. If the file is incomplete, too large or rejected, keep the original profile intact. **Download my copy**, settings exports and server backups use different formats. For earlier versions follow the [6.4 migration guide](../docs/MIGRATION.md).

If **Browser storage is full** appears, keep the tab open. Free space without clearing this site’s data, then choose **Retry**. Reconnecting to the network cannot free local storage.

If **Personal storage closed** appears, copy unsaved edits before reloading. In **Changes not saved**, choose **Download my copy** to keep a private reference. This file cannot restore the board. If the board is missing after reload, restore your last checked personal backup on a fresh board and reapply newer edits from the reference copy. If the browser also removed the offline app, reopen the same address while connected first.

### Back up and recover a used workspace

Run these commands from this application directory. Use the installation's VERITAS_DATA setting when the source is outside .data. Choose new paths for both the file and recovery directory. Keep backups private. They contain shared work, account identities, every member’s saved preferences, procedure drafts, private chats and workspace audit records. They can also contain private review replies, connection requests and recordings. Unsaved forms in browser storage stay on that device. Save or copy those edits before moving to another browser or server. Anyone who can read the file can read those contents.

```sh
node workspace.js backup "$HOME/veritas-backup.json"
node workspace.js verify "$HOME/veritas-backup.json"
node workspace.js restore "$HOME/veritas-backup.json" "$HOME/veritas-recovered"
```

Pause writes during backup so private reviews, connections and recording files stay in step with the main database. Backup reads that database in a consistent SQLite transaction, including committed changes in the write-ahead log. The manifest records counts, format, a SHA-256 checksum and exclusions. Protect the source of the file separately. The checksum detects accidental changes. Sessions, invitations, password and recovery hashes, model credentials and environment settings are excluded. This format works with the standalone web database only. Unknown schema versions and extra tables are refused.

Verify checks the standalone backup file without opening the database or creating a recovery directory. Compare the reported counts with the expected projects, attachments (including archived files), saved procedure drafts, private conversations and active schedules. The script counts saved procedure drafts in `inventory.privateDrafts` and schedules that recovery will pause in `inventory.schedulesToPause`. Check `inventory.privateReviews` and `inventory.connectionRequests` for saved review rounds and connection jobs. Verify prints counts and manifest details without revealing file names or message contents. Always perform a trial restore before switching.

To count the audit entries in the snapshot, add `counts.audit`, `counts.pending`, `inventory.historyEntries` and `inventory.boardMessages` from verify. The first two count access and workspace records. The last two count task changes and shared messages. After owner recovery, open **Settings → Access → Audit log** and check a known event from each category in use. Expect additional entries for the restore, operator reset and subsequent account activity.

Restore requires an unused directory. It verifies the manifest and compares the imported data before committing it. Then it reopens the database read-only and checks integrity, foreign keys, all restored content, the new audit entry and the owner identity. It also verifies that credentials, invitations, sessions and agent tokens are absent. Only then does it remove the `.restoring` marker. Schedules and active connection policies start paused. Review each one before resuming it. Jobs that were running now show as `uncertain`. Check what happened at the destination before retrying. All accounts are locked. The original owner keeps their role, and other eligible users start as viewers after re-enrollment. Removed users remain disabled. Check the owner username printed by restore against the expected operator. If a recovery fails, keep the original directory intact and retry into another new path. Never remove a .restoring marker to force startup.

Check any task previously approved by a teammate. The decision and evidence remain in History. The restored board treats that approval as historical and clears pending review notices for viewers. Reassign the review to an eligible teammate and request a fresh decision.

Run the following with the actual owner username. Reset prints the path to a private key file. Read it privately and delete the file after use. Leave remote access off during verification.

```sh
export VERITAS_DATA="$HOME/veritas-recovered"
unset VERITAS_TEAM_HOST
node server.js reset owner_username
PORT=7031 npm start
```

Open http://127.0.0.1:7031 and choose Forgot password. Enter the new key and a new password, then store the replacement key offline. Check the project list, task and account counts, review history and SOP versions. Before switching installations, stop writes on the old instance and account for changes since the backup. Stop the rehearsal process and start the verified directory on the intended port. Reissue access individually in Settings → People after confirming current membership and permissions. Do not restore stale credentials by starting an old copy of the SQLite files. For rollback, recover the chosen earlier content backup into a separate new directory using this same procedure.

Upgrading an existing unversioned standalone database first saves a private before-v1-*.json content snapshot beside the database while holding a write lock. Version 1 installations save a before-v2 snapshot and invalidate earlier sessions during upgrade. Version 2 installations save a before-v3 snapshot before adding field history. Version 3 installations with accounts save a before-v4 snapshot before adding Board Chat messages and read positions. Older content backups restore with empty board conversations. Existing tasks start with no invented history. Copy the snapshot to protected storage. Startup uses full SQLite synchronization. Access grants and resets require an audit write. During an audit outage, revocations and their pending records commit together. Restart after repairing the outage to deliver pending records. If durable storage itself fails, the access change reports failure and must be retried.

This version is intended for a small trusted team on a single host. The default server limit is 8 MiB per save. See [large workspaces](#large-workspaces). Open screens use authenticated WebSocket revision notices and check for updates every six seconds as a fallback. The browser compares the acknowledged board, pending task edits and a freshly authorized snapshot on a stale write. It retries once automatically for a single compatible change. Appended comments and attachments, watcher and link membership changes, independent checklist updates and unrelated task fields can coexist. A reordered checklist or competing field needs [review](GUIDE.md#review-shared-changes). Selecting a competing work product preserves the current version. Concurrent new tasks can use separate IDs. Queued task changes are checked in order, with fresh mutation IDs for revised requests.

The normal save path still validates access, links, workflow, evidence and review rules. Stale decisions, conflicting timers and changes involving archived tasks can require a fresh action. Backlog planning and restoration recheck the destination. If the queue mixes task changes with unrelated workspace edits, a private draft is already changing, or the browser cannot reconstruct a safe sequence, keep a copy and reload. Conflict review covers task saves in the web app. Other workspace editors, imports, Git evidence and external tools keep their own revision checks.

Workspace saves and authenticated task tool writes check the board revision and account version in the same SQLite transaction as the change. A stale write returns HTTP 409, even if another task changed. For a lost response, retry the identical request with its original mutation ID. After a revision conflict, read again, compare with the original values and confirm any competing edits before submitting a new mutation. Agent summary tokens are read-only. The local dispatcher allows one queued or running agent session per linked task. This reservation still allows human edits.

## Live presence

Settings → People shows Online, Away, Editing or Disconnected for shared accounts. On a project board, hover over a member avatar for its status. The task drawer and editor identify colleagues editing that task. These hints give no editing rights and never lock a task.

Each connected tab checks in every 10 seconds. Hidden tabs and tabs with a minute of inactivity report Away. The host combines active devices for the same account and expires a silent connection after 35 seconds, checked once per second. Busy or suspended browsers may briefly appear disconnected. The server sends account slots and visible task IDs to authenticated subscribers. Task titles and drafts stay out of presence messages. Personal boards do not connect.

## Workspace audit log

On a signed-in workspace, owners and admins can open **Settings → Access → Audit log**. Filter by actor or event type. Refresh log returns to the newest events. Older events loads 25 more. Times use your browser’s time zone. Names and usernames reflect the current directory. The server checks access on every page. Personal boards keep their task history locally.

| Event type | Recorded information |
| --- | --- |
| Access | Account setup, sign-in and sign-out, denied authentication recorded by the server, invitations, membership and role changes, token issuance and revocation, password and recovery events, browser revocation and backup restore |
| Tasks | Creation and updates, task number, revision and changed field names, including archived work. Review decisions appear as field changes. Open the task’s history for details. |
| Workspace | Initialization, profile changes, projects, task order and types, templates, SOPs, actions, goals, agent settings, recurring work, board messages and skill or reference changes |
| Shared messages | Sender, time and destination for workspace, project and task messages |

The log combines existing access records, task history and shared message metadata. New workspace categories start when this version is installed. A single save may change several categories. Related edits in a category can share a row. Short identifiers distinguish invitations, tokens and Library resources. The log omits field values, credentials, message bodies and private chats. Viewing a page, local downloads, private preferences and individual clicks are outside its scope.

The read-only POST endpoint `/api/audit` uses the current session, origin, actor and workspace headers. Send an empty JSON object or supply `category`, `actor` and the previous response’s `before` cursor. A null cursor ends the list. Access revocations waiting for delivery are included. Records stay in SQLite and protected server backups with no automatic purge. Restoring an older backup rolls history back to its snapshot. A database operator can modify these records. They are intended for team accountability and troubleshooting.

## Task history

Open a task. In **History**, select **Activity**. Choose Compare beside a prior title, description, due date, priority, estimate, type, owner or reviewer. Review the author, time, current value and proposed value. Restore field applies a new edit. Cancel or Escape leaves the task as it was. Reopen completed work before changing it. A newer edit requires another comparison. Viewers can inspect history but cannot restore fields.

The browser-only board stores history and receipts in IndexedDB. Each save or field restore writes the board, journal and receipt together. A receipt contains the workspace and request IDs, a digest of the operation and payload, and the committed revision. An identical retry returns that revision even after another edit or a reload. Changing the operation or payload under the same ID returns a conflict. Older boards with only a last request ID cannot verify a retry of that edit. Recheck the current board before submitting a new edit. Personal JSON downloads omit receipts.

On shared boards, SQLite records one journal entry per changed task in the same transaction as the board revision and the request receipt. Archive preserves task identity and history. There is no automatic purge. Erasing browser data removes that profile’s personal board. Server history remains in its database and protected backups. A restored database carries history forward but starts a fresh cursor stream without old mutation receipts.

A helper that uses MCP writes as the signed-in member. To retry after losing
a response, keep the same account, workspace, mutation UUID and original
arguments. For a local agent launch, use the original thread and request
IDs with `agent/status`. A new request ID can start another run. A chat
reply is private until someone puts it on the task. That edit has its own
mutation UUID. A run ticket cannot approve a review.

The journal records which fields changed. Work products, earlier versions,
checklists and attachment contents stay out of the field values. A title
or description can appear in history. The filter hides long strings,
path-like text and common credential markers, but cannot recognize every
secret. Protect the database and its backups accordingly. Archiving a task preserves its history.

For a legacy file-backed workspace, preserve the original files, identifiers
and history with the backup. A directory of task files cannot serve as a
7.0 journal. Follow the [migration runbook](../docs/MIGRATION.md) for a
supported SQLite export. If all you have is the files, keep the source
intact and reconcile each task against a disposable destination. Imported
tasks start a new history. Never replay old requests to recreate it.


New check results include the evidence log position, outcome and, when cited, the same ten-character session reference shown in Results. The full reference stays in the evidence log. Notes and replies stay out of field history. Earlier results are not backfilled.

Field names are allowlisted. Work products, decisions, activity text, procedures, checklist contents and blocker details are omitted from field history. Missing values and withheld values are unavailable for restore. The history filter suppresses long strings and common paths and credential patterns. It cannot recognize every secret. Keep secrets out of task content. The original board, review evidence and operator backups can contain sensitive user text. **Download my copy** omits the field journal. A full personal backup includes it.

### Change API

Use the [server API directory](../docs/API-REFERENCE.md), [vk command line](../docs/CLI-GUIDE.md) and [script migration guide](../docs/API-WORKFLOWS.md). Authenticated workspace and save requests support the configured capacity.

Use an authenticated session in the selected workspace. The browser sends its current user and workspace IDs with JSON writes. POST /api/save and /api/restore-field use the current revision, personal version and a new UUID in `mutation`. Repeat the identical request with the same UUID if the response is lost. Reusing the UUID for different data is rejected. Saving a stale snapshot returns 409. POST /api/history takes `task` and an optional exclusive `before` sequence. The newest 50 changes come first. Restore submits the task, journal sequence and field. The server retrieves the earlier value itself.

GET /api/changes returns the workspace, events, a cursor and a more flag. Each event contains the sequence, board revision, task ID, actor ID, time in epoch milliseconds, kind and changed field names. No task values or private preferences are included. Use `limit` from 1 through 200. Start with an optional inclusive `since` timestamp in ISO format or epoch milliseconds. Continue with `cursor` alone and deduplicate by workspace, stream and sequence. Timestamp lookup finds the first matching sequence, then delivery follows commit order even if the clock moves backward. The same page supports ETag and If-None-Match. A cursor from another installation or a restored database returns 410. Refresh the workspace and restart the feed. All members share visibility of tasks. Each request checks membership again.

Open **Settings → Find settings → Sign-in & recovery → Connection diagnostics** to inspect the sequence in this tab. Expand the panel to start reading. Pause stops the reader while the board keeps syncing. Disconnected means the shared server is unreachable. Resume catches up in order and keeps the latest 100 entries visible. Use Copy position to save the cursor before reloading. Paste it into Resume after cursor and choose Apply cursor to continue after that event. If the position expired, confirm the workspace and choose Read from beginning. Replay only reads the journal.

Browser writes and task field, link and assignment changes from HTTP, CLI and MCP share this journal. Client writes are attributed to the signed-in member. Managed agent attribution remains unverified.

## Linked tasks

Open a task and choose **Task actions → Link task** when another active task exists. Choose **Depends on**, **Related to** or **Verifies**. Follow a link from either task or use its remove button. Removing the link leaves both tasks intact. Archive hides links until both tasks and projects are active again. Duplicating a task starts a separate set of relationships. Open prerequisites prevent moving forward. Complete all visible subtasks before completing the parent.

The [glossary](TERMS.md) defines identities. The [shared schema](link-contract.js) describes version 1. Each task optionally stores outgoing links such as `{"v":1,"kind":"dependsOn","target":2}`. IDs resolve only in the containing workspace. A full-board save that omits links preserves them. An explicit empty list removes outgoing links. Backup and restore carry links with their tasks. The partial JSON download is for inspection.

### Local clients

Use a trusted machine and a server account. The session file contains a full account cookie. Keep it outside the repository and private to your user. For a local connection, unset VERITAS_TEAM_HOST before signing in. Otherwise the client uses the team host over HTTPS. The local address is 127.0.0.1 on PORT, default 7030. The following zsh example reads the password silently. Login consumes standard input and creates the file with owner-only permissions.

```zsh
unset VERITAS_TEAM_HOST
export VERITAS_LINK_SESSION="$(mktemp -d)/session"
read -rs 'vkpassword?Workspace password: '
printf '%s' "$vkpassword" | node link-client.js login samlee
unset vkpassword
node link-client.js list 1
```

For example, if task 1 depends on task 2 and list returned revision 8 and version 5, run `node link-client.js add 1 dependsOn 2 8 5`. The other kinds are `related` and `verifies`. Use `remove` with the same direction and fresh revision and version. A mutation ID is written to stderr. Append that UUID to the identical command to retry a lost response. Run `node link-client.js logout` to revoke the session and delete its file.

For MCP, launch `node link-client.js mcp` in this directory with the same session path and port. It uses stdio and protocol 2025-06-18. The two tools are `list_task_links` and `change_task_link`. The first accepts a numeric task ID as `task`. The second accepts `task`, `action` (add or remove), `link`, `revision`, `version` and a UUID in `mutation`. The adapter supplies the workspace. Connect trusted clients only and review proposed writes.

The corresponding POST endpoint is `/api/links`. Use the signed-in account, matching Origin and X-Veritas-User headers, and JSON with the current workspace ID in `workspace`. For reads include `action` set to `list`. All workspace members can see active tasks. The lookup excludes archived targets and returns no hidden totals. Removed members cannot read the workspace. Viewers cannot write. A stale revision returns 409. History records link changes without target details.

### Task fields

Use the same private session as links. Run `node link-client.js task 1` to read the title, description (`desc`), due date (`date`), revision and account version. Pipe a JSON patch into `node link-client.js edit TASK REVISION VERSION [UUID]` to keep task text out of process arguments. For example, with revision 8 and account version 5, run the following.

```sh
printf '%s' '{"title":"Draft release notes","date":"2027-01-15"}' | node link-client.js edit 1 8 5
```

Use a nonblank title up to 500 characters, a description up to 16,000 characters and a calendar date in YYYY-MM-DD format. An empty string clears the date or description. Omitted fields stay unchanged. Reopen completed tasks in the browser before editing. An unchanged patch is rejected. Retry a lost response with the identical patch, original versions and UUID printed to stderr.

Launch `node link-client.js mcp --tasks` to expose `get_task_fields` and `change_task_fields`. Combine with `--assignments` if needed. Reads take a numeric `task`. Edits also require `patch`, `revision`, `version` and a UUID in `mutation`. For POST `/api/tasks`, include the same headers and workspace as links and set `action` to `list` or `edit`. Only connect a trusted client. Task descriptions may contain private text or instructions from another member.

### Human assignments

With the same session, run `node link-client.js assignments 1` to read task 1, including member UUIDs, roles, revision and account version. Use the current values in `node link-client.js assign TASK REVISION VERSION PATCH [UUID]`. For example, `node link-client.js assign 1 8 5 '{"reviewer":null}'` clears the reviewer. Set owner or reviewer to a member UUID or null. Set watchers to an array of distinct account UUIDs from this workspace or an empty array to clear. Omitted fields stay unchanged. Retry the identical command with the mutation UUID printed to stderr.

Launch `node link-client.js mcp --assignments` to also expose `get_task_assignments` with a numeric task ID in `task` and `change_task_assignments` with `task`, `revision`, `version`, `patch` and `mutation`. For direct POST requests use `/api/assignments` with the same headers and workspace as links and action `list` or `assign`. The executor is read-only here. Changing a person leaves active attempts under the original session's control.

## Verification

In a complete repository checkout, use `npm run test:planned` to run all files in measured order and record a [verification report](../scripts/verify/README.md). The proposed affected set is advisory.

For repeated Chrome cases in a Node test file, use `await browserFor(t)` from `test/browser-fixture.js`. Each call to `newPage()` gets its own profile. Use `newContext()` when several tabs need the same profile. Open additional profiles through the fixture so the test closes them on exit. Only the Chrome process survives between cases, and Node closes it at the end of the file. Use `browserFor(t, webkit)` for a dedicated WebKit run with `TEST_WEBKIT` set. Keep `launch()` from `test/support.js` for process restarts and other cases that need their own Chrome process. Keep the default file isolation enabled.

Run the complete suite when a change affects shared setup or its dependencies are unclear. The [verification measurements](https://github.com/BradGroux/veritas-kanban/issues/2551) separate local browser setup from hosted check times.

Security Gates does not run the browser suite. Use `npm run test:limited` on a busy machine to run the same suite with up to three files at once, matching the release replay. This can reduce browser contention but may take longer. Both commands print an early failure notice to stderr while the remaining files run. Use the final report and exit status to judge the result. Run `npm test` locally with Google Chrome installed and the OpenSSL command available. The private HTTPS test generates a temporary certificate and maps its test hostname to a disposable loopback proxy in Chrome. It exercises sign-in, task saves, WebSocket updates and revocation without activating a network route. Each test uses a disposable local database. For browser comparisons, keep the approved prototype at ../vk-redesign/Veritas.html and run the following.

```sh
WIDTHS=320,390,640,768,1001,1040,1280,1440,1710 npm run visual
```

Open `artifacts/index.html` to compare each screenshot with the prototype. Set `VISUAL_PROTOTYPE` to the HTML file if the design checkout lives elsewhere. Run without `WIDTHS` for the full nine widths in both themes. The test pins the clock, timezone and locale. Activity keeps the disposable member ID so events match their author. Other views use a fixed fictional member ID. The server clock override applies only to this disposable test process.

The [review notes](test/visual-review.js) describe 50 screens with changes at all widths and the desktop sidebar on the remaining six. The [sidebar review](../docs/v7/sidebar-review.csv) tracks all 1,008 pairs. Run `node ../scripts/check-gallery.mjs artifacts` after visual, accessibility and zoom captures to check coverage and results. Each of the 960 reviewed pairs has its own width and theme record. The test compares both renderings in tiles and records a checksum of the pixel pairs wherever the two images differ. A new, changed or missing tile counts at its full area against the 0.05% limit. Narrow layouts through 768 pixels use four-pixel squares and wider layouts use eight. Different screenshot dimensions from the record fail. Views without a record use the raw pixel threshold. Page errors and horizontal overflow always fail.

Keep the original prototype intact. Review raw differences in `artifacts/visual.json` and both images before proposing a change. Run `node test/visual-record.js artifacts > /tmp/proposed-views.json` after a complete capture. Compare individual entries to `test/visual-records.json`, document the reason, and change only reviewed entries. Repeat the entire run independently. Rendering differences across Chrome versions, fonts and operating systems need investigation. Never refresh the records just to clear a failure.

Run `npm run accessibility` for automated axe-core checks on the 92 screen fixtures (including the open New skill menu and populated audit log) and the four account screens. The report in `artifacts/accessibility.json` retains rules that need follow-up. The test checks contrast separately for select text beside the arrow, dashboard text inside the solid center of the ring, and Chat mode labels. An unhandled result fails the run.

Run `npm run zoom` to exercise a disposable Chrome profile with browser zoom set to 200%. The test verifies viewport dimensions and pixel ratio, checks for page overflow, overlapping controls and controls clipped by ancestors, and exercises navigation, settings, task actions and Chat. Results are in `artifacts/zoom.json`. Both checks cover light and dark appearance with reduced motion. Keep automated accessibility checks and keyboard tests in the release review. The [7.0 release decision](https://github.com/BradGroux/veritas-kanban/issues/1950) defers participant comparisons and hands-on VoiceOver testing until after 7.0. Record both as skipped for that decision. Keep separate pilot observations unverified until there is evidence. Visual sign-off remains separate.

The Lucide icon set is covered by LUCIDE-LICENSE.

### Local acceptance walkthrough

Run `WALKTHROUGH_DIR=artifacts/pilot node --test test/walkthrough.test.js` to test personal first use, publication and completion of a launch briefing, pricing approval and a two-profile review of a keyboard focus fix. The personal profile opens the board while connected, waits for the offline shell, then disconnects and stops the disposable server. It completes a title-only task and a pricing review from the SOP starter, reloads offline and checks the saved result. After restarting the server, a separate owner creates an empty workspace. A second account approves the pricing review and asks for changes on the patch before accepting the revision. The test restores a backup to a separate directory and checks the evidence there. It routes browser requests locally and does not configure an agent. The evidence directory receives synthetic screenshots and a manifest containing file hashes, browser version and cumulative timings. No account credentials or recovery codes are captured.

To run the same journey in WebKit as well as Chrome, set `TEST_WEBKIT` to the absolute path of your Playwright WebKit launcher before running the command. The WebKit captures and manifest go in `artifacts/pilot/webkit`. Verify that set separately with `node test/pilot.js artifacts/pilot/webkit`. Both journeys open the original procedure by clicking its button and check that Escape returns keyboard focus to that button.

Use a fresh evidence directory for each build. Run `node test/pilot.js artifacts/pilot` from the matching clean checkout to verify the manifest, the expected network states, cumulative timing order, all twelve PNG screenshots, root JavaScript files, browser assets, package manifests and walkthrough code. A mismatch requires investigation. Retain the source revision and archive hash separately with the release record. The manifest checks consistency and does not authenticate its publisher.

On shared boards, Cards, Compact and List identify the owner, agent and human reviewer. Watching marks tasks you follow. Read-only members see status summaries in place of next checklist steps. Changes to assignments preserve an unsent task comment and its cursor position.

When a reviewer is assigned, send the work to review. Only that account can approve or request changes while assigned. Expand Reviewed work under Activity to see the exact title, description, checklist, procedure version and work product at the time. A shared review requires an assigned reviewer. If the owner is the only active account, they can review an unassigned task unless it requires independent approval. Members can reassign a reviewer. This workflow assumes a trusted team.

Under Results → Approval evidence, filter approvals and requests for changes. Each entry links to the review and the work it covered. Reviewers can include alternatives alongside the rationale. An approval without a note says so. Later decisions link from the older entry and leave its evidence intact. New decisions reference the check history available at review time. Later retries cannot replace those observations. Links use the current workspace and require continued access to the task.

## Appearance and navigation

In Settings → Personal, enable **Use system appearance** to follow device changes. Choosing light or dark explicitly turns off automatic switching. Each account saves its own preference. For early painting the browser remembers the last mode used on this origin, separately for personal and team boards. Another account on the same browser may briefly see that last mode while its own preference loads.

Tab through the collapsed desktop sidebar to reveal each label. On a phone, open Navigation and use Escape to return to its button. Opening and closing navigation keeps unsaved fields intact.

## Projects

Select the project name in the header, choose **Projects** in navigation or press **Alt+P**. Search by name, then use the arrow keys and Enter. Escape closes the picker. Finish an open edit before changing projects.

Open a task and choose **Pin task** in its actions. Your pins appear above the board and in the picker. Moving a task to another project, archiving it or archiving its project clears the pin. Removing a member clears their pins.

Each account remembers its view, owner filter and sidebar preference for each project. Scroll position stays in the current browser, separately for each account, project, view and filter.

When creating or editing a project, expand **Project guide**. A campaign can start with a single instruction such as “Use the approved product photos in the launch folder.” Leave the owner and technical fields blank if they don’t apply.

For a technical project, record the repository, environment, components, dependencies, runbooks and data handling rules. Everyone with workspace access can read these notes. Use shared names or references and keep credentials and private file paths out of the guide.

## Board

Choose **Project options → Use Compact** for shorter cards or **Use Cards** for the full layout. Each project remembers your choice. A blocker takes priority over the first unfinished check. A due date remains visible independently. On phones, choose a stage above the board or choose All.

Drag a card to a column, use Alt+Left or Alt+Right with a card focused, or open the task and change Status in Properties. A rejected move leaves the previous status in place. A refresh failure shows Retry and keeps your open draft.

## List

Choose List for a cross-stage view. Select a column label once for ascending order and again for descending order. Checks sorts by completion fraction, with tasks without a checklist first in ascending order. Equal values retain their original task order. Each account saves its sort choice per project. Owner filters and active selections carry between Board and List.

Open a row and use Previous task or Next task to follow the filtered list. Due dates stay visible as blockers and checklists change.

## Task drawer

On wide screens, the drawer keeps filtered tasks in order on the left. Expand task hides the list. Phones show the task full screen. Previous task and Next task follow the displayed order. Back returns to the task you originally opened. Press Escape to close More or return to the board. Use Tab or the arrow keys to move through the section buttons.

Plan combines the task summary, notes and checks. Use the pencil by a check to rename or reorder it. Changing a check's wording clears its completed state. Chat opens the dock linked to this task. History includes the decisions and the link to field history. More includes Overview, Goals, Run, Handoff and Git. Procedure tasks also offer Workflow. Run prepares work in Chat and Git displays the project's repository and environment.

In Results, expand **Preview HTML** below an attached UTF-8 .html or .htm file, the current HTML work product or a previous HTML version. This local reading view preserves headings, lists, text and tables. It omits original styling, scripts, images and interactions. The sandbox opens on demand and closes when collapsed. Use the file name to download the original attachment. The preview never connects to a development server.

Results separates source files, requested deliverables, versions of the work product and approval evidence. To fulfill a request, explicitly choose a version. A reference upload alone never completes a request. To keep the local workspace small, each source file is limited to 256 KiB and combined file content to approximately 2 MiB per workspace. Source data lives on the task in the board snapshot, separate from version text. Workspace readers can download these files. Personal files stay in the browser. Treat backups and exports as sensitive.

### Task links

Use `/?personal#task/VK-3?tab=work-products` or `/?personal#task/3?tab=progress` for a browser-only board. The server accepts `/task/3` and `/tasks/3` with a tab or mode query and resolves the link after sign-in. Keep the check, attempt, decision and proof parameters from the original link to reopen the selected evidence. Decision numbers identify entries in the task activity log. A historical task identifier requires a matching legacyId in the selected workspace. Opening a link never imports data or grants access.

| Saved section or mode | Opens |
| --- | --- |
| plan, details, progress, observations, dependencies | Plan |
| goals | Goals |
| overview, work | Overview |
| run, agent, access | Run |
| workflow | Workflow for procedure tasks, otherwise Run |
| git, handoff, chat | Git, Handoff or Chat |
| results, attachments, work-products, review, verification, evidence, changes | Results |
| history, timeline, edits, metrics | History |

In Board only mode, Run and Git open Overview. This also applies when Workflow falls back to Run.

Unknown sections fall back to Plan with an explanation. Use `DRAWER_DIR=artifacts/drawer node --test test/drawer.test.js` to capture the local drawer walkthrough.

## Backlog and Archive

Choose **Plan** in Backlog to set an optional whole-point estimate and destination project. The original task opens on the board once the move is confirmed.

Choose **Archive** from the task menu, or select several tasks from Board or List. To recover a task, open **Archive → Restore** or choose **Restore to board** in the archived task menu. Check the original project, deadline and destination before confirming. Files, activity and task ID stay with the task. After an interrupted response, Retry sends the same request. A conflicting edit requires reloading the board.

The recovery period is 30 days from the saved archive time. The server checks its own clock for shared workspaces. Personal boards use the device clock. Older records with no archive time have no deadline. Expiration prevents restoration and retains the record. This app preserves history and offers no permanent task deletion.

### Finding settings

Open Settings → Personal → Find settings or type a control name in Search. A link such as `#settings/maintenance?q=restore` reopens the section and search. Board only filters seven optional sections from the directory and search for this profile. It does not disable any running process or change permissions. The directory includes the planned settings map. Entries marked unavailable have no service in the standalone build.

### Move personal settings

In **Settings → Find settings → Backups & maintenance**, use **Export settings** to save a copy before making changes. Each signed-in person, including a read-only teammate, can update their own preferences. A personal board uses this browser profile. The version 1 JSON file carries light or dark appearance, system appearance, highlight, unread count, Demo Projects and Help visibility, and board defaults. Project-specific views still take precedence.

**Import settings** accepts a complete settings file up to 16 KB. **Reset settings** returns the same choices to their defaults. Review each change and confirm, or press Escape to cancel. To undo a confirmed change, import the settings file you saved earlier. Both operations leave account details, tasks, field history, conversations, product mode and workspace backups alone. **Download my copy** includes workspace data and cannot be imported here.

### Saved modes

Start directly on a board. To change the tools you see, open Settings → Find settings → General or follow `#settings/general`. Board only puts Library and Reports in More and hides Automation, Run and Git shortcuts. Turn it off to return to your previous preset. Chat stays in the header. The mode belongs to your profile in this workspace. It never grants permissions, changes a provider or starts any work.

Restore a saved mode asks for confirmation and accepts a JSON file up to 2 MB with a mode object at the root, `productMode`, `settings.productMode` or `content.productMode`. Only `selectedMode`, `lastSelectedAt` and `dismissedHints` transfer. Supported IDs are `board-only`, `agent-ready`, `solo-coding`, `pm-orchestration`, `qa-review`, `research`, `operations`, `advanced` and `custom`. The two agent presets expose run options. Other specialist presets offer shortcuts in General. Custom retains your existing tools. A hidden settings link can be reopened by switching Board only off on that page.

### Access in Settings

Open Settings → Find settings → Members & API access. Workspaces with multiple accounts or visible agent tokens also show this under Settings → People. Open Compare permissions to check your access alongside another account or an agent token. Choose an action and, for completion or approval, an active task. The preview shows the applicable rule, the scope and any eligible reviewer. It never saves changes. Use the separate settings link to administer access if your role allows it.

Find settings → Members & API access lets owners and admins issue and revoke named, read-only agent tokens. Other members see the member list. Browser-only boards have no agent credentials. Each token lasts 30 days and appears once. Keep it private. A client can send it in the Authorization header as `Bearer <token>` to `GET /api/agent/summary` on the issuing host. The response contains the agent ID and visible task counts in board stage order. Tokens cannot sign in, change settings or subscribe to the workspace stream.

Demoting the issuer below admin, removing them or rotating their account credentials invalidates their tokens. Raising the role again does not reactivate tokens. The version 5 migration takes a before-v5 snapshot of populated version 4 workspaces and adds an agent token table. Backups exclude that table. Reissue access after a restore.

Find settings → General lets the local owner choose a configured default agent for new Ask AI chats. Board tools remains the initial choice. Opening existing conversations keeps manual provider selection. Selecting a provider shares context on Send. Shared team hosts do not run these providers. Role changes in Settings clear the current page and refresh permissions.

### Recurring work

In Settings → Personal → Find settings, search for "recurring work". Schedules and Queue monitors open the same list. Board only hides these entries without stopping existing schedules. Owners and admins can manage the shared list. On a personal board the browser profile manages its own list.

- Scheduled work creates a To do task with no owner or reviewer.
- **Project update draft** creates a task for the person who set up the schedule. Check the figures and up to 20 linked tasks before sharing. The schedule sends nothing to the audience.
- A queue monitor samples the selected project's To do, In progress or In review stage. It posts to Inbox → Discussions for that project when the count reaches the threshold. It rearms after sampling a lower count.
- **Open checklist report** posts the total number of unfinished checklist items and affected tasks. It lists up to eight task numbers with counts. It excludes finished tasks, titles and checklist text.
- Scheduled reports post stage counts in project discussions. Reports and queue monitors use the board as it stood at the start of each check. Archived and backlog tasks do not count.

Each schedule shows its latest result. Open **Earlier results** to see up to 29 previous runs, skips or pauses caused by access changes. Dates use the time zone you chose.

Choose the time zone for the first run. UTC is the default. Leave the first run empty to start at the next check. The preview shows up to three runs in the selected zone. The saved list uses the same time zone for the next run, last run and receipt. Hourly schedules repeat every 60 minutes. Daily and weekly schedules keep the local time. If clocks advance past it, that run moves forward by the clock change. If a time occurs twice, only the first counts.

The server checks at startup and every 15 seconds. A personal board checks when open and visible. After an outage, run once or skip work at least a minute late. You can skip a task while the last one is open, set a last day and limit the number of runs. Only completed schedule actions use the limit. These schedules do not send external messages or call models.

Turn off a schedule to pause it. A paused schedule can be removed. Resuming skips missed intervals and attributes future activity to the person resuming the schedule. A project found archived during a check pauses its schedules. Removing or demoting an admin pauses their schedules. A restored backup starts with all schedules paused.

## Search and commands

Use **Ctrl+K** or **⌘K** to search the board. Combine words in any order from the task ID, title, description, project, type, labels, modules and current next step. Blockers take precedence over unfinished checks. Search also matches checklist steps, task comments, the current work product, attachment names and Library entries. Archived work, system activity and private chats stay out of these results. Search also accepts former settings names.

Use the arrow keys to move through results, Enter to run one selection and Escape to go back. Try “create task”, “list view” or “change theme”. Shared searches check access again before opening a result. Personal search runs against the browser board even offline.

## Task notifications

In a shared workspace, use Mention in task Activity or type @username in a comment or linked task chat. **Inbox** in the sidebar shows mentions, reviews and updates with an unread count. On a phone or narrow window, the bell at the top shows the same count. Open an alert from either and use Back to return to your previous task and section. Use the checkmark to mark an alert read or the curved arrow to mark it unread. Retry a failed save from the warning. Each task has one alert showing the latest reason, without a message excerpt. Your own edits do not alert you.

Use task Overview to manage watchers or mute that task for yourself. Settings → Notifications controls delivery for mentions, assignments and updates. Hiding the sidebar count leaves delivery unchanged.

## Inbox activity

Open Inbox → Activity to see the newest task changes first. Select an actor to filter the list. Older changes and Newer changes move by 25 entries. When two changes share a timestamp the higher journal sequence comes first. Opening a task and returning with Back keeps the actor and page. Reset returns to the newest changes for everyone.

The feed omits archived tasks and archived projects. It shows current titles, the originating account, time and changed field names. Use the task’s own Activity for details. Scheduled creations show System with the account responsible for the schedule. Agent is reserved for agent-originated journal records. Agent tokens are still read-only. Older records without a known source are marked Account.

SQLite schema 8 adds a browser label to sessions. Schema 9 binds team invitations to a reserved identity and role. Both take a snapshot before upgrading a populated database from the immediately preceding schema. Live sessions and pending invitations remain excluded from backups.

SQLite schema version 7 adds task read positions and keeps the earlier project markers. Upgrading a populated version 6 database saves a before-v7 snapshot.

SQLite schema version 6 adds journal origin and a time index. A populated version 5 database gets a before-v6 snapshot during upgrade. The original account ID remains available for audit and recovery.

## Task handoff

Open a task and choose More → Handoff. Review the current status, owner, reviewer, deadline, blocker, unfinished checks and result links. Completed tasks drop the remaining-work prompts and active deadline. The Notes section is independent so an old note cannot reintroduce a resolved blocker into the generated brief.

Copy brief checks the current saved task again. If it changed, review it before trying again. A denied clipboard request leaves the text selected for manual copying. Result links point to the current workspace and require access there. Personal links work only in the same browser profile. The app never sends the brief automatically.

## Optional Pi readiness check

Choose Settings → Find settings → Providers & routing → Check Pi as the signed-in local owner. Personal browser boards and team servers do not run this probe. No Pi installation is needed for board work. The default routing and custom harness choices stay unchanged.

The host looks for the Homebrew JavaScript entry at `/opt/homebrew/opt/pi-coding-agent/libexec/bin/pi`. On other installations set `VERITAS_PI_CLI` to the absolute path of the trusted Pi bundle’s `cli.js`. Use an operator-managed local directory. This runs installed code as the host user. The check uses Node permissions and on macOS also runs under sandbox-exec with network access disabled. Other hosts require Node network permission support for the offline check. See [provider access](../docs/v7/PROVIDERS.md#what-each-provider-can-access).

The check accepts 1.8.0, 1.10.0 and 1.12.0 and sends only idle RPC checks. It gives each process five seconds and limits each output stream to 128 KiB. A blank temporary profile does not use existing logins. Missing model setup describes that isolated profile. Bundle changes after a successful probe require operator review and a host restart. This check never enables execution or confirms a working provider login.

## Offline issue imports

Open Projects (Alt+P) → Import issues. Choose an active destination and paste an export or select a UTF-8 file. Preview accepts up to 500 records, 128 CSV columns and 1 MiB. Review the mapping and row report before applying. The file stays in the browser. A shared workspace receives the resulting board update. A personal board can import offline after its first load.

- Jira CSV defaults to Issue key and Summary. Linear CSV defaults to ID and Title. Remap either column in Preview.
- GitHub accepts an array of issues with positive numeric number and a title. Provide owner/repository when a record lacks repository, repository.full_name, repository.nameWithOwner or repository_url. Pull requests are skipped.
- New tasks start unassigned in To do using the first task type. Source text remains plain text. Other fields, including labels, status and external assignees, are ignored. Overview identifies the source. The saved reference includes the original project, format, repository, external ID, initial title and type, and batch ID.
- A repeat export skips previously imported references in the same workspace and original destination, including moved or archived tasks. Invalid rows stay out of the batch. Cancel before applying to discard the preview. If a response is lost, Retry checks the same save.
- Review batch shows the changes before undo. Undo archives unchanged tasks from that batch and skips edited or linked work. Use Archive to recover them within the recovery window.

## Library actions, skills and references

For the planning trial, see the [Library guide to briefs, outcomes, checks, evidence, responses and approval](../docs/v7/planning/terms.md).

Use **Actions** to describe when an operation applies, its inputs and expected result, what it can change, approval requirements, limits and failure handling. Edit creates a replacement for new selections. Remove asks for confirmation and hides the action from future selections. Existing procedures and task copies keep their original instructions. Review each affected SOP before publishing a new version.

Use **Skills** to draft reusable instructions, examples and tests. **References** holds shared material that can be linked to skills and current SOPs. Removing a reference lists the affected items and unlinks it after confirmation. See [our agent skill recommendations](docs/agent-skills.md) for a worked example, export scope and review checks.

## Versioned procedures

In Library → SOPs, choose New SOP → Start from scratch. Enter a name and one step, then choose Save SOP to review the details. Add start conditions and required proof, or agentic roles, approver, review date and proof. Choose Save private draft to keep it private or Publish SOP to share it on this board. Back to editing and Escape preserve your unsaved changes. When you resume a private draft, Review details opens inline. Each publication records the publisher, change summary and previous edition. If someone publishes first, reload and review the current version. A saved draft based on an older edition can be opened as a new SOP.

Open Read SOP → SOP actions (the three dots beside the first section heading) to export, retire or restore a procedure. Retiring a procedure removes it from new task choices. Restoring an earlier edition publishes a new revision. Existing tasks retain their original instructions. Duplicating a task with a superseded or retired edition copies the checklist as manual work.

Export one edition as JSON. Import opens a new draft for review. Choose a local owner and check the actions. Only matching local action names and instructions carry over. Publication and import never start an agent or workflow.

## Overview

In a signed-in workspace, choose My work → Overview → Team handoff. The preview groups current blockers and reviews, other active Overview items, and tasks still complete whose latest status change falls within the chosen shift. The local time range starts eight hours before the end by default. It includes the start and excludes the end. A later comment leaves the completion time unchanged.

Expand a task to see its brief and link. Copy handoff checks the latest saved work again. If anything in the summary has changed, review the refreshed preview before copying. **Open team chat** opens the workspace conversation without sending or pasting the summary.

Select **My work → My trends** for your trends. Existing server links to `/reports` and `/reports/` open that same view after sign-in. Use `/reports?personal` for the local browser board.

Select My work → Overview for overdue tasks, blockers, reviews, the next seven days, pins and current work across active projects. Matching tasks appear at most once. Overview can omit To do tasks without a date, pin, blocker or plan. Recent changes uses the same journal as Inbox → Activity and shows the latest five matching changes from its first page. The last visit, startup choice and last project are saved on this device per account and workspace. Select First project, My work or Overview under Open on this device to change the default. The project Dashboard remains available. Assigned agents indicate responsibility only. Outside Board only mode, a local owner with a configured text provider can see running agents.

## Compare helpers

In a task, open More → Run. In board-only mode, open More → Overview for people. Compare helpers shows eligible people and available local text adapters, plus project profiles that have lost their route. Selecting a name previews the match. Assign owner changes the accountable person. Set task agent leaves ownership intact. Neither action sends a prompt.

Owners and admins can record a person's declared task types, open task limit, suspension and data or tool guidance for the project. The local owner can also record a budget hold for an agent. These shared notes should contain no credentials. Guidance is advisory. The selection rules do not change workspace permissions, enforce spending in external tools or disable private Chat. Manual assignment in Properties remains available.

A suggestion needs a declared task type or work of the same type independently approved in this project. The chooser excludes assigned reviewers from owner suggestions and ranks matches by open workload, then approved task count. An agent assignment alone provides no proof of work. Only Veritas and My harness can use configured local text routes. A read-only queue check reports capacity to the signed-in local owner. It never contacts the provider. New agent selections are checked again on save.

## SOP catalog

Open Library → SOPs → New SOP → Browse catalog or import. Read-only roles can open Catalog directly from SOPs. Use Import SOP to review a saved playbook before publishing. The searchable index covers 19 source documents. A source link opens the reviewed revision on GitHub. Search and draft creation work locally. The suggested document owners and 30- or 90-day review intervals are planning defaults. Pick a workspace owner for each procedure before use.

Three starters cover intake, change review and release readiness. Five more procedures support the planning pilot. Expand Steps and example for the expected outcome and optional developer view. Use starter creates an editable copy. Saving a draft or publishing never starts a run. An existing task keeps its selected version.

Run `node check-catalog.js /path/to/docs` against a checkout of the guidance to detect missing or changed files and overdue reviews. The browser shows review dates and flags older starter versions without making a network request. Update the pinned source revision, file identifiers and reference check date after reviewing changes. Increment the starter version for changes to its guidance.


## Procedure workflows

Open Workflow beside the procedure on a task’s Plan tab. Opening it changes nothing. On an active task, the first unfinished check is the running step. Other unfinished steps wait. The procedure link opens the original version, even after edits to the checklist. Reviewers can inspect the evidence in Results and return to Workflow via More to decide.

Under Workflow controls, record why a step failed or why you cancelled. Retry or resume clears that stop and preserves completed checks. These controls record manual work. They never launch a helper or execute instructions. History keeps each reason and review decision.

## Personal board preferences

Open Settings → Find settings → Board layout. Your default view, compact cards, card fields and expanded task editor apply to your account in this workspace. Cancel restores saved values. Reset defaults leaves project overrides intact. Theme and the unread count are in Personal.

If a teammate leaves the workspace, a project or saved view filtered by that person returns to Everyone. The layout and other task filters stay in place.

Project options includes task filters and Reset my project view. This resets the current project’s layout, density, sort, filters and sidebar override for you. Changing the project’s default view in Edit project affects the team.

Refresh returns to the current page and tab, including an open task and its section. A one-use session storage entry restores open editors and position on reload. The browser also saves unfinished edits to **My work → Drafts** after 350 ms of inactivity and before common navigation actions. This works for task and project editors, Library forms, common settings, unposted comments and unsent chat messages. Resume reopens the editor without submitting anything. Review the recovered text alongside the current record if the fields changed.

**Saving…** indicates work in progress. **Draft saved** confirms a local recovery copy. **Saved** confirms a submitted edit reached the board’s save handler and was acknowledged. Offline indicates the browser has lost connectivity. A failed board save leaves its recovery copy available for retry.

These copies use local storage scoped to the workspace, account and role in the current browser profile. They are separate from the private blank-task draft and intentionally saved SOP drafts. Cancel on an editor removes its recovery copy. Back and Escape preserve it. Discard removes a copy from the list. Shared sign-out clears that account’s local copies. Use a private browser profile on a shared computer. Passwords, access forms and file selections stay out of recovery. A crash before a write, unavailable storage, clearing browser data, a changed role or loss of access can prevent recovery.

The latest supported removal offers **Undo** for ten seconds. This covers draft discard, task and project archive, bulk task archive, moving a task to backlog, removing a saved view, task link, deliverable, Library action, skill or reference. Restoring a reference also restores its skill links. Shared Undo uses a separate save and keeps the original history. A later revision, changed permissions or pending save can block reversal. Undo cannot retract sent messages, restore revoked access, or reverse external actions.

On a fresh visit, the browser remembers the last project number per account and workspace by default. Choose Home or First project in My work to override that behavior. Explicit task links take priority. Blocked storage or unavailable projects fall back to an available starting screen.

## Git evidence

On the local server, the workspace owner can link verified commits in Task → More → Git. The browser-only personal board and remote sessions cannot run Git. A host operator can opt in by setting `VERITAS_GIT_REPOSITORIES` before starting the server. Use a JSON object keyed by the zero-based project slot. Slots are append-only and include archived projects.

```json
{"0":{"path":"/absolute/path/to/trusted/checkout","github":"organization/repository"}}
```

Use a regular trusted checkout with its own .git directory. The optional github field adds a link for manual navigation. Keep host paths in server configuration. The shared project guide is public to members and does not select a checkout.

Enter at least four hexadecimal characters. The app checks local objects and records the full commit ID, original committer timestamp with offset, project slot and optional public slug. An ambiguous ID requires more characters. Moving a checkout leaves existing evidence available. Unlink removes the association and keeps its history. Neither operation changes task status.

## Keyboard controls

Focus a card, list row or open task title. Press F2 to rename, Enter to save, or Escape to cancel. The left and right brackets move one stage. D uses the same completion and review rules as the task screen. Alt+1 and Alt+2 open the first two active projects. On macOS use Option for Alt. Media keys, browser shortcuts or keyboard layouts can reserve these combinations. Use the sidebar project buttons, task title, Status and Complete controls with a mouse or touchscreen instead. Search for Keyboard shortcuts to see the full list.

## Reusable checklists

Choose Browse templates on an empty board or Start from in New task. Start from a saved Library template, Release review, Design review or Bug report. Choose a project and column, then edit the title and checklist. Press Enter or Add item for another check. Paste multiple lines to create several items. Drag a handle, click it to choose a position or use Alt+Up and Alt+Down in an item. A task with pending checks or an assigned reviewer needs an open column. Save to backlog defers the task.

Template edits in New task belong to this copy. Cancel discards them and preserves any earlier blank-task draft. Edit the shared template in Library to change what teammates start with. Versioned SOPs have a separate workflow.

In **New task → Start from → Procedures**, choose a published procedure to preview the current edition. Open Procedure and policy to inspect the original. Creating a task pins the edition alongside its editable manual checks. Save as template lets you keep a private template with your chosen defaults. Select a saved copy to share it with the workspace or add it to your personal Library. This makes a separate template without the deadline or procedure policy.

On a local server with a configured helper, the owner can use Edit check to assign one step. This records responsibility only. It sends no prompt, runs no tools and never marks the check complete. Duplicating the task clears those assignments.

## Goals and evidence

To link a document or screenshot, attach it in Results, then choose Record result → Supporting files and links. Select the file when recording the check. A cited file must keep its original bytes. Optional HTTP or HTTPS links can point to a commit, pull request, test or build. The server does not fetch those URLs or verify their contents. Record each retry separately.

Open an attempt from a goal or a decision. Its Results entry links back to the check and any reviews that included that attempt. A stale result explains what changed. Missing results link to the check to perform. Access follows the task, and archived tasks must be restored before following evidence links.

Results shows verification attempts for this task, newest first. Linked tasks share the wording of checks. Each needs its own results. Expand a recorded work product to read the exact version reviewed. Earlier attempts remain in order when a check is retried. Replacing the document or withdrawing the recorder’s editing access makes the current pass stale. The task must still be available to resolve the document. Developer details lists linked commits separately from human observations.

In an open task, choose More → Goals to describe the desired result. Add a check for each thing to verify. Choose Link task to use a goal across tasks. The Plan tab shows open checks and lets editors record a result. Everyone with workspace access can see the evidence, including after a task is unlinked.

Record what you observed in a human review, test, artifact inspection or other check. A test result is a report from the person entering it. No commands run. Each result keeps the task, author, time, original goal and check wording. Editing one check marks earlier results for that check as needing another look. Editing the goal does this for every check. Expanding Evidence shows prior results. Goals are optional and independent of checklist completion and task status.

### Optional task rules

Open More → Goals → Task rules as a workspace owner or admin. Checks are advisory by default. Require passing evidence before starting, sending to review or completing a task. Skipping a stage still applies its rule. Each linked goal needs a check and each check needs evidence recorded on this task’s current work product by someone who still has editing access. When a check, objective or product changes, record fresh evidence before advancing.

An owner can mark a required Human review check eligible for a temporary exception in Goals after saving a work product. A workspace owner or admin can then record a reason and choose 1, 4 or 24 hours. Review the exception in Results. Revoke it in Goals. The decision remains in Goal history. A new result, a revised check or a new work version ends the exception.

In a shared workspace you can also require independent approval. Assign a reviewer other than the task owner and send the work to review. The assigned reviewer must approve the current work. A checked box, a reported test result and an activity message cannot grant approval. The host checks these rules inside the board write transaction. Browser-only boards check proof during the IndexedDB write. The link CLI and MCP client have no general task transition operation.

### Mobile list checks

Run `node --test --test-name-pattern="Phone recovery" test/board.test.js` for Chrome. Set `TEST_WEBKIT` to the installed Playwright WebKit executable to repeat it in WebKit. Set `MOBILE_DIR` to save the same row before and after another tab clears its blocker. These are emulated viewports with reduced space for the keyboard.

### Rehearse an upgrade on a disposable copy

Keep 6.4 data and custom provider configuration in their original location. Use the [6.4 migration guide](../docs/MIGRATION.md) for a reviewed task import and a full inventory of exceptions. Use a dedicated directory owned by the service account, mode 0700 on Unix. Choose an empty directory for first use. A nonempty directory without the standalone database, a linked database or an incomplete recovery stops startup.

Before upgrading a populated standalone workspace, stop writers, retain the prior application and a protected offline copy, then use the backup and restore commands above with fresh destinations. Check the restored workspace before switching writers. Automatic migration compares the flushed snapshot against the serialized source before proceeding. After interruption, leave damaged snapshots untouched, keep writers stopped and verify the prior schema and the last known good backup in isolation. Restore content into a new directory with a compatible build, reissue access and confirm ownership and work products before resuming. Never start an older binary against a newer schema. Never serve the raw offline copy with old sessions.

Run `node --test test/recovery.test.js` for disposable backup, interruption, retry, access reset and recovery checks. These exercise standalone schema changes. No package downgrade or conversion of a legacy workspace is implied.

### Pi qualification limits

Pi starts disabled. On a Mac, the local owner can [enable task reviews](../docs/v7/PROVIDERS.md#enable-local-reviews) with a loopback model and Pi 1.10.0 or 1.12.0. Local harness and model routes remain separate text providers with their own configuration. The team server cannot use them. A successful check leaves the default provider unchanged.

Run `node --test test/pi*.test.js` for the readiness and controlled transport checks. On a Mac host with sandbox-exec, a disposable linked worktree test launches a controlled JavaScript fixture with the same disabled tool flags. The fixture can write one approved file. This test excludes network access and child processes. It does not qualify arbitrary Pi code or third-party providers for shared execution.

The isolated turn reader follows the RPC event format in Pi 1.10.0 and 1.12.0. It checks command IDs and waits for settlement through retries and compaction. It records one streaming event per assistant message, withholds partial text, rejects unexpected tool calls and queued prompts, and returns settled text only for review. Reattachment requires an active in-memory attempt with matching workspace, task, session and attempt identifiers. Restart requires a fresh attempt. No model credentials or terminal sessions are needed for these tests.


On macOS with Node 26 and a trusted Homebrew installation of Pi 1.10.0 or 1.12.0, run the following optional integration check from `standalone`.

```sh
TEST_PI=/opt/homebrew/opt/pi-coding-agent/libexec/bin/pi node --test test/pi-offline.js
```

The test launches the installed CLI in a disposable profile with tools disabled. One case explicitly loads a temporary command that consumes a prompt without calling a provider. Project extensions stay disabled. A rate limit forces a retry. A long response triggers compaction. The check counts usage from both calls and verifies that the answer survives compaction until settlement. The macOS sandbox restricts outbound connections to the temporary loopback provider. This provider returns synthetic streaming data, a rejected request, an interrupted stream for cancellation and an unexpected tool call. The test checks the final reply, usage, failure handling, cancellation and tool denial. It uses no account credentials, performs no inference and covers the task chat flow in Chromium. Set TEST_PI_APPLE=1 to include on-device inference on a supported Mac. A server restart requires a fresh review.

### Rex monitor qualification

A local owner can follow a task in an existing Rex session on macOS. This is optional. Leave it off for shared deployments. Use a trusted Rex installation, your own local Rex socket and a dedicated detached Git worktree for the viewers. Keep the checkout separate from any repository being edited.

From `standalone`, set your usual agent options and substitute your actual socket and review checkout paths before starting the local server.

```sh
export REX_LOCAL_SOCKET=/absolute/path/to/rex.sock
export REVIEW_TREE=/absolute/path/to/review
export VERITAS_REX_VIEWER="$(node -e 'console.log(JSON.stringify({
  binary: process.argv[1], socket: process.env.REX_LOCAL_SOCKET,
  worktree: require("node:fs").realpathSync(process.env.REVIEW_TREE),
  revision: process.argv[2]
}))' "$(command -v rex)" "$(git -C "$REVIEW_TREE" rev-parse HEAD)")"
node server.js
```

1. Run `rex -S "unix://$REX_LOCAL_SOCKET" --autostart=false ls --json` and copy the intended session ID, including `session:`.
2. In the same browser session that started the task request, open **More → Run → Private sessions → Follow in Rex**. Enter the ID and choose **Open viewer**. Only the current attempt is eligible.
3. The new tab shows the task link and a short status. Review approval requests in VERITAS. Closing the tab leaves the run alone. The host supports up to eight viewers and rejects duplicate launches.

After a Rex restart, a viewer can reconnect for 30 seconds if Rex restores its exact session, window and block. To enable this, scope the Rex resume rule to your absolute Node and viewer paths and detached checkout. See the [isolated test configuration](test/rex-browser.js). VERITAS never edits your Rex configuration. Signing out or stopping VERITAS ends the viewer. Rex may leave a shell open in the restored tab. A VERITAS restart requires a fresh viewer.

Run `TEST_REX="$(command -v rex)" node --test test/rex-browser.js` for the browser exercise. It opens two new tabs in a disposable session and reads only the output of its own viewers. Run `TEST_REX="$(command -v rex)" node --test test/rex.test.js` with a local Rex CLI to exercise a disposable Unix-socket server. Without TEST_REX the terminal integration test skips. The test creates its own session and two viewer processes with synthetic attempt metadata. It never needs a connected user terminal, existing scrollback or a provider login.

The adapter uses the [Rex status protocol](https://www.superlogical.com/rex/docs/build/program-status) for fixed messages and the [resume protocol](https://www.superlogical.com/rex/docs/build/program-resume) for the viewer command. The test restarts its disposable Rex server with a temporary resume rule limited to the fixture viewer command and directory. Both viewer processes must restart in their original panes and reattach to retained bindings without another task launch. The adapter checks access again before opening a window and rejects overlapping launches for the same attempt within one manager. A changed checkout invalidates the binding at launch and on subsequent reads. Machine restart remains unverified.

For a live exercise, install the runner dependencies in `mac/runner` and sign in to the two providers you want to test. From `standalone` run `TEST_REX="$(command -v rex)" node test/rex-live.mjs codex-app-server copilot`. This uses provider quota and sends a fictional order total bug to both clients. Each gets its own temporary repository. The exercise closes the first tab during dispatch, withdraws access to the second viewer and applies both patches independently. It checks the original tests and removes the temporary repositories and Rex server. Chromium opens each return link with a disposable workspace session. The check compares task IDs and titles and verifies that signing out invalidates the second viewer. The runner creates attempt IDs in memory. A user cannot yet select these attempts from Run.

## Scheduled workspace recovery

The server checks at startup and every 15 minutes for a daily UTC snapshot of an initialized workspace. The owner can also check under **Settings → System**. The first check of the day writes a private temporary file, verifies it with the regular backup reader, then publishes it under `VERITAS_DATA/automatic-backups/YYYY-MM-DD.json`. The server keeps seven daily files. Reserve this directory for generated copies. Verification checks the existing daily file and leaves a damaged file intact for investigation. Inspect permissions and available space, move a damaged file aside and run **Verify backup** again.

Use the existing `workspace.js verify` and `workspace.js restore` commands with these files. Restore to a new directory and test access before switching. Keep an independent off-device copy. The browser-only personal board continues to use IndexedDB and manual exports.

Agent profiles, approvals, pause state and run counts live in the local dispatch database, `admission.sqlite`, outside workspace backups. Reconfigure controls before enabling agents on a restored installation. See the [small team guide](GUIDE.md#manage-local-agent-work) for budget semantics and limits.

### Large workspaces

A board save sends the entire snapshot. The migration preview counts UTF-8 bytes and includes existing work and selected attachments. Test capacity using an isolated copy before changing production. Keep enough room for edits, test simultaneous saves and rehearse a full backup and restore. Larger boards increase memory use, transfer time and backup size.

For authenticated board saves and workspace requests the host can set `VERITAS_SAVE_MIB` to an integer from 8 through 64. For example, run `VERITAS_SAVE_MIB=16 npm start` from this directory with the correct data directory configured. Restart the host and reload clients before previewing again. Keep the setting in the service configuration and recovery instructions. Reducing it below the saved board size can prevent future edits. Verify proxy limits separately. Named caller actions and `/api/connections/caller` accept up to 128 KiB. The default for other requests is 8 MiB. Individual and aggregate attachment limits still apply.

### Check storage and recovery

Open Settings → Find settings → Backups & maintenance. At 80% of the configured save limit, personal backup limit or estimated browser quota, make a checked copy before adding more files. Browser quota covers all storage at this origin and can change. An unavailable estimate means capacity is unknown.

For a personal board, select the downloaded file to verify it. This browser records the creation date of the last file checked for this board. A download request alone cannot confirm a saved file. A fresh destination shows its own restore time. On the server, owners can verify the daily copy and see the latest verified database restoration recorded in the audit log. A successful database restore still requires account recovery and comparison of the restored board with the source.

### Library acceptance

From `standalone`, run `node test/library-acceptance.js` with Chrome and the matching Playwright WebKit browser installed. It checks the personal board at 320px and a fresh password-protected local workspace at 1440px in each browser. It cancels a draft, reuses the pricing template twice, checks the original, searches every catalog title and publishes two versions of each of the three original starters. It skips the five pilot procedures. Existing tasks must keep their initial steps. Any request to the agent endpoint fails the run.

#### Review after a check retry

When a task has recorded checks, a new decision must include the reviewed
product version and the number of events in the workspace goal log
(`product` and `goalCount` in the decision metadata). The append-only log
through that position identifies the exact attempts and their full run IDs.
If the server responds with 409, reload Results and review the new evidence
before deciding. Never automatically substitute the latest count.
Earlier decisions remain readable.

For a personal Mac board, follow the [Mac Pi action setup](../docs/v7/PROVIDERS.md#mac-personal-task-reviews). It requires no VERITAS server.

[Read shared workspace changes with a local client](../docs/v7/CONNECTION-READER.md)
