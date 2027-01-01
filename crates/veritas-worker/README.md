# Native worker protocol

This crate supervises the read-only checklist operation for [RS10](https://github.com/BradGroux/veritas-kanban/issues/2617). The built-in implementation runs locally. The optional Python adapter runs the reviewed [v1 checklist reader](../../docs/v7/examples/open_items.py) through the system Python executable. Requests carry a recognized action and its selected input. The installed adapter chooses its own executable and arguments.

An independent `veritas-worker` process reads one JSON request from standard input and writes one JSON reply. Run it with no arguments. Discovery accepts `{"command":"discover"}` and returns the worker name, protocol version, actions, cancellation support, output limit and cost. An execute request carries `command`, `attempt` and `input`. The input has `action` set to `checklist.open` and the selected `text`. A successful reply carries the same attempt ID and open checklist lines.

## Clear a blocked task

On the local Rust board, sign in as the owner. Open the task and choose **More → Run**. The checklist panel shows the worker type, part of the attempt ID and the current state. Browser transfer controls apply to Chat. They cannot move a checklist job.

- **Waiting to start** means a worker reserved the task. Choose **Cancel checklist work** to release it before work begins.
- **Running** means cancellation can leave an uncertain result. The host rejects late replies. Check the worker’s records for effects that already happened.
- **Uncertain outcome** requires a short account of what you verified. Leave out private details. Record cancellation, confirm completion or request a retry only after verifying no effect. Choose **Save outcome**. A retry still requires a valid destination, authority and remaining attempts.

If the attempt changed, refresh and review the current one. The panel is limited to visible tasks in a local, non-team workspace. It does not include input, output or worker credentials.

## Durable dispatch

- Worker dispatch starts paused. The owner enrolls a local or remote worker, resumes dispatch and previews the destination, exact input, limits and known zero cost before submitting. A remote worker uses its separately enrolled credential and workspace ID. A browser session cannot stand in for a remote worker key.
- Submitting an identical request returns its original run receipt. Altering a request with the same key fails. The queue binds that receipt to the owner's session, selected worker, task or project, reviewed input and limits.
- A worker claims a lease before execution. Claim saves the attempt ID, generation and deadline. Begin authorizes the precise lease to start. Completion must match the same workspace, worker, job, attempt, generation and deadline. The authority and destination are checked again during execution and before saving output.
- An abandoned lease that never began can be released with bounded backoff. Once work began, loss of the process or confirmation makes its result uncertain. An owner must record evidence of the known effect, absence of an effect or cancellation before retry. The same accepted completion cannot create a second effect.
- An owner can request a pre-dispatch handoff to another enrolled worker. The original holder stays eligible until a recipient accepts. Competing acceptances leave one successor. Started work must stop and follow reconciliation before a fresh dispatch. Each old attempt is retained.
- Restore pauses dispatch, removes unused consent and invalidates restored remote enrollment. Work that had begun stays uncertain. Current access rules must permit all later work.

## Verification and limits

Run `cargo test --locked -p veritas-worker` from the repository root. The suite uses isolated SQLite directories, fictional credentials, local child processes and disposable outputs. It checks the known zero-cost baseline from the Node checklist worker, queue limits, stale leases, backoff, both local adapters, handoff, cancellation, and interrupted host recovery. The host interruptions kill a disposable process before begin, after begin and after a synthetic persisted effect.

The supported action has no paid provider calls or arbitrary commands. The durable packet is ready for separately authenticated transport. The local tests do not qualify an external host, provider, paid route or installed distribution. Task views and the browser workflow for requesting a handoff need their own integration evidence.

## Local coding assignments

The [RS11](https://github.com/BradGroux/veritas-kanban/issues/2618) coding commands run on the host where the destination repository is checked out. Use a dedicated local scratch directory that only the operator account can access. The OS account controls access to the commands, repository and records. Workspace, actor and reviewer UUIDs are attribution supplied by that trusted operator.

These five steps use a test build made with `cargo build -p veritas-cli --features fixtures`. Packages do not accept a patch this way. They take patches only from the [reviewed Mac action](src/coding/README.md#run-the-installed-action-from-the-operator).

1. Run `vk worker coding preflight < assignment.json` and save the JSON review. The assignment supplies `repository` as the absolute checkout root, `workspace`, `actor` and `attempt` as nonzero UUIDs, `task` as a positive integer, an optional full `expectedRevision`, the `title` and `description`, and the reviewed relative `allowedPaths`. Use `profile: "fixture"` and select `verification: "diff-check"` or the synthetic content check `"fixture-v1"`.
2. After reviewing the destination, commit, file allowlist, verifier and limits, run `vk worker coding authorize SCRATCH < review.json`. The input object has the original `assignment` and the exact preflight output as `review`.
3. Run `vk worker coding run SCRATCH ATTEMPT < candidate.patch`. The runner checks the patch on a detached checkout and stores the result in scratch. `vk worker coding inspect SCRATCH ATTEMPT` returns the patch, verifier outcome, short log and evidence digest again.
4. Review the result and run `vk worker coding approve SCRATCH ATTEMPT EVIDENCE_SHA256 REVIEWER`. Approval binds the reviewer to that exact digest, destination and commit.
5. Run `vk worker coding apply SCRATCH ATTEMPT EVIDENCE_SHA256` to stage the change on the approved checkout. Apply rechecks the clean destination and source commit after recording the intent. It creates no commit. Apply and reconciliation take an exclusive lock on the common Git directory across linked worktrees. Wait for a competing VERITAS operation to finish. Other tools may ignore that lock, so keep external editors and Git commands idle until the operation finishes.

Use `vk worker coding recover SCRATCH ATTEMPT` to remove the attempt's abandoned scratch checkout after a process interruption. Use `vk worker coding reconcile SCRATCH ATTEMPT EVIDENCE_SHA256` after an interrupted apply to check whether the approved patch reached the index. If the checkout is unchanged, review and authorize a fresh attempt. Inspect any uncertain checkout before proceeding.

The runner uses fixed system Git commands and accepts a bounded patch as input. It has no network transport, provider calls, arbitrary programs or repository scripts. The authorization file keeps the local checkout path so an independent command can reopen it. Inspect output includes patch content and should stay with reviewers authorized to see it.

Run `cargo test --locked -p veritas-worker -p veritas-cli --test coding` from the repository root. These checks use disposable Git repositories and verify independent CLI steps, changed and dirty destinations, cancellation, interrupted work and approval bound to evidence.

## Run one enrolled checklist

Use `vk worker once --stdin` for a worker enrolled by the local owner. Supply a single private JSON object on standard input with the workspace UUID in `workspace`, the enrolled worker UUID in `worker` and its one-time enrollment secret in `token`. Keep that object out of shell history and logs. The command reads up to 1 KiB and needs no login file.

The command connects to loopback on `PORT`. Leave `VERITAS_TEAM_HOST` unset. On a separate machine the operator must first provide a private, authenticated forward restricted to `/api/native/worker`. Use the same loopback port at both ends to preserve the expected origin. Never expose the local owner service or send browser credentials through the forward.

The worker claims at most one job. It validates the assignment, begins the lease, checks that it is still active and reads the open checklist items. It accepts no program or arguments. The owner can inspect the result on the host. Standard output contains only an idle status or the run ID, attempt ID and status. An oversized result leaves the attempt uncertain. If confirmation fails, inspect the host record before taking further action. The command never retries automatically.

## Run approved coding work

`vk worker serve REPOSITORY PRIVATE_FOLDER` runs work a member approved in [Board Chat](../../docs/v7/rust/CHAT-WORK.md#run-coding-work-from-board-chat). It reads the one-time connection from standard input and uses the same loopback connection rules as the checklist command. Press Control-C to stop it. Running work is cancelled and reported.

Every 15 seconds the worker reports the repository's folder name, current commit, test command and limits. It never reports the full path. An assignment supplies only text, file names and the approved commit. The worker compares them with its own repository and the installed Mac action, then uses the same review, private copy and launch steps as `vk worker coding`. It replaces the repository, private folder and home paths in test output before sending it.

The worker checks every two seconds that the work is still wanted. It stops the agent if the server withdraws the work or can't be reached for 45 seconds. The server ends a run after 60 seconds without a check. Sending the same result again returns the saved outcome.

## Check the relay

The [local relay check](../../scripts/rust-reference/enrolled-worker.mjs) uses separate processes on one host. A second machine still needs verification.
