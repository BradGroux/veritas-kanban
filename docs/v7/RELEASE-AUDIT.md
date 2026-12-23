# VERITAS 7.0 release audit

**Publication is on hold.** Track findings in [#2211](https://github.com/BradGroux/veritas-kanban/issues/2211) and release acceptance in [#1950](https://github.com/BradGroux/veritas-kanban/issues/1950). This is an interim review. No final integrated revision has passed acceptance.

## How to read the inventory

The [GitHub inventory](release-inventory.csv) freezes the intake before #2211 at source revision `91cf967ade71`. It covers all 217 records in milestone 24, all records numbered 1856 through 2210 and older titles or bodies mentioning 7.0. The broad text match includes historical references. There are 415 distinct records, including 469 Markdown checklist lines.

The SHA-256 covers the title, a newline and the body with an empty string for a missing body. Compare against the same GitHub snapshot. Comments and PR discussions can change independently. Related PRs come from explicit issue numbers in PR bodies and PR numbers in issue comments. These references need individual review.

All 117 milestone PR merge commits are ancestors of the intake revision. All 100 milestone issues reference or are referenced by at least one included PR. Of 364 checklist lines in the milestone, 352 were unchecked at intake. Ninety closed records have unchecked lines. Neither closing an issue nor merging a PR proves the behavior still works. A branch-only row means the head commit is present but GitHub has no merge. The Store listing was on a separate branch.

## What survived the redesign

The [path comparison](release-paths.csv) covers all 202 included merges in the inventory. For each merge, compare the first parent with the merge result. Count added, copied, modified, renamed and type-changed paths. Deleted paths are excluded from this particular comparison. For each resulting file compare its Git blob with the file at the same path in `ce56fbdd`. The test subset uses test and spec filenames plus the test, tests, __tests__ and e2e directories.

Across the 117 milestone PRs, 183 distinct test paths were added or changed. Only one remains at its original path. None of the other 182 had a byte-identical file elsewhere in the comparison tree. In 110 PRs every such test path disappeared. Six had no test paths by this rule. In 69 PRs all the added or changed files disappeared from their original paths. A replacement can still cover the behavior. Verify that by reading and running the replacement test.

The [acceptance worksheet](release-criteria.csv) maps all 100 milestone issues to the original body line and relevant current suites under `standalone/test/`. A zero line denotes an issue without a checkbox. The three replaced business scenarios use launch pricing and retain the original references. The suite column points to tests to inspect. An open row requires evidence or a documented disposition even if the suite passed. The checklist is only one part of the review. Check prose requirements and later corrections as well.

## Release notes and limits of evidence

| Claim in the [release notes](../releases/v7.0.0.md) | Evidence to reproduce | Outstanding acceptance |
| --- | --- | --- |
| Title-only task, owner, due date and checklist | [Walkthrough](../../standalone/test/walkthrough.test.js), [journeys](JOURNEYS.md) | Repeat on each installed final build. |
| Offline personal work, separate browser profiles and team backups | [Personal board](../../standalone/test/personal.test.js), [backup](../../standalone/test/personal-backup.test.js), [transfer](../../standalone/test/transfer.test.js) | Restore on a clean Mac and verify device boundaries. |
| Mac and browser share a team workspace | [Team setup](../TEAM-BROWSER.md) and Mac server smoke test | Test invitation, sign-in, concurrent edits and revocation on the real private network. Loopback is insufficient. |
| Calendar, individual subtask owners, independent and competing edits | [Task history](../../standalone/test/history.test.js), [reconciliation](../../standalone/test/reconcile.test.js), [team tests](../../standalone/test/team.test.js) | Check the installed clients together and retain before and after revisions. |
| SOPs, work products and review tied to a revision | [Playbooks](../../standalone/test/playbooks.test.js) and the two-profile walkthrough | Compare the original approval, returned revision and restored history on the integrated version. |
| Coding assignments, separate checkout, patch and tests | [Provider matrix](PROVIDERS.md), `node --test mac/runner/*.test.mjs` | Install the user action from scratch. Run every client in both channels. Record the client, model, original tree, patch, result and cancellation. Never count multiple Codex interfaces as independent providers. |
| Chat, charges, optional Keychain and skill export | [Chat contract](../../standalone/test/cloud-chat.test.js), [Library](../../standalone/test/library.test.js), [Mac verification](mac-acceptance.md) | Exercise setup, refusal, changed context, opt-in follow-ups, disconnect and restart on both signed builds. Build 6 predates the change. |
| 6.4 coexistence, export, import, reconciliation and rollback | [Runbook](../MIGRATION.md), [upgrade evidence](UPGRADE-AUDIT.md) | The installed exporter rehearsal uses fictional records and browser destinations. Test native file pickers, cancellation, repeated import, recovery and every unmapped entity separately. |

## Visual and media checks

The launch pricing run compared 56 screens at nine widths in both themes. Of 1,008 comparisons, 335 matched exactly and 43 were within tolerance. Another 540 differed on screens the test already excludes from pixel failures. Review those separately. Backlog, Archive, Dashboard, About and the demo list each failed all 18 comparisons. Keep the original prototype unchanged. A functional change needs its own recorded design decision and regression coverage.

The [per-screen comparison](visual-comparison.csv) also counts differences in browser text and controls across every case. A second pass compared body text as a multiset of lines and the ordered list of visible button, input, select and textarea elements, including their labels and disabled state. The 54 project failures add Calendar, 18 About failures add version history, and 18 demo failures change the example name and purpose. This explains the text changes only. Pixel equality cannot establish keyboard or screen reader parity. For instance, the welcome screen had eight text differences even though its pixels matched in all cases.

The demo gallery test plays each local movie through the end. The media inventory decodes all tracked PNG, GIF, WebM and MP4 files under docs. These checks cannot certify editorial accuracy, provenance or production playback. Review the recordings against the release build and separately check the hosted player after publication.

## Before sign-off

1. Reconcile each acceptance criterion with its implementation, direct test result and any explicit scope decision. Keep unsupported or untested work open. Retain private logs outside the repository.
2. Integrate the reviewed PRs, freeze the source and repeat dependency, migration, accessibility, visual, provider, signing, clean-install and upgrade checks. Bind evidence to the exact revision and package hashes.
3. Verify Homebrew, notarization, TestFlight, privacy disclosures, review access, Store approval and rollback. Follow the [Mac acceptance procedure](mac-acceptance.md). Keep hosted Actions disabled.
4. Record human pilot comparisons and hands-on VoiceOver as deferred under #1950. Keep post-publication tag, tap, download and hosted playback checks separate.

## Engineering results before integration

The launch-pricing changes in `ce56fbdd` passed 291 standalone tests on the second full run. The first run exposed the old gallery references and two navigation tests that depended on a particular task title. The separate Pi fixture still sent the previous scenario in two streamed fragments. After correcting that fixture, all four Pi 1.10.0 loopback cases passed. The additional run of every suite with a WebKit option passed 58 tests across Chromium and WebKit 27.2. These counts overlap.

| Check | Observed result | Boundary |
| --- | --- | --- |
| Source preflight | The standalone flag now passes. Full validation still rejects missing packages. | No release approval |
| Runner, release, native and media tests | 94 passed | Includes synthetic fixtures |
| Accessibility and zoom | 1,072 automated accessibility cases and 1,056 zoom cases with no reported failures | Human VoiceOver deferred |
| Docker | Persistence, restore and rollback passed on a disposable Compose project | Local Colima |
| 6.4 export | Installed Mac exporter and Docker image built from the 6.4.0 tag each passed export, rollback and both browser imports | Fictional data, no native import sheet |
| Mac debug | Server smoke, offline persistence, on-device response, cancellation, consent boundaries and isolated Keychain save, replace and removal passed | No signed relaunch proof |
| Action installation | Installed into a temporary home and rejected an invalid assignment | The host already had Node and Git. No provider invoked by this check |

### Local capacity rehearsal

Run `node test/capacity.js` from `standalone/`. The test used Node 26.15.0 on Apple M5 with ten cores and 32 GiB. The configured limits in milliseconds were 500 for reads, 750 for writes, 1,500 for lag and 3,000 for reconnection. The test restores two approvals per tier and exercises a competing review, restart, stale writes and role demotion. Each tier reported zero lost or duplicate operations and zero unexpected denials.

| Clients | Unique writes | Read p95 (ms) | Write p95 (ms) | Max lag (ms) | Reconnect (ms) |
| --- | --- | --- | --- | --- | --- |
| 2 | 10 | 16 | 27 | 28 | 992 |
| 10 | 50 | 15 | 35 | 40 | 998 |
| 25 | 125 | 17 | 62 | 78 | 1,000 |

The largest local tier exercised 25 clients. Deployment latency, hardware, datasets and network conditions can differ.
