# Can someone finish the work and find it again?

[Tracking issue #1966](https://github.com/BradGroux/veritas-kanban/issues/1966) remains open for two observed comparisons. The browser scenarios below are internal checks. There are no participant measurements in this document.

## Facilitator sheet

Use two disposable local boards with the same sample data. Compare [6.4.0](https://github.com/BradGroux/veritas-kanban/releases/tag/v6.4.0) and the 7.0 candidate. Give one participant the existing version first and reverse the order for the other. Record the candidate commit, browser, viewport and any assistive technology. Keep names and private work out of the report. Do not require an account, a paid model or access to a real repository.

Read the goal aloud. Let each person choose their own route. Start the clock when they see the board. Stop the first timer when the task is saved. Stop the second when they find the saved result after leaving the task. Count intentional actions, backtracks, prompts for help and tools opened without being used. Ask which terms were unclear and which tools they expected but could not find. Record each intervention. If a step is unavailable, record where they stopped and why.

- **Content.** Ask a non-developer who uses AI to prepare a welcome email for a local review. Check the audience, privacy and final copy. Save a decision, leave the task, then show the finished work. Do not send a real email. Repeat with an optional reader approval. Keep internet access off and the local server running.
- **Software.** Ask a developer to turn feedback about an invisible check into a task. Agree on the expected behavior, show the change and test evidence to another reviewer, record the decision and find it again. Let the reviewer request changes once. Confirm both people can identify the latest version and that earlier feedback remains visible.

| Participant | Version | First task | Total | Actions / wrong turns | Help | Hidden or unused tools | Result found | Confusing terms and follow-up |
| ----------- | ------- | ---------- | ----- | --------------------- | ---- | ---------------------- | ------------ | ----------------------------- |
| Content     | 6.4.0   | Pending    |       |                       |      |                        |              |                               |
| Content     | 7.0     | Pending    |       |                       |      |                        |              |                               |
| Developer   | 7.0     | Pending    |       |                       |      |                        |              |                               |
| Developer   | 6.4.0   | Pending    |       |                       |      |                        |              |                               |

## Optional phone check

Use a disposable team account and record the device, OS, browser, text size and keyboard. Sign in in portrait, rotate with the keyboard open and check that both fields and Sign in remain reachable. Open List, edit a title in both orientations and verify the saved value after closing the keyboard. Open the sidebar, return to the board and check focus. Disconnect with an unsent Board Chat draft, reopen chat in the same tab and reconnect. Check that the draft remains unsent. End the session from another browser and verify a reload shows sign-in without prior content. Record any obscured controls or lost text. Keep passwords and private screenshots out of the report.

## Internal checks

Use the [two scripted journeys](../../e2e/pilot-journeys.spec.ts) and [curated instructions](../../shared/src/utils/playbook-catalog.ts). In Playbooks, open More examples. Save a private draft, publish a reusable local version, preview the new task and create the checklist. Publishing this version does not deliver email or release software.

| Sample                 | Starter                  | Time to first task | Time to last assertion | Last assertion                                                                             |
| ---------------------- | ------------------------ | ------------------ | ---------------------- | ------------------------------------------------------------------------------------------ |
| Welcome email          | Review a release         | 1.157 s            | 6.575 s                | Four criteria and four steps checked. Quick find reopened the completed task after reload. |
| Missing checks on Home | Turn feedback into a fix | 1.239 s            | 2.729 s                | Evidence showed no current attempt or decision on the new task.                            |

These are single Chromium runs at 1440 × 920 using local fixtures on the pilot branch based on d0235fbb. Timing starts before loading Playbooks and includes network and rendering waits. The harness blocked external browser requests. Neither journey attempted one. No paid provider ran. The email example replaced public delivery with archiving a local draft. The checks exercise checklist state only. They do not verify actual email delivery or document contents.

**Follow-up for the facilitator.** The first script looked for a Board card after closing the task. Closing returned to Playbooks, the original view. The revised check uses Quick find. Observe whether people can find the result without prompting. Ask what “Publish version” means before they press it. Record any confusion under [#1966](https://github.com/BradGroux/veritas-kanban/issues/1966).

## Evidence for a real change

1. [#1965](https://github.com/BradGroux/veritas-kanban/issues/1965) requested the next step, missing check and action on Home. [#2073](https://github.com/BradGroux/veritas-kanban/pull/2073) implemented them.
2. The personal checklist check failed when an existing step had criteria but no checkbox state. [The fix](../../server/src/routes/task-subtasks.ts) initializes the missing state. [The browser regression](../../e2e/home.spec.ts) passed after the repair. It also checks that an active playbook retains its original step when the draft changes.
3. [The merge](https://github.com/BradGroux/veritas-kanban/commit/d0235fbb776b01ba8d798facec86b462b6de8516) is recorded. No GitHub reviewer submitted a review before merge. No retained VK attempt, independent participant sign-off or production release is claimed.
4. [Human review](../../e2e/human-review.spec.ts) separately checked that an assigned local owner can review a sample announcement, revisit the rationale without approving twice and see changed work return to the queue. [Two browser contexts](../../e2e/team-review.spec.ts) model separate roles. Neither fixture counts as the observed team pilot.
