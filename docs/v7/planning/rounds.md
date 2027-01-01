# Ask for independent reviews

Use the usual task review for everyday work. For a difficult choice or a second check of a result, assign a task owner and a human reviewer who is neither the task owner nor the author of the latest brief. The reviewer makes the decision. Personal self-checks cannot count toward a team review.

## Find a review

Open **Inbox → Notifications** in your team workspace. Under **Independent reviews**, choose **Respond** to open your assigned task in Results. After collection the decision owner can choose **Review responses**. Choose **Check missed deadline** if time ran out before the required responses arrived. The Inbox hides votes, private drafts and findings. Opening the task checks the current round again.

If independent reviews are unavailable, open the task in **Results** and check with the assigned reviewer. If you already sent a reply, check the round on a supported client before trying again. An ordinary task approval cannot replace a missing round.

## Start a round

Open the task and go to **Results → Review rounds**. As the assigned reviewer, choose the kind of review you need. The task owner and the author of the latest brief cannot take a human seat.

- **Compare three opinions** when you need a decision. Pick three people other than yourself, one each for customer impact, delivery feasibility and the weakest assumption. Write your starting view before opening the round. For example, should annual pricing launch in every market at once? Record another option, your evidence and what would change your mind.
- **Check a result** when a work product is ready. Add the result and 1 to 200 checks first. Pick two reviewers. You can take one seat. Each reviewer must address every check.
- **Ask agents for advice** appears when the host has eligible reviewers. Add a result and 1 to 200 checks first, even if you plan to share only the question and checks. This path has no human seats and cannot approve work. For a result that needs a human decision, use **Check a result → Invite agents** instead. Both people must still respond.

Enter a **Question** and set **Reply by**. Starting a replacement closes the previous collection. Tell participants which task to open. They can find the question and the saved edition in Results.

## Invite a local reviewer

Ask the operator to [set up the client](../examples/README.md#connect-a-local-reviewer) first. Check the identity, operator, model and version. Two tools that use the same identity cannot take two seats. Choose **Require response** for each reviewer whose answer you need. Set **Minimum agent replies** and decide whether models or operators must differ too.

If you require two specific reviewers and leave the minimum at one, the preview shows two. Both must respond. An extra reply from someone else cannot replace a required response.

When you ask for advice, reviewers see the question and checks. Select **Include the work product** only if they also need the result. A formal result review always includes the result.

Choose **Preview invitation**. Check the recipients, question, deadline, checks and result. **Edit invitation** takes you back without losing the form. Choose **Skip** to remove a reviewer. In a result review, skipping all agents turns off the agent reply requirements. Both people still need to respond. **Cancel** leaves any current review open. Choose **Start round** only when you are ready to give the selected reviewers access. If VERITAS reports that the review changed, choose **Edit invitation** and preview it again. Check the new details before you start the round.

VERITAS makes no paid request when you invite a local reviewer. The reviewer's own tools may have a cost. An unknown reported cost is not a zero charge.

The client receives the question, checks, any included output and review identifiers. Share only material you have permission to send. Open **Reviewer connection details** to find the workspace, task and round IDs. The client pulls its own assignment. Starting a round does not launch an external app.

If a reviewer abstains on any check, its response cannot meet the minimum. A required reviewer who abstains leaves that seat open. Review the findings after collection. If you need a replacement, start a new round. Replies from the old round stay with that round.

## Bring back advice from a separate assistant

The decision owner can open **Get advice manually** while a result round is still collecting replies.
If you also have a seat, submit your own findings first. If your reply closes collection, you can no longer add advice. Check the question,
result and list of checks. Share only material you have permission to send.
VERITAS does not contact an assistant when you open this section.

Enter the assistant and version, paste its response and choose **Preview
advice**. Correct any mistakes and preview the changes again. **Save advice**
keeps the note with this round for the decision owner. The assistant's
identity is unverified. The note cannot fill a seat or approve the result.
If the work changes, review the new edition before asking again.

## Respond and compare

Choose **Save private draft** before leaving. Reopen Review rounds to continue. **Submit response** seals your answer. During collection, other participants can see which roles have responded. They cannot see your answer. A missed deadline leaves the response missing.

After collection, expand each response to compare the evidence. A full response count can still include an objection. A matching concern shows both contributors. Record your reason and the retest evidence. An inconclusive retest leaves the concern open.

If the problem returns before the final decision, expand **Reopen with evidence**. Describe what changed, add the new test result and choose **Reopen concern**. The earlier reason, reviewer, time and evidence remain visible. Resolve the concern again before approval.

## Decide what happens next

As the assigned reviewer, explain your decision. Choose **Record decision** for a choice or **Approve result** for a result that meets the checks. Choose **Return for changes** if the work needs an edit. A changed result needs a fresh review. Completing a result round does not send anything. Finish the normal task review before preparing a manual delivery.

An owner sees **Owner decision needed** when a disagreement repeats, three rounds fail or the review reaches its budget. Repeated concerns match the same check, location and observation. For a choice, the service compares the set of recommendations, ignoring case and extra spaces. It cannot tell whether different wording means the same thing. Revise the work, defer the decision or stop. The required response count stays the same.

## Recover private reviews

The Rust preview stores private rounds in `preview_rounds` inside `veritas-rust.sqlite`. Use the [native backup and verification commands](../rust/NATIVE.md#rehearse-native-server-recovery). The Node reference server uses a separate `private-reviews.sqlite` file alongside the workspace. A board export omits private replies. Use an operator workspace backup for recovery. It contains private replies and drafts in readable form. Restrict the file to trusted operators. Pause edits during a manual backup. Restore into a new private directory. Check the review count, original deadlines and sealed responses before reopening access. A previous backup that omitted these records cannot recreate them.

## Check the recipient’s copy

After you complete the task, open Results and choose **Prepare delivery**. Enter the recipient or destination and channel. If asked for a delivery method, choose **Record a manual delivery**. Select the work products and save the preview. Check each edition and its exact text under **Recipient preview**. The summary and decision notes stay on the board. If the recipient, channel or text changes, withdraw the pending preview and prepare a new one. Older previews without a channel need a new preview too.

Choose **Approve delivery** or ask another editor to approve if required. Check the destination and choose **Confirm destination** before sharing the work yourself. Then record the outcome. If the destination did not acknowledge it, choose **Outcome unknown**. Check the destination before retrying. Record the result on the original attempt, then use **Prepare correction** if needed.

## Recover an earlier response

If a new edition closes your round, open **Earlier rounds** and choose the original question. Expand **Your earlier private draft**. Copy the details you still need and check the new edition. A draft on an older edition never counts as a response on a newer one.

## Follow up on the work

In Results, choose **Leave feedback** and select a paragraph. For an image, choose **Mark an image**. Click a point or enter its position as percentages from the left and top. Describe what needs to change. These notes are visible to the workspace. Keep private review drafts in the review round.

Open the thread to respond. Select the replacement and explain the change. If another response arrives first, compare it with your draft before trying again. Keep the tab open until you save. The assigned reviewer can resolve the thread or reopen it with a reason. A moved paragraph keeps its note when there is one exact match. Check the original if the paragraph disappears or matches twice. A mark only appears on the same image.

Choose **Record decision** to explain a choice and when to reconsider it. Use **Replace decision** to preserve the earlier choice in History. This records the decision for this task only. It grants no permissions and changes no review rules.

## Pick up an interrupted task

Open **More → Handoff** on the task or expand the task in the team handoff. Follow **Last decision** to read the choice in History. If the work changed, compare the current result with the decision. A failed or outdated check links to its recorded attempt. Opening a link never runs that check. Follow the next action to see who should respond or verify the change. If the handoff changes while you copy it, check the updated text before you copy it again.

## Check the documents behind a decision

Open **Project options → Check documentation**. Select the workspace records, files or folders you want to check. Choose **Review sources**. The check reads the selected material on this device. An unreadable file or an unverified outside link leaves the review incomplete.

In Markdown, place each reference on a separate line. For example, use `Decision index: [Price change](decisions.md#rates)`, with a `Decision:` entry in that file. Use `Project map:` for links to sections and `Evidence:` for a supporting record. For a source that must match a particular revision, write `Source: [Terms](terms.md) SHA-256` followed by a space and the 64 hexadecimal characters from Source details. Check the wording again if the source changes.

Expand a finding for a readable source and choose **Show source**. Recheck your corrected selection. A follow-up task requires a separate preview and confirmation. Check for related work with a different title before adding a task.

### Check a claim across records

Give a claim the same name in each selected record. For example, write
`Claim: Annual price = $120` in a reference and `Decision: Annual price = $110`
in a task description. Choose **Check documentation** and select both records.
Open the finding to see which sources and owners to check. Compare the
originals before you change either record. Matching names and different
values flag a possible disagreement. The check cannot resolve differences
in currency, dates or meaning.

Add `Review by: 2027-05-31` on a separate line to flag a review after that
date in your local time zone. Retired and unreadable records do not supply
current values. Select the updated records and check them again after a
correction.

### Compare alternatives with the same evidence rules

Use one original source per file. In a selected Markdown file, include the
origin, evidence date and one claim per line.

```text
Origin: April rate card
Evidence date: 2026-04-08
Claim: Current | Annual fee = $120
Claim: Proposed | Annual fee = $110
```

In **Check documentation**, review the files and expand **Compare options**.
Enter the question, scope and review date. List Current and Proposed on
separate lines. Add Annual fee and Export test as separate criteria.
Choose **Compare selected records**.
The missing export test keeps the comparison conditional. Record who will
test it, the strongest contrary evidence and when to reconsider.

The same origin label counts once per option and criterion. Check whether
different labels refer to the same original. The date and origin come from
the file. Verify both before deciding. Download the text comparison before
closing or changing the source selection. No request or order is sent.

### Review changes in a comparison

In **Check documentation**, review your selected sources and open **Compare options**. Choose today or a later date if you want a reminder. Download the comparison to keep your citations and notes. Under **Review changes later**, choose **Schedule refresh** to save the date, counts and fingerprints for this account and workspace in this browser. Select **Remove schedule** to delete them. If browser storage is unavailable, download the comparison record instead. You can also import the reminder into your calendar.

When the reminder comes up, select the files you can still use. Enter the same question, scope, options and criteria. You can reorder the options and change the date. On or after the scheduled date, VERITAS checks the newly selected files against the saved record. The check runs when you compare, even offline. If you downloaded the record, choose it to see what changed. Download the new comparison to include those changes.

Keep both files private. The record contains counts and fingerprints that someone with a copy of a source could match. It cannot restore earlier text or prove who created the record. Check the current citations yourself. A missing claim can mean a file was omitted or access changed. The reminder does not open files or fetch websites.

## Recover a decision after an exception expires

1. In the review form, check which requirement the exception covers and when it expires. If it expires while you write, VERITAS keeps the task in review. The error explains which evidence is missing.
2. Keep your decision note. Ask the person checking the work to record a passing result under **Goals** for the current edition.
3. Refresh and check the restored note against the new evidence. Approve only if the current work meets the requirement.
4. Open **Results**. Check the earlier request for changes and the new approval. Use **View evidence** to inspect the record for each decision.

For a local rehearsal with fictional data, run this from the standalone folder.

```sh
VERITAS_TEST_REVISION=$(git rev-parse HEAD) node --test --test-name-pattern='two sessions retain' test/gates.test.js
```

The test signs in the owner and reviewer separately. It waits for an actual four-second exception to expire, checks that approval fails, records fresh evidence, reloads the review and checks both decisions. A recording alone cannot establish a pass. Keep the tested revision, browser version and assertion results together.
