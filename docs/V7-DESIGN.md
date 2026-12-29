# Why we’re simplifying Veritas Kanban for 7.0

> Design history. Proposed behavior can differ from the shipped interface. See the [VERITAS 7 handbook](README.md) for current instructions.

A year into building VK, the interface had become cumbersome. Every new capability seemed to add another place to look. Someone checking who approved a price change had to know to open Results, choose Evidence, find the decision and work out which draft it covered. A simple question was turning into a tour of the application.

The models and tools people use have also changed dramatically since we started. A team may use one model to draft, another to check the work and a person to decide whether it’s ready. The same team might do the whole job by hand tomorrow. Building navigation around each tool makes people relearn VK whenever their setup changes.

**Keep the task stable as the tools change.** A person should be able to start with a title, find the next step, see who owns it and recover the decision later. When a helper runs, retain the attempt, provider, model when known and supporting evidence. Show those details when someone needs to investigate a result.

## What you can do in the 7.0 source build

Start with [one task](GETTING-STARTED.md) on a personal board. You can work locally without setting up an agent. For shared work, use a separate [team workspace](TEAM-BROWSER.md). See the [workspace guide](WORKSPACE-GUIDE.md) for the current controls.

For a pricing review, open **Library → SOPs → Review launch pricing** and start a task. Check the plan, monthly price and annual total. If you assign a reviewer, have them inspect the text and record a decision. Reopen the task and choose **Results → Approval evidence → Reviewed work** to see which revision they reviewed. Completing the task does not publish the page.

For a bug fix, agree on a reproduction and expected outcome before starting. Attach the test result to the work. If a helper retries, compare the attempts separately. A passing check, permission to perform a specific action and a person’s approval of the finished work answer different questions. Merging a pull request remains a separate action.

## Where the redesign takes this

The following navigation and practice projects describe the standalone prototype. They are proposals, and some journeys are mapped only. Use the current guides above for installed builds.

| When you want to…            | Proposed place    | What changes                                                                                  |
| ---------------------------- | ----------------- | --------------------------------------------------------------------------------------------- |
| Pick up your own work        | My work           | Replace duplicate Home reports with assignments and reviews.                                  |
| Plan or move tasks           | Project           | Board, List, Backlog and Archive share the same project. A blocker explains why work stopped. |
| Answer a request             | Inbox             | Open the original task from an update and return to the queue.                                |
| Reuse a process              | Library           | Preview a template or checklist without running it.                                           |
| Decide whether work is ready | Task              | Put the work, checks and decision together. Keep previous revisions in Activity.              |
| Investigate a run            | Task → Run        | Show execution tools in context. Keep retries and permissions tied to the right attempt.      |
| Compare projects             | Reports           | Reuse filters and drill into the underlying tasks.                                            |
| Manage access                | Settings → People | Group team membership, invitations and device access.                                         |

A person returning to the pricing review should see who approved it and which draft they read. If the text changes, keep the original decision visible and identify the earlier version. An author can ask for another review without losing the original feedback.

## Learn with an optional project

Start with an empty project or choose **Explore demo projects**. Select one to load three practice tasks. Reopen it from **Demo Projects** to continue. **Archive demo** keeps your tasks, edits and messages. Choose **Restore** in the demo picker to bring them back. Practice on a personal board offline without an account. To try a handoff with a teammate, use separate accounts in a shared workspace.

| Practice project        | What to try                                                    | What to look for                              |
| ----------------------- | -------------------------------------------------------------- | --------------------------------------------- |
| Sign-up bug             | Reproduce a sign-up error and verify a repair.                 | A regression check another person can follow. |
| CSV export              | Define CSV fields, resolve a blocker and prepare notes.        | Clear scope and a rollback plan.              |
| Launch pricing | Request a correction and review the revised draft.             | Earlier feedback remains available.           |
| Friday potluck          | Confirm the hall and hand off shifts.                          | A named owner and a clear next step.          |
| Internet for the shop   | Weigh fictional quotes against a budget and weekend support.   | A recommendation backed by the quotes.        |
| Workshop sign-ups       | Draft an invitation, then compare registrations with the goal. | A measurable result and a follow-up action.   |

## How to read the journey map

The [journey reference](design/V7-JOURNEYS.md) starts with an entry point for each proposal. Each row identifies the proposed destination, steps and recovery behavior. Several paths can end on the same task. A path describes intent and does not establish that every state has been tested.

Keep controls aligned with the work they affect. Use the same heading, body and secondary text styles across pages. Keep the page inset and spacing between related controls consistent. Show keyboard focus on the control being operated. Avoid page-sized outlines, sticky shortcut strips over content and a second navigation column in Settings. Show connection trouble when it affects the work.

A saved link, [CLI command](CLI-GUIDE.md) or [API request](API-REFERENCE.md) should lead to the same task identity and respect the same permissions. Keep stable identifiers independent of screen names. A script reading evidence must distinguish unavailable files from missing evidence and a recorded decision from a verified check. See the [work vocabulary](architecture/WORK-VOCABULARY-V1.md).
