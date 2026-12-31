# Decisions for the 7.0 Rust transition

These choices apply to the planned 7.0 work. Record revisions here with the affected issue and evidence. Keep historical release registers unchanged.

| Choice | Alternative considered | Reason and condition for review |
| --- | --- | --- |
| Require Rust before 7.0 | Introduce it in 8.0 | Avoid a second user migration. Accept a longer 7.0 schedule and reforecast after RS02. Only an explicit scope decision changes the gate. |
| Shared domain with independently executable workers | Microservices and an external broker | Preserve a single-host install. Reconsider if measured queue limits require a separate service. |
| SwiftUI and WebKit plus the existing browser interface | Rebuild the entire interface in Rust | Preserve native services, offline use and accessibility. Use local WebAssembly for shared rules and check cache upgrades. |
| Native core with isolated optional SDKs | Require every provider to be pure Rust | Keep supported providers while removing Node from the core. Revisit adapters when equivalent native capabilities are verified. |
| SQLite behind a versioned adapter | Translate the entire JSON save path or move to a database service immediately | Separate language parity from schema changes. Move mutable data to indexed records while keeping public revisions. Measure contention before another change. |
| One writer and disposable comparisons | Concurrent writes by both engines | Avoid divergent stores and repeated effects. Keep a reversible cutover with a pause. |
| Durable receipts and manual resolution for unknown effects | Retry every failed request | Prevent duplicate actions after lost replies. Automate reconciliation only where the destination supplies reliable evidence. |
| Separate RS identifiers and additive release register | Reuse R01–R04 or edit frozen criteria | Existing reviewer issues already use those IDs. Preserve original dependencies, line numbers and evidence links. |
| Extend open requirements in place | Close or merge overlapping feature issues | Feature acceptance and Rust compatibility require separate proof. Consolidate implementation behind shared modules and link both records. |
| Label reference commands until a tested replacement exists | Publish speculative Rust setup instructions now | Keep the working source usable. RS21 must replace affected instructions on the candidate and check all recipient paths. |
| Separate technical acceptance from release approval | Treat a green validator as permission to publish | Preserve the maintainer decision, Apple review, distribution checks and explicit publication authority. |
| Map complete source ranges to fixtures and owner roles in RS00 | Copy private issue excerpts or retain only checklist text | Preserve decisions in prose and identify drift without republishing raw reports. Add explicit case IDs when a general fixture is insufficient. |
| Compare ordered observations from isolated local clients | Normalize whole responses or use snapshots of live customer data | Preserve status, ordering and retry behavior while keeping credentials and generated identifiers out of evidence. Require separate installed and live qualification. |
| Use a separate, explicitly identified native SQLite file in RS01 | Open an existing workspace in place | Prevent accidental conversion or a second writer before RS09. The preview rejects earlier store markers and publishes a complete private database with an atomic hard link. |
| Start on loopback with bounded drain and explicit native flags | Inherit team settings before enrollment is implemented | Preserve private deployment boundaries. Enable remote team behavior only after identity and transport checks in RS04 and RS08. |
| Test native processes with an empty executable search path | Rely on package inspection | Prove startup, storage health and signal handling without resolving Node. Keep translated target results separate from physical hardware qualification. |
| Embed the existing browser shell and generate its cache revision in the Rust build | Read assets from the source checkout or fork the UI | Keep the test independent of working directory and prevent browser changes from masking differences. Revisit distribution size with RS19. |
| Require an explicit preview flag and scratch directory for the first task path | Open normal workspaces in the preview | Only one owner and a subset of board fields are supported. Separate recovery and migration gates protect existing data. |
| Compare concurrent edits by winning and losing role while retaining actual titles | Force a fixed winner with sequential submissions | Either client can acquire the write lock. Require the original bytes, receipt, history, draft and live result for that ordering. |
