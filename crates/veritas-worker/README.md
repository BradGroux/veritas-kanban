# Native worker protocol

This crate supervises the read-only checklist operation for [RS10](https://github.com/BradGroux/veritas-kanban/issues/2617). The built-in implementation runs locally. The optional Python adapter runs the reviewed [v1 checklist reader](../../docs/v7/examples/open_items.py) through the system Python executable. Requests carry a recognized action and its selected input. The installed adapter chooses its own executable and arguments.

An independent `veritas-worker` process reads one JSON request from standard input and writes one JSON reply. Run it with no arguments. Discovery accepts `{"command":"discover"}` and returns the worker name, protocol version, actions, cancellation support, output limit and cost. An execute request carries `command`, `attempt` and `input`. The input has `action` set to `checklist.open` and the selected `text`. A successful reply carries the same attempt ID and open checklist lines.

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
