# Apply an accepted brief

Open an existing task and choose **Plan → Prepare a brief**. If the task already has a brief, choose **Edit brief**. You can open **Planning guide** from Plan, even offline. Each outcome needs a result, a way to check it and a verifier. Under **Link or propose work**, select the existing tasks or name a new one. To use an existing goal check, choose one that covers every selected task. If no check covers them, leave the link empty. The outcome will stay visible in Results.

## Practice a product launch

Use a test project on your personal board. Create a task called **Launch the annual plan** and open **Plan → Prepare a brief**.

1. Enter “New customers” under **Audience**. For **Outcome**, enter “A customer can tell when the subscription renews.” Under **How to check it**, enter “Compare the date on the order page with the receipt.” Name a tester under **Who will verify it?**
2. Leave the task links and proposal empty. Choose **Save edition**, then **Preview work**. Find the outcome under **Needs a decision**. No task covers it yet.
3. Choose **Edit brief**. Open **Link or propose work** and enter “Check the renewal date” under **Proposed task**. Choose **Save edition**, then **Preview work**. Check that the proposal appears under **Create**.
4. Choose **Submit brief**. Enter a **Reason** and choose **Record personal self-check**. Under **Choose work**, select only the proposed task and choose **Apply selected work**.
5. Reopen **Preview work** and expand **Applied work** for that edition. Check that you created one task with the renewal check. No one has run the check or sent a receipt. To remove the practice addition, [preview the undo](#undo-an-addition) before editing the new task.

## Review the proposal

Save the edition and choose **Preview work**. If **Work order** appears, open it to see what can start together. Look under **Needs a decision** for missing work or blocked links. Correct the links in the brief and save again. Closing the preview leaves tasks alone.

The author chooses **Submit brief**. Each new edition needs its own decision.

- On a personal board, enter a **Reason** and choose **Record personal self-check**. This applies only to your board.
- On a shared board, check **Decision owner**. The assigned reviewer decides. If there is no reviewer, the task owner can decide if they have review access. The author cannot accept their own edition. If the decision owner is missing, lacks access or wrote the brief, choose a different eligible reviewer in **Properties**.
- The decision owner opens **Plan → Preview work**, enters a **Reason** and chooses **Accept edition** or **Request changes**. Accepting a brief leaves the finished result for [a separate review](rounds.md).

If the reviewer asks for changes, save a new edition and submit it again. Approval lets you choose which changes to apply.

```mermaid
flowchart TD
  A["Save edition"] --> B["Preview work"]
  B --> C["Author chooses Submit brief"]
  C -->|Personal board| D["Record personal self-check"]
  C -->|Shared board| E{"Decision owner reviews this edition"}
  E -->|Accept edition| G["Choose work"]
  E -->|Request changes| F["Edit brief"]
  F --> A
  D --> G
  G --> H["Apply selected work"]
  H --> I["Check Applied work for this edition"]
```

## Choose what changes

The task owner needs editing access to apply work. If the task is unassigned, the brief author can do this. Select only the rows you want and choose **Apply selected work**. The owner can link an existing task, add a checklist item or create a proposed task. Existing descriptions stay intact. Check the applied rows before requesting any work again. A new task starts unassigned. Assign it before expecting someone to act.

If another person changed the project, open a fresh preview. If a save lost its reply, retry that save and check the applied work. Do not recreate the same tasks manually.

## Check the result

Record a result for each linked task after saving the check link. Open **Results → Outcomes**. For example, a launch can have eight markets, six verified, one failed and one waiting. Choose **Show failures only** to find the failed observation. The total stays at eight.

A cancelled attempt or missing result cannot verify an outcome. If the check changes, repeat it. Replace a missing attachment before recording new proof. A temporary exception appears separately and cannot replace the reviewer.

## Undo an addition

Open **Applied work → Preview undo**. Check what will be archived, unlinked or kept. Choose **Undo selected work** only after reviewing the list. If a task marked for archiving has a shared discussion, the server stops the undo. Review that work together. Checks added to existing tasks stay in place.

### After restoring a personal backup

Open **Plan → Preview work** to read earlier decisions. The restored board keeps the task numbers, outcome links, decisions and receipts. The original self-check cannot authorize another change on this board. Choose **Edit brief**, check the work and save a new edition. Submit that edition and check it before applying new work. Undo is available only for work applied on this board.

A project transfer copies tasks into a different workspace. It leaves behind approvals, review notes and plan history. Use a backup to preserve the original history.

## Review meeting notes

Open **Plan → Prepare a brief** or **Edit brief**. Enter the audience.
In **Review meeting notes**, identify the meeting and date. Confirm that
you have permission to use the notes for that audience. Paste one statement
per line. Use up to 100 lines and 50,000 characters. Changing the audience
or meeting label clears the private notes. Keep the original in an approved location.

```text
[10:14] Lee: Decision: Keep the annual plan available.
[10:15] Pat: Task: Check the annual price on the order page
[10:16] Lee: Question: Who will test refunds?
```

For a dated promise, try `Lee: I will send the quote by 12 May 2027`.
The editor proposes Lee and the date. Check both before using the task.
For a suggestion, use `Lee: Suggestion: Offer a trial`. It stays a question.

Choose **Review statements**. Correct the names and statement types. Check
any unclear lines. Choose **Include in brief** for each task you want to
propose. Review the suggested owners and dates. If you need a customer recap, open **Preview customer
recap** before adding proposals. Only selected tasks with owners and dates
are available. Choose each commitment you have permission to share and
copy the customer text. Editing the selection clears that copy in the
editor. You decide whether to send it.

Choose **Add selected proposals**. This clears the
private input. It adds text to the draft without assigning work. Add the
checks and verifiers, save the edition and use **Preview work**.

The brief keeps the meeting label and time or line number. Use the same
label and timestamps when checking revised notes. Compare changed statements
with existing outcomes. If a title moves, the earlier proposal stays in place.
If both the wording and position change, compare the earlier outcomes before
confirming a separate task. Use the same meeting label each time. Read
**What the board will see** before copying proposals into the draft. Clearing private notes
does not remove text already copied into the brief.
