# VERITAS 7.0 release audit

**Publication is on hold.** Track findings in [#2211](https://github.com/BradGroux/veritas-kanban/issues/2211) and release acceptance in [#1950](https://github.com/BradGroux/veritas-kanban/issues/1950). This is an interim review. No final integrated revision has passed acceptance.

## How to read the inventory

The [GitHub inventory](release-inventory.csv) freezes the intake before #2211 at source revision `91cf967ade71`. It covers all 217 records in milestone 24, all records numbered 1856 through 2210 and older titles or bodies mentioning 7.0. The broad text match includes historical references. There are 415 distinct records, including 469 Markdown checklist lines.

The SHA-256 covers the title, a newline and the body with an empty string for a missing body. Compare against the same GitHub snapshot. Comments and PR discussions can change independently. Related PRs come from explicit issue numbers in PR bodies and PR numbers in issue comments. These references need individual review.

All 117 milestone PR merge commits are ancestors of the intake revision. All 100 milestone issues reference or are referenced by at least one included PR. Of 364 checklist lines in the milestone, 352 were unchecked at intake. Ninety closed records have unchecked lines. Neither closing an issue nor merging a PR proves the behavior still works. A branch-only row means the head commit is present but GitHub has no merge. The Store listing was on a separate branch.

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

The demo gallery test plays each local movie through the end. The media inventory decodes all tracked PNG, GIF, WebM and MP4 files under docs. These checks cannot certify editorial accuracy, provenance or production playback. Review the recordings against the release build and separately check the hosted player after publication.

## Before sign-off

1. Reconcile each acceptance criterion with its implementation, direct test result and any explicit scope decision. Keep unsupported or untested work open. Retain private logs outside the repository.
2. Integrate the reviewed PRs, freeze the source and repeat dependency, migration, accessibility, visual, provider, signing, clean-install and upgrade checks. Bind evidence to the exact revision and package hashes.
3. Verify Homebrew, notarization, TestFlight, privacy disclosures, review access, Store approval and rollback. Follow the [Mac acceptance procedure](mac-acceptance.md). Keep hosted Actions disabled.
4. Record human pilot comparisons and hands-on VoiceOver as deferred under #1950. Keep post-publication tag, tap, download and hosted playback checks separate.
