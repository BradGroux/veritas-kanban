# Product launch practice kit

Commands beginning with `vk` use the [Rust CLI](../rust/CLI.md). For a local build, substitute the absolute path to `target/debug/vk`. Commands beginning with `node` use the reference implementation or comparison tools. See the [7.0 Rust requirements](../rust/README.md).

Use an isolated project. Choose the file for the tool you want to try. Only the Jira, Linear and GitHub samples below belong in **Import issues**.

## Import two tasks

In **Projects → Import issues**, choose [Jira CSV](jira.csv), [Linear CSV](linear.csv) or [GitHub JSON](github.json) and the corresponding source format. Each file should yield two new rows in an empty project. Confirm the ID and title columns. Apply once, then preview again to check duplicate handling. Use Review batch before undoing an import.

## Review launch pricing

Finance approved US Pro at $24 a month or $240 a year. Marketing wrote “Save $60 a year.” Sam checks the numbers before Eli signs off.

```mermaid
flowchart LR
  R[US rate card] --> S[Pricing skill]
  R --> P[Pricing SOP]
  L[Look up approved rates] --> A[Agentic SOP]
  P --> T[Update the pricing page]
  S --> A
  A --> C[Suggested correction]
  T --> C
  C --> E[Eli reviews the revision]
```

| Library item | What to enter | What to verify |
| --- | --- | --- |
| Reference | US rate card, effective May 1. Pro costs $24 monthly or $240 annually. | Link it to Review launch pricing and open it from the SOP. |
| Action | Look up approved rates by plan, market and date. Return currency, rates and edition. Read only the supplied rate card. | Have a person or a configured agent check Canada. Expect a request for the missing rates. Saving an action alone runs nothing. |
| Task template | Update the pricing page. Check the monthly rate, verify the annual total and calculate annual savings. | Edit the task and confirm the template stays unchanged. |
| Business SOP | Review launch pricing. Compare staging with the approved rates and record both checkout totals. | Start a task, publish a revised SOP and reopen the original task to check its version. |
| Agentic SOP | Use the rate lookup and report discrepancies to Eli. | Inspect the allowed action and reviewer before assigning work. |
| Skill | Enter the fields from [checking-launch-prices](SKILL.md). | Try all three tests in the file. |

Adapt [the project instructions](AGENTS.md) for a client that reads them. Confirm which files the client can access before starting.

## Review a revision

Eli returns the draft with “Twelve monthly payments cost $288. Where did $60 come from?”

Sam updates the page to “Pro costs $24 a month or $240 a year. The annual plan saves $48.” Eli checks the new revision against the US rate card and approves it. The launch owner still needs to publish the page.

[Practice the whole journey](../JOURNEYS.md)

## Distinguish project boards

Give **Product launch** a purple Flag and **Engineering** a teal Branch. Open the project switcher and check both names. The corresponding project metadata fields are `"icon": "Flag", "color": "Purple"` and `"icon": "GitBranch", "color": "Teal"`. See [Project appearance](../../API-REFERENCE.md#project-appearance) before editing an existing project through the CLI.

## Add evidence to a Library reference

In Library, choose References, then New reference. Open **Add source excerpts**.
For a UTF-8 text or Markdown file, choose the file directly. For a PDF,
XLSX workbook, PPTX slide deck or CSV, make a preview on your Mac or Linux computer.
Run this from the repository root with the native `vk` on your path.

```sh
umask 077
preview=$(mktemp -d) &&
  vk extract docs/v7/examples/jira.csv > "$preview/issues.json" &&
  printf '%s\n' "$preview/issues.json"
```

Choose the JSON file in **Source preview**. Check the file name, edition and
locations against the original. A JSON file can be edited. For an independent
check on macOS, run `shasum -a 256` on the original file and compare the result.
Select the records you need, choose **Add selected excerpts** and review the
draft. Give it a name and summary. Save only text everyone on this board can
read. Delete the temporary preview when finished.

See the [native reader limits](../rust/EXTRACT.md) before preparing larger extracts. The picker accepts
up to 2 MiB and each saved reference holds up to 32,000 characters. To retry,
select a smaller source. Clear preview discards unselected material. It
leaves text already added to the draft intact.

Check PDF reading order, spreadsheet dates and units against the original.
Scans need a text version. The XLSX reader shows stored values and skips
formulas and hidden rows or columns. The PPTX reader extracts slide text.
Charts, speaker notes and embedded files need separate review. A saved
excerpt is a copy. Removing or replacing the original does not revoke or
refresh that copy.

### Update a saved excerpt

1. Edit the Library reference. Under **Add source excerpts**, select the
   original file or its original preview. Find **Revise an excerpt**.
2. Select the original location. To remove the copy, choose **Remove from
   draft**. To update it, choose **Choose replacement** and select a new
   file or preview. Compare the locations and wording before choosing
   **Replace in draft**.
3. Check the surrounding text, then save the reference. If you edited the
   draft during comparison, select the original file again.

Only a unique, unchanged excerpt can be replaced this way. If the old
source is gone or you edited its wording, update the reference by hand.
Clearing a preview leaves the draft alone. Removing a draft excerpt does
not change the original file or separate copies. Saving replaces the reference. Keep a copy before editing if you need the previous text.

## Record a launch task

Open [launch-demo.json](launch-demo.json) in [local Studio](../LOCAL-DEMO-STUDIO.md#prepare-and-record-a-plan). Enter **Launch schedule** in **Example for title** and choose **Rehearse**. The plan opens a new task, fills in the title and checks that **Add subtask** appears after creation.

To practice recovery, change the example title to **Launch dates**. Rehearsal should stop at step 2 because the title differs. Restore **Launch schedule** and rehearse again before recording.

## Try a local checklist worker

On the shared host, sign in locally as the owner. Open **Settings → Access → View connections → Add checklist worker**.
Choose **Open items** for the built-in reader. To also offer **Checklist reader**,
install Python 3 and set `VERITAS_CHECKLIST_PY` to the absolute path of this
edition of [open_items.py](open_items.py) before starting the host. Use a regular file. The Rust server checks it against its embedded copy at startup. This adapter requires a host with `/usr/bin/python3`. The Node reference checks the script when it initializes local connections. A missing or modified file leaves that reader unavailable. Restart after replacing the script.

1. Choose a project and select **Add paused worker**. Resume the connection.
2. Choose **Check a list**. Paste one line per item. Use `- [ ]` for open work and `- [x]` for finished work.
3. Choose **Preview checklist**. Check the worker, project, text, limits and cost.
4. Choose **Run checklist** within one minute. Copy the open items before leaving. **View requests** shows the receipt. VERITAS keeps fingerprints of the input and output in the receipt store.
5. Choose **Revoke access** to disconnect. A pause, an edit or a new preview invalidates the previous preview.

Each permission allows ten requests over 15 minutes, one at a time. Each run
has five seconds. Neither reader can change a task through this connection.
There is no automatic fallback. If the result is uncertain, check the receipt
and revoke the connection before starting a new one.

For the [native worker](../../../crates/veritas-worker/README.md), build the Rust preview and run `node scripts/rust-reference/connections.mjs "$PWD/target/debug/vk"` from the repository root with the reference dependencies installed. This uses disposable local connections on both hosts.

For the Node reference alone, from standalone run `node --test test/worker-adapter.test.js test/worker-owner.test.js` with Python 3, Chrome and the development dependencies installed.
The test gives the same fictional checklist to the built-in open-item
reader and [a Python worker](open_items.py). Each returns the unchecked
lines. Neither sends data over a network. Only a local owner can start a run.
These readers run on the host. You cannot call them from another computer.

Earlier reference checks covered version 1 of both readers with Node.js 26.15.1. The
separate Python process used Python 3.9.6. The adapter starts `python3`
with a minimal environment, so your terminal may show a different version.
These checks cover checklist text only. Neither reader accepts code assignments,
file uploads or permission to change the board. An interrupted run reports an
uncertain outcome with its original receipt. It never hands the input to the
other reader.

The local adapter starts the selected program with fixed arguments. Use
only a program you trust. It runs with your account permissions. The program
reads one JSON object from standard input and writes one JSON result.

- A `discover` command reports version 1, the worker name, the single
  supported action `checklist.open`, cancellation support, a 16,000-byte
  output limit and zero cost.
- An `execute` command carries the attempt ID and the action and text inside
  `input`. The response must include the same attempt ID and a text output.
  Preview the worker, input, expiry and limit before confirming.
- The receipt stores the output digest. Keep the actual result separately.
  The adapter returns the original receipt for a retry with the same request key. The owner screen uses each preview once. Check **View requests** before trying again.
- Revoke the grant to disconnect. If a run times out or loses access, the
  result stays unavailable. Reconcile the receipt before starting more work.

### Check a launch brief with a separate worker

Use [task-caller.py](task-caller.py) to request a check of a saved brief.
For example, leave the audience as `TBD` in a fictional launch plan.
Follow [Check a brief](../CONNECTION-CALLER.md#check-a-brief) to review
what the worker will receive. After the owner approves the request, run
[brief-worker.py](brief-worker.py) on the same computer as the server.
Enter the worker code when prompted. The caller code cannot start the worker.

In VERITAS, choose **Check status** and look for `Missing: audience` on the caller’s receipt. Update the draft, save a new
edition and request a new check with a fresh request key. A clear result
means the fields passed the script’s checks. The owner still decides
whether the plan is ready.

### Compare recorded agent results

Open **Compare agent results** in Run options, an agent procedure or a recipe with inputs. Choose [the example file](agent-comparison.json) and expand **Writing · Failed**. Compare the requested wording with the returned answer. Review the cost, estimate, duration and interventions for each case. The file stays on this device. Choose a helper separately. A comparison never changes the task, the procedure or your access.

From the repository root, run `vk compare-agents docs/v7/examples/agent-comparison.json`. The two fictional configurations use the same three prompts. The writing example checks an exact answer. Other reasonable wording may fail that check. Read the output before deciding which agent to use.

Keep a separate file for observed runs. Use one unique attempt ID per answer. Record the exact configuration on every answer. Leave an unknown charge as `null`. A zero estimate does not establish that the run was free. Changing settings requires fresh results for that configuration. The command reads the file locally. It cannot verify the source of a report, qualify a provider, change permissions or assign work.

### Connect a local reviewer

Set `qualified` to `false` while a reviewer is untested. The assigned decision owner can see its provider, version and ID under **Unverified reviewers** in Review rounds and when choosing agents. It cannot receive work or reply. Set the flag to `true` only after verifying the route and recording the evidence. Use a separate key for each reviewer.

For an assistant on another computer, set `path` to `hosted` and [give it the separate address](../HOSTED-APPS.md#invite-a-hosted-reviewer).

Use a disposable shared host. Personal boards stay offline. Only the host operator can register a client. Each client needs its own identity and a private random key. Keep the key in the client's secret store. Put only its SHA-256 digest in the operator file. Set `VERITAS_REVIEWERS` to the path of that file outside the workspace and web root before starting the host. Omit the setting to disable this route.

Use this structure. Replace the workspace, digest, expiry and evidence. Start with `qualified` set to `false`. The expiry is in milliseconds since the Unix epoch. Set it to a short time in the future. Keep each profile tied to its tested version and identity. The operator must check the evidence before marking a client qualified. VERITAS trusts this local decision. It cannot verify a provider from the file.

```json
{
  "version": 1,
  "workspace": "WORKSPACE_ID",
  "reviewers": [{
    "profile": {
      "id": "proofreader", "identity": "reviewer-1", "operator": "local-studio",
      "provider": "Local example", "model": "offline", "path": "local",
      "version": "1", "role": "reviewer", "qualified": false
    },
    "keyHash": "REPLACE_WITH_64_LOWERCASE_HEX_DIGITS",
    "expires": 0,
    "evidence": "Replace with the record of the version and checks you verified"
  }]
}
```

Add an optional `estimateCents` to a reviewer profile for an estimated cost per reply. Use a whole number of cents. Omit it when unknown. The invitation identifies reviewers that share a model. The results show reported charges separately. A missing reply does not establish whether the reviewer incurred a charge.

The assigned person selects the reviewers in Results and starts a round. Share the workspace ID, numeric task ID and round ID from **Reviewer connection details** with the invited client. The key can read and answer every active invitation for that identity until expiry. Remove its entry to withdraw access. The host checks the file on each request. A changed panel needs a new round.

Before choosing **Start round**, check the people, agent identities, required replies and minimum count in **Review the invitation**. If you need a reply from every invited agent, the preview marks each reply as required. Shared models or operators can limit independence. Use **Edit invitation** to change the roster or rules.

From `docs/v7/examples` on the host, run `python3 pull-review.py PORT WORKSPACE_ID TASK_ID ROUND_ID` after qualification. The client asks for the key. Read the question, output and checks. The output can be empty when someone requests advice without sharing the result. Use the returned attempt and revision in a reply file. Include one finding for each check. Copy each returned check key. Use `task-0` below only if it matches. Use `supported`, `concern` or `abstain`. An abstention on any check excludes the reply from the required count. Leave unknown usage or cost as `null`.

```json
{
  "attempt": "ATTEMPT_ID",
  "revision": "REVISION",
  "elapsedMs": 1000,
  "usage": null,
  "actualCents": null,
  "body": [{
    "check": "task-0", "finding": "concern", "location": "Price",
    "observation": "The price has no currency.", "evidence": "10 monthly",
    "uncertainty": "The market is unknown.", "suggestion": "Include the currency."
  }]
}
```

Run the same command with `--reply answer.json`. Save the receipt. If the connection drops, send the identical file again. If the round changed, ask for a fresh invitation. A reviewer key cannot edit tasks or make the final decision. Protect response files as carefully as the original work.

### Rehearse two local browser steps

From the repository root with local Chrome or Chromium installed, run the example below. Use only trusted test pages and fictional data. The example runs the supplied HTML locally. The two addresses identify test pages. You do not need servers listening on them.

```sh
vk rehearse docs/v7/examples/browser-rehearsal.json
```

Check the site, button and expected result. Repeat the command with `--confirm KEY`, replacing KEY with the value from the preview. This runs one step. Run the original command again for the next preview. Use the new key for the second step. The final receipt should show two completed steps.

VERITAS saves progress under `~/.veritas-browser-work`. Keep the same plan ID to resume. If a result is uncertain, check the destination receipt and refresh the test page with the verified result. Do not start a second submission. Use a fresh UUID only for a separate trial. This command cannot connect to live sites.

### Check a folder for missing documentation

Choose **Check documentation** from the project options. Select **Choose a folder**, grant read access and choose **Review sources**. Check the total and each finding. If the browser reports a folder it cannot read, the inventory counts that gap once. The number of files inside is unknown. Restore access and select the folder again. Choose **Remove folder** to clear the selection and its results.

Browsers with only a file list cannot report folders they silently skipped. Compare the listed files with your project before treating that inventory as complete.

### Schedule a project update for review

In **Settings → Automation → Recurring work**, choose **Add recurring work** and
select **Project update draft**. Choose a project, audience, activity period
and schedule. To combine totals, open **Include other projects** and select
the ones you want. The first project holds the draft. If a selected project
is archived, the schedule pauses until you restore it and resume the schedule.

Each successful run creates an editable task in that project. The audience is a writing
prompt. It grants no access and sends no messages. Everyone who can read the
task can see the draft. Review it before sharing.

Stage, blocker and review counts cover all selected projects at run time.
The activity count covers the last 1, 7 or 30 days. The draft links to up to
20 tasks with activity in that period, a current blocker or a pending review. Completed tasks with recent activity count too. Unknown costs do not mean zero.

### Include a screenshot in a guide

Open **Guide images** in the draft. Choose a PNG, JPEG or WebP file up to
5 MB. Describe the step the image explains, such as “The Review rates button
appears under the proposed total.” Remove private information before adding
the image. Choose **Preview** to check the result.

You can add up to 12 images within the 5 MB private draft limit. Downloads
include a JPEG copy up to 1,600 pixels on its longest side. Keep the originals
for detailed work. HTML works offline. Markdown also shows the description
as text for readers that block embedded images. **Save to task** shares
the guide text only. The editor downloads a new copy and never edits the
source file.

### Ask for more time to correct a source

In **Check documentation**, open the finding. If a task is already open for
the same edition and findings, use that task. Otherwise choose **Preview
follow-up task**. To request an exception, select **Request a temporary
exception**, give a reason, pick a reviewer and use the due date for the next
review. Check what the team will see before creating the task.

The request leaves the finding open. The assigned reviewer records the
decision on the task. When the source changes, run the check again with the
updated file and the material that cites it.

### Reconnect after a procedure changes

Open **Settings → Access → View connections**. If a blocked connection says **The procedure changed**, it still points to its original procedure. Use **View requests** to check earlier
receipts. Review the new procedure, create a connection for that edition and
resume it when ready. Revoke the old connection when you no longer need it.
Replacing a code cannot approve a changed procedure.

**Check local access** confirms what the local host supports. It grants no
access and does not verify an outside app.

### Check a guide after its sources change

Review the updated sources for the same audience, then choose **Compare a
saved draft** and select your private JSON file. If the sources differ,
VERITAS lists active board tasks whose approved text matches the saved draft. A project check covers that project. A Library check can match tasks across projects.
This check compares text only. Check images separately. You can keep your
edits or accept individual updates. Save the revised text to an open task
and send it for review. The original approval stays with its edition.

### Ask an agent to suggest edits

If an agent is available, open **Ask an agent for edits** and choose
**Draft message**. VERITAS copies the guide text into a new private chat.
It leaves out images and source metadata. Text you entered in a section
is included. If you already have an unsent message in a new chat, finish
or clear it first.

Check the text and the workspace or task context. Remove anything you
shouldn’t share. Choose an agent and review the request before sending.
Provider charges may apply. Closing Chat leaves your guide unchanged.
You decide which edits to make. You can also write, save and export the
guide without an agent.
