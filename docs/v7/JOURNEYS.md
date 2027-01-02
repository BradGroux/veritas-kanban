# From an idea to a reviewed result

Use a disposable project named **Product launch**. Personal work needs only one profile. For an ordinary task review, use a password-protected server and two accounts in separate profiles. Use Sam as the author and Eli as the reviewer. The [browser demos](demos/README.md) show this two-person review.

The screenshots and videos show an earlier version of VERITAS 7. Follow the written steps if a control has moved.

## Practice planning and recovery

- [Find a gap in a launch plan and create the missing task](planning/apply.md#practice-a-product-launch) on a personal board.
- [Start an independent review](planning/rounds.md#start-a-round) in a shared workspace. Make Sam the task owner. To check a result, Eli and one more eligible person can review it. To compare three opinions, Eli needs three other eligible people. Sam cannot take a review seat.
- [Recover a review when an exception expires](planning/rounds.md#recover-a-decision-after-an-exception-expires) and check the evidence behind each decision.

## Teach the launch team how to review pricing

Sam owns the launch and Eli checks the handoff. Use fictional rates and customer details. Start with a saved task called **Check launch pricing**.

1. **Write the pricing procedure.** Open **Project options → Document this project**. Use the [annual renewal example](PROJECT-GUIDES.md#check-your-sources) and choose **Review sources**. Under **Write a guide**, choose **Procedure** and **Prepare draft**. Confirm that “annual” means 12 months, then save a [private draft](PROJECT-GUIDES.md#save-and-revise-a-private-draft). To include the procedure in the gallery, [save it on a separate task](LOCAL-DEMO-STUDIO.md#start-a-new-task-from-a-guide-or-recording) and send it to Eli for approval. If Finance changes the rate, compare the updated source with the saved draft before replacing any wording.
2. **Show how to send the work for review.** On **Check launch pricing**, choose **Task actions → Record demo**. Enter “Send a task to review” as the goal and “Launch team” as the audience. In **Test setup**, set the starting page to `task` and the size to 1280 × 800. Choose **Add step**. Enter **Send to review** as the control, **In review** as the expected result and “Send the example task to review” as the caption. Choose **Download plan** and [open it in local Studio](LOCAL-DEMO-STUDIO.md#prepare-and-record-a-plan). Studio runs Chrome on the computer where you start it. It opens a fresh example task. Choose **Rehearse**. If a button is missing, check the starting page and fix the step. Rehearse again before choosing **Record**.
3. **Check the handoff.** Play each chapter and check the captions. Edit the written steps, then choose **Save recording and files**. Select the MP4 and its matching `guide.json` together when you [attach them to the team task](LOCAL-DEMO-STUDIO.md#attach-a-recording-on-a-team-server). The procedure explains which rate to use. The recording shows the review steps.
4. **Have Eli check the work.** Make Sam the project owner and select Eli as the task reviewer. On the attached recording, choose **Use this guide on a task → Preview task update**. Check the steps and choose **Save to task**. This replaces the current work product. Keep the guide text and recording ID unchanged. Send the task to Eli for review. Sam can add each approved guide to the [project gallery](LOCAL-DEMO-STUDIO.md#make-a-project-gallery) under **Release → Manage entries**. Choose **Preview as reader**, find the guide and play the chapter that shows the handoff. When the steps change, [replace the approved edition](LOCAL-DEMO-STUDIO.md#replace-a-guide-without-a-gap).

An owner can also let a [connected app request a sample demo](CONNECTION-CALLER.md#record-a-demo). That route runs Chrome on the team server and supports only the review and Skills examples. Check the receipt before retrying a dropped connection. Use local Studio for a custom walkthrough.

## Choose a project icon and color

Choose **New project** or open **Project options → Edit project**. Click the icon beside **Project name**. Pick a symbol and a color. The icon beside the name previews both choices. The 12 colors work in both light and dark mode.

Use the arrow keys to move between choices and Space or Enter to select one. Escape closes the picker. **Reset icon** restores the folder and keeps the color. Choose **Create project** or **Save** to apply your changes. Cancel leaves the saved project alone.

Check the sidebar, project heading and project switcher. In a shared workspace, teammates see the same icon and color.

![The same project symbol appears in the sidebar and beside the project name on the Mac board](demos/mac-project.png)

## 1. Capture and prioritize

Open **New task**, enter **Verify checkout on Safari** and save. Open the task, test checkout in Safari and complete it. Check the result after refresh. On a small screen, return to List and find the title. If the board looks empty, verify the address and workspace, then clear filters and check Backlog and Archive.

Select the title or description to change it in place. To change both at once, use **Edit task** in the task menu. Press Enter to save a title. In a description or handoff note, Enter starts a new line. Choose **Save** when you finish.

In **Plan**, add a check and press Enter. Use the pencil to edit a check. **Check options** appears when you can move a check or assign a helper. Changing the text of a completed check makes it pending again. To name an expected deliverable, open **Results** and choose **Add** beside **Expected deliverables**. For notes to the next person, open **More → Handoff**.

Create **Update the pricing page** for Saturday. Set a due date, priority and owner. Give **Verify annual billing** its own owner as a subtask. Use **Depends on** for a separate prerequisite. Finish the prerequisite and remaining subtasks before attempting completion. In Calendar, confirm the due date. To change several priorities, choose **Project options → Select tasks → Edit selected**. Leave unrelated properties at **Keep current**. Reopen one task to verify the edit.

For a repeating task, review the [recurrence rules](../../standalone/README.md#recurring-work) before choosing the interval. Confirm the next task appears only once. For a backlog imported from another tracker, [preview the mapping](../GETTING-STARTED.md#import-issues-in-70) first.

Press **⌘K** on Mac or **Ctrl+K** on other platforms. Search for `Safari launch checkout` to find the task across its title and project name. After migration, you can also paste the original 6.4 task ID if the import retained it. Search for **Due soon** or **Blocked first** and select the matching List command. Check the selected sort in the project. If someone archives a result before you select it, Search updates the matches and returns focus to the query.

## 2. Prepare a pricing review offline

On a personal board, wait for offline readiness before disconnecting. Open **Library → SOPs → Review launch pricing → Start SOP**. Name the task, replace the checklist with the [three checks in the task template](examples/README.md#review-launch-pricing) and save. Save the prices and annual savings in **Results → Work product**. Check each item against the reference. Complete the task and refresh offline. Confirm the task still shows **Done** and the saved work product. Reconnect to the original server if the browser has evicted the app cache.

Completing this procedure records the work. Publishing the new prices is a separate step.

## 3. Work with a reviewer

```mermaid
sequenceDiagram
  participant S as Sam
  participant T as Task history
  participant E as Eli
  S->>T: Submit first draft
  E->>T: Request changes with a reason
  S->>T: Save corrected result and resubmit
  E->>T: Approve the revised result
  T-->>S: Both decisions retain their own revision
```

On the shared server, [invite Eli](../TEAM-BROWSER.md). Start a fresh pricing review from the SOP and select Eli as reviewer before saving. Add the work product, complete the checks and request review. In **My work → Overview**, Sam sees “Waiting for Eli to review” and Eli sees “Needs your review”. Eli opens **My work**, finds the review, reads the submitted revision and compares it with the approved rates. If everything matches, Eli chooses **Approve and complete**, adds a note if useful and selects **Approve**. Refresh Sam’s page to verify the decision.

To resume work on a finished task, open **Plan** or **Results** and choose **Reopen task**. The task returns to **In progress**.

If someone granted an exception, read **Active exceptions** before you decide. The form shows the check, who granted the exception, their reason and when it expires. An exception lets work proceed without that result. The assigned reviewer still decides whether to approve. If the exception expires while you write, your note stays in the form. Ask an editor to record the missing result before you approve.

To practice requesting changes instead, submit the [incorrect annual savings](examples/README.md#review-a-revision). Eli chooses **Request changes** and explains how to reproduce the error. Sam opens the returned task, saves a revised result and requests review again. Eli checks the new revision before approving. In **History → Activity**, expand **Reviewed work** under each decision. The failed attempt should still describe the original result. If the result changed while open, reload and check the latest revision before deciding.

![Two decisions with their corresponding revisions](demos/review-history.png)

## 4. Coordinate work and leave a handoff

On a team server, select **Team chat** in the sidebar or search for it with **⌘K** or **Ctrl+K**. Opening it from a task keeps that task linked. Close the panel and reopen it to resume the draft. Choose the audience before entering a message. Use **Ask AI** for a personal draft, **Team chat** for project discussion and **Task chat** for linked context. Mention a teammate by username. Have the recipient open the alert from Inbox and return with Back. Check Snoozed and notification preferences if the alert is missing. A shared server operator with access to backups can read stored conversations.

On a shared board, open a task link ending in `?tab=chat`. A new visit starts at the first unread reply, even when it falls on an earlier page. Returning to a thread you scrolled up in restores your place. Scroll to the bottom to mark that thread read. Other tasks keep their unread counts.

Open **More → Handoff** on the task. Compare owner, blocker, remaining checks, deadline and result links. Copy the brief only after checking its audience. If the task changes during copying, review the refreshed brief. For several tasks, use **My work → Overview → Team handoff** on a signed-in board. Copying leaves delivery to you.

**Check the handoff against Overview.** Start with two empty projects and no other active tasks. Put a blocked task due yesterday in one project. In the other, add an unblocked task due tomorrow and a separate task in review. Overview shows two tasks needing attention and one upcoming task. Team handoff lists two outstanding decisions and one active task. The blocked task appears once and carries its overdue date. Open each project's Dashboard separately to check its totals. Archive an old task and confirm it leaves both totals.

When the local owner starts a supported agent session from a task, Overview shows the running session and a link back to that task. The session status changes independently of task completion. Check the result before approving work.

## 5. Recover a draft or reconcile edits

On a shared board, reconnect before your session expires. An unsent form can reopen while you still have access. When the app detects an expired session, it clears recovery copies for that account. Personal board drafts remain available.

Start editing a title. Wait for **Draft saved**, then refresh the same tab. Use **My work → Drafts → Resume** if needed. Check unsent text before sending and reattach files. On a shared board, a local draft does not prove the server accepted the edit. Keep the tab open after a connection failure and download your copy before reloading.

If **Draft not saved** appears when you try to leave, choose **Keep editing** to return to the field. Copy your text somewhere safe before choosing **Discard draft**. If you see **Saved · Could not remove this draft**, the board accepted your changes. Open **My work → Drafts**, compare the remaining copy with the saved work and discard the copy when storage is available again.

Have Sam and Eli edit different fields, then reopen the task to check both. Next edit the same title in both profiles. Save Sam’s first. Eli opens **Review changes**, compares both values and chooses **Use latest** or selects the intended changes and chooses **Apply selected edits**. Check the saved revision. If someone edits again, repeat the comparison. For a previous value, open task Activity and review the field restore before applying it.

## 6. Build a reusable Library

- **Tasks**. Use a template, change its checks in the new task and save. Reopen the template to confirm the original stayed intact. Edit in Library when everyone should get the change.
- **Actions**. Add the read-only lookup in the [examples](examples/README.md). Edit it and review affected procedures. Remove hides it from future selections after confirmation. Existing copies retain their original instructions. A read-only action can use the **Checklist worker**. Choose that runner in the action editor. On the shared workspace host, the owner opens **Settings → Access → View connections → Add checklist worker**, selects the saved action and resumes the connection. Choose **Check a list**, paste a checklist and preview it before running. The worker reads that text and returns the unchecked items. Editing or removing the action stops new runs through the old connection. Earlier receipts stay available.
- **References**. Enter the approved rates and link the pricing SOP. Open the linked reference to check the material. When adding source excerpts, choose a UTF-8 text file or VERITAS JSON preview up to 2 MiB and 1,000 excerpts, then review the selected lines. Inspect affected items before removing it.
- **Skills**. Choose **New skill → Start with an example**, inspect its tests and save. Read the skill before downloading SKILL.md. Chat uses the **Instructions** field. Check the message preview before sending. The download also contains the examples and tests. Linked material stays in VERITAS. Restore an older skill as a draft and save to create a new version.
- **SOPs**. Create a private draft, review its steps and proof, then publish. Start a task and publish an updated edition. Reopen the first task’s procedure to verify it still shows the original edition. If another editor publishes first, review their version before publishing again. Use SOP actions to export or retire. To restore earlier instructions, open the version, choose **Restore as draft**, then resume the draft and compare it with the current edition. Publish when ready. Importing opens a draft.
- **Repeated corrections**. As the SOP owner, open **SOP actions → Propose a change**. Choose two different tasks, edit the steps and describe when they apply and what to exclude. Save the private draft. Only task numbers enter its revision notes. Reject the suggestion or compare and publish a new version. Existing tasks keep their original steps.

In Plan, open Workflow to check the first unfinished step. Record why a step failed or stopped. Retry or resume and verify completed checks remain. These controls document manual progress.

## 7. Supervise an agent

Use the password-protected local installation as its owner. On Rust, enable `VERITAS_NATIVE_LOOPBACK_CHAT=1` and configure a [loopback endpoint](../../crates/veritas-api/src/task/providers/README.md#local-model-endpoint) for **Veritas** or **My harness**. These two local routes support the approval queue in this exercise. For comparison, see the [Node reference setup](../../standalone/README.md#chat). In **Settings → Automation**, review the profile instructions, copy a reviewed skill and enable approval before dispatch. Send a test request with fictional material. Inspect Queue in the submitting browser. Cancel a bad request or approve the correct one. Validate the response against the source and record your own decision. Only the instructions are copied. Editing a Library skill leaves the profile copy unchanged. Check older profiles for examples or test answers before reuse.

To include a procedure, open the provider profile and choose **Copy SOP instructions**. Read the proposed text. Select **Add instructions** and then **Save agent settings**. Future requests to that provider include the saved text. The copy grants no action permissions.

When the Library changes, select the same SOP to compare both copies. **Replace copy** changes only that part of the draft. Save the settings when you’re ready. If you edited the copy or have more than one copy, review the text yourself. VERITAS leaves it alone.

Pause agents if the provider appears stuck. Check the last confirmed attempt and provider outcome before retrying. Turning approval off releases pending work. A run budget counts dispatches, including failures after dispatch. Use [the supervision guide](../../standalone/GUIDE.md#manage-local-agent-work) for pause, cancellation and budget behavior.

### Ask a question about a Mac task

Open **More → Run → Ask AI**. Check the task above the draft. Expand **Context** to see what you’re sharing. Remove unrelated tasks before you send.

![Ask AI with the pagination task attached and the provider menu below the unsent draft](demos/mac-task-chat.png)

The screenshot shows Board tools. To use your ChatGPT plan, [connect Codex](PROVIDERS.md#chatgpt-via-codex), switch to **ChatGPT via Codex** and ask “Which page should I check?” Review the outgoing text and choose **Send via Codex**. Close the chat and reopen it to require another review. For a patch, use the coding workflow below.

### Assign a code change on Mac Personal Board

Follow the [provider setup and disposable order example](PROVIDERS.md). Choose **More → Run → Assign coding work**, select GitHub Copilot and choose **node --test**. Select **Check setup** and pick the sample repository. Compare the 12 characters after **Commit** with the start of `git rev-parse HEAD`. This check sends no task. Click **Choose repository…**, select the same folder and review the repository, full commit, test and **Task instructions**. Switch to Plan before approving. The review should disappear and Results should contain no new files. Return to Run, choose the repository again and select **Assign and run**. Switch to Plan and back. The job should continue. Wait for the patch and test log. Reopen the task, compare the base revision and rerun the tests on a review branch after applying the patch. Check that the task still needs your review.

## 8. Investigate and recover

Open Reports and check the selected project and time range before interpreting trends. Compare a known completed task with its History. An owner or admin can filter **Settings → Access → Audit log** by actor and event type, then match task number and revision. Protect exported JSON. The audit log excludes private message text and individual clicks.

In **Reports → Trends**, choose the project, owner and dates. Open **Prepare a project update**. Check the current blockers and work awaiting review. The completion count excludes reopened tasks. Trends always shows costs as unknown. Use a scheduled report to total recorded task costs. Add your summary and choose an audience. Only the project owner format lists tasks. Check your own wording for private details before downloading the HTML file. VERITAS keeps the summary for those filters in this tab when storage is available. Choose **Clear summary** to remove it. Downloading does not send the report.

To restore an earlier title, open task history, choose **Compare title** and check both values. **Restore field** adds a history entry. It leaves the current assignment and earlier review decisions alone. If someone edits the task before you confirm, choose **Compare again**. If you lose editing access while comparing, the comparison closes on refresh. You can still copy your unsent comment while you have access to the task.

For accidental removal, try Undo immediately, then check Archive. For a server loss, [restore into a separate directory](../../standalone/README.md#back-up-and-recover-a-used-workspace). Verify counts, recover the owner privately and inspect a known decision and its pinned SOP. Preserve the original until the recovered copy is verified. A server backup cannot restore a browser or Mac personal board.

### Check an interrupted 6.4 import

On the original device, use the same browser profile and owner account to open the destination workspace. Choose **Projects → Migrate from 6.4**. Expand **Previous migrations on this device** and choose **Check receipt** for the interrupted import. If you see a saved revision, choose **Download private record** and verify the imported files. If VERITAS offers a retry, select the original export, backup report and files. Choose **End this retry** to stop instead. If the board or receipt has changed, compare the board with your backup before continuing.

### Move a personal board to another device

Use [personal backup and restore](../../standalone/README.md#recover-a-personal-board) before changing browser profiles or Macs. Check the saved file, restore into a fresh personal board and compare work offline before retiring the original.

```mermaid
flowchart LR
  A[Saved personal board] --> B[Private backup file]
  B --> C{File checks pass?}
  C -->|No| D[Keep original and retry]
  C -->|Yes| E[Preview in fresh profile]
  E --> F[Confirm restore]
  F --> G[Reload and compare history and files]
```

### Hand off a project without sharing private conversations

Follow the [transfer steps](../../standalone/GUIDE.md#transfer-work-between-boards) using a fictional API project and a web project that depends on it. Confirm that selecting the web project alone fails. Include both projects, keep descriptions off and check that private text is absent. Cancel the first preview, then import and verify the remapped dependency. Try the same file again and verify that no duplicate appears.

```mermaid
flowchart TD
  A[Select projects] --> B[Inspect outgoing fields]
  B --> C[Private transfer file]
  C --> D[Review audience and new IDs]
  D -->|Cancel or stale preview| E[No projects imported]
  D -->|Import into new projects| F[New projects]
  F --> G[Check links and reassign work]
```

## Go back, reload or share a screen

Every page, project view and task has its own address. Use your browser's Back and Forward buttons to move between them. VERITAS returns to where you were on the page. Sections of one task share its place in the history, so Back leaves the task.

Back also closes an open form first. Your text stays in **My work → Drafts**.

Reload or bookmark any screen, or send its address to someone in the same workspace. They sign in first if they need to. If the item was removed, archived or belongs to another workspace, the page says it isn't available.

## Open a task from an earlier link

Open the correct workspace first. In a browser, use `/task/task_issue_1?tab=attachments` or `/tasks/task_issue_1?tab=attachments` on that server. On [Mac](../../mac/README.md#open-a-task-link-from-64), paste the original `veritas://task/…` link into **File → Open Task Link**. Check the board name before opening a numeric ID. Separate boards can use the same number.

In Results, an attachment is source material. To deliver an item, save the work product and select the version that meets the requirement. A reviewer can inspect the version that was submitted even after a newer edit. If a link points to a 6.4 timeline event or attempt, VERITAS opens current History and directs you to the original backup. A new attempt with a matching ID cannot establish what happened in 6.4. Use the protected original described in the [migration guide](../MIGRATION.md) for that history.

## Compare task navigation with 6.4

Start at an open task. Count each click on a mode, section or **More** as one selection. The counts stop when the destination panel opens. They exclude scrolling and the steps to edit or submit work. A zero means the panel is already visible. Opening a valid link skips manual selection.

The old counts use the [6.4 mode selector](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/web/src/lib/task-detail-tabs.ts) and [panel](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/web/src/components/task/TaskDetailPanel.tsx) with all sections available, no remembered tab and a code task with a worktree. The first number starts in Details and the second starts in Work. These are counts from the tagged navigation logic. The redesigned task opens on Plan. Compare destinations before retiring any scripts that target a tab.

| 6.4 tab | Mode | 6.4 selections from Details / Work | 7.0 destination | 7.0 selections | What to check after migration |
| --- | --- | ---: | --- | ---: | --- |
| work | Overview | 1 / 0 | More → Overview | 2 | Check the owner, stage and checklist. Use Plan to edit. |
| details | Plan | 0 / 1 | Plan | 0 | Check the title, description and properties. |
| progress | Plan | 1 / 2 | Plan | 0 | Compare checklist items and completion counts. |
| observations | Plan | 1 / 2 | Plan | 0 | Look in Activity. Preserve any earlier observations missing from the import. |
| dependencies | Plan | 1 / 2 | Plan | 0 | Compare linked tasks and blockers, including links to tasks outside the import. |
| attachments | Plan | 1 / 2 | Results | 1 | Open Source files and check the bytes against the original. |
| agent | Run | 1 / 1 | More → Run | 2 | Choose a configured provider. Old running jobs cannot resume here. |
| workflow | Run | 2 / 2 | More → Workflow or Run | 2 | On a procedure task, choose Workflow in Plan to open it in one click. Recreate unsupported automation before restarting it. |
| access | Run | 2 / 2 | More → Run | 2 | Check the active account and runner. Reauthorize access separately. Old grants do not transfer. |
| git | Run | 2 / 2 | More → Git | 2 | Verify repository evidence. Choose the local checkout again when prompted. |
| work-products | Results | 1 / 1 | Results | 1 | Check current and earlier versions. |
| changes | Results | 2 / 2 | Results | 1 | Open the patch under Source files. Keep the old worktree to inspect any unexported diff. |
| review | Results | 2 / 2 | Results | 1 | Compare decisions with the version submitted. Approval requires the assigned reviewer. |
| verification | Results | 2 / 2 | Results | 1 | Check evidence against the current product and goal revision. |
| evidence | Results | 2 / 2 | Results | 1 | Compare proof, files and test logs. Keep the original for missing evidence. |
| timeline | History | 1 / 1 | History | 1 | Read the imported activity. Earlier attempt and event IDs require the old record. |
| metrics | History | 2 / 2 | History | 1 | Compare recorded minutes and update counts. Keep earlier provider usage reports. |

The pre-redesign [development tree](https://github.com/BradGroux/veritas-kanban/blob/4a72f7af/web/src/lib/task-detail-tabs.ts) also had an `edits` section under History. It took two selections from either starting point. Select **History** once in 7.0, then **Activity** to compare recorded edits.

Board only hides Run and Git. Links to either hidden section open Overview with a message explaining how to change modes. A workflow link on a procedure task opens Workflow. When a legacy URL specifies both a mode and a tab, the tab wins. Run and Git remain visible in the other eight presets.

Keep both browser paths, every tab alias and the Mac URL handler while saved links exist. The earlier worktree viewer, agent permissions and provider metrics are candidates for retirement only after you export the original records and verify the replacement with the project owner. Keep the 6.4 backup for any operation or evidence without a replacement.

To check every browser link, run `VK_ALL_TASK_LINKS=1 node --test --test-timeout=180000 test/drawer.test.js` from `standalone`. The link test opens both URL paths for each of nine presets, five modes and 19 choices per mode, including the mode alone. The [Mac instructions](../../mac/README.md) cover the native handler separately.

## Check costs in a scheduled report

In task **Properties**, enter **Cost (USD)** for that task alone. Enter zero for work with no charge. Leave the field blank if you don’t know the cost. The amount is visible to the team. Keep private billing details out of the task.

The scheduled draft totals recorded costs for the selected projects as of the report time. If at least one task has a recorded cost, the report lists how many have none. Otherwise it shows **Costs unknown**. The activity period limits the change count only. Archived and backlog tasks are excluded. Provider invoices and private review replies are never imported into the total.

## Deliver a scheduled report to a teammate

1. Open the task created by your report schedule. Check the dates, totals and decisions. Edit the report in **Results** and finish the task.
2. Choose **Prepare delivery**. Under **Delivery method**, choose **Team Inbox** for the teammate’s username. You both need editing access. Choose one work product and save the preview. The report stays on the shared board. Anyone with access to the task can still read it.
3. Check the recipient and the exact text. Choose **Approve delivery**. This records approval. Choose **Send to Inbox** separately when you are ready.
4. The recipient can open **Inbox → Approved updates** and expand the task number and edition. The copy contains the approved text. Files and review notes stay on the task. If the task moves to the backlog or archive, the update no longer appears in the recipient’s Inbox.
5. If saving fails, keep the draft and check the delivery history before retrying. A sent edition cannot be sent twice to the same teammate. If access changed, withdraw the preview and choose an eligible teammate.

Personal boards and external reports use manual delivery.

## Review a manual delivery

1. Finish the tasks for a pricing update. Open **Results** on one of them and choose **Prepare delivery**. Select the text versions you intend to share. Files stay with the tasks.
2. Name the update, enter the audience and edit the summary. Keep credentials out of the summary and selected work. If VERITAS recognizes a credential, it leaves the draft open so you can remove it. Review the text yourself before you choose **Save preview**. Another editor can approve the exact version if you request a second review.
3. Review the destination, approve the work and record a recovery plan. Confirm the destination before sharing the document yourself. For manual delivery, VERITAS keeps the record. You send the document or run the deployment.
4. If you lose the confirmation, choose **Outcome unknown**. Check the actual recipient list or deployed version. Record the evidence before trying again.
5. Record the observed version and destination, then verify them. To fix a sent document, use **Prepare correction** and review the original audience. To investigate a failed deployment, use **Report problem**, select the owner and link the corrective task. Record the response and verify the recovered version separately.

```mermaid
flowchart TD
  Preview --> A[Approve delivery] --> C[Confirm destination]
  Preview --> Withdraw
  A --> Withdraw
  C --> U[Outcome unknown]
  C --> F[Record failure]
  C --> D[Record delivery]
  U --> F
  U --> D
  D -->|Version and destination match| V[Verify delivery]
  F --> P[Report problem]
  D -->|If needed| P
  P --> R[Record response]
  F --> B[Record correction or rollback]
  D -->|If needed| B
  R --> B
  B --> K[Verify recovery]
```

You can record more than one response. If you find a problem after verifying delivery, recording a correction or verifying recovery, choose **Report problem** again.

### Verify a deployment or correct a document

For a software release, put the tag in **Intended version** when you prepare the delivery. Enter the version you actually see after deployment. If you expected 7.0.1 and see 7.0.2, the record keeps both. You cannot verify the mismatch. Report the problem, document the response, then use **Record correction or rollback** and **Verify recovery** to check the restored version.

For a document, you can leave the version blank at preview. Give the delivered copy a recognizable version when recording the outcome. If the pricing sheet went to the wrong audience, record who received it. A correction has its own preview and approval. Sending a correction cannot recall the original.

Choose an existing follow-up task or create one when reporting the problem. A response keeps the current follow-up owner and linked task unless you change them. If the owner loses editing access, select another editor. After you choose **Verify recovery**, **Draft Library reference** starts an editable note with the source task, delivery, scope, owner and suggested review date. Remove sensitive details before saving. Link an SOP if it helps readers find the lesson. This leaves the procedure unchanged. In the saved reference, choose **Open VK-… results** to see the original delivery. The link requires a visible source task and the original source lines in the reference. Remove the reference from the Library to withdraw it without deleting the delivery history.

### Recover after the Mac app closes

If another task is using the Mac action, choose **Go to VK-…** in Run to return to it. Only that task can cancel the run. If you see **Cancellation unconfirmed**, check the agent before retrying.

Open the original task and choose **More → Run → Recent runs on this Mac**. An unfinished stage records the last signal the app saw. The agent might still have completed the work. Check **Results** and the agent’s history before starting another paid run. The local list retains up to 20 recent attempts per task. Signing in from a different device or restoring to a fresh workspace does not transfer this list.

### Set up a board with someone or on your own

1. Choose a board. A personal board stays in this browser or Mac app. For shared work, connect to your team’s server over Tailscale. Verify the address and workspace name before signing in.
2. Create a task. Give it a title and save it. Check that it appears on your board. You can stop here.
3. For optional coding work on a Mac personal board, choose **More → Run**. Choose the agent and test, then **Check setup**. Approve only the repository you want to use. The check runs outside the app and sends no task text. Assigning work requires separate confirmation. See the [provider guide](PROVIDERS.md).

Disconnecting leaves the server copy in place. Revoking a browser ends its access. Before deleting data, verify the workspace and restore a backup in a separate location.

### Look up a recovery code

Open **Help → Troubleshooting** for the codes, or search Help for the code. An error that shows a code links to its entry. The guide is bundled with your version and works offline. If you’re helping someone else, ask for the code and what they were doing. Keep passwords, tokens and repository paths private.

| Code | Topic | What to do |
| --- | --- | --- |
| SETUP-01 | Coding setup | Your task is saved. Check the action and selected tools, sign in separately if needed, then choose **Check setup** again. |
| GIT-01 | Repository access | Save local edits. Confirm the folder, current commit and worktree registration before approving access again. |
| SPACE-01 | Temporary storage | Existing results stay on the board. Free space for the temporary checkout on the Mac and check setup again. |
| SPACE-02 | Result storage | Existing files stay on the board. Check **Run limits** and split the task if the patch or test output is too large. |
| SYNC-01 | Workspace disconnected | Keep the window open. Confirm the workspace and reconnect to Tailscale. Check save status before closing. |
| RESTORE-01 | Backup verification | Keep the original board and backup. Choose **Check a backup** and compare the date and counts. [Restore a trusted file on a fresh board](../../standalone/README.md#recover-a-personal-board), then check the tasks and play any recordings. |
| RUN-01 | Interrupted assignment | Check Results and the agent’s history. Another assignment could repeat work and incur a charge. |

### Share a support report

Search Settings for **Troubleshooting**. Expand connection diagnostics and choose the problem under **Support report**. Check the suggested fix first. Choose **Preview report** to see exactly what the file will contain. **Discard preview** clears it. **Download report** saves a local copy, including when the board is offline. No report is uploaded.

Use [GitHub Q&A](https://github.com/BradGroux/veritas-kanban/discussions/categories/q-a) for ordinary support. Review any text you add yourself for private names, addresses or project details. Report suspected security problems privately using [the security policy](../../SECURITY.md).

### Replace a reviewer

If a required reviewer loses access, their answer stops counting. Restoring access leaves that seat open. The assigned reviewer starts a new round and checks the seats. Each reviewer answers again. Earlier decisions remain in history. A past approval cannot authorize completion after a required reviewer loses access.

### Verify a software change

For a task started from **Verify a software change**, open **Work product**. Enter the build ID and use **Actual assertions** to describe what you checked and what happened. Put session details and links in **Test notes**. You can save partial work. Review and completion require both the build ID and the assertions. A video can help the reviewer check what happened. The reviewer still needs to judge whether the evidence supports the result.

### Reuse a completed checklist

In **Library → SOPs → New SOP**, choose **Reuse completed work**. This appears when there is a completed task in an active project with 1–100 checklist items, all checked. Pick the task and check the proposed steps. The copy keeps their order and common verbs. Unknown actions start as **Check**. Edit them to fit the new work. The copy leaves behind the original values, task details, people and tool permissions.

Name a field once and reuse the same name and type wherever you need the same value. For example, enter these three steps on separate lines.

```text
Plan {{text:Product}}
Review {{number:Units}} units
Report {{text:Product}} by {{date:Deadline}}
```

Save a private draft. Review the name, steps, scope and exceptions before publishing to the Library. Choose **Start SOP**, choose the destination project, enter the values and review the checklist. Everyone who can read the task can see these values. Keep passwords and keys out. This creates a manual checklist. Connected apps cannot start procedures that need these inputs.

Open the SOP and choose a previous version. Expand **Compare with version** to see which fields changed. **Export version** downloads that edition. **Copy SOP** opens a separate draft with no owner or actions selected. **Restore as draft** lets you review the old steps before publishing them as a new version. Running tasks keep their original instructions.

When you import an SOP, select the actions it may use here. VERITAS leaves them unchecked. If an action is missing, select a replacement or revise the steps so they no longer need it. Confirm the change and publish the edition. Until then, new work stays blocked. Existing tasks keep the edition they started with.

### Try a workflow before you use it

If **Board only** hides Automation, go to **Settings → Find settings → General → Product mode** and choose **Agent ready**. In Settings, open Automation and choose **Preview a workflow**. Switch between Map and List to edit the same steps. Follow both branches with fictional requests. At an approval, review the proposed result and continue or cancel. Changing the steps, example, edition or access invalidates the preview.

### Preview a workflow

Use a fictional task title and example values. Choose **Preview workflow** and expand **Example path**. Check the steps, the field each agent would receive, the people who would approve the work and the scheduled waits. The estimate assumes each request succeeds. Real response times and charges are unknown.

Try a different branch by changing the example event. Simulate a failure or rejection and compare it with the successful path. The preview changes no project records, grants no permissions and sends no requests to agents.

To start with a task, choose **Task changed** and select a task. For **Agent finished**, select a task with a shared completion or failure in the current project. For a local webhook, the owner can open **Settings → Access → View connections → View requests** and choose **Preview workflow** on an approved task receipt.

Choose **Use task inputs** to copy the current title and number of unchecked items into the editor. For tasks and webhooks, **Ready for review** means the task is in review. For agent updates, it means the agent finished successfully. This tab saves a copy. Select the task again to refresh it. New events do not start a run automatically.

After previewing a selected event, choose **Run from VK-1** (the number matches your task). VERITAS reads the saved inputs again. If the task, access or agent result changed, select the task again and repeat the preview. The local reader checks the selected text for open checklist items. **Approve local step** advances this run only. The task and its formal review stay unchanged.

Editing an input turns the copy into an example. Reopening the editor also requires a fresh selection to run from a task.

The preview uses a simulated clock and agent. It cannot send messages, spend credits or change a task. Reload the same tab to recover an interrupted preview if browser storage is available. Choose **Download workflow** to keep the definition. Example values, access and approval decisions stay out of the file. Opening it does not activate a workflow.

For a manual start, enter the values, finish the preview and choose **Run once locally**. If you selected an event type and entered examples instead of choosing a saved event, use **Run example locally**. This uses the real clock. For an agent step, choose **Check open items**. The bundled reader looks for an unchecked line such as `- [ ] Check stock` in the selected input. It never calls the named provider. Compare the steps and the final result separately. The reader may take the same route and return different text. Local elapsed time includes pauses and time spent reviewing. Both clocks stop the run at one hour.

Pause before a decision, reload and reopen the editor. Choose **Resume local run**. An example approval only advances this exercise. Another tab must reload if you already advanced the step. The browser keeps one local run per account and workspace outside project backups. Use **Clear local run** after completion or cancellation. After an hour you need a fresh run.

## Prepare a report for different readers

In **Reports → Trends**, set the project, owner and dates. Choose **Prepare a project update** and select the audience before writing. Each audience has its own summary in this tab. Switch back to recover your wording. **Clear summary** removes only the current audience’s text.

Project owners see task names. Leadership and external readers see totals and the summary you write for them. Check the preview before choosing **Download report**. The HTML file stays on your device. If the board changes, refresh the report and compare your summary with the new figures.

## Prepare slides for a project update

1. In **Reports → Trends**, select the project, owner and dates. Open **Prepare a project update**. Choose who will read it.
2. Open **Prepare slides**. Choose sections and use **Move up** or **Move down** to arrange them. Write the slide titles and text for that audience. The report summary and task names stay out of the deck. Check anything you type for private details.
3. Check the figures. A task may appear in several counts. Costs are unknown. Confirm your review and choose **Download PowerPoint**. The file stays on your device. Use the source link on a slide to see the report time and definitions.
4. To update the figures, refresh the same report in this tab. Reopen the outline and review the totals. If tab storage is available, your wording and slide order stay with the original filters and audience. Changing the audience opens a separate outline.
5. Download the new edition. Keep the old one if you edited it in PowerPoint. VERITAS does not read those edits back. If a download fails, check the destination before trying again. If the board changes during export, refresh the report first.

## Dictate a title or hear a task status

In a browser that offers on-device dictation, choose **New task → Dictate title**. The current preview uses US English. It checks for an installed language pack. If the browser cannot process speech locally or you decline microphone access, type the title instead.

Choose **Cancel dictation** to stop. After dictation, edit the title as you would any draft. VERITAS does not save audio. The transcript becomes part of your task draft. On a team board, VERITAS asks who should own the task. Saying a name does not assign it. Select the owner in Properties, then choose **Create task** or **Save to backlog**.

If you create a team task while offline, keep the tab open. VERITAS retries the same save when you reconnect. Check the task number before creating another copy.

For a saved task, open **Task actions → Read status aloud**. With a local English voice, the browser reads the task number and stage on your current audio output. For a task in the backlog, it says “Backlog” in place of the stage. Choose **Stop reading** to interrupt. For a private check, read the stage beside the task title. This control does not send a request to another app or retry a failed save.
