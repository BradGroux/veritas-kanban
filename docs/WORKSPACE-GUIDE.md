# Veritas Kanban workspace guide

> Legacy workspace reference. The commands and screens below apply to the earlier stack. See the [VERITAS 7 handbook](README.md) for current instructions.

**VERITAS from [Digital Meld](https://digitalmeld.io/)**

Verifiable Execution, Reasoning, Intelligence, Task Automation & Strategy

A personal board runs on your computer and works offline for local task tracking. A team board lives on the server your operator manages. Start with [Getting Started](GETTING-STARTED.md) for your first board or [Sign in to a team board](TEAM-BROWSER.md) for shared access.

[Why VK is changing in 7.0, the proposed journey map and optional practice projects](V7-DESIGN.md)

## Plan work on the board

Open **Board** and select **New Task**. Give the task an action and a way to tell when it is complete. For example, create “Review the welcome email” in the **Launch** project and add a verification step to check the sign-up link. Open the task to update its details or move it. You can change its stage with a labeled control when dragging is unavailable or inconvenient.

| Board view  | Try it with the Launch project                                                                                                                                                                                   |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Cards**   | See work grouped by stage. Open “Review the welcome email” to read the brief, or move it to **In Progress** when work begins.                                                                                    |
| **Compact** | Keep the same stage columns with denser cards. Use this during a stand-up to scan a busy **In Progress** column.                                                                                                 |
| **List**    | Compare task IDs, titles, stages, owners and checks in rows. Use **Due soon** before a deadline review or **Blocked first** to find work that needs help. **Board order** returns the list to the board’s order. |

On narrow screens, use **All** or a stage such as **In Progress** to focus the board. Open **Filters and views** to narrow by project, type or agent, or search for a task. Use **Save view** to name a filter combination, such as “Launch bugs,” and select it again from **Saved board view**. You can set it as the default for an unfiltered board link. **Use default view** in the layout controls restores the default Cards, Compact or List layout. A saved filter and a layout choice control different parts of the screen.

Use **Home** to see work that needs attention, deadlines and recent items. Use **Projects** to switch from **Launch** to **Support**. Put an idea such as “Try a second welcome email” in **Backlog** while it is still undecided. Use **Archive** to find work you have moved off the active board.

## Choose where to talk

On desktop, **Board Chat** and **Squad Chat** share the right dock. Open **Task Chat** from the task itself. Chat availability follows the workspace, task and account permissions.

| Channel        | Example                                                                                                                                                                                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Board Chat** | Select the **Launch** project and start a conversation about the release checklist. When a project is selected, board conversations are scoped to that project. Automated replies require the configured chat gateway.                                             |
| **Task Chat**  | On “Review the welcome email,” ask for possible edge cases and copy the task chat link for a colleague with access. The conversation is tied to that task. Save a final decision or checklist in the task when it becomes part of the work.                        |
| **Squad Chat** | Post “The welcome email is ready for review,” reply in the thread, and mark the agreed send time as a decision. Use the sender filter or hide system messages during a discussion. External delivery follows the webhook and sender settings in **Notifications**. |

Board and Task Chat offer **Ask** and **Build**. Use **Ask** to request information and **Build** to request changes. The gateway and its permissions determine which actions actually run. Use the task’s **Run** and **Results** views when you need a tracked agent run and its evidence.

## Keep ownership clear when using agents

Open the task’s **Plan → People** and choose an **Owner**, an optional **Reviewer** and any **Watchers** when the workspace offers those controls. For example, assign Sam as owner of the welcome email and Jo as reviewer. Keep Sam as owner when you select a configured agent in **Run** to check the email. The People assignment is for workspace members and the Run selection controls who executes the agent attempt.

Before starting a managed agent, check its provider, workspace and readiness in **Run**. A managed worktree is the task’s own working copy of a repository. If the attempt shows **Queued**, VERITAS has accepted it. Wait and follow that attempt in **History**. In a managed run, VERITAS and the configured runner record the attempt’s progress and outcome. Review the result and supporting work in **Results**, and make any human approval from the task when required.

A local administrator can use **Request handoff** for a running attempt. The current worker holds the run until an approved handoff takes effect on restart. Before reattaching, the replacement on the same computer verifies the old worker exited and the original run still matches. If reattachment is unavailable, confirm the original process has stopped before starting another attempt. See [Agent Providers](AGENT-PROVIDERS.md#hand-off-a-running-task).

### Ask Pi for a text reply

On a writable task on your personal installation, open **Run → Pi helper** as the local installation owner. Choose **gpt-6-luna** or **gpt-6.2-sol** and enter up to 4,000 characters. For example, enter “Suggest three subject lines for a welcome email.” Choose **Review prompt**, check the exact text and model, then **Confirm and send**. The confirmation works once and expires after two minutes.

The helper requires the Apple Silicon Homebrew installation of **Pi 1.10.0** and a local Pi sign-in to **openai-codex**. Its supported Pi agent directory contains the owner-private sign-in file and may contain the optional models file. The helper sends the text you entered and uses your Pi account’s ChatGPT model allowance. It runs in an empty temporary folder with tools, extensions, MCP integrations, project discovery and session persistence disabled. It has network access for the model reply. The result is text for you to review or copy. The helper cannot edit files, approve actions, change task state or take over a managed task run.

Closing the helper dialog lets the request continue while the task stays open. **Cancel Pi request**, leaving the task or losing the connection stops the request. **Settings → Agents → Check Pi** is an offline installation check that sends zero prompts and uses a private home directory. Sign-in and model access for your usual Pi account are checked separately. Automatic Pi task execution is unavailable. See [Pi setup and readiness](AGENT-PROVIDERS.md#ask-pi-for-a-text-reply).

### Watch a run in Rex

On the Mac that runs the task, a local administrator using Apple Silicon Homebrew installations of Node and Rex can open a running managed task with an active worktree, choose **Run → Follow in Rex**, select an existing local Rex session, then choose **Open read-only tab**.

Rex shows status and a link back to VERITAS. Rex server API revision 57 and later supports richer status reporting. Earlier supported servers show plain text. Prompts, output and credentials stay out of the Rex viewer. Use VERITAS for approvals and results. Closing the Rex tab leaves the task running.

If Rex restores a viewer through its program-resume feature, follow the return link within two minutes and choose **Reconnect Rex viewer** from the same local client and account. It requires the original session, window, pane and attempt. A closed tab, newer attempt, unavailable host or lost access blocks reconnect. Reconnection restores monitoring only. See [Rex setup](AGENT-PROVIDERS.md#follow-a-local-run-in-rex).

## Bring in issues from a file

1. Open **Projects → Offline import**, select the destination project, then choose the source format. Paste the export or pick a UTF-8 file. The limits are 256 KiB and 200 issues per import.
2. Choose **Preview rows** and review the issue IDs and titles. Change the CSV column selections if your export uses different headings. Cancel here to leave the board untouched.
3. Choose **Import**. Check the report for created tasks, duplicates and errors. Open a task to see its original issue reference.

| File format     | Example                                                                                                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Jira CSV**    | Map **Issue key** to the source ID and **Summary** to the title. A row with `LAUNCH-42` and `Review welcome email` creates a task with that title.                                         |
| **Linear CSV**  | Map **ID** to the source ID and **Title** to the title. A row with `MKT-12` and `Check sign-up link` creates a task for that check.                                                        |
| **GitHub JSON** | Paste an array such as `[{"number":17,"title":"Verify email preview"}]` and supply the repository, such as `example/launch`, when it is missing from the issue. Pull requests are skipped. |

The browser reads the file locally and sends the mapped fields to the selected workspace server. Each task starts in the planning column with the imported title and a source reference. Descriptions, status, labels, owners and comments stay in the export. The import starts no automation. Each source ID is imported once per workspace and project, including archived copies. While the report is open, **Undo by archiving unchanged tasks** archives unchanged tasks from your batch. Tasks edited since import stay on the board. See [the import steps in Getting Started](GETTING-STARTED.md#import-issues-in-70).

## Understand where updates go

- **Personal board and team board.** A team browser reads from and saves to the team’s HTTPS server. Live updates show changes on other clients connected to that same workspace. A separate personal installation keeps its own data. Joining a team is an explicit setup step and does not mirror or upload a personal board. [Team browser setup](TEAM-BROWSER.md)
- **Offline issue import.** Data flows from the file to the chosen workspace. For example, finishing an imported Jira issue in VERITAS does not close it in Jira. The import does not connect to a tracker or establish a live GitHub mapping.
- **Live GitHub integration.** Ask the operator to configure the authenticated GitHub account, repository, label and intended direction before running a sync. A manual sync reads matching GitHub issues into VERITAS and can reflect an issue closing or reopening. **Inbound** mode prevents VERITAS from writing back. With writeback enabled, moving a GitHub-linked task to **Done** can close the issue, other stages can reopen it, and a new task comment can be posted to GitHub. GitHub comments are not pulled into VERITAS by the manual sync. The manual command still reads from GitHub in **outbound** mode. No automatic polling is established at startup. The legacy sync configuration defaults to enabled and bidirectional against `BradGroux/veritas-kanban` using the host’s GitHub CLI account, so an operator who wants to suppress both directions should explicitly disable it. **Settings → Trackers** shows a mock mapping and dry-run tools. Live GitHub configuration uses separate controls. [GitHub sync commands](CLI-GUIDE.md#github-sync)

## Find a setting

Open **Settings** and use its search field to jump to a control. Try “default agent,” “members,” “backup” or “connection diagnostics.” The directory has 20 sections. Your installation and role determine which sections appear and whether you can edit them. **Board Only** marks advanced sections optional and gives everyday board controls priority.

| Group                 | Settings section     | What you can do there                                                                                                                          |
| --------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Workspace             | **General**          | Set appearance, display name, product mode, repositories and the default agent. Open connection diagnostics if updates stop appearing.         |
| Workspace             | **Board**            | Set columns, default task status, card density, badges and drag-and-drop behavior.                                                             |
| Workspace             | **Tasks**            | Set defaults for priority, editing, attachments, time tracking and completion behavior.                                                        |
| Workspace             | **Notifications**    | Inspect communication health and choose external delivery, reply adapters and alerts.                                                          |
| People and access     | **Multi-user**       | Review workspace members and roles, device sessions and API access. On a team server, use **Members & Permissions** for member administration. |
| People and access     | **Security**         | Change passwords and use the account’s available recovery or browser-session controls.                                                         |
| People and access     | **Workspaces**       | Inspect workspace capabilities and connections and, where configured, request work from another workspace.                                     |
| People and access     | **Shared Resources** | Enable shared references and set which kinds of resources can be shared.                                                                       |
| Agents and automation | **Agents**           | Configure agent providers, profiles and routing, and check local Pi readiness.                                                                 |
| Agents and automation | **Delegation**       | Review or configure time-limited approval delegation and its scope.                                                                            |
| Agents and automation | **Scheduler**        | Review recurring work, activate a reviewed schedule and inspect run history.                                                                   |
| Agents and automation | **Queues**           | Check intake monitors for their next scan, candidates and recent failures.                                                                     |
| Agents and automation | **Reflections**      | Review lessons extracted from runs and decide which to promote for reuse.                                                                      |
| Agents and automation | **Trackers**         | Inspect the mock tracker schema, validate a field mapping and preview the fields a task would send.                                            |
| Rules and quality     | **Tool Policies**    | Set tool access and approval rules for agents.                                                                                                 |
| Rules and quality     | **Enforcement**      | Configure checks such as assigned human approval or verified output before moving a task.                                                      |
| Rules and quality     | **Doc Freshness**    | Configure documentation freshness checks.                                                                                                      |
| Storage and recovery  | **Data**             | Set telemetry retention, usage budgets and automatic archiving.                                                                                |
| Storage and recovery  | **Maintenance**      | Check storage and logs, review cleanup and use SQLite backup or restore.                                                                       |
| Storage and recovery  | **Manage**           | Maintain task types, projects, sprints and task templates.                                                                                     |
