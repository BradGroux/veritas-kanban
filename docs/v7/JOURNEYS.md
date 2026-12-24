# From an idea to a reviewed result

Use a disposable project named **Product launch**. Personal work needs only one profile. For review, use a password-protected server and two accounts in separate profiles. Use Sam as the author and Eli as the reviewer. [Recordings and transcripts](demos/README.md) follow this example.

## 1. Capture and prioritize

Open **New task**, enter **Verify checkout on Safari** and save. Open the task, test checkout in Safari and complete it. Check the result after refresh. On a small screen, return to List and find the title. If the board looks empty, verify the address and workspace, then clear filters and check Backlog and Archive.

Create **Update the pricing page** for Saturday. Set a due date, priority and owner. Give **Verify annual billing** its own owner as a subtask. Use **Depends on** for a separate prerequisite. Finish the prerequisite and remaining subtasks before attempting completion. In Calendar, confirm the due date. To change several priorities, choose **Project options → Select tasks → Edit selected**. Leave unrelated properties at **Keep current**. Reopen one task to verify the edit.

For a repeating task, review the [recurrence rules](../../standalone/README.md#recurring-work) before choosing the interval. Confirm the next task appears only once. For a backlog imported from another tracker, [preview the mapping](../GETTING-STARTED.md#import-issues-in-70) first.

Press **⌘K** on Mac or **Ctrl+K** on other platforms. Search for `Safari launch checkout` to find the task across its title and project name. After migration, you can also paste the original 6.4 task ID if the import retained it. Search for **Due soon** or **Blocked first** and select the matching List command. Check the selected sort in the project. If someone archives a result before you select it, Search updates the matches and returns focus to the query.

## 2. Prepare a pricing review offline

On a personal board, wait for offline readiness before disconnecting. Open **Library → SOPs → Review launch pricing → Start SOP**. Name the task, replace the checklist with the [three checks](examples/README.md) and save. Add the local draft in Results. Check each item against the reference. Complete the task and refresh offline. Confirm both the draft and status survived. Reconnect to the original server if the browser has evicted the app cache.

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

On the shared server, [invite Eli](../TEAM-BROWSER.md). Start a fresh pricing review from the SOP and select Eli as reviewer before saving. Add the work product, complete the checks and request review. In **My work → Home**, Sam sees “Waiting for Eli to review” and Eli sees “Needs your review”. Eli opens **My work**, finds the review, reads the submitted revision and records an approval with a reason. Refresh Sam’s page to verify the decision.

If someone granted an exception, read **Active exceptions** before you decide. The form shows the check, who granted the exception, their reason and when it expires. An exception lets work proceed without that result. The assigned reviewer still decides whether to approve. If the exception expires while you write, your note stays in the form. Ask an editor to record the missing result before you approve.

For a failed keyboard check, request changes with a reproducible observation. Sam opens the returned task, saves a revised result and requests review again. Eli checks the new revision before approving. Expand both decisions in History. The failed attempt should still describe the original result. If the result changed while open, reload and check the latest revision before deciding.

![Two decisions with their corresponding revisions](demos/review-history.png)

## 4. Coordinate work and leave a handoff

On a team server, select **Board Chat** in the sidebar or search for it with **⌘K** or **Ctrl+K**. Opening it from a task keeps that task linked. Close the panel and reopen it to resume the draft. Choose the audience before entering a message. Use Private for a personal draft, Board Chat for project discussion and a task conversation for linked context. Mention a teammate by username. Have the recipient open the alert from Inbox and return with Back. Check Snoozed and notification preferences if the alert is missing. A shared server operator with access to backups can read stored conversations.

On a shared board, open a task link ending in `?tab=chat`. A new visit starts at the first unread reply, even when it falls on an earlier page. Returning to a thread you scrolled up in restores your place. Scroll to the bottom to mark that thread read. Other tasks keep their unread counts.

Open **More → Handoff** on the task. Compare owner, blocker, remaining checks, deadline and result links. Copy the brief only after checking its audience. If the task changes during copying, review the refreshed brief. For several tasks, use **My work → Home → Team handoff** on a signed-in board. Copying leaves delivery to you.

**Check the handoff against Home.** Put a blocked task due yesterday in one project and a task due tomorrow plus a review in a second project. Home shows two tasks needing attention and one upcoming task. Team handoff lists two outstanding decisions and one active task. The blocked task appears once and carries its overdue date. Open each project's Dashboard separately to check its totals. Archive an old task and confirm it leaves both totals.

When the local owner starts a supported agent session from a task, Home shows the running session and a link back to that task. The session status changes independently of task completion. Check the result before approving work.

## 5. Recover a draft or reconcile edits

On a shared board, reconnect before your session expires. An unsent form can reopen while you still have access. When the app detects an expired session, it clears recovery copies for that account. Personal board drafts remain available.

Start editing a title. Wait for **Draft saved**, then refresh the same tab. Use **My work → Drafts → Resume** if needed. Check unsent text before sending and reattach files. On a shared board, a local draft does not prove the server accepted the edit. Keep the tab open after a connection failure and download your copy before reloading.

Have Sam and Eli edit different fields, then reopen the task to check both. Next edit the same title in both profiles. Save Sam’s first. Eli opens **Review changes**, compares both values and chooses **Use latest** or selects the intended changes and chooses **Apply selected edits**. Check the saved revision. If someone edits again, repeat the comparison. For a previous value, open task Activity and review the field restore before applying it.

## 6. Build a reusable Library

- **Tasks**. Use a template, change its checks in the new task and save. Reopen the template to confirm the original stayed intact. Edit in Library when everyone should get the change.
- **Actions**. Add the read-only lookup in the [examples](examples/README.md). Edit it and review affected procedures. Remove hides it from future selections after confirmation. Existing copies retain their original instructions.
- **References**. Enter the approved rates and link the pricing SOP. Open the linked reference to check the material. Inspect affected items before removing it.
- **Skills**. Choose **New skill → Start with an example**, inspect its tests and save. Read the skill before downloading SKILL.md. Linked material stays in VERITAS. Restore an older skill as a draft and save to create a new version.
- **SOPs**. Create a private draft, review its steps and proof, then publish. Start a task and publish an updated edition. Reopen the first task’s procedure to verify it still shows the original edition. If another editor publishes first, review their version before publishing again. Use SOP actions to export, retire or restore. Importing opens a draft.

In Plan, open Workflow to check the first unfinished step. Record why a step failed or stopped. Retry or resume and verify completed checks remain. These controls document manual progress.

## 7. Supervise an agent

Use the password-protected local installation as its owner. Configure a [local provider](../../standalone/README.md#chat). In **Settings → Automation**, review the profile instructions, copy a reviewed skill and enable approval before dispatch. Send a test request with fictional material. Inspect Queue in the submitting browser. Cancel a bad request or approve the correct one. Validate the response against the source and record your own decision. Editing a Library skill leaves the profile copy unchanged.

Pause agents if the provider appears stuck. Check the last confirmed attempt and provider outcome before retrying. Turning approval off releases pending work. A run budget counts dispatches, including failures after dispatch. Use [the supervision guide](../../standalone/GUIDE.md#manage-local-agent-work) for pause, cancellation and budget behavior.

### Assign a code change on Mac Personal Board

Follow the [provider setup and disposable order example](PROVIDERS.md). Choose **Run → Assign coding work**, select GitHub Copilot and choose the sample repository. Cancel at the confirmation first. Check that Results contains no new files. Repeat the assignment, confirm and wait for the patch and test log. Reopen the task, compare the base revision and rerun the tests on a review branch after applying the patch. Check that the task still needs your review.

## 8. Investigate and recover

Open Reports and check the selected project and time range before interpreting trends. Compare a known completed task with its History. An owner or admin can filter **Settings → Access → Audit log** by actor and event type, then match task number and revision. Protect exported JSON. The audit log excludes private message text and individual clicks.

To restore an earlier title, open task history, choose **Compare title** and check both values. **Restore field** adds a history entry. It leaves the current assignment and earlier review decisions alone. If someone edits the task before you confirm, choose **Compare again**. If you lose editing access while comparing, the comparison closes on refresh. You can still copy your unsent comment while you have access to the task.

For accidental removal, try Undo immediately, then check Archive. For a server loss, [restore into a separate directory](../../standalone/README.md#back-up-and-recover-a-used-workspace). Verify counts, recover the owner privately and inspect a known decision and its pinned SOP. Preserve the original until the recovered copy is verified. A server backup cannot restore a browser or Mac personal board.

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
flowchart LR
  A[Select projects] --> B[Inspect outgoing fields]
  B --> C[Private transfer file]
  C --> D[Review audience and new IDs]
  D -->|Cancel or conflict| E[Destination unchanged]
  D -->|Confirm| F[New projects]
  F --> G[Check links and reassign work]
```

## Open a task from an earlier link

Open the correct workspace first. In a browser, use `/task/task_issue_1?tab=attachments` or `/tasks/task_issue_1?tab=attachments` on that server. On [Mac](../../mac/README.md#open-a-task-link-from-64), paste the original `veritas://task/…` link into **File → Open Task Link**. Check the board name before opening a numeric ID. Separate boards can use the same number.

The five modes are Overview, Plan, Run, Results and History. A specific tab takes priority over the mode. The 6.4 type definition lists 18 tabs including metrics.

| Earlier tab | Where to look |
| --- | --- |
| work | Overview |
| details, progress, dependencies, observations, changes | Plan |
| workflow, access, agent | Run, or Workflow for a task with a procedure |
| git | Git |
| work-products, attachments, verification, evidence, review | Results |
| edits, timeline, metrics | History |

In Results, an attachment is source material. To deliver an item, save the work product and select the version that meets the requirement. A reviewer can inspect the version that was submitted even after a newer edit. If a link points to a 6.4 timeline event or attempt, VERITAS opens current History and directs you to the original backup. A new attempt with a matching ID cannot establish what happened in 6.4. Use the protected original described in the [migration guide](../MIGRATION.md) for that history.
