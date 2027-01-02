# Backlog reconciliation

The [intake register](baseline.csv) covers [milestone 24](https://github.com/BradGroux/veritas-kanban/milestone/24) on 2026-12-31 before the Rust additions. The reference is [2ed45a12](https://github.com/BradGroux/veritas-kanban/commit/2ed45a12f9e5ffbf199211273a301a0ef9a815a5) on [the 7.0 working PR](https://github.com/BradGroux/veritas-kanban/pull/2498), including [Chat and Library](https://github.com/BradGroux/veritas-kanban/pull/2572).

## What was checked

All four pages contained 246 issues and 117 historical PRs. The 246 issues included 235 closed and 11 open. The review inventoried all titles, bodies, milestone states, 1,384 issue-thread comments, 377 blocking links and 106 child links. It checked existing acceptance inventories against membership, compared later checklists and dependencies, and grouped behavior by the Rust work that must preserve it. Comment IDs in the last column flag wording about scope changes for follow-up. They are search results, not approvals. PR mappings identify related reference evidence from titles and issue links. An issue's full text, later decisions and original acceptance checks take precedence over a routing tag.

The body digest uses UTF-8 before the appended Rust notes. Zero registered checks means review the full issue, including prose. Never infer that a closed issue or merged PR proves the Rust candidate. At RS00 and RS23 compare live membership, body changes, new comments, checklist text and all graph edges with intake. Assign every addition and explain every difference before signing off.

| Register | Coverage to preserve |
| --- | --- |
| [Original release](../release-criteria.csv) | 364 checkbox positions and five title-only rows across 100 issues. Keep scope decisions, partial results and after-publication timing. |
| [Build 12](../build-12-criteria.json) | 57 checks on 14 issues. |
| [Later workstreams](../workstream-criteria.json) | 171 planning, 42 guide and recording, and 118 connection checks. Retain 106 children, 200 blocker links and 66 parent entries, including 57 tracking entries. |
| [Rust](BACKLOG.md) | 24 children, 72 child criteria and three parent checks. Keep the documentation task separate from runtime acceptance. |

After adding [the parent](https://github.com/BradGroux/veritas-kanban/issues/2605), its children and [the planning issue](https://github.com/BradGroux/veritas-kanban/issues/2606), the milestone contains 272 issues and 117 PRs. The verified graph has 438 blocking links and 130 child links. All 377 earlier blockers remain. The 61 additional links comprise 58 between Rust tasks, RS23 blocking the parent and the parent blocking both readiness and the hold. No dependency cycle was found. The original validator alone could not enforce the Rust register. Run the [RS22 checks](release/README.md) alongside the original checks. A passing offline preflight still requires live review and owner acceptance.

## Work to consolidate

Use one implementation for each shared responsibility. Preserve the existing issue as the source of user acceptance. No original issue was closed, deleted or merged away during planning.

| Existing work | Decision and proof |
| --- | --- |
| #1950, #1952, #2211 | Extend the release record, delivery index and hold in place. RS22 validates evidence and RS23 records the technical verdict. Keep the final maintainer decision independent. |
| #2130, #2156, #2372 | Keep joint client delivery, cask staging and recipient checks separate. Reuse RS18–19 binaries and verify exact downloaded artifacts. |
| #2142, #2141, #2449 | RS21 owns the runtime documentation change. Keep #2142 for accessible publication and RS15 for the product's guide and recording features. |
| #2160, #2159, #2167, #2168, #2170, #2371, #2380, #2566 | Consolidate the implementation of conversion, backup and recovery in RS09. Keep the full 6.4 capability comparison and every personal and team transfer case. |
| #2568, #2569 | Extend the two Chat issues. RS12 shares model selection, provider limits and attempt handling with RS10–11. Keep personal and team access tests distinct. |
| #2570, #2571 | Extend #2570. Keep #2571 closed as reference. RS06 and RS14 use the same saved workflow edition and RS17 checks every editor and destination. |
| #2391, #2465, #2484–#2487 | Share eligibility and evidence rules in RS07. Keep human reviews, provider trials, external callers and worker permissions distinct in RS12–14. |
| #1972, #1973, #2464, #2482 | Reuse the public contracts and independent client rather than introducing a second connector API. Require durable dispatch in RS10 and compatibility in RS13. |
| #1910, #2445, #2497 | Reuse the capacity fixtures in RS20. Preserve all original thresholds and separate live service qualification from synthetic workloads. |

## Boundaries

Keep the [existing scope decisions](../DELIVERY.md), [unaided reader follow-up](https://github.com/BradGroux/veritas-kanban/issues/2509) and [external integration follow-up](https://github.com/BradGroux/veritas-kanban/issues/2537). Keep deferred routes disabled and test every local case. Do not pull unrelated #1985 into this migration. Reassess the Node image update in #2367 when the image changes and the SDK update in #2368 against the retained provider adapter. Neither dependency PR establishes runtime compatibility.

## Dependency checks during native implementation

[The Node base update](https://github.com/BradGroux/veritas-kanban/pull/2367) at `dd6f99bf` changes the standalone image. The native image under [RS19](https://github.com/BradGroux/veritas-kanban/issues/2626) starts from an empty filesystem. It needs separate volume, health and rollback tests. Keep the old image with its matching data while the release is held.

[The SDK update](https://github.com/BradGroux/veritas-kanban/pull/2368) at `fc1d56e4` affects the optional Mac coding action. The existing 0.163.0 lock and the proposed 0.180.0 lock each passed `node --test mac/runner/sdk-contract.test.mjs` on Node 26.15.1. The comparison used separate installations and a disposable executable instead of contacting a provider. Both streamed work, captured the proposed change and test evidence, preserved the original checkout, rejected failed and incomplete turns, and handled cancellation. The host reported codex-cli 0.180.0. The fixture never ran that executable. Verify the real pairing and both installed channels under [RS12](https://github.com/BradGroux/veritas-kanban/issues/2619) and [RS18](https://github.com/BradGroux/veritas-kanban/issues/2625). Neither PR needs promotion on this evidence.

On January 2, 2027 we reviewed the open dependency updates again. None fixes a known vulnerability.

| Update | Decision | Why |
| --- | --- | --- |
| jiff 1.1.1, base64 0.23.1 | Taken | Stable releases. The schedule, migration and backup tests pass |
| Codex SDK 0.180.0 | Taken | It matches the current Codex CLI. Repeat the real account run with the installed action before release |
| tungstenite and tokio-tungstenite 0.30 | Wait for axum | axum still uses 0.29, so the update would ship both versions |
| argon2 0.6 | Wait until after 7.0 | It changes how passwords are hashed and brings no fix |
| Node 26 image | Not taken | The project tests and supports Node 24. The Rust image has no Node |
