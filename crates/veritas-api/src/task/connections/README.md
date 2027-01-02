# Version 1 local connections

The preview exposes the existing local reader, Owner, Caller, subscriber and brief worker routes. The HTTP fixture uses the same requests against isolated Node and Rust workspaces.

## Authority and receipts

- The owner approves a grant for one project and one action. A grant starts paused. The current owner session, expiry, grant state and generation control access.
- The host keeps Caller and worker code hashes in memory. Restart drops the codes. SQLite keeps policy, budget use, requests, decisions and receipts. A restore imports the history, pauses authority and marks interrupted work uncertain.
- A repeated request with the same key and fields returns its saved receipt. Changing the fields requires a new key. Task approval uses the job ID as the board mutation ID. When a write outcome is uncertain, reconciliation uses the original board receipt.
- Webhook proposals accept only named fields from the registered map. The original event ID survives relay retries. An event from the same workspace is rejected as a new proposal.
- Subscribers pair with the issuing owner session. The host signs the exact JSON body and records the delivery attempt before returning it. Defer, acknowledge, quarantine and manual retry update that same record.
- File sharing records the owner's selected fingerprint from the current task in the issuing session. A download link lasts up to a minute and requires the same active Caller code and file edition. Receipts and backup rows keep the result reference.
- An approved brief worker sees the current brief edition and the selected planning fields. The checklist workers use one-use owner consent and durable input and result hashes. The optional Python reader is available only when the operator supplies an absolute path to the reviewed bytes. The host pins the bundled copy and bounds execution and output.
- The workspace can have two active checklist executions across Connections and native worker leases, with at most one for each Connections grant. An expired lease, revoked grant or uncertain receipt frees its workspace slot. An uncertain receipt still blocks a new execution on its own grant until the owner reconciles it. Retry the same confirmed request to read its existing receipt. The host may briefly refuse new work while a cancelled local child exits.
- A Caller can assign a task agent only through a reviewed request pinned to an enrolled adapter. The write transaction checks the exact approved receipt, grant generation and current project limits. A local owner can separately choose an available configured helper when saving the board. That choice grants no Caller access. Assigning the route does not launch the agent.
- Caller workflow approval creates a task with the exact owner-pinned checklist and procedure snapshot. Template inputs, tools and agent procedures are excluded. The scheduling engine uses separate workflow routes.

## Installed review adapters

An installed adapter can use the [Rust reservation API](../../../../veritas-storage/src/task/connections/reservation.rs) to reserve a request and an estimated cost together. Only the trusted host supplies the estimate. A reservation records a ceiling. It never charges an account or starts a provider. Public Caller grants still require a zero spending limit. Public commands cannot list or manage individual internal grants. The workspace-wide pause includes their active work and the aggregate count can include it. Pausing also marks running checklist results uncertain. A quick resume cannot revive a stopped attempt.

The owner creates the grant paused. The adapter must supply its workspace, caller, current grant generation and owner session. Starting a queued request issues one attempt ID. A late result, lost lease or interrupted operation can leave an uncertain receipt. Check the original effect before resolving it. Retrying the same input retrieves its existing receipt while the grant is active. A changed input requires a new key.

For a [read-only review](../../../../veritas-storage/src/task/connections/reservation/read_only.rs), the installed host supplies the current qualified reviewer profile. Preview the exact packet and cost first. Optional context stays out unless selected. Changing the model, configuration, evidence, estimate or approving browser requires a fresh preview. A successful start reserves the budget and grants one attempt in the same transaction. Dispatch only when the start returns a packet. While consent remains current, replay returns the receipt alone. After the deadline, look up the original receipt before deciding whether to start another attempt. The ledger stores fingerprints in place of private review material. Review history omits private reconciliation details.

For a round on this board, storage checks the latest invitation, reviewer registration, project and evidence at preview and start. It checks them again before accepting advice. If the round omits the task result, leave optional context off. A changed round or withdrawn reviewer makes a late result uncertain. This also applies to unfinished attempts from older builds that did not record the source of the review. Check the original receipt before retrying. The installed host still selects the model and sends the request. For a separate review outside the board, that host also verifies the round and evidence before dispatch and before accepting advice.

The current owner and adapter can inspect a single receipt or page through the grant’s history even after a pause, expiry or revocation. These reads cannot start work. To resolve a workspace task, verify the original mutation and its journal entry. Only a trusted operator can attest to an effect in an external system.

## Reproduce

Run these checks from the repository root after installing the standalone test dependencies.

```sh
cargo test --locked -p veritas-storage task::connections --lib
cargo build --locked -p veritas-cli --bin vk
node scripts/rust-reference/connections.mjs "$PWD/target/debug/vk"
```

The fixtures use fresh directories, synthetic accounts and loopback listeners. The comparative fixture exercises receipts, Caller limits, approval, delivery retry, file withdrawal, brief and checklist workers, including the reviewed Python adapter, procedure approval, tutorial and PRD drafts, an independent quorum and restart.

## Verify a change reader

From the repository root, use Node 24 or later and the binary built above. These commands run the JavaScript from the [reader guide](../../../../../docs/v7/CONNECTION-READER.md#keep-a-local-checkpoint) in a private directory. They verify that a failed write rolls back both the imported task and the checkpoint. A retry saves one task, an empty page leaves it unchanged and a revoked code returns HTTP 401.

```sh
env -u VERITAS_TEST_NATIVE node scripts/rust-reference/reader-examples.mjs
VERITAS_TEST_NATIVE="$PWD/target/debug/vk" node scripts/rust-reference/reader-examples.mjs
```

## Verify the Python clients

With Python 3 and SQLite available, run the [Caller examples](../../../../../docs/v7/CONNECTION-CALLER.md) on both local hosts. The check uses disposable accounts. It covers an offline request with a lost reply, signed event redelivery, one-use brief review, workflow approval and two counts 30 seconds apart.

```sh
node scripts/rust-reference/caller-examples.mjs "$PWD/target/debug/vk"
```

With Chrome installed, run `node scripts/rust-reference/caller-browser.mjs "$PWD/target/debug/vk"` from the same directory. It checks access previews, webhook and subscriber setup, workflow approval and the separate steps to approve, share and withdraw a result. A reviewer’s approval alone leaves downloads disabled.

## Local demo recording

Set `VERITAS_DEMO_RUNNER=1` on the native host after installing Chrome and FFmpeg with libx264. Follow the [owner and Caller example](../../../../../docs/v7/CONNECTION-CALLER.md#record-a-demo). The worker receives just a fixed scene and theme. It uses a fresh browser profile. Its captioned before and after views and chapter stay in the shared workspace. A Caller cannot download the clip.

The owner approves the exact task revision. Ending the session, changing the task, pausing the grant or reaching the deadline prevents a late save. The video, guide, save history and receipt commit together. If the process stops, reconcile an uncertain receipt before deciding whether to record again. Restart with the option unset to disable new recordings. Existing clips remain available to workspace members.

Run `node scripts/rust-reference/demo.mjs "$PWD/target/debug/vk"` from the repository root to check recording, access limits, revocation, restart and restored export with a disposable local workspace. The default records the review scene in light mode. Append `review dark`, `skills light` or `skills dark` to check the other scene and theme combinations. Each invocation checks the owner’s preview and compares the restored export with the saved video byte for byte.

## Open compatibility work

The separate native worker contract handles external worker transports. Real provider and live third-party qualifications remain open under #2537.
