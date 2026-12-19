# Team capacity test plan

Recorded before sampling for #1910. This measures a single authoritative server. Use a Mac17,4 with 10 logical processors, 32 GiB memory, macOS 27.2.1 and Node 26.15.0. Use production server and web builds with local SQLite WAL and a disposable loopback TLS proxy. Record exact revision and Chromium build. Use distinct synthetic forwarded client addresses. Results cannot establish performance behind a shared address, across a WAN, on slower hosts or with live model execution.

For each profile provision a fresh team with 100 tasks, one Chromium process and 2, 10 or 25 isolated, signed-in contexts. Use one owner, respectively 1, 3 or 8 reviewers and ordinary members for remaining places. Keep boards connected and verify presence. Include two concurrent synthetic agents. Record which operations they can perform. Run a full warm-up and three measured synchronized bursts per profile. Issue a read and a unique task change or review per user per burst, verify durable outcomes, compare dispatch time to cross-client event receipt, interrupt sockets and verify presence and fresh events after reconnect.

Use nearest-rank p95 at each size. Require reads within 750 ms, writes and reviews within 1,200 ms and event lag within 1,500 ms. Every client must reconnect within 7,000 ms. Report sample counts and contention. Require zero unexpected denials, lost or duplicate changes and missing expected events. Report every failed size and only claim the largest continuously passing tested size. Do not raise thresholds after sampling.

Separately exercise interrupted team provisioning, a downgrade during a pending edit, stopped-writer backup, restart and isolated restore with pending edits. Check stale requests cannot overwrite the last acknowledged revision or restore revoked authority. Do not count intentional denials as load failures. Never restore team credentials into an active deployment.

Before disconnect, race two authorized writers against one dedicated revision. Require one accepted mutation, one explicit conflict, one matching stored revision increment and one update event per recipient. This deliberate collision is separate from ordinary burst errors. Reuse distinct writer rows across rounds after checking each stored revision and give reviewers fresh decisions.

### Verification adjustment

The first 25-person profile at `02d229f8` exceeded the latency budgets and returned 59 HTTP 429 responses. One owner performed every verification read. Of 81 acknowledged changes, 54 were verified and the remaining 27 lacked successful readback. The original counter treated missing readback as loss. Those results are inconclusive for durability. Repeat that profile with one peer checking each write. Count missing readbacks separately from successful reads returning the wrong revision. Retain the original budgets and the failed run.
