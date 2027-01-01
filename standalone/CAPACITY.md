# Shared workspace measurement plan · #1910

Use these tiers for both the Node reference and the Rust candidate. The [release plan](../docs/v7/rust/README.md) adds larger workloads and worker recovery checks without changing existing budgets.

Record this plan and the machine description before sampling. Use Node 24 or later and install dependencies with `npm ci` in standalone. Run `node test/capacity.js` from a clean standalone checkout on an idle machine. The harness uses disposable enrolled servers on loopback and deletes their data. No production workspaces, proxy routes, real providers or remote listeners.

Each tier uses 2, 10 or 25 distinct signed-in sessions, one WebSocket each, with presence active and editing on task 1. Include an owner, a member and up to two additional reviewers, plus two concurrent read-only agent summary requests per round. Agents cannot run providers on the team server. Use one project with 100 tasks, five rounds of simultaneous workspace reads and task discussion writes, one per client per round. Compare the final sequence of each burst with the time every live subscriber observes it. Measure restart separately from reconnect after the server is ready. Replay the last send with its original request ID. Reject a pending change after demotion and check offline restore without access.

Before sampling, set p95 budgets of 500 ms per read including agent summaries, 750 ms per acknowledged write, 1500 ms from burst start through all corresponding live notices, and 3000 ms for reconnect including presence. Require zero missing or duplicate messages, unexpected HTTP failures, unauthorized writes, and failed recoveries. Report contention separately. A passing tier only describes this local workload. Browser rendering, production networks, sustained traffic, competing edits to task fields and external provider runs require separate qualification before making any support claim.

A separate contention check submits two simultaneous edits of the same title from one revision. Exactly one should commit and the other should return a conflict. Keep the winner over restart. Retry a pending save twice with one mutation ID and confirm one revision increment. Check the recovered title and all discussion request IDs on disk. This verifies a single collision and retry. Ongoing editing contention is outside the measured workload. One reconnect per tier gives a single observation, so the reported percentile for reconnect equals that observation.

## Review and access checks

Record the machine description and these budgets before the first request. Use only the five simultaneous bursts for the read and discussion write samples. Report agent reads separately as well as in the combined read figure. The replay, setup and follow-up reads are correctness checks outside the timed bursts.

Before timing each tier, stop the operator process after enrollment commits and the key reaches disk. Verify one owner, one audit entry and the original workspace ID on retry. Recover using the delivered key and verify that a second use fails. The enrollment suite separately interrupts both inserts and the commit before they complete.

With every client still connected, submit two approvals on different tasks from the same workspace revision. At two clients the member and owner review each other’s work. At ten and twenty-five clients two additional accounts with the reviewer role decide. Expect one conflict because the board uses a shared revision. Re-read the losing review, confirm its evidence is unchanged and retry that decision once. Allow 750 ms per save response and 1,500 ms from the first submission until all subscribers see the final revision. Verify exactly one approval per task with the assigned actor and original evidence, including after recovery. A decision by a demoted reviewer remains in history and loses its active approval. Recovery returns every non-owner reviewer to viewer access.

Require active editing presence for the member before lowering their role. Verify the old socket closes and the other clients stop showing the former editor. Reject both the held task edit and a fresh write as a viewer. Check the title on disk after the denials and after restore. These are correctness gates at each tier.

Hold a second unsent edit from the same starting revision as the pending save. Keep it in memory through the restart, competing save, backup and restore. Recover the owner with a new credential and try the unsent edit against the restored database. Require a conflict, an intact local draft and no change to the restored revision or shared data. This exercises the server write boundary. Browser draft recovery is tested separately.

## Local connection history and recovery

Run `node test/connection-capacity.js RATE` with 1, 10 and 100 requests per second
in separate processes. Each runs for ten minutes. Each request carries 4,096 bytes.
A local worker records three simulated deliveries of 1,024 bytes each. The check
reopens the database halfway through, retries duplicate requests, reaches the
configured request limit, restores paused and reconciles every receipt and effect.

On an Apple M5, Darwin 27.2.0 and Node 26.15.1 at 9616de4c, the three concurrent
runs reconciled 66,600 requests and 199,800 simulated deliveries with no duplicate
effects. Receipt latency including scheduling delay was 4.80, 4.00 and 3.78 ms
at the 95th percentile. The slowest receipt took 1.45 seconds. No provider ran.
These figures measure local storage. Network delivery and saturation remain untested.

For restore changes alone, run `node test/recovery-capacity.js`. It validates
60,000 synthetic requests, including one interrupted job, and verifies every
restored field. Streaming the readback reduced peak process memory from
2,528,976 to 463,632 KiB in one paired run on the same machine.
The input backup still needs to fit in memory.

## Planning and review

Run `node test/planning-capacity.js` from standalone. Use three local accounts,
one active review at a time and two simultaneous replies. Run the six fictional
cases at 1×, 10× and 100×. The largest tier starts with 600 tasks, 500 of them with briefs.
Open the 500 reviews one at a time. A separate burst adds one task and checks for duplicate writes.

At each tier, 95% of plan reads and first Inbox checks must finish within
500 ms. For decisions the limit is 750 ms. Each restore must take at most
five seconds. Measure the first Inbox read after the host acknowledges an
invitation or the last reply. These numbers exclude human response time.
Compare all restored tasks and review records. Keep each disposable workspace
under 100 MB. The test uses no model or paid calls.

If the review store is busy before a write starts, leave the draft open and
try again when the other writer finishes. If the connection drops after a
write, check the saved round before repeating it. These limits apply to the
local workload above. They do not predict performance on other machines or
with more simultaneous reviews.
