# Implement Rust before VERITAS 7.0

[Requirements](README.md) · [Dependency order and acceptance](BACKLOG.md) · [Original coverage](baseline.csv) · [Decisions](DECISIONS.md)

Start with [RS00](https://github.com/BradGroux/veritas-kanban/issues/2607) on the integrated 7.0 branch. The [Rust parent](https://github.com/BradGroux/veritas-kanban/issues/2605) blocks readiness and the release hold. Each track below names the responsible role. Assign individuals when scheduling. Sub-issue dependencies govern execution, including parallel work. No release date or staffing level is assumed.

## Sequence and exits

| Track | Lead | Work and exit evidence |
| --- | --- | --- |
| Establish reference, RS00–02 | Platform | Freeze behavior and reference traces, pin the workspace, then prove an unchanged browser can save, collide, recover and replay a task through Rust. Record measured effort and unresolved contract differences before broad conversion. |
| Preserve the release contract, RS22 | Release engineering | After RS01, build an independent Rust register and negative fixtures. Keep old inventories frozen. Require the new validator before final review. |
| Move state and authorization, RS03–05 | Storage and identity | Read prior snapshots first. Add transactional records, then permissions, then board operations. Exit with restart, denial, two-user and replay evidence. |
| Restore complete product behavior, RS06–09 | Product and API | Port planning and review alongside transport. Rehearse migrations after the contracts converge. Compare the full supported interface and every source record. |
| Supervise work, RS10–12 | Execution | Begin after storage and identity. Use a disposable local worker first, then a separate enrolled host, isolated checkout, reviewer and each supported provider. Verify interruption at each boundary. |
| Restore automation, RS13–15 | Integrations | Reuse existing connection contracts. Verify independent clients, pinned schedules, editorial control and media recovery with local fixtures. |
| Deliver clients and packages, RS16–19 | Client and distribution | Build operator commands and offline browser paths, then the native Mac bridge and supported server packages. Rehearse clean installs, updates and rollback. |
| Measure and document, RS20–21 | Performance and documentation | Compare complete workloads. Execute every applicable guide on the identified candidate. Bind distribution and media evidence to matching artifacts. |
| Decide, RS23 | Release maintainer | Reconcile all retained issues, changes since intake, acceptance rows, docs and external gates. Record the technical verdict separately from permission to publish. |

The initial planning range is **27–46 person-weeks** for Rust conversion and qualification, in addition to unfinished product work. Allow 2–4 for reference and foundation, 9–15 for domain, storage and transport, 7–12 for workflows and execution, 5–8 for clients and packaging and 4–7 for integrated qualification. These are estimates. Reforecast after RS02 using measured port time, fixture reuse, incomplete mappings and provider or signing constraints. Do not turn parallel tasks into a promised date.

### RS02 reforecast

The first [task comparison](NATIVE.md#compare-a-task-edit-in-chrome) matched about five minutes after the RS01 commit on the local development clock, with parallel implementation and fixture work. This measures elapsed time for the narrow proof, not labor or a rate for the remaining features. The reference UI and service fixtures were reusable. The initial setup response omitted recovery. Review also found an omitted private draft even though save receipts matched. The [updated comparison](NATIVE.md#compare-a-task-edit-in-chrome) now checks the one-use recovery key and the losing draft.

The RS02 estimate was **25–42 person-weeks remaining** for conversion and qualification. It subtracted the original foundation allocation only. For a new forecast, use the RS03 and RS04 evidence for snapshot compatibility, failure recovery and multi-user access together with remaining behaviors and observed porting effort. Unfinished product work, signing availability and live provider access remain separate scheduling risks.

## Build boundaries

Use one Cargo workspace with a locked toolchain, pure domain code, storage and provider adapters, a service, native commands and small binding layers. Prefer Tokio and Axum for asynchronous transport, Serde for versioned messages and a single SQLite adapter. Measure lock contention before introducing extra infrastructure. Keep synchronous database work off the async request loop. Record library choices and supported targets in RS01.

| Reference surface | Replacement responsibility | Compatibility evidence |
| --- | --- | --- |
| standalone/store.js, journal.js, recovery.js and public domain modules | Rust commands, storage migrations, snapshots and projections | Compare before and after state, denied operations, history, cursor and recovery results. |
| standalone/server.js, live.js, workspace-api.js and connection modules | Transport, admission and delivery | Capture route, method, principal, status, response, headers, events and offline replay. Compare with current schemas and actual requests. |
| standalone/worker-owner.js, worker-adapter.js, Pi and Rex hosts, mac/runner | Lease and process supervision plus replaceable provider adapters | Record discovery, grant, cancellation, process exit, limits, evidence and independent role outcomes. |
| standalone/vk.js, workspace.js, container and installation scripts | Native commands, health checks and package entry points | Compare flags, environment, prompts, output, exit codes, signals and disk layout on a clean host. |
| standalone/public, personal-worker.js and mac/Sources | Retained interface, cached Rust module and Swift bridge | Run offline, keyboard, recovery and native interaction cases with the network unavailable. |

For a change request record contract version, principal, workspace, operation, stable request ID, expected revision and validated input. Return the original shape, accepted revision, event position and receipt where applicable. Translate at the boundary. Keep existing wire names. For workers bind workspace, task, run, attempt, lease generation, capability, budget, deadline and evidence reference. Reject a mismatched response without advancing state.

## Cutover and reversal

1. Freeze the comparison revision. Capture backups for each personal profile, Mac sandbox and team database with associated files. Use authorized copies and record counts, formats and digests privately. Keep 6.4 and pre-release 7.0 independently restorable.
2. Restore to a separate empty target. Read legacy snapshots before changing layout. Apply numbered migrations with checkpoints. Reconcile every relationship, permission, review, pending effect and file using the [existing migration procedure](../../MIGRATION.md). Preserve original-only records and report every exception.
3. Compare isolated inputs with external effects disabled. Never run both engines as writers against one live store. Use replayable fixtures for time, IDs and provider replies. No second agent dispatch, external notification or real job during comparison.
4. Rehearse a write pause. Drain jobs or mark their outcome unresolved. Take a final consistent snapshot, verify revisions and revocations, then switch one owner at a time. Reopen personal boards, verify client compatibility and obtain explicit authorization before resuming dispatch.
5. On missing records, failed integrity checks, stale access, duplicates, incompatible clients or failed recovery, stop writes and delivery. Preserve the failed target, journal and new files. Restore the prior runtime with its matching store in isolation. Reconcile post-switch changes through a verified reverse transfer or keep the target read-only until reviewed. Never open a new schema with an old binary or silently discard new work.
6. Compare every count and digest again, reapply current access restrictions and reconcile uncertain external outcomes before reopening. Retire the reference runtime only after reversal and complete acceptance have evidence.

## Local verification and capacity

During development run the smallest affected unit, contract or failure fixture. Keep a coverage ledger with source ID, scenario, expected and actual result, candidate revision, environment, package digest, evidence link and open gaps. Translate tests that import Node internals into equivalent domain tests or drive both services through the public contract. Preserve original coverage and add regression cases for discovered differences.

Use [the capacity plan](../../../standalone/CAPACITY.md) unchanged for required tiers. At 2, 10 and 25 sessions keep p95 budgets of 500 ms for reads, 750 ms for acknowledged writes, 1,500 ms for live notices and 3,000 ms for reconnect. Require zero lost or duplicate effects, unauthorized changes or failed recoveries. Preserve the separate connection tiers of 1, 10 and 100 requests per second for ten minutes each.

Measure 100, 1,000, 10,000 and 100,000 tasks, then 50 and 100 clients and 1, 5, 10 and 25 active workers. Isolate each variable before combining peak workloads. Record host, build, dataset, cold start, CPU, resident memory, queue depth, lock waits, disk growth, tail latency, recovery time and effect counts. Compare on the same host with synthetic providers. Report unsupported loads separately. A stress result alone does not expand supported capacity.

For sizing, 1, 10 and 100 requests per second over 600 seconds give 600, 6,000 and 60,000 requests. At 4,096 inbound bytes and three 1,024-byte deliveries each, payload alone is about 4.1, 41 and 410 MiB. Add measured indexes, journal, media, backups and restore space before choosing limits. Use bounded admission when workers lag. Revisit SQLite only if measured lock waits still break required budgets after transaction and indexing changes. Measure provider spending separately from infrastructure.

After all tracks converge, run comprehensive integrated qualification once. Run local Rust formatting, lint, locked tests and build checks, the existing local verification plan, comparison fixtures, failure rehearsals, docs checks and [packaged release procedure](../mac-acceptance.md#reproduce-the-evidence). Include all web and native scenarios, both themes and sizes, phone, keyboard, accessibility, backup, upgrades and reversal. Reuse valid evidence and repeat affected checks after fixes. Record every unavailable environment as outstanding. Local source checks cannot certify signed packages, live providers or publication.
