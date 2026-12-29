# Standalone web glossary 1.3

These terms apply to standalone Veritas Web 7.0. A title suffices to start a task. Carry relationships on the work itself.

| Term | Identity and relationship | Lifecycle |
| --- | --- | --- |
| Workspace | One local board or server installation, with its own people and projects. Interpret every reference within that workspace. | A restored server has a new access boundary. Do not reuse sessions or change cursors. |
| Person | A server account has a UUID and a sign-in username. Its display name may change. Board people slots are local references. A browser-only profile carries no server credentials. | Renaming a person preserves references. Removal ends access. A previously recorded person can remain in history. |
| Project | A project slot groups zero or more tasks. It can reference one manager and contain one objective in its goal field. | Edit the manager or objective independently of task assignments. Archiving hides the project from active work. |
| Task | Workspace and numeric task ID. One project per task. A template may omit its project. | A task can move through work and review, finish, reopen or be archived. History tracks edits using board revisions. |
| Assignment | An owner and a reviewer are each optional person references on a task. A value of -1 means unassigned. | Reassignment changes responsibility. It grants no workspace privileges. |
| Playbook | A library SOP supplies a versioned procedure. A task can retain one procedure snapshot. | Editing the library creates instructions for future use. Existing work retains its snapshot. |
| Task chat helper | A local server profile identifies a text agent. A task can name one executor in addition to its human owner and reviewer. Many tasks can name the same profile. | Choosing a helper does not start work. The initiating session retains control when the owner changes. |
| Model | A provider and model name identify the text generator used for a request. Multiple helper profiles may use the same model. | Check the selected provider and model before sharing context. Changing a local endpoint or model invalidates queued requests at dispatch. |
| Local server chat attempt | One chat launch has a request, queue and attempt ID. Each thread has at most one queued or running turn. It belongs to the initiating session. | Waiting work may run, cancel or remain queued after restart. Running work may complete, fail, cancel or be interrupted. Retrying interrupted work requires a fresh launch. |
| Result | A task has one editable work product. A successful chat attempt contributes one assistant message to its thread when retrieved. | Review captures the work being evaluated. A generated message cannot approve a task. |
| Check | A task can contain many ordered checklist entries. A goal check has its own UUID and edition. Each goal check can have zero or more results. | Reordering changes the next unfinished step. A new check edition preserves earlier evidence under its original wording. |
| Review decision | Each review belongs to one submission on one task. A reviewer can request changes or approve that submission. One task may have many reviews. | Resubmission creates a new review opportunity. Later approval preserves earlier requests for changes. |

## Goals and evidence

A project’s objective is descriptive text. A [tracked goal](public/goals.js) has a workspace UUID and connects to one or more tasks. A task may support several goals. Editing a goal increments its revision. Each goal can have multiple checks, each with a UUID, method and edition. A checklist box marks a step complete. Recording evidence for a goal check is a separate action.

Each recorded result has its own UUID, author, timestamp, task, goal revision, check edition, note and outcome of Passed, Failed or Cancelled. Results retain their original wording. The attempt number counts results for one task and check in the order recorded. A result may cite one chat session. Task history shows the result’s position in the workspace evidence log and the first ten characters of any session reference. Use the full reference in the record for identity. The display prefix can repeat.

For example, a writer might record a failed link test, fix the link on staging and record a pass. The evidence trail shows attempts 1 and 2 for that check, even if both tests were manual. A reviewer can still request changes.

## Task relationships

A source task may have zero or more links to other tasks in the same workspace. Version 1 identifies a link by workspace, source ID, kind and target ID. A change of title, assignment or project preserves the task ID. The source stores the relationship once. The target displays the inverse. Related tasks form an unordered pair. A verification points from the checking task to the work it checks. Dependencies point to prerequisites and cannot form a cycle, including through archived work. Archiving preserves a link. Unlinking deletes the relationship. A task with history cannot be hard-deleted through the board API.

## Extension points

The [migration dictionary](../docs/v7/ENTITIES.md#70-destination) lists physical tables. On the shared server, one revisioned `board` document in `veritas.sqlite` holds the project and task data. The personal board uses its own local store. Interpret the following relationships within a single workspace.

| Concept | Where to look in 7.0 | How to handle 6.4 data |
| --- | --- | --- |
| Project and goal | Read the project objective separately from tracked goals and their task links. | Review the old objective and recreate tracked goals manually. Keep the original `durable_goals` records for comparison. |
| Service and component | Include names and stable external links in the task description. One task may touch several components. | Preserve source identifiers as context. Names alone cannot establish identity across installations. |
| Playbook and policy | Read the task’s pinned SOP for the applicable instructions. A review decision records the outcome for that submission. | Recheck policy applicability with its owner. An archived `governance_decision_traces` record grants no approval in 7.0. |
| Test and artifact | A check result can cite an attachment or an external test, build, commit or pull request. The external system owns the referenced ID. | Reconcile attachments against task JSON. Retain original `run_output_artifacts` and `work_product_artifacts` for evidence. |
| Release, incident and lesson | Use ordinary tasks and task links today. A future typed record would need its own workspace and ID, with many tasks per record and many records per task. | Preserve the original references. Reconcile pending lesson extraction manually. |
| Cost | For local server attempts, `admission.sqlite` records status and timing in `usage`. Optional task cost is recorded in US cents, separately from attempt usage. | Keep `telemetry_events` in the archive. Attempt counts alone cannot establish cost. |

On a shared installation, resolve each person through `users`. For a local server run, inspect `requests` and `usage` by attempt. An entry in `approvals` concerns permission to run. The reviewer’s decision about the submitted work belongs to the task.

## Verified examples

The [browser walkthrough](test/walkthrough.test.js) tests title-only capture and a solo pricing review with three checks, local output and completion. It changes the SOP and checks that the task retains the prior procedure. A second browser profile requests changes to a keyboard focus fix and then approves the revised work. The author cannot approve for that reviewer.

## Assignment migration

Web 7 keeps the owner and reviewer fields as workspace-local account slots. Slots are append-only and resolve to UUIDs in the workspace directory. Unassigned remains -1. Existing assignments survive display name changes, demotion and removal. New owners must be members, admins or the workspace owner. Reviewers can also hold the reviewer role. Watchers are an optional list of unique local account UUIDs. Active viewers may watch. Inbox alerts for other people’s edits depend on mute and notification settings. Watching grants no additional permissions.

Task → More → Overview manages watchers. More → Run lets a local owner choose a configured task agent. The optional executor field holds a local profile name. Ask in chat preselects that profile in a new draft. Sending is explicit. A running attempt remains bound to the initiating user, session and thread across owner changes. No agent credential belongs in a task or backup.

Old snapshots require no rewrite. An older client can omit watchers and executor on an existing task. Use an empty list to clear watchers and null to clear the agent. A workspace mismatch or stale revision rejects the write. Exports and the workspace backup CLI preserve the added fields. Importers must resolve account references against the destination directory and explicitly confirm any agent selection. The [local CLI and MCP tools](link-client.js) support task links and [human assignment changes](README.md#human-assignments) by account UUID within the workspace. Choose the agent in the web app.
