# VERITAS from Digital Meld

Verifiable Execution, Reasoning, Intelligence, Task Automation & Strategy · [Digital Meld](https://digitalmeld.io)

This guide covers the standalone 7.0 web app. Use the [local setup](README.md#run-locally) for one computer, the [operator instructions](README.md#separate-team-installation) for an approved private HTTPS host or the [invitation instructions](README.md#small-teams) to join an existing team.

## Choose where work lives

A personal board belongs to one browser profile and address. Open it while connected. In **Settings → Access**, check for **Ready to reopen offline** before closing the tab. Bookmark the address and reopen it in the same profile. If your browser cannot save the app, leave the tab open while offline. Clearing browser data can remove your board. Download a private copy before changing profiles. A local owner creates a password-protected SQLite workspace. Team members sign in separately with a permanent account ID behind their username. Renaming the display label leaves ownership in place.

After your first task, VERITAS asks the browser to protect this storage. Some browsers ask you, and some decline. You can keep working either way. After three tasks, a reminder above the board offers **Download backup**. Choose **Not now** to hide it for 30 days. It returns only if your last backup is over 30 days old and the board has changed since. **Settings → System** shows where the board is stored, whether the browser protects it and the date of your last backup.

Keep your recovery key offline. For a lost password, choose **Forgot password?** and enter your single-use recovery key. Save the new key. Resetting the password signs out the other sessions. There is no email recovery.

### Who can connect and run work?

- **Team members** sign in from each browser. A device connected to the private network still needs a VERITAS login. A paired integration cannot sign you in. To sign out one browser, choose **Settings → Access → Browser sessions**. To end membership, the owner can remove the person in **People**.
- **The local owner** can start a configured agent on the password-protected local installation. On Rust, **Request control** lets another browser signed in as the same owner [take over the running request](../docs/v7/PROVIDERS.md#transfer-a-running-request) after confirmation. The provider receives the message once. On the Node reference, **Accept and restart** sends it again and may incur another charge. Team members can review task results without gaining control of a terminal.
- **Agent tokens** under **Members & API access** let a client read task counts by stage for 30 days. A token cannot sign in, edit work, or approve a run. Owners and admins can revoke a token there. Ending a browser session leaves separately issued tokens in place.

See [permissions and revocation](README.md#access-in-settings).

## Plan a product launch

Give the launch a project of its own. Add “Publish pricing”, “Update the checkout” and “Brief support”. Give each task an owner and a due date. Make the support briefing depend on the pricing decision.

- **Board** uses your saved layout. Move the checkout task to In progress. Under **Project options**, choose **Use Compact** to see more cards in each stage. Choose **Use Cards** to switch back.
- Open the support briefing in **Plan** and check **Waiting on**. In **List**, choose **Blocked first** to find tasks marked as blocked. Switch to **Due soon** to check the order of deadlines.
- In **Calendar**, compare the support briefing with the launch date. Clear the owner filter if you only see your own deadlines.
- In **Dashboard**, select an owner and check the share of their board tasks marked Done. **Backlog** is a good place to park a possible annual plan. **Archive** holds work you want to keep off the board. Neither group counts toward that percentage.

### Where should I post?

On a shared board, use **Team chat** in the workspace for a change to the launch date. Select the project for a discussion about pricing. Open the checkout task and use **Task chat** for a question about that change. Check the chat name and the task number before sending.

Use **Ask AI** to draft a support brief with a configured helper. Only paste the parts you want the team to see into the shared discussion.

Open **Inbox → Activity** and set Actor to **Agents and system** to see agent replies and system changes. This was Squad Chat in earlier versions. Filter by **Agents** or **System**, or select a task to see what changed. On a password-protected local server, the owner can also see recent private runs from the current session. Return to **Ask AI** to control a run.

This view is read-only. Reading it sends no webhook and starts no agent. [Workspace connections](../docs/v7/CONNECTION-CALLER.md) have separate permissions. If the feed can’t refresh, choose **Retry** to reload it. This won’t run the task again.

### Who owns the checkout change?

Keep the engineer responsible for checkout as the owner and choose a second person as reviewer. On Mac Personal Board, try [assigning a code change](../docs/v7/PROVIDERS.md) in a disposable repository. In **More → Run → Assign coding work**, select the provider and repository. Review the patch and test output in **Results**. On a local server, changing the task owner leaves control of an active private attempt with the browser session that started it.

### Bring over existing issues

If you can edit the board, open **Projects → Import issues** and select the launch project. Try each example separately in an empty practice project. Select the corresponding format and paste the contents into the preview.

**Jira CSV**

```csv
Issue key,Summary
WEB-17,Update the checkout
```

**Linear CSV**

```csv
ID,Title
OPS-23,Brief support
```

**GitHub JSON**

```json
[{"number":41,"title":"Publish pricing","repository":{"full_name":"example/launch"}}]
```

Expect one new task per example. Check the project and title before applying. Assign each imported task in To do. Preview the same file again in the same project and confirm the duplicate is skipped. If an incoming title differs from both the original and current title, the preview shows **Proposed title edit** or **Title conflict** for the active task. Compare the original, current and incoming titles. Edit the task yourself if the title should change. See [import limits and field mapping](README.md#offline-issue-imports).

## Run a workshop

1. Create a project and choose a project manager. Put tentative ideas in **Backlog**. Move confirmed work to **Board**. Choose **Project options → Use Compact** to scan more cards.
2. Open **List**. Choose **Due soon** for the earliest deadlines or **Blocked first** to put blocked tasks ahead of other active work. Each active group shows dated tasks first. Finished work stays at the bottom. Choose **Original order** to clear the sort. Your choice stays with this project and leaves task priorities unchanged. In **Plan**, check off completed work. Use **Dashboard** for the project summary. Recover an accidentally archived task from **Archive** within 30 days.
3. Use top-right **Chat**. Draft an agenda in **Ask AI**, coordinate setup in **Team chat**, or open **Task chat** on a task to keep a link to that task. Confirm the audience before sending. Personal boards only have **Ask AI**.
4. Keep the task owner accountable for the work. A configured local agent can draft a reply. The assigned human reviewer evaluates the evidence in Results. Expand **Preview HTML** to read an attached page or compare saved HTML versions offline. A reply alone never approves a task. See [agent ownership](README.md#waiting-for-a-local-agent) and [handoff](README.md#task-handoff).
5. To bring in existing work, review an export under **Projects → Import issues**. [Offline imports](README.md#offline-issue-imports) copy selected items into the board once. They require no tracker credentials. There is no background tracker sync or upstream write-back. Browser updates on a shared workspace apply only to that server.

## Return to your work

Refresh the same tab to return to the current page and task section. For example, open a link to Results, select History and refresh. History reopens. Opening the original link again takes you to Results.

**Draft saved** means this browser has a recovery copy. Use Back, Escape or another page to leave an editor. After a browser restart or a navigation change, open **My work → Drafts** and choose **Resume**. The editor restores the cursor, scroll position and expanded details where possible. Comments and chat messages stay unsent. If a teammate changed the same fields, copy your draft and compare it with the latest version.

Use **Save** to apply your edits. Wait for **Saved** before signing out. **Offline** reports the browser’s connectivity. On a shared board, sign-out clears local recovery copies for that account. Reattach files and enter passwords again when needed.

Choose **Discard** to remove a recovery copy. For a discarded draft, archived task or project, or removed Library action, skill or reference, **Undo** appears for ten seconds. A newer board change can prevent Undo. Check Archive for older task and project removals.

## Review shared changes

```mermaid
flowchart TD
  A[Save an edit] --> B{Has the board changed?}
  B -->|No| C[Validate and save]
  B -->|Yes| D{Can the browser combine the edits?}
  D -->|Independent fields| C
  D -->|Same field| E[Review changes]
  E --> F[Choose which values to keep]
  F --> A
  D -->|Workflow needs a fresh decision| G[Keep a copy and reopen the latest task]
```

When two people save the same task, the first save takes effect. VERITAS checks the second edit against the latest board. It can combine independent changes, such as an assignment and a due date, or comments from both writers. It can also combine updates to different checklist rows when the original labels and order still match.

If the edits compete, **Review changes** compares the latest values with your draft. Fields marked **Changed by both** keep the latest value unless you select your own. For example, leave **Use my title** unchecked and select **Use my description** to keep a teammate’s title. Choose **Apply selected edits** or **Use latest**. If you choose your work product, the current one becomes an earlier version. An intervening edit can trigger another review.

A decision applies to the work you reviewed. If that work changes, check the latest evidence and decide again. Verify the destination again when planning or restoring a task after a change. VERITAS rejects a second agent session for the same task. Start it after the first finishes or is canceled.

If a task is archived, a timer or workflow has changed, or a pending operation cannot be combined safely, follow the prompt. Choose **Download my copy** before reloading to retain a separate copy. For supported editors you can also recover text from **My work → Drafts**.

Owners and admins can open **Settings → Access → Audit log** on a shared workspace. To investigate a change, choose **Tasks** under **Event type**, filter by **Actor** and find the task number and revision. Open that task’s History for details. Use **Refresh log** for recent events or **Older events** for the next page.

The [workspace audit log](README.md#workspace-audit-log) covers shared changes and access events. It excludes private conversations, field values and individual clicks. On a personal board, use the task’s History.

## Save a procedure

In **Library → SOPs → New SOP**, start from scratch or browse the catalog. Enter a name and at least one step. For a business procedure, enter revision notes under **Records and revision history** before choosing **Save SOP**. The review offers optional fields for start conditions and required proof. Choose **Save private draft** or **Publish SOP** to finish. To change the procedure before saving, choose **Back to editing**.

## Share an agent skill

Open **Library → Skills → New skill** and choose **Blank skill** or **Start with an example**. Describe when the agent should use it, give instructions and include a test. After saving, select **Read skill → Download SKILL.md**. Linked references stay in the workspace. Check that the recipient has the material they need. See the [skill authoring recommendations](docs/agent-skills.md).

## Update your profile

In **Settings → Personal → Profile**, edit your display name and select **Save**. Choose **Add photo** or **Change photo** to pick a JPG, PNG or WebP up to 5 MiB. The browser crops the center to a 160 × 160 square and saves it as a JPEG immediately. **Remove photo** restores your initials. A personal photo stays on that browser’s board. On a shared workspace other members can see your photo.

## Find settings

Open **Settings → Find settings**. The directory includes search terms for older features. Board only hides optional sections. A link to Run or Git opens the task overview and explains how to change modes. Switch modes and reopen the original link to see the requested section. Access depends on your role and workspace. The table uses the full directory names.

| Section | What you can do |
| --- | --- |
| General | Change appearance, highlight and product mode. |
| Board layout | Choose defaults and open project layout controls. |
| Task behavior | Locate editor settings and task controls. |
| Notifications | Choose in-app events and open Inbox. |
| Members & API access | Review members. Authorized admins can manage read-only tokens. |
| Sign-in & recovery | Check connectivity and diagnostics. Use Access for passwords and browsers. |
| Workspace connections | Switch workspaces. |
| Shared resources | Unavailable. |
| Providers & routing | Local owner can choose a configured provider and check Pi. |
| Delegation | Unavailable here. Use task handoff. |
| Schedules | Configure recurring work where permitted. |
| Queue monitors | Review recurring work queues. |
| Lessons & reflections | Unavailable. |
| Issue trackers | Direct sync unavailable. Import files from Projects. |
| Tool permissions | Unavailable. |
| Completion gates | Use task checks. No global gate editor here. |
| Document freshness | Open **Project options → Check documentation** in the project. [Review sources and follow up](../docs/v7/PROJECT-GUIDES.md#follow-up-on-missing-material). |
| Retention & budgets | Check archive recovery and open workspace data. |
| Backups & maintenance | On a personal board, open **Settings → Personal → Backups** to download or restore a full backup. Transfer settings and download your copy. Operators can verify a workspace backup and test a restore in a new directory. |
| Projects & cleanup | Open Projects, task types or Library. |

## Provider and release limits

The [Pi check](README.md#optional-pi-readiness-check) runs offline for the local owner. On a Mac, the local owner can also [enable read-only Pi task reviews](../docs/v7/PROVIDERS.md#enable-local-reviews). On a configured Mac, the local owner can open a read-only viewer in an existing Rex session under **More → Run → Private sessions → Follow in Rex**. Development fixtures exercise isolated processes and read-only terminal status. For offline Mac work and private team connections see [Mac support](../docs/mac/README.md). Use [local verification](README.md#verification). A local result does not authorize a release.

The [Pi probe](../docs/v7/PROVIDERS.md#pi-installation-check) recognizes 1.8.0, 1.10.0 and 1.12.0. The check uses a temporary profile. A successful check cannot confirm that your account can complete a task. The [Rex monitor test](README.md#rex-monitor-qualification) starts two disposable viewers and restarts their Rex server. It does not verify recovery of a live coding session after a Mac restart.

## Plan work with a small team

Choose a priority when creating a task or in Properties. Normal is the default. To change several tasks, open Project options, choose **Select tasks**, check the rows and choose **Edit selected**. Leave a field at **Keep current** to preserve its value. **Calendar** uses task due dates and your current filters. On a phone it lists dates with deadlines.

On supported browsers, choose **Dictate title** while creating a task. Review the text before saving. This requires on-device US English recognition and microphone access. If it is unavailable, type the title. To hear a saved task’s status, choose **Task actions → Read status aloud** where a local voice is available.

Use **Add subtask** for work with a separate owner or deadline. Type the title in **Plan** without leaving the parent task. A subtask can belong to one top-level task. Finish visible subtasks before completing their parent. Use **Depends on** to prevent a task from moving forward while visible prerequisites remain open. The final prerequisite clearing generates an Inbox update for eligible recipients who have updates enabled. The person making the change skips that notification.

## Manage local agent work

Open **Library → Actions → Automation settings** to change when agent options appear on tasks. Board only hides this shortcut. You can change modes under **Settings → Find settings → General**.

With a local agent configured, the owner can open **Settings → Automation**. Expand a profile, add instructions or copy a skill or SOP, then choose **Save agent settings**. Review the text before saving. Future requests send that copy to the provider. Editing the Library skill leaves the saved profile unchanged.

Turn on **Require approval before dispatch** to review the latest message in the submitting browser session. Approve or cancel under Queue. Turning approval off releases pending work. **Pause all agents** requests cancellation of running work and holds the queue. Check the provider before retrying anything that could have taken effect.

The monthly budget counts dispatched runs from the first day of each UTC month. Failed, canceled and interrupted runs count once dispatched. The warning starts at 80%. Select **Stop at the budget** to enforce the limit. A zero budget is unlimited. This count cannot predict provider charges. Execution history shows the latest 50 runs.

## Find and recover work

To see what someone approved, open **Inbox → Activity → Decisions and evidence**. Choose the project, find the decision and select **View evidence**. This opens the revision the reviewer saw. If the task changed afterward, compare it with the current work in Results.

- On the board, select **+** on a column to add tasks there. Type a title and press Enter, then type the next one. Press Escape to finish. **More details** opens the full form with your title. A title you haven’t added yet stays in this tab, including after a reload.
- Your next step on a task is under its title: **Start**, **Complete** or **Send to review**, depending on its column and reviewer. A reviewer finds **Approve and complete**, **Request changes** and **See work product** there. If checks are unfinished or your role can’t move the task, it says so.
- The checklist and work product come first. **Prepare a brief** and **Planning guide** follow them. Once a task has a brief, the brief moves above the checklist.
- **Task actions** and **Project options** (the three dots) start with the everyday actions. Tools and Archive are in their own groups below. Search finds every action by name, such as “archive project”. Archived work can be undone.
- On a laptop, the task list and Properties fold away while Chat is open so the task stays readable. Use **Show task list** and **Properties** to open them. They come back when you close Chat.
- Board columns stay in one row. When some don't fit, their names appear above the board: select them or scroll sideways. Dragging a card to the board's edge scrolls too.
- **My work → For me** lists everything waiting for you: reviews first, then tasks that are due or overdue, in progress, up next and waiting for someone else’s review. Each task appears once. On a personal board, new tasks are yours by default. On a team board, a new task is unassigned unless you choose **Assign to me** or add it from My work. If nothing is assigned to you, My work links to unassigned tasks.
- **My work → Overview** covers everyone’s work in every project. It shows upcoming deadlines, blockers, reviews, recently opened items and recent completions. Configured agents appear when running, paused, waiting for approval or near budget.
- To find a report, search for **billing** and choose **Reports · Time**, or search for **reasoning** and choose **Reports · Decisions**.
- Search includes comments, checklist steps, attachment names, current work products and Library items. Save a project view to reuse the owner and task filters.
- **Snooze 1h** moves a task’s unread notifications to Snoozed. Use **Unsnooze** to bring them back early. Snoozes, recently opened items and Library favorites are specific to this browser, workspace and account.
- Open **Archive** on the relevant Library tab to restore a template, action, skill or reference. Retired SOPs keep their own restore control. Open a skill to compare versions and restore one as an editable draft. Saving creates another version. Previous work products can also be reopened as drafts.
- Open **Activity** in a task to compare and restore an earlier field. While another teammate edits, their task may show the field name. Their unsaved text stays private.
- If a shared board save fails offline, keep the tab open. Reconnecting retries the same save. Review competing changes before applying them. Use **Download my copy** before reloading if a change still hasn't saved.
- On a server workspace, the owner can check daily backup status under **Settings → System**. Use **Settings → Access → Audit log → Export JSON** where available to download all matching events. Protect both files as private workspace data.

## Transfer work between boards

A board owner can copy projects between a personal board and a server or between separate installations. For a complete personal recovery use [personal backup](README.md#recover-a-personal-board). For a server move use [workspace restore](README.md#back-up-and-recover-a-used-workspace).

1. Back up both boards. Open **Projects → Transfer work → Export**. Select the projects, including prerequisite projects. Descriptions are off by default. They may include private text and earlier comment transcripts.
2. Choose **Preview export**. Inspect titles, dates, checklists and relationships. Anyone with the file can read it. Choose **Download work transfer** only when every item is appropriate for the intended audience.
3. As the destination owner, select **Projects → Transfer work → Import** and choose the file. Review the new project names, task numbers and links. On a shared board, everyone on the board can see the copy. Cancel to leave the board unchanged.
4. Choose **Import into new projects**. Reload and compare the tasks and dependencies. Assign people, review completed checks and confirm outstanding work. A change since preview requires a new preview. If a save is unconfirmed, check the destination before retrying.

This creates independent copies. Imported projects are active. Tasks retain their archive or backlog placement, type, priority, checklist state, due date and status except that work awaiting review returns to To do. The new archive window starts at import. Every transferred parent or linked target needs to be in the file. Import stops if a project name already exists after adding the **Imported ·** prefix or a source task ID was imported before. Reconcile changed work manually.

The file includes the source workspace identifier. It leaves people, private messages, history, time entries, files, outputs, approval evidence, automation and Library configuration behind. Share any additional material separately with permission. Keep the original for history and the destination backup for rollback. There is no automatic merge or batch undo.

## Check your version and get help

Use Settings → About → Release history even when the personal board is offline. Read the [migration runbook](../docs/MIGRATION.md) before moving existing data.

Find Connection diagnostics in Settings. Open the panel, choose Preview report, then Download report. The JSON contains the client version and build, board mode, browser network indicator, change feed state and two save status flags. It may also include a problem code and stage. The download matches the preview at the time you requested it. Preview again to refresh the values. The network indicator alone cannot confirm server access.

Ask in [GitHub Q&A](https://github.com/BradGroux/veritas-kanban/discussions/categories/q-a) with steps to reproduce and the expected behavior. Only share the reviewed values. Keep cursor strings, task content, session files, backups and private hostnames out of public discussions.
