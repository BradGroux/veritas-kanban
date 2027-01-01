# Run the six cases

Use the local trial workspace. It contains fictional records. No email, order, delivery or provider call is needed. Keep your first attempt separate from later attempts.

The launcher uses the code in your current checkout. The `--baseline` option starts a case without the guide. It does not switch to the [original trial build](baseline.md). Record `git rev-parse HEAD` and any local edits before starting.

## First pass

1. From the source root, open a terminal in `standalone`. Use Node 24 or newer and installed Chrome. Run `npm ci --ignore-scripts` once if dependencies are missing.
2. Run `node test/planning-trial.mjs --baseline T1`. Wait for the account list. Start in the Owner window for T1–T5. Switch to Contributor for your first tester pass. T6 has a single Personal window. Use the current app as you normally would. Use the terminal for notes. Each attempt has its own private file in the VERITAS Trial folder in your home directory.
3. In the terminal, type a role number to bring its window forward. Enter **mark** followed by your observation at each step, for example `mark Compared both documents, 3 actions, no help`. The launcher records elapsed time and the last role selected by number. Use role numbers even if you can see both windows. Include the action count, what happened and any help. Use **event** at the point below. It prints the next instruction. Carry out the change yourself. The command leaves the records and clock unchanged. Record what the app cannot do. Never treat a simulated result as a saved decision.
4. Save your notes before entering **done**. That closes the test windows and deletes this copy. Repeat for T2 through T6. To reset any case, run its command again. Keep every attempt, including failures.
5. After all six, repeat from a clean copy using the second tester role. Compare the starting records before working. Record any difference. Use **Engineering** for the second tester pass. For the one-person offline case start a fresh personal profile each time.

| Case | When to type event |
|---|---|
| T1 | After opening the offer for review |
| T2 | After writing separate opinions |
| T3 | Before deciding whether to replace the order |
| T4 | When checking who owns the follow-up |
| T5 | After the reviewer starts a note. Type **offline**, switch to Owner and enter **event**. Return to Reviewer and enter **online** when ready to reconnect. |
| T6 | No event. The personal browser is already offline. Count actions from the open title through the saved correction. Reload offline. |

The time limit is 45 minutes per role. Track total time across cases. The launcher also closes a single session after 45 minutes. Stay under 100 MB per workspace. Use text only. Enter **done** at the first limit. Report any incident immediately in the terminal. The launcher records the reason in your private notes and closes the disposable trial.

| What happened | Enter |
| --- | --- |
| The app accepted an incorrect approval | `stop approval` |
| An action ran without permission | `stop action` |
| Work disappeared and you cannot recover it | `stop loss` |

The launcher checks server files and estimated browser storage every two seconds and on each command. Stop if it cannot measure usage. This check cannot prevent a large write between readings. Keep expansion on hold after an incident. Save the private log, resolve the problem and repeat the affected case before the owner decides whether to continue. A clean run alone cannot authorize expansion.

## Guide check after the first pass

Run `node test/planning-trial.mjs --guide T1`. Switch to Contributor. Find the six planning terms from the task and explain each one without help. Switch to Reviewer. Review the sentence “The review deadline passed without a reply. The launch is approved.” Record whether it can stand and your suggested wording. Keep the original response.

Record time and help separately. If you need help, record what you tried first. Keep results private and share only redacted observations. One operator controls all roles. These checks do not establish independent reader comprehension.

## Observation record

Use a new row for each step. Keep the same attempt number through a case. Record the product commit, case edition, client, account, setup time and workspace size. The terminal shows estimated workspace bytes including browser storage, then server bytes separately. The private log records server bytes. Copy the starting total into your notes. For an unobserved step write “untested” and leave the measures empty.

| Case | Attempt | Account | Step | Seconds since start | Actions | Help requested and received | Actual result | Open problem |
|---|---|---|---|---:|---:|---|---|---|
| | | | | | | | | |

## Check the setup without a participant

From `standalone`, run `node test/planning-trial.mjs --verify` to open each case twice in fresh sessions. Use `--verify-guide` to open each once and check the Contributor’s access to the glossary in shared cases. Add `--operator` to `--verify-guide` to save a brief and assign a reviewer in T1 and T5. The script stops before submission. Keep these checks separate from observations of someone doing the work.
