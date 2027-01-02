# VERITAS 7.0 product requirements for Rust

**Release decision.** [7.0 requires Rust](https://github.com/BradGroux/veritas-kanban/issues/2605). Keep [the release on hold](https://github.com/BradGroux/veritas-kanban/issues/2211) until the integrated product meets the requirements below and every retained commitment. The [quick start](../../../README.md#quick-start) runs the Rust preview with disposable data. The Node server remains available for comparison and rollback. Keep existing installations on their verified versions.

[Reference evidence](reference/README.md) · [Release validator](release/README.md) · [Native development service](NATIVE.md) · [Implementation plan](PLAN.md) · [72 child checks across 24 issues](BACKLOG.md) · [Backlog review](REVIEW.md) · [Documentation audit](DOCUMENTATION.md) · [Decision log](DECISIONS.md)

## What changes for people

A person working alone can still make a task with only a title, close the app and resume without a team, agent or connection. A team can run the server, command line and core workers without installing Node. A reviewer can tell exactly which attempt produced a result and whether it is safe to retry. An operator can stop a worker, recover after a crash and account for every accepted change. A maintainer can prove that the same rules apply across clients.

Today the server and browser share JavaScript modules. The server persists substantial workspace state as JSON. The Mac shell bundles the web client and uses a separate action for coding. Translating only the HTTP handlers would leave competing implementations of approvals, recovery and execution. Move those rules behind a shared Rust interface before the first 7.0 release. Treat installation simplicity, reproducible decisions and recovery as success measures. Record performance changes against a comparable baseline.

## Required outcomes

| ID | User outcome and release condition | Implementation and proof |
| --- | --- | --- |
| RU1 | An operator starts the service, CLI and workers on a clean host without Node. Missing optional tools disable only their advertised capability. | RS00–02, RS16, RS19 |
| RU2 | A person can use the complete board, Library, planning, reports, Chat and delivery flows with the same permissions, history, terminology, preferences and defaults. An existing client receives compatible data and errors. | RS03–08, RS12, RS17–18 |
| RU3 | A reviewer can trace the author, approved edition, evidence, objections, exceptions and final human decision after restart. A later change cannot inherit approval incorrectly. | RS06–07, RS11–15 |
| RU4 | A team owner can verify enrollment, revoke access and restore data without reviving sessions, approvals or background activity. One workspace cannot read another. | RS04, RS08–10 |
| RU5 | An authorized operator can run bounded local or explicitly enrolled remote workers. Each effect has a durable receipt, a known outcome or a visible reconciliation step. | RS10–14, RS20 |
| RU6 | People can still produce, revise, attach and recover guides, recordings, reports and assisted work products. Source references, separate media and human edits survive. | RS06, RS09, RS15 |
| RU7 | A browser user can work offline after setup. A Mac user can do personal work offline on either distribution without a listening service. Both retain keyboard, accessibility, phone or native layout and privacy behavior. | RS17–18, RS21 |
| RU8 | Users can preview a 6.4 import, upgrade a pre-release 7.0 workspace, transfer selected records and recover on a clean device. Require an explained disposition for every record and file. | RS09, RS16–19 |
| RU9 | Installers, examples, diagnostics, docs and published claims match the same identified candidate. Existing capacity and release criteria still apply. | RS20–23 |

Every check in the [backlog](BACKLOG.md) is required. The [original registers](REVIEW.md) and approved scope decisions remain authoritative for product behavior. Use them together. Escalate contradictions before replacing a requirement. Include work added after the baseline in the final reconciliation.

## Authority and data

| Boundary | Source of truth | Required behavior |
| --- | --- | --- |
| Personal browser | IndexedDB for one origin and profile | Cache application assets separately. Pin the matching rule module. Keep edits local during network loss and block incompatible upgrades without deleting data. |
| Personal Mac | Existing sandbox for that app identity | Preserve the bundled WebKit client and local data. Swift owns menus, entitlements, platform services and Keychain. Use a versioned Rust bridge with explicit cancellation and lifetime rules. |
| Team | One authoritative SQLite store per server | Validate actor, membership, capability, revision, size and input version at the command boundary. Revalidate delayed operations. Clients cannot grant authority. |
| External work | Durable run, attempt, receipt and evidence records | Authorize the minimum selected data and action. A worker reports results. Applying a patch, publishing, reviewing and approving require their own grants. |
| Files | Managed files with versioned metadata and content digests | Preserve private and shared ownership, retention rules and recording separation. Verify staged files before committing references and reconcile leftovers on startup. |

Use stable identifiers scoped to workspace and entity. Keep a board revision and ordered change cursor for existing consumers. Index mutable records by workspace and ID, activity by workspace and sequence, jobs by status and due time, and attempts by run. Retain immutable versions for plans, workflow definitions, approval evidence and journal events. Validate flexible JSON at version boundaries. Preserve existing paging limits and invalidate cached projections when revision or authority changes. On a cursor gap, resync without discarding pending edits.

## Interfaces and failure behavior

- Preserve the [HTTP contract](../../API-REFERENCE.md), [caller schema](../task-caller.openapi.json), [connection schema](../connection-v1.openapi.json), live events, command output, exit status and import formats. Compare the actual [route inventory](../route-audit.csv) with the candidate. Reject unsupported versions explicitly. Keep old clients usable through the documented transition.
- Tie a mutation key to workspace, principal, operation and input. A matching replay returns the saved result subject to current access. A changed payload with that key fails. Commit the update, history, receipt and pending event in one transaction. Send events after commit. Bound queues and lock waits. Give users a safe retry or a draft they can recover.
- A job progresses from requested through authorized, queued and running to an evidenced result, review and completion. Record denial, failure, cancellation, interruption and uncertain outcomes explicitly. Keep assignment, run, attempt, worker and lease identities distinct. Disallow an expired lease from advancing work. Enforce concurrent job, output, time and cost limits before and during execution.
- A worker advertises version, capabilities, limits and cancellation support. Authenticate the enrolled endpoint and scope every dispatch. The operator controls installed programs. Preserve the existing caller, reader, subscriber, worker and reviewer boundaries. Keep personal boards private and preserve restrictions on provider execution on team hosts.
- Persist a receipt before network or process dispatch. Apply bounded retries only to safe requests. After lost confirmation, query the destination or require human reconciliation. Keep unknown effects visible and paused. On cancellation stop children, collect permitted diagnostics and ignore stale replies. Preserve evidence of prior attempts.
- Keep credentials, full prompts, private files and sensitive logs outside public evidence. Distinguish missing providers, denied access, quota exhaustion, unsupported versions and transient outages. Surface next steps without exposing another workspace. Maintain consent previews, separate human decisions and private support exports.

## Scope limits

Keep offline storage, the web design, SwiftUI, WebKit, existing user-facing terminology, private team networking and SQLite. Development, verification tools and specific external adapters can retain separately documented runtimes. Do not require Node for ordinary core use. No new hosted dependency, mandatory provider, rewrite of the entire interface, Windows or Linux desktop commitment, database service or new CI workflow is part of this decision.

A milestone change grants no permission to publish, deploy, incur provider charges or move production data. Preserve the current release hold, approval requirements and external qualification limits.
