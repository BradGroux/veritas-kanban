# Team capacity test plan

> Earlier workspace contract. Check the component and version before applying these requirements. See the [VERITAS 7 handbook](../README.md) for current instructions.

Recorded before sampling for #1910. This measures a single authoritative server. Use a Mac17,4 with 10 logical processors, 32 GiB memory, macOS 27.2.1 and Node 26.15.0. Use production server and web builds with local SQLite WAL and a disposable loopback TLS proxy. Record exact revision and Chromium build. Use distinct synthetic forwarded client addresses. Results cannot establish performance behind a shared address, across a WAN, on slower hosts or with live model execution.

For each profile provision a fresh team with 100 tasks, one Chromium process and 2, 10 or 25 isolated, signed-in contexts. Use one owner, respectively 1, 3 or 8 reviewers and ordinary members for remaining places. Keep boards connected and verify presence. Include two concurrent synthetic agents. Record which operations they can perform. Run a full warm-up and three measured synchronized bursts per profile. Issue a read and a unique task change or review per user per burst, verify durable outcomes, compare dispatch time to cross-client event receipt, interrupt sockets and verify presence and fresh events after reconnect.

Use nearest-rank p95 at each size. Require reads within 750 ms, writes and reviews within 1,200 ms and event lag within 1,500 ms. Every client must reconnect within 7,000 ms. Report sample counts and contention. Require zero unexpected denials, lost or duplicate changes and missing expected events. Report every failed size and only claim the largest continuously passing tested size. Do not raise thresholds after sampling.

Separately exercise interrupted team provisioning, a downgrade during a pending edit, stopped-writer backup, restart and isolated restore with pending edits. Check stale requests cannot overwrite the last acknowledged revision or restore revoked authority. Do not count intentional denials as load failures. Never restore team credentials into an active deployment.

Before disconnect, race two authorized writers against one dedicated revision. Require one accepted mutation, one explicit conflict, one matching stored revision increment and one update event per recipient. This deliberate collision is separate from ordinary burst errors. Reuse distinct writer rows across rounds after checking each stored revision and give reviewers fresh decisions.

### Verification adjustment

The first 25-person profile at `02d229f8` exceeded the latency budgets and returned 59 HTTP 429 responses. One owner performed every verification read. Of 81 acknowledged changes, 54 were verified and the remaining 27 lacked successful readback. The original counter treated missing readback as loss. Those results are inconclusive for durability. Repeat that profile with one peer checking each write. Count missing readbacks separately from successful reads returning the wrong revision. Retain the original budgets and the failed run.

## How to reproduce

Use a clean checkout and build shared, server and web. Install the Chromium version selected by the pinned Playwright dependency. Run the following commands sequentially from the repository root on a POSIX machine with OpenSSL. Each process creates its own private team, keys, browser contexts, TLS proxy and loopback server. No external provider or real team is required. The seed operator honors the server's rate-limit interval before the measurement starts. A test-only client number identifies each synthetic address to the loopback proxy.

```sh
node scripts/smoke-team-browser.cjs --recovery
node scripts/smoke-team-browser.cjs --capacity 2
node scripts/smoke-team-browser.cjs --capacity 10
node scripts/smoke-team-browser.cjs --capacity 25
```

## Observations

Measured at `02d229f8da28877df9ab4006802a3d6ea4cb0122` with Chromium 156.0.8078.4 on Apple M5. A preflight with Done cards had exposed unnecessary telemetry requests. The measured build checks authorization before requesting those metrics. No server permissions or latency thresholds were relaxed.

All timings are milliseconds. Read, task edit, human review, synthetic agent edit, agent heartbeat and event columns show p95. Event time runs from write dispatch through frame receipt, including the sender when it has a browser. This does not measure rendering. Reconnect shows the slowest first new presence frame. Every client must also return to full presence and receive a new change.

| People                 | Read   | Edit   | Review | Agent edit | Heartbeat | Event  | Reconnect | Verified writes | Delivered events | Browser errors | Result |
| ---------------------- | ------ | ------ | ------ | ---------- | --------- | ------ | --------- | --------------- | ---------------- | -------------- | ------ |
| 2                      | 75.1   | 74.9   | 72.6   | 13.8       | 14.6      | 57.9   | 1039.8    | 12/12           | 24/24            | 0              | Pass   |
| 10                     | 172.6  | 779    | 853.4  | 246.3      | 296.6     | 857.9  | 1455.3    | 36/36           | 360/360          | 0              | Pass   |
| 25                     | 3958.4 | 4372.9 | 4687   | 218.1      | 4091.1    | 4723.4 | 3369.8    | 54/81           | 2025/2025        | 59             | Fail   |
| 25 (peer verification) | 3265.6 | 4422.3 | 4440.6 | 339.8      | 339.8     | 3935.2 | 3327.2    | 81/81           | 2025/2025        | 0              | Fail   |

**Use 10 simultaneous users as the tested ceiling for this short workload.** At 25 users the repeat at `04a8e4f6` verified 51 human task edits, 24 review decisions and six agent edits. All 25 clients restored presence and received the next event. Reads, human writes, reviews and event lag still exceeded budget. The application code was unchanged between profiles. No interpolation is justified for 11–24 users.

Each size with successful readback had zero lost changes, duplicate revisions, duplicate or missing events and unexpected authorization failures. Each same-revision race in those runs produced one success, one conflict, one revision and one shared event sequence. On the first 25-person run, the owner was throttled during the collision and only 24 first reconnect frames arrived within observation. All 59 errors were rate limits, not authorization denials. No sustained-load or remote-network claim follows from these measurements.

## Recovery evidence

The storage tests interrupted owner enrollment, refused startup, resumed once and preserved the first password on retry. In a separate two-browser rehearsal the member saved an edit, then lost write access with another edit pending. The server returned a write denial at the current revision and still allowed a read. The owner advanced the task and stopped the server. After a stopped-writer backup and restart, the original writer refused the stale owner edit and the member remained read-only.

The reviewer restored a copy offline through the recovery tool. The three revisions and latest title survived. Access remained disabled, with no active memberships, usable invitations, API tokens, device sessions, pairing codes, password credentials or browser sessions. The recovery audit entry was present. Only the original writer accepted an explicitly reconciled edit. The separate storage suite exercised attachment recovery. These checks cover edits submitted after the change of authority, not changes to a transaction already admitted.
