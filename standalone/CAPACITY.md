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
Open the 500 reviews one at a time. A separate burst sends 2, 11 and 20 competing edits at the respective tiers.
Require one accepted edit and 1, 10 and 19 conflicts. Replay the winning edit
and verify that the board gained exactly one task.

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

## Compare the native host

Build the [native package](../packaging/native/RUNTIME.md) and install the standalone test dependencies. Set `VK_CAPACITY_BINARY` to the absolute path of the extracted `vk` executable from the same archive used for [candidate traces](../docs/v7/rust/release/README.md#bind-the-native-comparison). Use the same idle host, Node executable, checkout and power settings for both measurements. Record the executable digest, revision and working tree status before each run. Keep the raw output outside the checkout.

From the repository root, run the reference and native measurements separately. Remove `VERITAS_TEST_NATIVE` for the reference runs. A test driver still uses Node to send requests. The native server and stdio workers run with an empty executable search path.

```sh
(
  set -e
  umask 077
  : "${VK_CAPACITY_BINARY:?Set the absolute path of the packaged vk executable}"
  case "$VK_CAPACITY_BINARY" in /*) ;; *) exit 1 ;; esac
  test -f "$VK_CAPACITY_BINARY" && test -x "$VK_CAPACITY_BINARY" || exit 1
  evidence=$(mktemp -d "${TMPDIR:-/tmp}/vk-capacity.XXXXXXXXXX")
  echo "$evidence"
  export VERITAS_CAPACITY_RAW=1
  unset VERITAS_TEST_NATIVE
  (cd standalone && node test/capacity.js) > "$evidence/team-node.jsonl"
  (cd standalone && node test/planning-capacity.js) > "$evidence/planning-node.jsonl"
  node scripts/rust-reference/scale.mjs --reference > "$evidence/scale-node.jsonl"
  export VERITAS_TEST_NATIVE="$VK_CAPACITY_BINARY"
  (cd standalone && node test/capacity.js) > "$evidence/team-rust.jsonl"
  (cd standalone && node test/planning-capacity.js) > "$evidence/planning-rust.jsonl"
  node scripts/rust-reference/scale.mjs "$VERITAS_TEST_NATIVE" > "$evidence/scale-rust.jsonl"
  node scripts/rust-release/capacity.mjs "$evidence" > "$evidence/capacity.json"
)
```

On macOS or Linux, the team and planning drivers preserve raw timings in observation order. They record the checkout revision, working tree status and executable hashes. Each comparison checks the machine description, tiers, effect counts and budgets. It recalculates percentiles before rounding and records both input hashes. Confirm the physical machine and power settings separately. Keep all six logs beside `capacity.json`. The [release verifier](../docs/v7/rust/release/README.md#check-capacity-measurements) repeats the comparisons from those files without starting a service. A full comparison requires clean checkouts at the same revision and matching host and Node driver details. It verifies task recovery, message replay, raw timings and worker effects. If a host refuses a larger board without changing its revision, the report marks that size unsupported. Review every refusal before drawing conclusions about supported loads.

The drivers record their own CPU time. They sample the resident memory of the driver and its descendants and the CPU time of live child processes every 250 ms. The process list excludes command arguments. Samples can miss short processes and brief peaks. Shared pages can count toward several processes. Sampling adds overhead. Keep the same settings for both engines.

The native enrollment rehearsal closes the command's output pipe before the result can reach the operator. It must find the private key and one committed owner and audit event. A retry must preserve the workspace. The planning rehearsal checks every saved review row against the archive, then checks that the locked copy preserves the decision and records loss of live review authority. It compares the recovered tasks after owner reset.

The scale driver isolates board size, concurrent HTTP reads under a single principal and worker demand. It samples process CPU time and resident memory, measures contention during a controlled write lock, kills the service, reopens the workspace and checks every task and the replayed message. A rejected size remains unsupported. An unexpected failure blocks the run. The separate team test uses distinct accounts and live connections.

For 1, 5, 10 and 25 workers, the driver starts independent native processes and verifies every attempt and output. It separately queues requests through the workspace API. Two simultaneous leases and 32 pending jobs are the workspace limits. At the largest tier, the next submission must fail. Check the event sequence and durable result for every job after restart. The interrupted native job with a known effect ends in reconciliation. Only the unstarted lease runs again. The reference uses a simulated expiry and separate grants, so compare the normal workload separately from each recovery check. This measures local synthetic work only. Record provider timings separately.

After the isolated tiers, each engine repeats its largest accepted board with 100 readers and 25 independent checklist processes. The first of five read bursts starts alongside the worker requests. Check the first 100 raw read times, burst duration and 25 completions separately from the overall read percentile. The driver then checks contention, restart and replay. These processes exercise local worker execution. The separate queue trial still enforces two active leases. When `scale.combined.sameSize` is false, report each engine’s board size separately and avoid a direct speed comparison.

For a development check, append `--fixture-check` to each driver before redirecting output. Replace the last command with these three commands in the same subshell. Use a separate directory for development logs.

```sh
node scripts/rust-reference/compare-tiers.mjs team "$evidence/team-node.jsonl" "$evidence/team-rust.jsonl" --fixture-check
node scripts/rust-reference/compare-tiers.mjs planning "$evidence/planning-node.jsonl" "$evidence/planning-rust.jsonl" --fixture-check
node scripts/rust-reference/compare-scale.mjs "$evidence/scale-node.jsonl" "$evidence/scale-rust.jsonl" --fixture-check
```

This checks one tier per workload and a combined case with 100 tasks, two readers and one worker. Its timings are ineligible for qualification. A release needs every tier, the full ten-minute connection runs, restore-only checks and the remaining [release plan](../docs/v7/rust/PLAN.md#local-verification-and-capacity).

## Compare connection timings

On the same idle Darwin host, use the [native storage test executable](../docs/v7/rust/NATIVE.md#reproduce-compatibility-and-load-checks) for `TEST_BINARY`. From the checkout root, save each report in a new private directory. Record both executables, their hashes, the commit, host identity and power settings. Keep each command's exit status. Stop on a failure and preserve the output.

```sh
(
  set -eu
  umask 077
  : "${TEST_BINARY:?Set TEST_BINARY to the absolute storage test executable path}"
  evidence=$(mktemp -d)
  echo "$evidence"
  unset VERITAS_TEST_NATIVE
  cp "$TEST_BINARY" "$evidence/storage-test"
  for rate in 1 10 100; do
    reference="$evidence/node-$rate.json"
    native="$evidence/native-$rate.json"
    VERITAS_CAPACITY_RAW=1 node standalone/test/connection-capacity.js "$rate" > "$reference"
    python3 scripts/rust-reference/connection-capacity-native.py "$evidence/storage-test" "$rate" "$native"
  done
  VERITAS_CAPACITY_RAW=1 node standalone/test/recovery-capacity.js > "$evidence/node-recovery.json"
  python3 scripts/rust-reference/connection-capacity-native.py "$evidence/storage-test" recovery "$evidence/native-recovery.json"
  python3 scripts/rust-release/connection_evidence.py "$evidence" > "$evidence/connections.json"
)
```

Keep the native latency files beside the reports. The comparison checks the recorded CPU model, architecture and OS version. Confirm the same physical host separately. It recomputes the 95th percentile and maximum from each series, checks delivery order within each request, and verifies counts, zero charges and the original receipt budget below 2,000 ms at 1 and 10 requests per second. At 100, report the observed latency even though this tier has no receipt budget. The Node process reports its high-water memory mark through load. The native observer samples resident memory during load. Retain both methods in the comparison.

Read `receiptBudgetStatus` for each rate. At 100 requests per second, `unbudgeted` means the report records latency without a pass threshold. Compare `elapsedMs` with the ten-minute request window. A positive `loadOverrunMs` shows how long the engine took beyond that window. Report the delay even if every receipt eventually arrived. A complete ledger alone cannot establish sustained throughput. The separate interrupted restore records its duration and peak memory. The five-second planning restore budget applies only to planning.

For a short harness check, use a fresh directory and append `--preflight` to both drivers for each rate and both recovery commands before output redirection. Inside the loop, compare each short pair with `python3 scripts/rust-reference/connection_comparison.py "$reference" "$native" "$rate" --preflight`. Skip the final release report command. Each engine exercises 12 requests without pacing. The normal comparison rejects those files. Keep the separate recovery-only checks for both hosts.
