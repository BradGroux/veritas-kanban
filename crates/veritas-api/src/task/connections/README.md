# Version 1 local connections

The preview exposes the existing local Owner, Caller, subscriber and brief worker routes. The HTTP fixture uses the same requests against isolated Node and Rust workspaces.

## Authority and receipts

- The owner approves a grant for one project and one action. A grant starts paused. The current owner session, expiry, grant state and generation control access.
- The host keeps Caller and worker code hashes in memory. Restart drops the codes. SQLite keeps policy, budget use, requests, decisions and receipts. A restore imports the history, pauses authority and marks interrupted work uncertain.
- A repeated request with the same key and fields returns its saved receipt. Changing the fields requires a new key. Task approval uses the job ID as the board mutation ID. When a write outcome is uncertain, reconciliation uses the original board receipt.
- Webhook proposals accept only named fields from the registered map. The original event ID survives relay retries. An event from the same workspace is rejected as a new proposal.
- Subscribers pair with the issuing owner session. The host signs the exact JSON body and records the delivery attempt before returning it. Defer, acknowledge, quarantine and manual retry update that same record.
- File sharing records a current approved fingerprint in the issuing session. A download link lasts up to a minute and requires the same active Caller code and file edition. Receipts and backup rows keep the result reference.
- An approved brief worker sees the current brief edition and the selected planning fields. The checklist worker uses the built-in reader, one-use owner consent, and durable input and result hashes.
- Caller workflow approval creates a task with the exact owner-pinned checklist and procedure snapshot. Template inputs, tools and agent procedures are excluded. The scheduling engine uses separate workflow routes.

## Reproduce

Run these checks from the repository root after installing the standalone test dependencies.

```sh
cargo test --locked -p veritas-storage task::connections --lib
cargo build --locked -p veritas-cli --bin vk
node scripts/rust-reference/connections.mjs "$PWD/target/debug/vk"
```

The fixtures use fresh directories, synthetic accounts and loopback listeners. The comparative fixture exercises receipts, Caller limits, approval, delivery retry, file withdrawal, both local workers, procedure approval and restart.

## Open compatibility work

The PRD, tutorial, quorum and demo Caller actions still need their native domain handlers. A connection can run the built-in checklist reader while transport and installed-worker qualification continue under the separate native worker contracts. Real provider and live third-party qualifications remain open under #2537.
