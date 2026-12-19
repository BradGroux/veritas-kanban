# VERITAS 7.x design review

From [Digital Meld](https://digitalmeld.io)

**V**erifiable **E**xecution, **R**easoning, **I**ntelligence, **T**ask **A**utomation & **S**trategy

_Veritas in actis._ Truth in action.

A local-first workspace for humans and AI agents to plan, execute, and verify work together.

Use **Board → Filter** for Backlog and Archive, **Home** for the team handoff, **Projects** for imports and **Playbooks** for templates and automation. Find evidence and decisions in **Activity**, time in **Reports**, and connection diagnostics and permissions in **Settings**. On VK-133, check Results for the files and follow the repeated launch problem into History.

Start with **New task** and type a title. For repeat work, try **Playbooks**. Switch between a newsletter and a bug fix, edit a check, then create the task. The 7.1 handoff and 7.2 comparison use fictional data. In a task, open **More** for Run, Git, Overview and Handoff.

[Workspace proposal](WORKSPACE.md) · [Roadmap](https://github.com/BradGroux/veritas-kanban/issues/1952)

Select the VERITAS wordmark to open About, or choose Getting started under More. About links to Digital Meld, X, GitHub, YouTube, LinkedIn and Buy me a coffee. These external links open only when selected.

[Simplification decisions](SIMPLIFY.md) · [Team workspaces](TEAM-WORKSPACES.md) · [Downloadable prototype](Veritas-7.html) · [Board and task views](#board-and-task-views) · [Workspace tour](#workspace-tour) · [Settings map](#settings-map)

On GitHub, open the prototype link and choose **Download raw file**. Open the saved HTML in a browser. The mockup uses the Veritas Kanban icon and synthetic data. It works offline. No sign-in, installation or server required. Reload to restore the last project, layout, sort order, task filter and owner filter. Sample edits and search text clear on reload. Reset preview clears saved preferences too.

![Board in light mode](shots/board.png)

## Board and task views

Try finding the release blocker, VK-133. Compare the three layouts with the same filter. Open the task, change a check, then read Handoff. Use the arrow keys to move between tasks outside editing fields. Escape closes the drawer. The moon or sun in the header changes theme.

| View                      | What to try                                                                                                                                  | Screens                                                                 |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Cards                     | Read the next check or blocker without opening a task. Drag a card between stages.                                                           | [Light](shots/board.png) · [Dark](shots/board-dark.png)                 |
| Project board             | Switch to Developer portal to see its accent, pinned work in Projects and a separate task set.                                               | [Light](shots/portal.png) · [Dark](shots/portal-dark.png)               |
| Agent ownership           | On VK-138, request a handoff. Codex keeps the session until the work ends.                                                                   | [Light](shots/task-holder.png) · [Dark](shots/task-holder-dark.png)     |
| Field recovery            | Compare the current and earlier descriptions on VK-133. Restore one field and check the new history entry.                                   | [Light](shots/task-restore.png) · [Dark](shots/task-restore-dark.png)   |
| Git evidence              | Copy a full sample ID, unlink it or resolve abc2145 against a simulated repository.                                                          | [Light](shots/task-git.png) · [Dark](shots/task-git-dark.png)           |
| Home on a phone           | Review upcoming work and open tasks across projects.                                                                                         | [Light](shots/mobile-home.png) · [Dark](shots/mobile-home-dark.png)     |
| Fix a bug · 7.0           | Compare the same checklist editor with a developer example. Choose who prepares the draft.                                                   | [Light](shots/play-code.png) · [Dark](shots/play-code-dark.png)         |
| Share and follow up · 7.1 | Review a sample deliverable, confirm a simulated handoff and try recovery.                                                                   | [Light](shots/share.png) · [Dark](shots/share-dark.png)                 |
| Try a change · 7.2        | Compare a trial with the original and keep or undo the proposed check.                                                                       | [Light](shots/improve.png) · [Dark](shots/improve-dark.png)             |
| Phone · Waiting           | VK-133 is waiting for launch approval. The due date stays visible.                                                                           | [Light](shots/phone-wait.png) · [Dark](shots/phone-wait-dark.png)       |
| Phone · Ready to act      | After moving VK-133 to In progress, the row shows Confirm launch. The owner, date and check count stay the same.                             | [Light](shots/phone-next.png) · [Dark](shots/phone-next-dark.png)       |
| List · Blocked first      | Sort List by blockers or due date. Move VK-133 to In progress and look for Confirm launch with the overdue date. Reload to restore the view. | [Light](shots/list-blocked.png) · [Dark](shots/list-blocked-dark.png)   |
| Collapsed sidebar         | Use the sidebar button beside Workspaces to switch between labels and icons. On a phone the same control opens the navigation drawer.        | [Light](shots/sidebar.png) · [Dark](shots/sidebar-dark.png)             |
| Compact                   | Scan the next step and due date in denser columns. Open a task to read long checks.                                                          | [Light](shots/compact.png) · [Dark](shots/compact-dark.png)             |
| List                      | Sort across stages by ID, task, status, owner or checks. Click again to reverse. The drawer follows the sorted order.                        | [Light](shots/list.png) · [Dark](shots/list-dark.png)                   |
| Quick find                | Press Ctrl or Cmd + K and type review. Try reconnect code, a project name, or Show list view.                                                | [Light](shots/find.png) · [Dark](shots/find-dark.png)                   |
| New task                  | Choose a starting column and enter a title. The new task opens for editing.                                                                  | [Light](shots/new.png) · [Dark](shots/new-dark.png)                     |
| Task · Plan               | Edit the description or owner and check off a step.                                                                                          | [Light](shots/task-plan.png) · [Dark](shots/task-plan-dark.png)         |
| Task · History            | Look for your latest ownership or status change.                                                                                             | [Light](shots/task-history.png) · [Dark](shots/task-history-dark.png)   |
| Task · Results            | Compare completed checks with the next outstanding one.                                                                                      | [Light](shots/task-results.png) · [Dark](shots/task-results-dark.png)   |
| Task · Handoff            | Copy a brief with the remaining work and blocker.                                                                                            | [Light](shots/task-handoff.png) · [Dark](shots/task-handoff-dark.png)   |
| Task · Overview           | Check ownership, task type and next action in one place.                                                                                     | [Light](shots/task-overview.png) · [Dark](shots/task-overview-dark.png) |
| Task · Run                | Inspect the proposed executor and scope. No agent starts.                                                                                    | [Light](shots/task-run.png) · [Dark](shots/task-run-dark.png)           |
| Task · Chat               | Write a task-specific reply and switch tasks to compare separate threads.                                                                    | [Light](shots/task-chat.png) · [Dark](shots/task-chat-dark.png)         |
| Pi and Rex                | In Run, choose Pi as executor and Rex terminal to follow status. Both are simulated. See the [integration plan](PI-AND-REX.md).              | [Light](shots/task-pi-rex.png) · [Dark](shots/task-pi-rex-dark.png)     |
| Phone · Cards             | Switch stage tabs to keep a full-width card readable.                                                                                        | [Light](shots/phone.png) · [Dark](shots/phone-dark.png)                 |
| Phone · List              | Find VK-138 and read Check access after reconnect alongside Today. Open a task for the full text.                                            | [Light](shots/phone-list.png) · [Dark](shots/phone-list-dark.png)       |
| Phone · Task              | Use the whole viewport for editing and close to return to the board.                                                                         | [Light](shots/phone-task.png) · [Dark](shots/phone-task-dark.png)       |

## Workspace tour

![Reports in dark mode](shots/dashboard-dark.png)

The Board, Home, drawer and change feed share local edits. Session ownership, handoffs and Git lookups are simulations. Pasted imports stay in memory and reset on reload. Charts, activity, workflow evidence and policy examples use fixed snapshots. Replies stay in memory. Nothing is sent to an agent or external service.

| View                   | What to try                                                                                                                                               | Screens                                                           |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Playbooks              | Use a checklist when a task repeats. Start with just a title any time. Edit the newsletter checklist and create a task. Skip the checklist with New task. | [Light](shots/playbooks.png) · [Dark](shots/playbooks-dark.png)   |
| Team workspaces        | Personal or shared · Offline design preview Switch between the local board and Release team. See the team walkthrough below.                              | [Light](shots/teams.png) · [Dark](shots/teams-dark.png)           |
| Home                   | Across all projects · Sample week Open a blocker or review the latest edit.                                                                               | [Light](shots/home.png) · [Dark](shots/home-dark.png)             |
| Projects               | Choose a board or open a pinned task. Pin or unpin a task in its drawer, then return here.                                                                | [Light](shots/projects.png) · [Dark](shots/projects-dark.png)     |
| Connection diagnostics | Follow changes across projects or resume from a saved sequence. Enter 82, pause updates, add an event and resume.                                         | [Light](shots/changes.png) · [Dark](shots/changes-dark.png)       |
| Offline import         | Review a local export before adding tasks. Try Jira CSV, Linear CSV or GitHub JSON. Only IDs and titles are read, with up to 100 rows.                    | [Light](shots/imports.png) · [Dark](shots/imports-dark.png)       |
| Keyboard shortcuts     | Focus a task with Tab or open its drawer before using task shortcuts. Try F2, the bracket keys and D on a focused card.                                   | [Light](shots/shortcuts.png) · [Dark](shots/shortcuts-dark.png)   |
| Reports                | Compare the current workload with a sample week of throughput. Open a blocker from Needs attention.                                                       | [Light](shots/dashboard.png) · [Dark](shots/dashboard-dark.png)   |
| Activity               | Follow changes to the release, newest first. Filter to one person or agent.                                                                               | [Light](shots/activity.png) · [Dark](shots/activity-dark.png)     |
| Backlog                | Choose what to bring into the next planning session. Bring the keyboard hints into To do.                                                                 | [Light](shots/backlog.png) · [Dark](shots/backlog-dark.png)       |
| Archive                | Restore an archived task before the recovery window closes. Restore the oldest sample before it expires.                                                  | [Light](shots/archive.png) · [Dark](shots/archive-dark.png)       |
| Templates              | Start a new task with a reusable set of acceptance checks. Use Design review and inspect the four checks.                                                 | [Light](shots/templates.png) · [Dark](shots/templates-dark.png)   |
| Workflows              | Inspect the steps and review gates in a sample workflow. Switch from release to design review.                                                            | [Light](shots/workflows.png) · [Dark](shots/workflows-dark.png)   |
| Team handoff           | Prepare a handover from the work that still needs attention. Compare outstanding decisions with finished work.                                            | [Light](shots/operations.png) · [Dark](shots/operations-dark.png) |
| Evidence timeline      | Follow a decision back to its supporting checks. Compare the build and demo checks.                                                                       | [Light](shots/evidence.png) · [Dark](shots/evidence-dark.png)     |
| Time breakdowns        | Compare logged effort with elapsed time for the sample week. Switch metrics and compare owners.                                                           | [Light](shots/time.png) · [Dark](shots/time-dark.png)             |
| Decision audit trail   | Read the reasoning and tradeoffs behind a decision. Compare the rationale for release and navigation changes.                                             | [Light](shots/decisions.png) · [Dark](shots/decisions-dark.png)   |
| Policies               | Inspect the rule that governs an action and who can approve it. Switch roles to compare publication rights.                                               | [Light](shots/policies.png) · [Dark](shots/policies-dark.png)     |
| Board Chat             | Talk through a question about the current board. Ask about VK-133 and follow the task link.                                                               | [Light](shots/chat.png) · [Dark](shots/chat-dark.png)             |
| Squad Chat             | Follow agent messages and system events for the release squad. Compare agent replies with system events and open VK-138.                                  | [Light](shots/squad.png) · [Dark](shots/squad-dark.png)           |
| Notifications          | Review requests and updates without losing the task they belong to. Open the linked task and mark an update read.                                         | [Light](shots/alerts.png) · [Dark](shots/alerts-dark.png)         |
| About VERITAS          | Veritas Kanban · 7.0 design preview Select the VERITAS wordmark to revisit the name and motto.                                                            | [Light](shots/about.png) · [Dark](shots/about-dark.png)           |
| Getting started        | Choose a starting point for the sample workspace. Choose a sample board, a checklist or setup.                                                            | [Light](shots/welcome.png) · [Dark](shots/welcome-dark.png)       |

## Team workspaces and remote sign-in

![Release team board](shots/team-board-dark.png)

Start at **Team workspaces**. You can also use **Settings → Team workspaces**. The sample uses fictional accounts in a single browser tab. It never checks credentials, connects to a server or sends an invitation. [Read the implementation requirements](TEAM-WORKSPACES.md).

| View                  | What to try                                                                         | Screens                                                                         |
| --------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Release team          | See the assigned person, executing agent, reviewer and sample presence. Open TM-42. | [Light](shots/team-board.png) · [Dark](shots/team-board-dark.png)               |
| Shared task           | Assign a person, pick an agent or watcher and mention Jo in a reply.                | [Light](shots/team-task.png) · [Dark](shots/team-task-dark.png)                 |
| Concurrent edits      | Edit the team note, simulate a second edit and choose which version to keep.        | [Light](shots/team-conflict.png) · [Dark](shots/team-conflict-dark.png)         |
| Inbox                 | Check pending reviews, mentions and access changes.                                 | [Light](shots/team-inbox.png) · [Dark](shots/team-inbox-dark.png)               |
| People                | Change a member role or update the pending invitation for Taylor.                   | [Light](shots/team-people.png) · [Dark](shots/team-people-dark.png)             |
| Join a workspace      | Accept the sample invitation, then sign in separately.                              | [Light](shots/team-invite.png) · [Dark](shots/team-invite-dark.png)             |
| Browser sign-in       | Choose a fictional identity and sign in. The password box is disabled.              | [Light](shots/team-login.png) · [Dark](shots/team-login-dark.png)               |
| Reviewer              | Sign in as Jo Park. Open TM-42 and approve or request changes.                      | [Light](shots/team-review.png) · [Dark](shots/team-review-dark.png)             |
| Read-only             | Sign in as Eli Chen to compare the available controls.                              | [Light](shots/team-readonly.png) · [Dark](shots/team-readonly-dark.png)         |
| Sessions              | As Alex, revoke another session or simulate expiry of your own.                     | [Light](shots/team-sessions.png) · [Dark](shots/team-sessions-dark.png)         |
| Expired session       | Shared content is hidden until you sign in again.                                   | [Light](shots/team-expired.png) · [Dark](shots/team-expired-dark.png)           |
| Remote login disabled | Disable remote login in Sessions and check the explanation before sign-in.          | [Light](shots/team-disabled.png) · [Dark](shots/team-disabled-dark.png)         |
| Phone sign-in         | Compare remote sign-in and returning to the personal board on a phone.              | [Light](shots/team-mobile-login.png) · [Dark](shots/team-mobile-login-dark.png) |

## Settings map

![Settings categories](shots/settings.png)

Search **Security**, **Queues** or **Maintenance** in the [directory](shots/settings.png) ([dark](shots/settings-dark.png)). Select a result to see the old and proposed locations. Use the access toggle to preview a restricted section. Example fields illustrate placement. Only selected controls such as appearance and Board layout change the interface.

The current labels and section checks come from [SettingsDialog](../web/src/components/settings/SettingsDialog.tsx). A dash means no additional section check. Individual controls can have further requirements. API tokens require **admin:manage** and default agent selection requires **agent:read**. The prototype simulates visibility and does not enforce real permissions.

| Current group / tab           | Proposed group / page                       | Example controls                                                                         | Section permission | Board only  | Screens                                                                                                     |
| ----------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------ | ----------- | ----------------------------------------------------------------------------------------------------------- |
| Core / General                | Workspace / General                         | Appearance, Product mode, Display name, Default agent                                    | —                  | With access | [Light](shots/settings-general.png) · [Dark](shots/settings-general-dark.png)                               |
| Core / Board                  | Workspace / Board layout                    | Default view, Show dashboard, Archive suggestions, Columns                               | —                  | With access | [Light](shots/settings-board.png) · [Dark](shots/settings-board-dark.png)                                   |
| Core / Tasks                  | Workspace / Task behavior                   | Markdown editor, Time tracking, Complete when subtasks finish, Dependencies, Attachments | —                  | With access | [Light](shots/settings-tasks.png) · [Dark](shots/settings-tasks-dark.png)                                   |
| Collaboration / Notifications | Workspace / Notifications                   | In-app alerts, Approval requests, Squad Chat, Email delivery, Buzz                       | —                  | With access | [Light](shots/settings-notifications.png) · [Dark](shots/settings-notifications-dark.png)                   |
| Collaboration / Multi-user    | People & access / Members & API access      | Members, Invitations, Trusted devices, API tokens                                        | workspace:read     | With access | [Light](shots/settings-multi-user.png) · [Dark](shots/settings-multi-user-dark.png)                         |
| Governance / Security         | People & access / Sign-in & recovery        | Password, Recovery key, ChatGPT sign-in, Active sessions                                 | settings:read      | With access | [Light](shots/settings-security.png) · [Dark](shots/settings-security-dark.png)                             |
| Collaboration / Workspaces    | People & access / Workspace connections     | Source workspace, Capability, Approval, Available capacity                               | workspace:read     | With access | [Light](shots/settings-workspace-capabilities.png) · [Dark](shots/settings-workspace-capabilities-dark.png) |
| Governance / Shared Resources | People & access / Shared resources          | Resource sharing, Maximum resources, Shared references, Scope                            | —                  | With access | [Light](shots/settings-shared-resources.png) · [Dark](shots/settings-shared-resources-dark.png)             |
| Core / Agents                 | Agents & automation / Providers & routing   | Codex, Claude Code, Ollama, Routing profile, Compatibility, Pi (planned), Rex (optional) | agent:read         | Hidden      | [Light](shots/settings-agents.png) · [Dark](shots/settings-agents-dark.png)                                 |
| Collaboration / Delegation    | Agents & automation / Delegation            | Delegate, Duration, Scope, Expires                                                       | agent:read         | Hidden      | [Light](shots/settings-delegation.png) · [Dark](shots/settings-delegation-dark.png)                         |
| Automation / Scheduler        | Agents & automation / Schedules             | Objective, Schedule, Time zone, Automatic start                                          | workflow:read      | Hidden      | [Light](shots/settings-scheduler.png) · [Dark](shots/settings-scheduler-dark.png)                           |
| Automation / Queues           | Agents & automation / Queue monitors        | Queue, Monitor, Check interval, Waiting                                                  | workflow:read      | Hidden      | [Light](shots/settings-queue-monitors.png) · [Dark](shots/settings-queue-monitors-dark.png)                 |
| Automation / Reflections      | Agents & automation / Lessons & reflections | Promotion queue, Source, Correction, Approval                                            | workflow:read      | Hidden      | [Light](shots/settings-reflections.png) · [Dark](shots/settings-reflections-dark.png)                       |
| Automation / Trackers         | Agents & automation / Issue trackers        | Provider, Project, Direction, Last check                                                 | settings:read      | With access | [Light](shots/settings-trackers.png) · [Dark](shots/settings-trackers-dark.png)                             |
| Governance / Tool Policies    | Rules & quality / Tool permissions          | Role, Read project files, Write files, Publish a release                                 | policy:read        | Hidden      | [Light](shots/settings-tool-policies.png) · [Dark](shots/settings-tool-policies-dark.png)                   |
| Governance / Enforcement      | Rules & quality / Completion gates          | Review gate, Closing comment, Design review, Verification evidence                       | policy:read        | Hidden      | [Light](shots/settings-enforcement.png) · [Dark](shots/settings-enforcement-dark.png)                       |
| Governance / Doc Freshness    | Rules & quality / Document freshness        | Check freshness, Maximum age, Alert on stale, Auto-create task                           | —                  | With access | [Light](shots/settings-doc-freshness.png) · [Dark](shots/settings-doc-freshness-dark.png)                   |
| Core / Data                   | Storage & recovery / Retention & budgets    | Telemetry collection, Retention period, Budget warning, Archive suggestions after        | backup:read        | With access | [Light](shots/settings-data.png) · [Dark](shots/settings-data-dark.png)                                     |
| System / Maintenance          | Storage & recovery / Backups & maintenance  | SQLite integrity, Backup and restore, Storage used, Logs, Debug bundle                   | backup:read        | With access | [Light](shots/settings-maintenance.png) · [Dark](shots/settings-maintenance-dark.png)                       |
| System / Manage               | Storage & recovery / Projects & cleanup     | Task types, Projects, Sprints, Task templates, Cleanup                                   | backup:read        | With access | [Light](shots/settings-manage.png) · [Dark](shots/settings-manage-dark.png)                                 |

| View              | What to try                                                                                                                                                    | Screens                                                       |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Limited access    | Compare the restricted Projects & cleanup page with full access.                                                                                               | [Light](shots/limited.png) · [Dark](shots/limited-dark.png)   |
| Settings transfer | Compare export with import and reset. Import and reset require `settings:write`. Settings transfer is separate from task backups. No files or defaults change. | [Light](shots/transfer.png) · [Dark](shots/transfer-dark.png) |
