# Can someone finish the work and find it again?

[Tracking issue #1966](https://github.com/BradGroux/veritas-kanban/issues/1966) uses reproducible local checks for 7.0. The maintainer deferred observed comparisons and hands-on VoiceOver sessions until after 7.0. The browser scenarios below are internal checks. There are no participant measurements in this document.

## Local 7.0 checks

Follow the [standalone acceptance walkthrough](../../standalone/README.md#local-acceptance-walkthrough). Check the [recorded browser journeys](../v7/demos/README.md) against the expected results. Verify signed Mac behavior separately.

## Earlier workspace pilot

These two commands apply only to the earlier pilot. Use a separate checkout of commit `4a72f7af945529eb6d6ea79640d2b9b99f5415e5`.

Run `pnpm test:e2e e2e/pilot-starters.spec.ts e2e/first-tasks.spec.ts e2e/human-review.spec.ts` with Playwright installed. The first-use check covers a personal board without an agent. The two starter cases print elapsed milliseconds to creation and recovery. The personal review uses one local identity.

After building shared, server and web, run `node scripts/smoke-team-browser.cjs --review`. The disposable loopback server enrolls a reviewer and signs in the owner and reviewer separately. The owner creates, revises and completes the task through authenticated API calls. The reviewer requests changes and approves through the interface. Both reopen the recorded decision. The timings include browser and server waits. Keep team access off on personal installations.

## Facilitator sheet for after 7.0

Use two disposable local boards with the same sample data. Compare [6.4.0](https://github.com/BradGroux/veritas-kanban/releases/tag/v6.4.0) and VERITAS 7.0. Give one participant the existing version first and reverse the order for the other. Record both commit IDs, browser, viewport and any assistive technology. Keep names and private work out of the report. Use a personal board without an account or an agent for first use. For shared review in 7.0, use two disposable accounts in separate browser profiles on an isolated [team board](../TEAM-BROWSER.md). Use Personal Board for the first Mac task. Switch to the disposable workspace for the shared chat exercise. No participant needs a personal online account, paid model or real repository.

Read the goal aloud. Let each person choose their own route. Start the clock when they see the board. Stop the first timer when the task is saved. Stop the second when they find the saved result after leaving the task. Count intentional actions, backtracks, prompts for help and tools opened without being used. Ask which terms were unclear and which tools they expected but could not find. Record each intervention. If a step is unavailable, record where they stopped and why.

- **Content.** Ask a non-developer who uses AI to prepare a welcome email for a local review. Check the audience, privacy and final copy. Save a decision, leave the task, then show the finished work. Do not send a real email. Repeat with an optional reader approval. Keep internet access off and the local server running.
- **Software.** Ask a developer to turn feedback about an invisible check into a task. Agree on the expected behavior, show the change and test evidence to another reviewer, record the decision and find it again. Let the reviewer request changes once. Confirm both people can identify the latest version and that earlier feedback remains visible.

| Participant | Version | First task | Total | Actions / wrong turns | Help | Hidden or unused tools | Result found | Confusing terms and follow-up |
| ----------- | ------- | ---------- | ----- | --------------------- | ---- | ---------------------- | ------------ | ----------------------------- |
| Content     | 6.4.0   | Pending    |       |                       |      |                        |              |                               |
| Content     | 7.0     | Pending    |       |                       |      |                        |              |                               |
| Developer   | 7.0     | Pending    |       |                       |      |                        |              |                               |
| Developer   | 6.4.0   | Pending    |       |                       |      |                        |              |                               |

## VoiceOver walkthrough

After the timed comparison, ask a participant who uses VoiceOver to repeat the following tasks. Keep these observations separate from the timing table. Record the build, macOS version, browser version, zoom, theme and VoiceOver settings. Use sample text only. Keep the participant’s existing preferences and restore any changes after the session.

1. On the personal Mac app, start with the sidebar collapsed. Find Board, switch to List and open a task with a long next step. Read the full step, owner, date and check count. Close the task and identify the focused row.
2. In a signed-in local workspace on the Mac, open Board Chat and Squad Chat in turn. Open a menu, dismiss it, then close the chat. Record which control VoiceOver announces after each action.
3. In the team browser, find a blocked task in List. Ask the second user to complete its prerequisite. Report what changed and where focus moved. Filter by a shared word and have the second user rename the focused task so it leaves the results. Repeat for the last matching task.
4. Clear the search, reopen a renamed task and review a previous title in History. Read the current and proposed titles, cancel and verify the current title is unchanged. Return to the board. Repeat navigation with reduced motion enabled.

| Client and task                   | Actual announcement | Focus after action | Lost action or help needed | Outcome and follow-up |
| --------------------------------- | ------------------- | ------------------ | -------------------------- | --------------------- |
| Personal sidebar and full task    | Pending             |                    |                            |                       |
| Shared chat and menus             | Pending             |                    |                            |                       |
| Browser blocker and filtered rows | Pending             |                    |                            |                       |
| Browser history and return        | Pending             |                    |                            |                       |

Record anything the participant could not hear or reach and the steps to reproduce it. File follow-ups against the pilot without identifying the participant. Automated accessible-name checks and keyboard tests cannot supply these observations.

## Optional phone check

The maintainer accepted Chromium and WebKit emulation for [7.0 mobile qualification](https://github.com/BradGroux/veritas-kanban/issues/1946), including a reduced viewport for the software keyboard. The following device check is optional. Record it separately if performed.

Use a disposable team account and record the device, OS, browser, text size and keyboard. Sign in in portrait, rotate with the keyboard open and check that both fields and Sign in remain reachable. Open List, edit a title in both orientations and verify the saved value after closing the keyboard. Open the sidebar, return to the board and check focus. Disconnect with an unsent Board Chat draft, reopen chat in the same tab and reconnect. Check that the draft remains unsent. End the session from another browser and verify a reload shows sign-in without prior content. Record any obscured controls or lost text. Keep passwords and private screenshots out of the report.

## Earlier pilot checks

Use the [two scripted journeys](https://github.com/BradGroux/veritas-kanban/blob/4a72f7af945529eb6d6ea79640d2b9b99f5415e5/e2e/pilot-journeys.spec.ts) and [curated instructions](https://github.com/BradGroux/veritas-kanban/blob/4a72f7af945529eb6d6ea79640d2b9b99f5415e5/shared/src/utils/playbook-catalog.ts). In Playbooks, open More examples. Save a private draft, publish a reusable local version, preview the new task and create the checklist. Publishing this version does not deliver email or release software.

| Sample                 | Starter                  | Time to first task | Time to last assertion | Last assertion                                                                             |
| ---------------------- | ------------------------ | ------------------ | ---------------------- | ------------------------------------------------------------------------------------------ |
| Welcome email          | Review a release         | 1.157 s            | 6.575 s                | Four criteria and four steps checked. Quick find reopened the completed task after reload. |
| Missing checks on Home | Turn feedback into a fix | 1.239 s            | 2.729 s                | Evidence showed no current attempt or decision on the new task.                            |

These are single Chromium runs at 1440 × 920 using local fixtures on the pilot branch based on d0235fbb. Timing starts before loading Playbooks and includes network and rendering waits. The harness blocked external browser requests. Neither journey attempted one. No paid provider ran. The email example replaced public delivery with archiving a local draft. The checks exercise checklist state only. They do not verify actual email delivery or document contents.

**Follow-up for the facilitator.** The first script looked for a Board card after closing the task. Closing returned to Playbooks, the original view. The revised check uses Quick find. Observe whether people can find the result without prompting. Ask what “Publish version” means before they press it. Record any confusion under [#1966](https://github.com/BradGroux/veritas-kanban/issues/1966).

## Earlier pilot · Finding a decision after completion

The [historical pilot checks](https://github.com/BradGroux/veritas-kanban/blob/4a72f7af945529eb6d6ea79640d2b9b99f5415e5/e2e/pilot-starters.spec.ts) start with the two named playbooks on the Playbooks page. The first case checks privacy and archiving locally. The bug fix records the missing checklist state from #2073. Both scripts complete three steps, assign the local reviewer and record one decision. They move the task to Done, reload, reopen it with Quick find and follow the link to the reviewed revision. The browser blocks external HTTP requests. A local server is still required.

Closing the task changes its revision. The earlier approval remains in Evidence. A closed task should never ask for another review. Check whether participants can recover the note unaided and tell which revision it covers. Record any confusion about the difference between completing a checklist and verifying a run. These scripted local decisions do not stand in for an independent reviewer.

## Earlier pilot · Evidence for a real change

1. [#1965](https://github.com/BradGroux/veritas-kanban/issues/1965) requested the next step, missing check and action on Home. [#2073](https://github.com/BradGroux/veritas-kanban/pull/2073) implemented them.
2. The personal checklist check failed when an existing step had criteria but no checkbox state. [The fix](https://github.com/BradGroux/veritas-kanban/blob/4a72f7af945529eb6d6ea79640d2b9b99f5415e5/server/src/routes/task-subtasks.ts) initializes the missing state. [The browser regression](https://github.com/BradGroux/veritas-kanban/blob/4a72f7af945529eb6d6ea79640d2b9b99f5415e5/e2e/home.spec.ts) passed after the repair. It also checks that an active playbook retains its original step when the draft changes.
3. [The merge](https://github.com/BradGroux/veritas-kanban/commit/d0235fbb776b01ba8d798facec86b462b6de8516) is recorded. No GitHub reviewer submitted a review before merge. No retained VK attempt, independent participant sign-off or production release is claimed.
4. [Human review](https://github.com/BradGroux/veritas-kanban/blob/4a72f7af945529eb6d6ea79640d2b9b99f5415e5/e2e/human-review.spec.ts) separately checked that an assigned local owner can review a sample announcement, revisit the rationale without approving twice and see changed work return to the queue. [Two browser contexts](https://github.com/BradGroux/veritas-kanban/blob/4a72f7af945529eb6d6ea79640d2b9b99f5415e5/e2e/team-review.spec.ts) model separate roles. Neither fixture counts as the observed team pilot.
