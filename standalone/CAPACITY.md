# Shared workspace measurement plan · #1910

Record this plan and the machine description before sampling. Run `node test/capacity.js` from a clean standalone checkout on an idle machine. The harness uses disposable enrolled servers on loopback and deletes their data. No production workspaces, proxy routes, real providers or remote listeners.

Each tier uses 2, 10 or 25 distinct signed-in sessions, one WebSocket each, with presence active and editing on task 1. Include an owner, a member and up to two additional reviewers, plus two concurrent read-only agent summary requests per round. Agents cannot run providers on the team server. Use one project with 100 tasks, five rounds of simultaneous workspace reads and task discussion writes, one per client per round. Compare the final sequence of each burst with the time every live subscriber observes it. Measure restart separately from reconnect after the server is ready. Replay the last send with its original request ID. Reject a pending change after demotion and check offline restore without access.

Before sampling, set p95 budgets of 500 ms per read including agent summaries, 750 ms per acknowledged write, 1500 ms from burst start through all corresponding live notices, and 3000 ms for reconnect including presence. Require zero missing or duplicate messages, unexpected HTTP failures, unauthorized writes, and failed recoveries. Report contention separately. A passing tier only describes this local workload. Browser rendering, production networks, sustained traffic, competing edits to task fields and external provider runs require separate qualification before making any support claim.

A separate contention check submits two simultaneous edits of the same title from one revision. Exactly one should commit and the other should return a conflict. Keep the winner over restart. Retry a pending save twice with one mutation ID and confirm one revision increment. Check the recovered title and all discussion request IDs on disk. This verifies a single collision and retry. Ongoing editing contention is outside the measured workload. One reconnect per tier gives a single observation, so the reported percentile for reconnect equals that observation.

## Review and access checks

Record the machine description and these budgets before the first request. Use only the five simultaneous bursts for the read and discussion write samples. Report agent reads separately as well as in the combined read figure. The replay, setup and follow-up reads are correctness checks outside the timed bursts.

Before timing each tier, terminate a disposable enrollment after the owner key is written but before commit. Check for an empty owner slot, user table and audit log. Require the same workspace ID on retry. Reject the abandoned key and recover with the newly issued one.

With every client still connected, submit two approvals on different tasks from the same workspace revision. At two clients the member and owner review each other’s work. At ten and twenty-five clients two additional accounts with the reviewer role decide. Expect one conflict because the board uses a shared revision. Re-read the losing review, confirm its evidence is unchanged and retry that decision once. Allow 750 ms per save response and 1,500 ms from the first submission until all subscribers see the final revision. Verify exactly one approval per task with the assigned actor and original evidence, including after recovery.

Require active editing presence for the member before lowering their role. Verify the old socket closes and the other clients stop showing the former editor. Reject both the held task edit and a fresh write as a viewer. Check the title on disk after the denials and after restore. These are correctness gates at each tier.
