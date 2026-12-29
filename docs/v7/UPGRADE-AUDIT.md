# 6.4 to 7.0 upgrade audit

**Hold cutover for installations that depend on an unmapped feature.** This review compares [6.4.0](https://github.com/BradGroux/veritas-kanban/tree/206b89fa5ca35675a117c2de03b879c5774bd080) with [7.0 source after the task importer](https://github.com/BradGroux/veritas-kanban/tree/7d34dcea97d9a39eca5bb4c5b901f042d64293b0). Use the [migration runbook](../MIGRATION.md) and [entity dictionary](ENTITIES.md) before switching. Installing the Mac app does not transfer data.

## Scope and evidence

The comparison enumerated both Git trees recursively and read every blob, including binary assets, fixtures, tests, generated files and configuration. It recomputed Git object IDs and compared path, mode and content. No path filters or sampling were used for the tree comparison. An unchanged path can still be obsolete. A removed path can have a replacement elsewhere.

| Evidence | Inventory | Interpretation |
| --- | --- | --- |
| [Tree comparison](tree-audit.csv) | 2,455 old paths, 766 new paths, 2,678 distinct paths | 405 unchanged, 138 modified, 1,912 removed and 223 introduced |
| [HTTP recovery map](route-audit.csv) | All 95 source route modules, including shared registration and permission code | Migration treatment by module |
| [Interface declarations](surface-audit.csv) | 2,701 matches across both trees | 686 HTTP method registrations, 94 middleware and router mounts, 158 CLI commands, 17 aliases, 390 options, 42 MCP tool declarations, 681 React declarations, 86 Electron functions, 451 browser functions, 61 action comparisons and 35 Swift declarations |
| [Test declarations](test-audit.csv) | 5,702 literal test and suite declarations | Search by file and line for the original acceptance criteria. These are declarations, not execution results. |
| [Storage entities](ENTITIES.md) | 65 source tables including two full-text indexes. The original destination had 13 workspace tables and 5 admission tables. | 40 tables appear in a 6.4 format 3 bundle. Original-only data requires independent retention. |

The current [entity dictionary](ENTITIES.md) includes a sixth admission table, `pi_progress`. It stores the latest Pi phase and usage for each attempt. No 6.4 data goes into this table.

The source indexes use static declaration matching. A router may be mounted more than once. Options and aliases repeat under different parents. Computed paths, generated tests and inline callbacks need inspection in their containing file. Counts do not establish distinct endpoints, UI parity, performance, or test passage. The release checkout, installed packages, external services and real workspace exports require separate verification. Later branches are outside this snapshot.

## Build 6 comparison

The CSV inventories above preserve the original comparison. On December 23, 2026 we also read and verified every Git blob against the same 2,455 paths from 6.4.0. The counts below compare path, file mode and blob identity.

| Revision | Current paths | Distinct paths across both trees | Unchanged | Changed | Removed | Added |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| [Mac build 6](https://github.com/BradGroux/veritas-kanban/tree/caf4bae1) | 809 | 2,721 | 375 | 168 | 1,912 | 266 |
| [Runner and test updates](https://github.com/BradGroux/veritas-kanban/tree/f25bc1ce) | 810 | 2,722 | 375 | 168 | 1,912 | 267 |

All 95 legacy route modules have a recorded disposition. A disposition can require retaining the original workspace. Check the [migration guide](../MIGRATION.md) before moving data. [Build 6 verification](https://github.com/BradGroux/veritas-kanban/issues/1950#issuecomment-7985087474) records nine migration and recovery cases per channel. Track native file selection separately in [#2175](https://github.com/BradGroux/veritas-kanban/issues/2175).

## Planning and review source comparison

We compared every path and verified each Git object in 6.4.0 and [revision 72eff232](https://github.com/BradGroux/veritas-kanban/tree/72eff232878b89940507c23fd56aad048255a328). The trees contain 2,455 and 827 paths respectively. Of 3,007 distinct paths, 50 stayed the same, 225 changed, 2,180 disappeared and 552 were added.

The recovery map covers all 95 original route modules. All 2,158 original interface entries and 5,467 original test entries in the inventories above point to source files and have a recorded treatment. The dictionary now covers 33 destination tables, including optional client and operator stores. These checks establish inventory coverage. Test each workflow you depend on before switching.

### Changes since the planning comparison

The importer now lists omitted fields inside checklist items, comments,
dependencies and time records. It flags partial minutes. Use the
[report and field map](../MIGRATION.md#task-field-map) to reconcile each task
before you retire the original workspace.

If a 6.4 automation checked a plan, first decide what it checked. A
[local checklist reader](examples/README.md#try-a-local-checklist-worker)
returns unchecked lines. A [brief check](CONNECTION-CALLER.md#check-a-brief)
flags missing fields in one saved edition. Both require fresh permissions.
Neither imports an old schedule, edits a plan or approves a release.

## Upgrade decisions

```mermaid
flowchart TD
  A[Inventory each dependency] --> B{Has a 7.0 counterpart?}
  B -->|Yes| C{Can the data move?}
  C -->|Mapped| D[Rehearse and compare every record]
  C -->|Manual| E[Recreate with the owner and verify]
  B -->|No| F{Still required?}
  C -->|No transfer or manual path| F
  F -->|Yes| G[Block the switch and retain 6.4]
  F -->|No| H[Document retirement and preserve the archive]
  D --> I[Collect verification evidence]
  E --> I
  H --> I
```

### Individuals and teams

| 6.4 area | 7.0 counterpart | What still needs attention |
| --- | --- | --- |
| Board, backlog, columns, bulk edits and task list | Board, List, Plan, Calendar, Backlog and Archive | Imported task stages are normalized. Recreate custom views, filters, ordering, empty projects and unused types. Verify board moves and archived deadlines. |
| Task detail, comments, checks, dependencies, blockers, selection and conflicts | Task editor, checklists, links, drafts and field comparison | Imported comments lose native authorship and individual comment IDs. Nested acceptance criteria, timer entries, old move receipts and prior edit versions remain in 6.4. |
| Recycle bin, archive, cleanup | Archive and restore | Deleted records stay excluded. Old purge dates cannot be enforced by copying a task. Check retention before moving. |
| Reviews, QA gates, artifacts, work products and decisions | Results, version history, expected outputs and review | No automatic artifact, approval, score or historical decision import. Preserve source evidence. Reattach or repeat work only with approval. |
| Task templates, session templates and prompt versions | Library tasks, SOPs, references, actions and skills | Recreate each useful template manually. An SOP can describe steps without executing the old workflow. |
| Sprints, planning ceremonies, velocity, digest and configurable dashboard widgets | Project planning, My work and Reports | No direct sprint or digest migration. Preserve sprint membership and historical reports. Avoid introducing a replacement planning system solely to import data. |
| Account onboarding, identity providers, device sessions and multi-user settings | Local owner, team invitation, password, browser sessions and recovery key | No automatic user mapping or session reuse. Private networking alone grants no workspace access. Verify sign-out and revocation with each role. |
| Chat, shared resources, broadcasts, reader state and notifications | Private chat, project rooms, task threads and Inbox | No conversation, broadcast history, external subscription or read-state conversion. Review confidentiality before manually sharing handoffs. |
| Search, documentation, knowledge collections and lessons | Search, Library references and help | No knowledge ingestion history, index or proposal migration. Recheck visibility and source links. |
| Theme, shortcuts, dialogs, dashboard layout and desktop notifications | Settings, keyboard controls, responsive browser and Mac menus | Retest focus, zoom, narrow screens, screen readers and native notifications. Old preferences, window layouts and popouts are not restored. |

### Agent and integration boundaries

| Earlier capability | Decision before switching |
| --- | --- |
| Agent registry, profiles, routing, delegated work and squad control | Check the specific adapter, role and host against local agent support. Team access does not imply permission to run host tools. Recreate allowed profiles and budgets with minimal access. |
| Run sessions, terminals, streams, recovery, attempts and supervision | Stop jobs and retain transcripts and artifacts. No live process, terminal, attempt lease, checkpoint or approval transfer. Reconcile side effects before restarting. |
| Worktrees, diffs, GitHub sync, external trackers, Buzz, webhooks and n8n | Verify repository state externally. Local Git evidence and offline issue imports do not supply upstream synchronization, branch switching, rollback or webhooks. Disable duplicate writers. |
| Automation, workflow designer, step execution, scheduled deliverables, hooks and monitors | Inventory every timer, trigger, conditional branch, callback and retry. Rebuild simple recurring tasks or procedures. Retain the old runner if a required step cannot be expressed. |
| Skill risk and capability profiles, policy engines, sandbox controls, tool servers, credential broker | No direct permission translation. Treat skills as instructions. Do not restore an old trust decision, tool grant or token from a backup. Keep unsupported privileged work disabled. |
| Scoring, drift, feedback, reflections, lessons, goals and cost prediction | Keep original history for accountability. Recreate ongoing goals, evaluate current work independently and reconcile billing outside the app. |
| Activity, governance, reporting, traces, telemetry, Prometheus and system health | Verify alert destinations, health checks, report definitions and audit retention separately. Board history and workspace audit cannot stand in for provider telemetry or old decision traces. |

For a local sender, [set up a new webhook](CONNECTION-CALLER.md#receive-a-local-webhook) and test its mapping with fictional data. For scheduled work, [rehearse a project update](examples/README.md#schedule-a-project-update-for-review). Recreate the permissions and schedules you need. VERITAS leaves the 6.4 settings in the original workspace.

### Every command family

The [interface index](surface-audit.csv) records the parent source file, line and declaration. Use the original parent command and options together. Treat all scripts as incompatible until tested.

| 6.4 command modules | Migration treatment |
| --- | --- |
| tasks, backlog, projects, comments, time, work-products | Map IDs through legacyId. Verify new role, revision, output shape, field constraints and task history. Rebuild comment or time reports from the original archive. |
| setup, workspaces, sqlite, snapshot, doctor | Replace port, host, storage, authentication and diagnostic assumptions. Use the format 3 checker and the 7.0 backup commands for their respective formats. |
| agents, agent-status, admission, queue-monitors, automation, scheduler, workflow | Verify each engine and operation separately. No pending work may be replayed automatically. |
| acp, tool-servers, github | Reconfigure integrations separately. No automatic stdio server, provider credential, live GitHub or tool configuration migration. |
| prompts, goals, notifications, summary, usage, sprints | Recreate active instructions and goals, rebuild reports and alerts and keep sprint history separately. |

The nine earlier MCP tool modules cover agents, automation, comments, notifications, projects, sprints, summary, tasks and tool control. The 7.0 link client exposes task links and optional assignment and field tools. Re-enumerate tools and schemas for each client before granting access. No older tool name should be treated as an alias based on similar wording.

### Distribution and operations

| Area | Required action |
| --- | --- |
| Electron, bundled server, updater, deep links and Homebrew | Keep 6.4. Use the separate SwiftUI and WebKit app. Check all shortcuts, links, login flows, erased-data isolation, updates and installed bundle identity on each distribution. Do not repoint the old updater. |
| Dockerfile, Compose files, volumes and image checks | Keep the old volume separate. Follow the [7.0 Compose guide](CONTAINERS.md) to create a local server with a new volume. Test health, restart, backup and rollback before switching. |
| Server alias paths, private network, websocket and browser offline cache | Reconfigure for one private host, correct origin, port and proxy headers. Recheck session expiry, offline reload and edits after disconnect. Preserve old browser storage until recovery is verified. |
| E2E, benchmarks, packaging and release evidence | Run the new suite and reconcile old test intent against it. Electron-specific native and documentation-media verification cannot prove Swift package acceptance. Keep release blocked pending matching evidence. |
| Docs, examples, agent profiles and catalog | Use the 7.0 handbook. Preserve historical sources and hashes until dependent catalog entries have been replaced. Treat old script and API examples as 6.4-only. |

[Migration blocker](https://github.com/BradGroux/veritas-kanban/issues/2159) · [Script coverage](https://github.com/BradGroux/veritas-kanban/issues/2152) · [Audit follow-up](https://github.com/BradGroux/veritas-kanban/issues/2160) · [Launch](https://github.com/BradGroux/veritas-kanban/issues/2130)
