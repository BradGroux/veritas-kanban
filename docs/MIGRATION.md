# Moving from Veritas Kanban 6.4 to VERITAS 7

For a 6.4 export, use the [native migration reports](v7/rust/MIGRATION.md) alongside the source and restore checks below. The Node comparison tools check the original database and exports. Keep those checks even when the destination runs Rust.

For an existing pre-release 7.0 server, [compare its archive in a fresh Rust workspace](v7/rust/NATIVE.md#compare-an-existing-server-archive). Keep an independently restorable copy and reconcile all records before switching. Never open the reference server’s data directory with the Rust preview.

**Keep 6.4, its complete workspace and a tested backup.** Version 7 creates a separate installation. It can import task data from a 6.4 SQLite export. An import does **not** move your entire installation. If you need editable historical results, original approvals, automation or an integration that has no equivalent, keep 6.4 as the working system until the gap is resolved.

[Upgrade audit](v7/UPGRADE-AUDIT.md) · [Entity dictionary and physical ERDs](v7/ENTITIES.md) · [Task mapping](#task-field-map) · [Recovery](#roll-back) · [Support](https://github.com/BradGroux/veritas-kanban/discussions/categories/q-a)

On Mac, VERITAS checks for the earlier app when you open your personal board. You can keep working while the reminder is visible. **Later** hides it for this window. **Don’t remind me** hides it on future launches. Neither choice imports data. You can always open **Projects → Migrate from 6.4** yourself.

## Decide what to move

```mermaid
flowchart TD
  A[Inventory every workspace and integration] --> B[Freeze writes and verify a complete backup]
  B --> C[Export each workspace separately]
  C --> D[Check the manifest and preview locally]
  D --> E{All required data accounted for?}
  E -->|No| F[Keep 6.4 as the source and resolve gaps]
  E -->|Yes| G[Import into a disposable 7.0 board]
  G --> H{Counts, permissions and relationships verified?}
  H -->|No| F
  H -->|Yes| I[Repeat on a clean destination and switch writers]
```

| Starting point | Destination and first action |
| --- | --- |
| Electron on Mac, including Homebrew | Keep **Veritas Kanban.app** installed. Open **VERITAS.app** separately. On launch it checks the registered bundle identifier for the earlier app and offers this guide. Detection cannot establish the database location or which version last wrote it. |
| 6.4 browser, Docker or source server | Identify the actual server, storage root, database, container volumes and backup owner. Paths entered in 6.4 refer to its host. A browser cannot discover installations elsewhere. |
| Team | Rehearse in an isolated owner-only workspace. For cutover enroll a separate [team server](TEAM-BROWSER.md). Verify every member’s role before sharing. A personal board will not sync into it. |
| File-based installation or an older backup | Use a matching older installation on a separate copy to reach a verified 6.4 SQLite workspace. Follow the [6.4 upgrade guide](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/V6-UPGRADE-INSTALL-ADMIN-GUIDE.md). Stop if the copy cannot be restored or counts disagree. |
| Several workspaces | Export and rehearse each scope separately. Use a distinct 7.0 board or installation for each security boundary. Never combine unrelated scopes to work around a rejected import. |

For [Mac installation](../README.md#install-veritas), the 6.4 cask is `bradgroux/tap/veritas-kanban`. The separate 7.0 cask is `bradgroux/tap/veritas` once published. A Homebrew upgrade of the earlier cask does not migrate your board. Do not uninstall with zap or erase personal data.

## 1. Freeze and protect the source

1. Record the app version, workspace IDs, database path, file roots, current members and owner. Record counts by project, state and task status. Record pending reviews, uncommitted work, timers, active runs, external jobs and last successful sync.
2. Save drafts and stop writers. Pause schedules, agents, webhooks and tracker sync. Finish or explicitly cancel active jobs. Capture their final outcomes. Leave only one system authorized to make external changes.
3. Shut down the original app and server cleanly. Keep a protected, dated copy of the **entire** workspace, including the SQLite database and any sidecars, attachment directories, artifacts, configuration and external volumes. Retain access to required keys through the original secure store. Copying a running database file can lose committed work.
4. Verify the copy in an isolated 6.4 installation with outbound jobs disabled. Check database integrity, all task IDs and counts, file lengths and hashes, result versions and decisions. Keep an untouched recovery copy in addition to the working copy. Never point either app at the other version’s live directory.

## 2. Export and check every table

In the isolated 6.4 instance open **Settings → Maintenance → Backup and Restore**. Select the copied **SQLite path**, provide a new **Output directory**, set **Workspace scope** and choose **Export Backup**. Keep the report. The bundle contains raw private data. Protect it like the original database.

**Keep a database-wide backup as well as one scoped export per workspace.**

For each workspace, compare every membership in the full backup with the scoped copy. Include disabled accounts. Record the source role, account status, destination reviewer and decision to invite or leave disabled. A 6.4 agent identity needs a separate access review. Never give it a human login to preserve an assignment.

Compare custom provider settings against the full backup. The scoped export omits global configuration. Recreate approved routes separately and check which provider is selected before the first run. Importing tasks leaves the destination accounts and default provider alone. Confirm imported tasks are unassigned before choosing owners and reviewers.

For Amp, Gemini, Codex Cloud, local Ollama, Ollama Cloud and local LM Studio, keep the original settings in the protected full backup. Compare the `app_config` entry in `data/sqlite/app_config_documents.json` with `settings/config.json` before and after a 6.4 restore. Check each provider ID, model, arguments, enabled state and default selection privately. These six profiles describe saved configuration. They cannot run tasks from the 7.0 helper picker. Check that existing 7.0 helper limits, budget holds and suspensions still match after importing tasks.

The [6.4 export query](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/services/sqlite-portability-service.ts#L1935-L1975) writes empty arrays for six tables in workspace mode. These cover application settings, managed lists, task templates, prompt templates, prompt versions and prompt usage. Zero rows in those files tell you nothing about the database totals. Only an authorized operator should handle the database-wide copy. Never upload it to a shared board.

```mermaid
flowchart TD
  A[Verified isolated copy] --> B[Database backup and original files]
  A --> C[One export per workspace]
  B --> D[Reconcile six global tables and original-only records]
  C --> E[Check manifest and all 40 arrays]
  E --> F[Preview tasks and selected files]
  D --> G{All records accounted for?}
  F --> G
  G -->|No| H[Keep 6.4 authoritative and investigate]
  G -->|Yes| I[Rehearse import on a disposable board]
```

A format 3 export has `manifest.json` and 40 JSON arrays in `data/sqlite/`. The [entity dictionary](v7/ENTITIES.md) identifies 25 additional tables or indexes outside this export. In particular, retain the original files behind attachment paths and the original installation for knowledge collections, run state and external configuration.

### Compare the exports with the source

Stop writers before taking the exports. Keep the original 6.4 data directory intact, including any SQLite journals. Work on an authorized private copy. Use the SQLite backup command to create a separate snapshot from that copy. Copying the main file alone can miss committed changes in the write-ahead log.

Run this from the 7.0 source root with Node.js 24 or newer and the SQLite CLI. Replace the paths with your own. After the full export, pass one export directory for **every** workspace. A single-workspace installation needs just one scoped export.

```sh
umask 077
source_copy="$HOME/Private/veritas-64-copy/veritas.sqlite"
exports="$HOME/Private/veritas-64-exports"
review=$(mktemp -d) &&
  (cd "$review" && sqlite3 -readonly "$source_copy" '.backup offline.sqlite') &&
  node standalone/compare-64.js "$review/offline.sqlite" \
    "$exports/full" "$exports/workspace-one" "$exports/workspace-two"
```

The snapshot can contain credentials. Keep it private. The checker opens it read-only and refuses a snapshot with journal files. Leave any such files in place and make a fresh snapshot. A missing or repeated workspace, failed integrity check or changed field stops the comparison. The checker compares all 40 tables in each export, including duplicate rows, binary values and disabled members. It ignores row order. It follows the 6.4 scope rules for membership and the six global tables.

Review the table names and counts under `outsideExport` against the [entity dictionary](v7/ENTITIES.md). Those records still need a separate recovery plan. A match covers the exported rows only. Check files, external configuration and the restored system separately. If the comparison fails, keep 6.4 authoritative, record the affected table privately and regenerate the exports and snapshot from the same stopped source. Never edit the manifest to force a match.

### Preview one workspace

With Node.js 24 or newer, run this read-only check from the 7.0 source root. Use a private directory outside the checkout. Change the example path to your export.

```sh
umask 077
bundle="$HOME/Private/veritas-64-export"
report_dir=$(mktemp -d) &&
  node standalone/migration-check.js "$bundle" > "$report_dir/rehearsal.json" &&
  printf 'Review %s/rehearsal.json\n' "$report_dir"
```

Run the checker on each scoped export. A multi-workspace task array fails the single-workspace check. Use the source comparison above for the database-wide export. A nonzero exit means stop. The checker compares all 40 filenames and row counts to the manifest, calculates SHA-256 for each file and rehearses task conversion against an empty board. It does not authenticate the original export, verify referenced files or write to a board. Compare hashes with an independently protected inventory. For each table the report lists every zero-based row index, its column names and disposition. Use the file hash and row index together to locate records even in tables without simple primary keys. Task rows also list the original JSON field names. Keep nested values in the original export and use the field map below to check transformations. The report contains private titles and IDs. Never post it publicly.

You can preview `tasks.json` alone if it contains at least one row. Each file (`tasks.json` and `rehearsal.json`) must be 64 MiB or smaller. To import, select the matching `rehearsal.json` from the bundle check above. The browser checks the exact task file bytes, workspace and task count against that report. It reads the report locally. It cannot inspect the other files in the export. Keep the report with the protected backup and repeat the bundle check if any file changes. A 6.4 `vk list --json` result lacks the storage and workspace columns. Do not substitute it for the export.

For a synthetic rehearsal, run `node standalone/test/rehearse-64.js` in a checkout containing the 6.4.0 Git history. It creates an in-memory database from all 36 tagged schema migrations and constructs 40 workspace arrays with fictional active, backlog and archived tasks. It checks the six exclusions against the schema and repeats the read-only inspection. This fixture exercises the schema and checker. A real export and restore rehearsal is still required.

## 3. Preview and import

If you select any attachments, VERITAS checks all stored filenames in the import for duplicates. Two files can share a display name. If their stored filenames match, reconcile the backup or preview again without attachments.

1. Open a fresh personal board or sign in as the destination owner. On a shared server, review access first. Task descriptions and copied comments become visible to everyone with board access.
2. Click **Projects** above the project list in the sidebar. Choose **Migrate from 6.4**. Under **Select files**, use these fields.

   | Field | File |
   | --- | --- |
   | Export file | `data/sqlite/tasks.json` from your 6.4 export |
   | Backup report | `rehearsal.json` from the backup check. You need this to import. |
   | Original attachment files | Leave empty unless you want to include approved originals. |

   Choose **Preview**. Never select a live database. The preview is local. Check the source workspace, project names, original IDs, proposed VK numbers, stages and excluded fields. Compare each task’s type, priority and tracked time with the proposed values. The preview and final reports show how many seconds remain in the backup after conversion to whole minutes. Cancel leaves the board unchanged.
3. In **Review changes**, choose **Download preview report**. Compare the preview with the independent 6.4 inventory. Verify that eligible tasks plus excluded soft-deleted rows equal the source task count. Resolve ambiguous projects, malformed data, missing dependencies, cycles or repeated IDs in the source copy and export again. Do not delete records to make validation pass.
4. Confirm you verified your backup and reviewed access. Choose **Import** only after reviewing the exceptions. Wait for **Save your ID map**, choose **Download import report** before closing the dialog and reload. The normal board save applies revision checks. If a response is lost use **Retry** on the same operation or reopen and check IDs. Never create a new request blindly. Existing legacy IDs or destination project names block a second import.
5. Compare the preview and final reports by source ID, including each skipped row. Protect both files like the original workspace. A report marked `unconfirmed` cannot establish that a save succeeded. Check the destination before retrying. A rehearsal assumes an empty board. Existing destination IDs change assigned numbers. If all rows are deleted, you can preview the exclusions but cannot import them. Preview counts the encoded save request including existing board data and selected files. It warns at 80% and blocks oversized imports. The checker’s empty-board estimate excludes the destination and selected files.

Keep linked projects together. For shared boards above the default 8 MiB, check the [Rust save limit](v7/rust/NATIVE.md#build-and-start) or the [Node host sizing instructions](../standalone/README.md#large-workspaces) before retrying. Personal imports allow up to 64 MiB subject to device storage. If the combined data exceeds capacity, keep the original installation, omit optional files only with owner approval and document every exception. Never split interdependent projects to force a save.

The report includes the source workspace, destination, base revision, committed revision when known, task titles, original and assigned IDs, dependencies, converted states, excluded field names and attachment metadata. It omits transcripts, file contents and descriptions. Attachments labelled `selected` belong to the proposed import until the report says `committed`. Keep the separate bundle inventory for all other entities. Closing the dialog discards its in-memory report.

Read each task’s `backupFields` list before switching. For example, `subtasks[0].assignee` means the first subtask’s owner stays in the source backup. A field such as `timeTracking.entries` covers the whole list. If the total includes a partial minute, the report names `timeTracking.totalSeconds` because 7.0 keeps only whole minutes.

### Resume with the same backup

The preview shows the first 12 characters of the backup fingerprint. The private download includes the full `backupId`, calculated from all 40 table names, row counts and file checksums in a fixed table order. The order in `rehearsal.json` does not matter. A task-only preview has no backup fingerprint. Neither a fingerprint nor a saved receipt proves that you can restore the original data.

After an interruption, open **Previous migrations on this device** and choose **Check receipt**. If a retry is available, select the same task file, backup report and original attachments. If the report changed or an older receipt has no fingerprint, stop and compare the original files, receipt and destination. Use **End this retry** only after confirming that the earlier write did not reach the board. Keep the stopped record and review the new preview before starting another import.

## Task field map

**Tasks and their contents in 6.4**

```mermaid
erDiagram
  SOURCE_WORKSPACE ||--o{ SOURCE_TASK : contains
  SOURCE_TASK ||--o{ SOURCE_COMMENT : embeds
  SOURCE_TASK ||--o{ SOURCE_CHECK : embeds
```

**Task IDs and selected attachments**

```mermaid
erDiagram
  SOURCE_TASK ||--o{ ATTACHMENT_METADATA : lists
  ATTACHMENT_METADATA ||..o| SOURCE_FILE : verified_copy
  SOURCE_FILE ||..o| IMPORTED_FILE : selected_as
  TARGET_TASK ||--o{ IMPORTED_FILE : embeds
  SOURCE_TASK ||..o| TARGET_TASK : legacyId
```

**Projects, types and checks in 7.0**

```mermaid
erDiagram
  TARGET_PROJECT ||--o{ TARGET_TASK : contains
  TARGET_TYPE ||--o{ TARGET_TASK : classifies
  TARGET_TASK ||--o{ TARGET_CHECK : embeds
```

**Dependencies before and after import**

A prerequisite is another task on the same board. A task can depend on several other tasks, and several tasks can share a prerequisite.

```mermaid
erDiagram
  SOURCE_TASK }o--o{ SOURCE_PREREQUISITE : depends_on
  TARGET_TASK }o--o{ TARGET_PREREQUISITE : dependsOn
```

This is a logical model. A row in 6.4 stores its indexed columns alongside a JSON task. The new shared board stores projects, types and tasks together in `board.data`. Personal boards use IndexedDB. The import assigns fresh numeric IDs and keeps the old string as `legacyId`. It never replays earlier activity under the importing owner’s identity.

| Source fields | 7.0 behavior and required checks |
| --- | --- |
| id, workspace_id, storage_state, deleted_at | One source scope per file. Active tasks go to Board, backlog to Backlog and archived to Archive. Soft-deleted rows remain in the backup. Archive recovery uses the new app’s rules. |
| title, description, project, type | Preserve title and description, prefix description with source ID and status. Create a project per source name with a 6.4 prefix. Missing project becomes Unassigned. Reuse matching types or append new ones. Recreate empty projects, project settings and unused types manually. |
| priority, status | Critical → Urgent, high → High, medium → Normal, low → Low. Todo → To do, in-progress → In progress, done with finished checks → Done. Blocked, cancelled, unfamiliar states and incomplete done tasks are flagged for review in To do. Do not restart cancelled work. |
| subtasks, verificationSteps, autoCompleteOnSubtasks | Carry labels and check states into one checklist. Keep subtask IDs, acceptance criteria, timestamps and automatic behavior in the archive. Recreate independently assigned work as separate tasks. |
| dependencies.depends_on, dependencies.blocks, blockedBy, blockedReason | Resolve both directions into deduplicated Depends on links. The original reason stays in the archive. Verify every endpoint and blocker manually before resuming. |
| timeTracking, comments | Whole minutes from total seconds. Comment time, author label and text become description text. Entry precision, running timers, comment IDs and author identity remain historical. |
| created, updated, revision, createdBy, updatedBy, deletedAt, deletedBy, purgeAfter | Preserve original provenance in the protected source. The 7 journal starts at import. Never fabricate a user, deletion deadline or earlier revision. |
| sprint, position, boardRank, lastBoardMove | Retain the ordering and sprint plan in the archive. Replan open work manually. |
| agent, agents, executionPolicy, delegatedWork, automation, attempt, attempts, checkpoint, runMode | Review each unfinished job, configure a permitted replacement and start a new request only after reconciling effects. Never resume an old lease or checkpoint. |
| git, github, externalWorkItems | Retain repository and tracker references. Verify each external ID and commit before attaching evidence. Tracker imports are one-time copies. |
| reviewComments, reviewScores, review, qaGate | Retain evidence in 6.4. Select a new reviewer and repeat open reviews. A completed imported task does not prove an approval. |
| attachments, deliverables, observations | Selected verified attachments become task source files. Retain original metadata, omitted files and observations in the protected archive. Recreate outstanding deliverables. |
| costPrediction, actualCost, lessonsLearned, lessonTags | Preserve accounting and lessons. Reconcile spend separately. Curate reusable guidance into Library references. |
| Any other property | Keep the raw export and inspect the preview’s backup-only fields. Unknown values never authorize execution. |

### Reconcile every attachment

Compare the checker’s `attachmentMetadata` count from undeleted tasks with `attachmentRows` from the separate attachment table. Inspect each record by workspace, task, filename, size and checksum even when totals agree. The checker reads JSON only. It reports `filesVerified` as false. Resolve discrepancies against the original installation before continuing.

1. Use a protected copy of the original files. Select by stored `filename` from each task’s attachment directory. The importer never follows exported paths. It matches against attachments embedded in `task_json`. A table-only record requires manual reconciliation.
2. Use HTTPS or localhost for checksum verification. Each selected file must have a unique match, valid status, active or archived retention (missing retention defaults to active), matching size and SHA-256, and a safe original display name. Empty files and files larger than 256 KiB are excluded. The board allows 2,796,204 encoded characters across all task files, subject to the overall board limit.
3. Check every selected name beneath its task before importing. Everyone who can see the board may see the files. A matching hash establishes byte equality only. Confirm content and sharing permissions separately.
4. If verification fails, the selection is rejected as a group. Clear the selection to rehearse tasks alone. Record every excluded file, its owner and its protected location. Keep quarantined material isolated. Never rename a different file to force a match. After import, download each source file and compare it with the original before signing off.

### Recover after the window closes

Reopen the 6.4 import on the same device, in the same profile, workspace and owner account. Expand **Previous migrations on this device**. Choose **Check receipt**. If VERITAS confirms the saved revision, choose **Download private record** to recover the ID map. The record omits task titles and file contents. The original backup remains separate. A checked backup still needs a test restore.

```mermaid
flowchart TD
  A[Review export and files] --> B[Save private ID map on this device]
  B --> C[Submit one board transaction]
  C --> D{Receipt and destination match?}
  D -->|Yes| E[Download record and compare files]
  D -->|No receipt and unchanged board| F[Reselect files and review before retry]
  F --> C
  D -->|Changed destination or partial match| G[Stop and compare the backup]
```

The private record includes operation and account IDs, source and destination IDs, revision, selected file digests, skipped rows and the ID map. Keep it with your backup. Clearing website data can remove this record. No files are restored from the journal. If you cannot match the original files or account, keep both copies and resolve the differences manually. Agents must stop at the same point and must never submit a new mutation to work around a missing receipt.

## 4. Reconcile related entities

```mermaid
erDiagram
  INSTALLATION ||--|| BOARD : owns
  BOARD ||--o{ TASK : embeds
  TASK ||--o{ JOURNAL_ENTRY : recorded_as
  ACCOUNT ||--o{ MUTATION_RECEIPT : submits
  ACCOUNT ||--o{ AUDIT_ENTRY : acts
  TASK ||--o{ RESULT_VERSION : retains
  TASK ||--o{ REVIEW_DECISION : receives
  PROCEDURE_VERSION |o--o{ TASK : pinned_by
```

These are application relationships. IDs in board JSON are separate from account slots and SQLite keys. For every source entity record the old ID, target ID or archive location, reason, responsible person and verification result. Use the [full per-table dictionary](v7/ENTITIES.md) to reconcile even empty tables.

| Domain | Recovery where no automatic conversion exists |
| --- | --- |
| People, invitations, roles and identity | Create a new owner and save recovery material offline. Reinvite members, recheck visibility and reassign tasks. Reissue tokens with minimum scope. Never import credentials, browser sessions or identity bindings. |
| Outputs, versions and artifacts | Retain all versions with original hashes. Reopen each result in the source. Copy approved content to Results, associate the correct task and require a fresh decision when needed. Stop if historical versions must remain editable. |
| Templates, prompts, workflow rules and policies | Recreate templates and SOPs from reviewed text. Compare each step, expected evidence and approval. Test with fictional inputs. Leave unsupported rules disabled. |
| Chats, alerts, subscriptions, audit and decisions | Preserve the restricted original records. Copy only an approved handoff into the new task. Keep private chats private. Rebuild notification preferences separately. |
| Knowledge and execution | Keep the source index and documents. Review visibility before creating references. Reconcile run artifacts and charges. Reauthorize providers separately. Never replay jobs to recreate history. |
| API, CLI, MCP and integrations | [Port 6.4 scripts](API-WORKFLOWS.md) before enabling writes. Inventory every caller, route, payload, output parser and permission. Keep 6.4 scripts pointed only at their isolated source. Port each script against the 7.0 contract, test stale writes and retries, and switch one writer at a time. Block cutover for any required missing operation. |

For each 6.4 lifecycle hook, [map the transition and check its effects](SOP-lifecycle-hooks.md#follow-a-transition-from-a-70-script) before retiring the old runner.

### Replace paired devices and automation credentials

VERITAS 7.0 has no device pairing exchange. Keep the 6.4 `device_pairing_codes` and `device_sessions` records in the protected source. Expire unused codes and revoke old device sessions at cutover. Record which clients need replacement access without copying the secrets into a task.

| Previous use | Replacement | Check before handoff |
| --- | --- | --- |
| A person using a paired device | Enroll the team server, invite the person and have them sign in on each device. | Check the workspace name and role. Sign out on one device and confirm the session ends there. |
| An agent reading board totals | Issue a new summary token for that client. | Check aggregate counts through `/api/agent/summary`. The token provides no interactive session or task editing rights. |
| A remote client controlling a local agent | There is no equivalent device grant. Leave the old automation stopped. | Have the machine owner review the local provider and working directory before starting a fresh assignment. A team sign-in cannot authorize that local run. |

For an agent or Claude Code assisting with migration, list every former device, its accountable person, intended operation and replacement in the private handoff record. Mark unsupported operations as blocked. Never turn a device code into an owner login, copy an existing session or substitute an unrelated API key.

### Rebuild a 6.4 goal and its verification checks

Keep the original `durable_goals` rows, task envelopes, verification records and run history in the protected 6.4 copy. The 7.0 task importer leaves those records there. Work from the [entity dictionary](v7/ENTITIES.md) and the import report. Reconcile every goal before turning off the old host.

| 6.4 record | What to do in 7.0 |
| --- | --- |
| Objective and root task | Find the new task in the ID map. Open Goals and create the objective. Link other tasks that share it. Record both goal identifiers in your reconciliation notes. |
| Workflow root without a task | Ask the owner to choose or create a task. Keep the old workflow ID with the source records. Leave the goal pending until the owner confirms the link. |
| Constraints and acceptance criteria | Preserve the constraints in the task description. Turn each testable criterion into a check. Compare the count and wording with the source. |
| Completion requirements and task envelope | Match each requirement ID, evidence kind and required flag to the intended check. Choose Human review, Test, Artifact or Other. Review the task’s proof and approval rules separately. A task-wide proof rule can cover more checks than the old required subset. Resolve that difference before relying on it. |
| Verification items, checked flags and evidence | Preserve the old descriptions, decisions and references. Verify the current work again. Record each outcome against the current check and link the relevant test, build, commit or pull request. A prior checked box alone cannot establish that the current revision passed. |
| Transitions, runs, budgets and rollover | Retain these for history. Retire scripts that post goal transitions, runs or rollovers. Creating a goal or recording a failed check does not launch an agent. Review any proposed follow-up as a separate action. |

For example, a goal to prevent duplicate orders might have a test for a repeated checkout request and a human check of the receipt. Record each result separately. If only the test has run, leave the receipt review open. Compare the new task’s Results and History with the reconciliation notes before handoff.

For the exact source fields, see the 6.4 [goal routes](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/routes/goals.ts), [completion requirements](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/schemas/task-envelope-schemas.ts) and [verification items](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/server/src/routes/task-verification.ts). The current [goal events](../standalone/public/goals.js) retain revisions and check editions. The [transition checks](../standalone/public/gates.js) evaluate proof and approval when work advances.

### Find familiar commands after the upgrade

Press **⌘ K** on Mac or **Ctrl K** on other keyboards. Search checks your current workspace permissions again when you choose a result. A search for an old command can show instructions as well as matching tasks.

| Earlier command | Where to go in 7 |
| --- | --- |
| Go to Home, Projects or Team workspaces | My work, the project picker or Switch workspace |
| Go to Board, Backlog or Archive | The selected project's Board, Backlog or task Archive. Project archive is separate. |
| Show List view, Blocked first or Due soon | List in the current project. Sorting also works when filters hide every row. |
| New Task, Board Chat or Squad Chat | Search by name. Board Chat is now Team chat. Squad Chat is now **Inbox → Activity**, with Actor set to **Agents and system**. It shows activity only. Keep 6.4 messages in the protected archive. The 7.0 feed does not forward messages or wake OpenClaw. |
| Go to Activity, Reports overview, Time or Decisions | Inbox activity or the matching Reports tab. Decisions covers reviews. |
| Go to Templates, Playbooks or Workflows | Library → Tasks or SOPs. Review each procedure and its actions before using it. |
| Apply Template to Selected Task | Use template creates a task. Transfer any needed details manually before retiring the old task. |
| Select Previous Task, Select Next Task or Open Selected Task | Search by title or ID. Use the arrow keys and Enter. |
| Move Task to To Do, In Progress, Blocked or Done | Open the task and change its status. Existing completion and approval checks still apply. |
| Copy Completion Packet | Open Handoff and review the current brief before choosing Copy brief. |
| Universal Search, Advanced search or Find | Use the same search field for tasks, commands and settings. |
| Switch to Light or Dark Mode, Open Settings or Open Logs and Diagnostics | Switch appearance, Settings or the permitted diagnostics entry. |
| Restart Local Server or Check for Updates | The server owner manages the server. Use the installation channel for Mac updates. |
| Operations, Evidence, Drift Monitor, Scoring or Policies | These standalone views have no direct replacement. Preserve the original data and verify any required reports before switching. |

### Open a saved 6.4 web link

Use the address of the new server with the old path. Sign in to the intended workspace first. A link with `?personal` opens the personal board in that browser. The page redirects below discard other query parameters, including filters. They do not import any data.

| Saved path | Where it goes in 7.0 |
| --- | --- |
| `/` | Your configured start page |
| `/reports` | Reports with your filters |
| `/activity` | Inbox → Activity |
| `/backlog`, `/archive` | Backlog or Archive in the active project. Check the project name before making changes. |
| `/templates`, `/workflows` | Library → Tasks or SOPs. Review and rebuild any automation separately. |
| `/workflows/{id}`, `/workflows/{id}/edit`, `/workflows/{id}/duplicate` | The ID must start with an ASCII letter or digit. It can contain ASCII letters, digits, hyphens and underscores. A notice explains how to recreate the workflow. Choose **View SOPs** to open the Library. The old ID never selects or changes an SOP. |
| `/time`, `/decisions` | Reports → Time or Decisions |
| `/operations`, `/evidence`, `/drift`, `/scoring`, `/policies` | A notice identifies the retired view. Keep the old workspace for these records. |

Old Settings links such as `/#settings/maintenance/maintenance-backup` open the matching section. Appearance, task editor and archive links focus the button that takes you to the current settings. Product mode, default agent, backup and API access links focus the relevant control or panel when available. Your role and Board only preferences still apply.

## 5. Acceptance and handoff

For **every** task verify the original ID, target number, project, status, priority, bin, type, description, complete checklist and dependency set. Compare counts by project and state, including deleted rows. Verify the comment transcript, minute totals and every backup-only field. Verify every attachment and version against the archive. Confirm each role using its own sign-in. Confirm old jobs cannot run concurrently. Record each discrepancy and keep the old system authoritative until the owner accepts the reconciliation.

For a shared server, back up the new workspace and restore it into a separate directory. Use the [native recovery commands](v7/rust/NATIVE.md#rehearse-native-server-recovery) for Rust or the [reference recovery commands](../standalone/README.md#back-up-and-recover-a-used-workspace) for Node.

For personal boards, reopen the same app or browser profile offline. In **Backups & maintenance**, check a saved backup. Restore it in a fresh profile and compare the tasks and files with the original. A server backup excludes personal boards. Rehearse rollback before allowing new writes. Retain the original installation and its verified archive for as long as any historical record depends on them.

## Roll back

```mermaid
flowchart TD
  A{Has the new board been written?} -->|No| B[Cancel preview and reopen 6.4]
  A -->|Yes| C[Stop writers and protect both copies]
  C --> D{Any new work after import?}
  D -->|Yes| E[Reconcile each new edit and external effect]
  D -->|No| F[Verify the isolated 6.4 restore]
  E --> F
  F --> G[Return clients to the verified 6.4 workspace]
  G --> H[Enable one set of jobs after verification]
```

### Verify the complete 6.4 restore before starting it

Restore the protected backup to a fresh private directory. Keep the restored app stopped and disconnected. **Never start the only recovery copy.** Check it against the original frozen workspace before opening SQLite. Opening either database can change its journal files. For an encrypted or compressed backup, compare the unpacked trees.

From the 7.0 source root, run this for the data directory and repeat for every separate file root and external volume recorded in step 1. Use the original locations from your private inventory, including configuration and archived attachments.

```sh
node scripts/compare-64-restore.mjs "$HOME/Private/frozen/data" "$HOME/Private/restored/data"
```

The command reads both directories and reports only the matched file count. It checks relative names, empty subdirectories, sizes and SHA-256 digests, including journals and files outside the 40 exported tables. It rejects missing, extra or changed entries, nested or identical roots, links, special files and trees without files. For linked storage, verify each backing volume separately and have the operator reconcile the links. A failure stops rollback. Investigate privately and restore a fresh copy before retrying.

A match proves file contents for the supplied roots only. Check ownership, permissions, encryption keys and external services separately. Use another working copy for the isolated 6.4 startup and database checks in step 1. Confirm that the application opens the expected workspace and can read the original attachments and history.

**Before reconnecting anyone**, compare access with the current revocation records. A file restore can bring back passwords, invitations, paired devices, sessions and tokens from the backup date. Keep network access and jobs disabled until the owner has invalidated stale access, rotated affected secrets and confirmed that previously revoked credentials fail. If there is no supported way to invalidate an old grant, keep the restore offline. Record the outcome in the private reconciliation log.

There is no automatic downgrade or migration batch undo. Keep the new copy for investigation. Never overwrite an existing workspace, clear site data, point 6.4 at 7.0 storage or erase the Mac board to undo an import. For a failed rehearsal, discard only the disposable destination after confirming the recovery copy. For help use [GitHub Q&A](https://github.com/BradGroux/veritas-kanban/discussions/categories/q-a) with sanitized counts and error messages only.

## Rehearse with the installed Mac exporter

On a Mac with the 6.4.0 app installed, Chrome and the 7.0 dependencies, run the following from the repository root. The test uses the Node reference server when `VERITAS_TEST_NATIVE` is unset. For the Rust rehearsal, [build the preview](v7/rust/NATIVE.md#build-and-start) and run `export VERITAS_TEST_NATIVE="$PWD/target/debug/vk"` before changing directories. Use the same selection for WebKit.

```sh
cd standalone
node --test test/installed-64.js
```

The test asks Launch Services to locate the older bundle and checks its version. It runs that installation’s server modules in a temporary home with a new SQLite database. Four fictional tasks cover editorial and software projects, an archive, a backlog and a dependency. The test exports both scopes, restores the full bundle into another 6.4 database and compares all 40 exported arrays. It imports the scoped tasks through the 7.0 interface on an offline personal board and a disposable server, then checks every task after reload. The rehearsal compares preview and committed ID maps, dispositions, project and type names, priorities, statuses, blocker warnings, titles, descriptions, comments, checklists, tracked minutes, bins and every dependency. The fixture covers four priorities and four statuses.

In the installed Mac rehearsal, the test copies the stopped data directory to a backup, restores it into another directory and compares the complete trees. The installed 6.4 exporter opens the recovered database and generates a new export for comparison against the frozen snapshot. All remaining import checks use the recovered files.

The 6.4 attachment service saves two different files named `notes.txt`. One stays on an active task and the other moves to the archive. The test reads both original files separately, compares their sizes and SHA-256 values with the export, then selects them by stored filename. It checks both task mappings in the preview and final reports and compares the file contents after reload and after server recovery. Keep both `tasks/attachments` and `tasks/archive-attachments` from your 6.4 storage root, including any custom locations. Restoring the SQLite export alone cannot recreate those files.

Before importing into 7.0, the rehearsal compares both exports with a closed 6.4 snapshot. It also compares the restored 6.4 database against the original exports and the re-export against the source. After the import, the rehearsal stops the shared server and takes a 7.0 workspace backup. It checks the checksum, task count and revision, restores to a new directory and confirms that the old session and password no longer work. After owner recovery, it compares the entire shared state and owner preferences with the imported workspace. Keep your original 6.4 rollback bundle and your 7.0 backup separately. Each restores into its own version.

Repeat with WebKit using `TEST_WEBKIT=$(node -p 'require("playwright").webkit.executablePath()') node --test test/installed-64.js` from `standalone/`. To run either browser against the 6.4 container, set `VERITAS_TEST_64_IMAGE` to its full local `sha256:` image ID. The test starts the container with networking disabled and uses a disposable volume.

This verifies the installed exporter and a controlled rollback. It does not launch the old GUI, migrate personal files from the Mac, exercise the Store sandbox or verify every historical feature. Repeat the acceptance checklist for your own authorized recovery copy.

### If a save or restore stops halfway

If the import shows **Save unconfirmed**, download the unconfirmed report
and keep the original export. Use **Retry** on the same screen. The browser
reuses the original request ID. If the first attempt committed before the
connection failed, the server returns its receipt. An interrupted personal
board transaction rolls back as a unit. Check the committed revision and
the source-to-task mapping before moving on. After a reload, inspect the
destination before starting another import.

For a server restore, leave an incomplete directory untouched. A
`.restoring` marker blocks startup even if the last database transaction
committed. Keep the original backup and restore into a new private
directory. Never move a database, WAL or shared-memory file from the
failed attempt into the retry. Compare counts and IDs before switching
writers. A successful retry cannot establish that a production backup is
complete without comparison to its source.

For the Rust preview, follow [native recovery](v7/rust/NATIVE.md#rehearse-native-server-recovery) and [transaction checks](v7/rust/NATIVE.md#transactions-and-recovery). Keep the original until every interrupted operation is accounted for.

For the Node reference, unset `VERITAS_TEST_NATIVE`. Run `node --test test/migrate.test.js test/recovery.test.js test/enrollment.test.js`
from `standalone/` to rehearse interrupted saves, process termination before and
after commit, simulated disk exhaustion, owner-only storage and recovery
into a fresh directory. These tests use disposable workspaces.

### Rehearse a Mac build 11 workspace upgrade

Run `cd standalone && node test/upgrade-rehearsal.mjs` from a checkout containing commit `b451d302` with the standalone dependencies installed. The rehearsal extracts that revision to a temporary directory and checks its lockfile against the current one. It opens disposable boards with a pricing document, a software task, test evidence and a reference linked to a procedure. It restores the original backups in separate destinations with each version. Compare the shared roles and journal as well as the tasks. This exercises the embedded web workspace and server code. Check signed packages separately.

**Rollback uses the original backup.** Keep any later changes in a separate backup and reconcile them before switching. An older build may discard new delivery fields. Never open the sole upgraded database in an older app.
