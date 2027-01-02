# VERITAS 7.0 release audit

**Hold 7.0 for Rust.** The [release plan](rust/README.md) adds 72 child checks and three parent checks. Record RS23 on the integrated revision. The existing validator covers earlier inventories only until RS22 lands.

## Current workstreams

The [workstream inventory](workstream-criteria.json) adds 331 checks across 106 issues. Planning and review has 171, documentation and recording has 42, and connections and automation has 118. The three parent issues also have nine requirements and 57 tracking entries. Keep these separate from the original 364 and the 57 added in build 12.

For 7.0, run scripted exercises for V03-A, V17-A/B, V39-B, V44-A/C, V58-B and V74-B. Verify the saved work, visible decisions, wording and recovery against the source edition. Also check that a separate viewer can find and follow an approved guide for D05. Record the tested language and any simulated steps. A scripted pass cannot establish that someone understood the instructions without help.

Track unaided first attempts and fluent language review in [#2509](https://github.com/BradGroux/veritas-kanban/issues/2509). Keep individual notes private and report only aggregate findings. The assigned person still decides whether to approve work. The maintainer still decides whether to release it.

The [connection plan](https://github.com/BradGroux/veritas-kanban/issues/2465) links to [separate work](https://github.com/BradGroux/veritas-kanban/issues/2537) that connects Meta Muse, Grok Bot and Power Automate and checks them live. Keep the hosted address off by default and each product unqualified until its live check passes. All worker requirements and other provider checks still apply.

Source preflight checks the saved inventory offline. Final verification compares the live milestone, membership, checklists and all 200 dependency links. Unchecked entries, open dependencies and incomplete responses block sign-off. Review any scope change before revising the inventory. Check the evidence for each result on the candidate. The validator cannot judge the quality of evidence. Keep the release on hold until the maintainer records a decision and Apple approves the candidate.

## Local replay after the three workstreams

The [case index](release-cases.csv) records 761 passing results across 146 test files with Rex enabled. At `2132c2a6`, 760 passed and case 750 timed out during a connection refresh. At `d284cfc0`, case 750 waited for the new list and verified the exact worker receipt in both themes. It passed separately. No tests were skipped. The [earlier index](https://github.com/BradGroux/veritas-kanban/blob/2b28c177/docs/v7/release-cases.csv) preserves the previous 752 results. The [registration changes](https://github.com/BradGroux/veritas-kanban/blob/2b28c177/docs/v7/replay-changes.csv) moved 39 cases and added nine.

Keep each test name on one line. Record new and moved tests in [replay changes](replay-changes.csv). Leave the previous line empty for a new test. After a complete run passes, update the case index and remove the incorporated rows.

The first browser run flagged 319 of 1,008 comparisons across 19 views. [Control and layout fixes](https://github.com/BradGroux/veritas-kanban/pull/2541) and [Help spacing](https://github.com/BradGroux/veritas-kanban/pull/2542) changed other views too. That review covered 558 changed pairs across 31 views, including the procedure reader and editor. Each pair has a [reason](../../standalone/test/visual-review.js) and a width and theme record. The 0.05% tolerance stayed the same.

The independent replay passed all 1,008 comparisons. The browser checks also passed 1,120 accessibility cases and 1,104 zoom cases. Earlier results below apply only to the versions tested. Both signed Mac distributions still need verification.

## Build 15 on Mac

Apple [notarized the download](https://github.com/BradGroux/veritas-kanban/issues/2211#issuecomment-8130838956). The [private TestFlight installation](https://github.com/BradGroux/veritas-kanban/issues/2211#issuecomment-8130935008) replaced build 14 and matched the submitted revision. [Coding and chat results](PROVIDERS.md#build-15-verification) distinguish this revision from older provider runs. Build 15 ships earlier Help and privacy pages. The updated pages in this tree require a new signed build before they can appear in the offline Help menu.

## Build 12 additions

The [expanded roadmap](../../standalone/ROADMAP.md#build-12-release-requirements) adds 57 criteria across 14 issues to the original 364. Review [each added requirement](build-12-criteria.json) on its GitHub issue and attach the tested revision and results. The older tables below describe the original review. The joint release stays on hold until the replacement passes all applicable checks and Apple approves it.

The final validator checks the added criteria against the live milestone. An unchecked, missing, reordered or edited requirement blocks release. Source preflight checks the inventory only. Document signed results on [#1950](https://github.com/BradGroux/veritas-kanban/issues/1950) using the [package verification procedure](mac-acceptance.md#freeze-the-candidate).

**Publication is on hold.** Track findings in [#2211](https://github.com/BradGroux/veritas-kanban/issues/2211) and release acceptance in [#1950](https://github.com/BradGroux/veritas-kanban/issues/1950). This is an interim review. No final integrated revision has passed acceptance.

See the [delivery review](DELIVERY.md) for every issue, its related PRs and its remaining checks in dependency order.

The [final verification procedure](mac-acceptance.md#freeze-the-candidate) ties the last three decisions to the signed commit and both package hashes. The worksheet preserves the pre-signing review.

## How to read the inventory

The [GitHub inventory](release-inventory.csv) freezes the intake before #2211 at source revision `91cf967ade71`. It covers all 217 records in milestone 24, issues and pull requests numbered 1856 through 2210 except discussion #1857 and older titles or bodies mentioning 7.0. The broad text match includes historical references. There are 415 distinct records, including 469 Markdown checklist lines.

The SHA-256 covers the title, a newline and the body with an empty string for a missing body. Compare against the same GitHub snapshot. Comments and PR discussions can change independently. Related PRs come from explicit issue numbers in PR bodies and PR numbers in issue comments. These are raw text matches. For example, references to #1879 in lint-staged release notes concern that project. Use the filtered [delivery review](DELIVERY.md) for VERITAS issue links.

All 117 milestone PR merge commits are ancestors of the intake revision. All 100 milestone issues reference or are referenced by at least one included PR. Of 364 checklist lines in the milestone, 352 were unchecked at intake. Ninety closed records have unchecked lines. Neither closing an issue nor merging a PR proves the behavior still works. A branch-only row means the head commit is present but GitHub has no merge. The Store listing was on a separate branch.

## What survived the redesign

The [path comparison](release-paths.csv) covers all 202 included merges in the inventory. For each merge, compare the first parent with the merge result. Count added, copied, modified, renamed and type-changed paths. Deleted paths are excluded from this particular comparison. For each resulting file compare its Git blob with the file at the same path in `ce56fbdd`. The test subset uses test and spec filenames plus the test, tests, __tests__ and e2e directories.

Across the 117 milestone PRs, 183 distinct test paths were added or changed. Only one remains at its original path. None of the other 182 had a byte-identical file elsewhere in the comparison tree. In 110 PRs every such test path disappeared. Six had no test paths by this rule. In 69 PRs all the added or changed files disappeared from their original paths. A replacement can still cover the behavior. Verify that by reading and running the replacement test.

The [acceptance worksheet](release-criteria.csv) covers all 100 milestone issues. It retains the 364 original checkbox positions. Five more entries have a zero body line because they had no checkbox. The three substituted examples under #1963, #1959 and #1953 use launch pricing. The original issue and line identify the source. Later corrections, prose requirements and the separate distribution checks still apply.

### GitHub cross-check on December 24

The original 101 milestone issues include the 100 in the worksheet and the [release hold](https://github.com/BradGroux/veritas-kanban/issues/2211). All 364 checkboxes occupy the recorded issue and line. Of those, 361 match the worksheet wording exactly. The other three rows summarize the launch examples. The full requirements still apply.

| Issue | What the test checks |
| --- | --- |
| [#1953](https://github.com/BradGroux/veritas-kanban/issues/1953) line 14 | Case 284 creates a task from a title alone, reviews pricing offline and runs a patch review with two accounts. |
| [#1959](https://github.com/BradGroux/veritas-kanban/issues/1959) line 12 | Cases 61, 62, 191, 192 and 284 cover the starter choices, editable copies, step order, cancellation and saving a private copy before sharing. |
| [#1963](https://github.com/BradGroux/veritas-kanban/issues/1963) line 13 | Case 284 reopens the review after restart. It checks that the rejected result and retry appear in separate decisions. Case 108 checks which failed attempts count for the same task and check. |

At `f042cc20` the 338 verified and 16 rescoped entries linked to 154 distinct GitHub comments. Two more checks passed for [documentation](https://github.com/BradGroux/veritas-kanban/issues/1949#issuecomment-8030046068) and [dependencies](https://github.com/BradGroux/veritas-kanban/issues/1950#issuecomment-8030046561). That snapshot had 340 verified entries and 156 distinct evidence comments. The frozen worksheet now has 349 verified entries and 162 distinct evidence comments across verified and rescoped entries. The counts include the five title-only entries. A working link establishes where to find the evidence. Each result still applies only to its recorded revision.

## Acceptance review of build 7 and subsequent source changes

Source changes after build 7 require fresh signed Mac builds and verification on both distribution channels.

| Review | Checkbox lines | Meaning |
| --- | ---: | --- |
| Supported | 0 | The recorded checks support the requirement on the indicated target. Final integrated acceptance remains open. |
| Rescoped | 16 | [Ten legacy interface and feature requirements](https://github.com/BradGroux/veritas-kanban/issues/2211#issuecomment-8029117481) were retired. The maintainer chose [installed 6.4 with synthetic data](https://github.com/BradGroux/veritas-kanban/issues/1867#issuecomment-8028987729) and [initially deferred Claude Code](https://github.com/BradGroux/veritas-kanban/issues/1918#issuecomment-8028988224). [Build 15](PROVIDERS.md#build-15-verification) later included Claude Code assignments. The Rex exercise below used a different pair. The maintainer deferred human testing in [#1950](https://github.com/BradGroux/veritas-kanban/issues/1950). [Automated results and skipped observations](https://github.com/BradGroux/veritas-kanban/issues/1966#issuecomment-8021189630). |
| Verified | 344 | The linked evidence covers the individual requirement on its recorded revision. |
| Partial | 3 | A related check ran, or an implementation exists, but some conditions still need proof. |
| Open | 0 | Missing evidence, prerequisites or historical review. |
| Mismatch | 0 | The simplified sidebar is the chosen 7.0 design. |
| After publication | 1 | Verify the hosted player under #1950 after publication. |

These counts exclude the five additional records. The counts do not certify distribution readiness. The gate includes the five additional records and allows one hosted check after publication. A row can cite a related passing test while its most important condition remains untested. The [case index](release-cases.csv) identifies each test by file, line, runtime title and revision. A dash means no standalone case is cited. The index mixes browser interactions, HTTP and storage tests, local calculations and controlled provider fixtures. Case 64 substitutes a browser message handler for the native bridge. It cannot establish a live cloud response.

### Scripted journey timings

Case 284 at cd2ebd95 recorded cumulative milliseconds from the same starting point within each run. The clock includes setup, waiting for the server and recording screenshots. Both manifests passed the case 193 integrity checks for 89 files and 12 screenshots each. These are automated observations. Human completion times, confusion and hands-on VoiceOver results remain unmeasured.

| Step | Chrome (ms) | WebKit (ms) |
| --- | ---: | ---: |
| Open personal welcome | 1493 | 1795 |
| Press N, type a title and finish the task | 1705 | 2027 |
| Stop the server and finish the pricing checklist offline | 2272 | 2559 |
| Reload offline and check the same completed task | 2422 | 2644 |
| Open team welcome | 3178 | 3342 |
| Complete a title-only task in the team account | 3372 | 3569 |
| Send pricing work to a reviewer | 5006 | 5150 |
| Approve in a separate profile | 5379 | 5475 |
| Restart after editing the SOP and reopen the approved version | 6116 | 6206 |
| Request changes on the first keyboard fix | 6963 | 6993 |
| Approve the retry and inspect both decisions | 7902 | 8205 |
| Restore the backup and check the original procedure | 9024 | 9532 |

- **Personal board.** A server outage could look like lost work. The task kept its ID and completed state after an offline reload. Enter opened the board and N focused the sole required field. No browser errors or unexpected requests were recorded.
- **Shared pricing.** The author could not approve their own work. The reviewer approved in another profile. After the procedure changed and the server restarted, the task still showed version 1. Escape returned focus to the procedure button.
- **Software change.** A hidden field took focus on both starters at ae93656. The [historical replay](https://github.com/BradGroux/veritas-kanban/issues/2211#issuecomment-8009308686) passed both starters in both engines at ddd8a2a. The walkthrough recorded the failure and retry as separate attempts. Enter expanded each decision without mixing their outputs. The restored backup retained both decisions.

### Missing task controls

[Local Rex checks](https://github.com/BradGroux/veritas-kanban/pull/2331) at `0a4fb292` used two actual app attempts with controlled replies at 320 dark and 1440 light. In each run Chromium opened both task links and verified the IDs. Restarting Rex restored one viewer per original block. The second task still needed approval. Two submissions produced two provider calls. Sign-out and server shutdown removed the viewer processes and sockets. Rex can leave a shell in the tab. See [setup and replay](../../standalone/README.md#rex-monitor-qualification).

The separate [live exercise](../../standalone/test/rex-live.mjs) at `33808053` used Codex app-server and Copilot in separate checkouts. Closing the Codex viewer left both runs intact. The test supplied the attempt IDs. That exercise did not cover Claude Code. Build 15 adds [Claude Code assignments on the Mac](PROVIDERS.md#claude-code). The Rex concurrency check remains separate.

[Pi task review](PROVIDERS.md#enable-local-reviews) runs on the standalone web server on macOS. The [optional Mac action](https://github.com/BradGroux/veritas-kanban/pull/2334) passed a local task review and missing-action fallback in Developer ID revision `8bf8f854`. [Installed TestFlight build 8](https://github.com/BradGroux/veritas-kanban/issues/1917#issuecomment-8039832290) passed both checks. Pi reviews produce text. The [coding assignments](#signed-build-7-at-d2fd32aa) have separate patch and test requirements.

### Repeat the standalone run

Run the full replay after the backlog is complete. Use a clean checkout that matches the current registrations. Install the dependencies and browsers described in the [web instructions](../../standalone/README.md). The full run needs the Rex executable. From the repository root run the following commands.

```sh
cd standalone
export TEST_REX="$(command -v rex)"
test -x "$TEST_REX" || exit 1
node --test --test-timeout=125000 --test-concurrency=3 --test-reporter ../scripts/replay-release-cases.mjs test/*.test.js
```

The reporter rejects missing, skipped, unexpected, repeated and failed tests. When tests move or change, review the corresponding assertions and update the index with a fresh run. Keep evidence from superseded revisions separate. The walkthrough rejected a run when the CSV module changed during capture. A later onboarding worker stalled. All four onboarding cases passed in isolation. Two subsequent full runs with six workers and bounded timeouts passed 295 of 295 cases. The build 7 replay passed all 296 cases at d2fd32aa. The full run passed 306 cases at 24bc9fce. At 07eded2f all 25 affected checks passed, including expanded cases 194 and 195 and new cases 307–310. All 310 cases passed at 87d3edd3, including expanded picker and daily report assertions. The 18 affected session, HTTPS, settings and team cases passed again at 13060295. The three HTTPS cases passed at 50c2a72d after expanding the invitation journey. All eight recovery cases passed at a442d28b, including case 311 for rotated credentials. The maintainer later [chose an installed 6.4 rehearsal with fictional records](https://github.com/BradGroux/veritas-kanban/issues/1867#issuecomment-8028987729) for this check. The combined replay matched and passed all 311 indexed cases at a5b34cf9. All 35 board and drawer cases passed at 585c404d, including new cases 312–314. The role and archive checks at a1ccef06 include case 315. The settings, diagnostics and recurring work tests passed at 95c9adcb. Team controls passed at 385f2571 and all 11 relationship cases passed at 34762a46, including case 316. The complete replay matched all 316 cases at 7fdebae8. All four catalog cases passed at 098fb82e, including case 317. All five helper cases passed at 5fb2f302, including case 318. Case 319 passed at 5993a428. The integrated suite passed all 319 cases at 8fcbd694. Cases 320 and 321 passed with the review fix at 518b00c9. The 17 drawer cases passed at 5d3fc1b6, including all 190 destinations in case 322.

The first 337-case run failed case 266. A search for Check Tailscale matched the new health check alias. Separating that phrase from general search terms fixed the result. The next full replay passed.

At `b3fa0d90`, 351 of 352 cases passed. Case 351 failed when a project picker reopened before the previous dialog received its close event. The regression reproduced two pickers in one browser turn. Reopening now clears the closed dialog. The test also removes membership during the selected project read so an earlier background refresh cannot sign out the user before the click.

At `dc9e348c`, 354 of 355 cases passed. Case 317 failed while reading the reviewer’s task output. Six isolated reruns with additional diagnostics passed. The original cause remains unconfirmed. The reviewer now waits for the project, opens the selected task in the main pane and checks the visible work in Results before approving it.

| Cases passed on this revision | Source commit |
| ---: | --- |
| 321 | `e2d7696f` |
| 322 | `ccf4ae93` |
| 322 | `7410da86` |
| 323 | `f7b8727d` |
| 327 | `16c9ad39` |
| 336 | `dffb4713` |
| 337 | `af1b196f` |
| 342 | `3ce68d9e` |
| 345 | `2863c185` |
| 347 | `f3991cbd` |
| 347 | `436d21ed` |
| 350 | `ded1aefe` |
| 351 | `865772da` |
| 356 | `ae6172f1` |
| 362 | `d38a2e9b` |
| 363 | `8c314938` |
| 364 | `9dd25628` |
| 365 | `dbec3c95` |
| 366–367 | `96d4a504` |
| 368 | `c485139a` |
| 97–100, 320–321 | `bccbeea7` |
| 369 | `785fcdfa` |
| 370 | `9e7411ae` |
| 204–206 | `cc437e93` |
| 184–186, 326 | `4a808d76` |
| 187–189, 327, 335, 373 | `c42878b1` |
| 351, 371 | `84443cab` |
| 80–95, 322, 340–341, 348–350, 364–365, 372 | `5205fcf1` |
| 187–189, 327, 335, 373 | `89d3bd20` |

At `ae6172f1`, all 356 registered tests passed together, including cases 317 and 351. All 104 repository tests and 18 Mac runner tests passed separately. The debug Mac app verified offline storage, backup, server sign-in, WebSocket updates, task links and a task-linked fixture reply. Signed provider runs remain separate.

At `8c314938` all 363 cases passed together. Cases 39, 52, 53, 173 and 258 cover authenticated HTML preview, keyboard board moves, Inbox and mobile chat under the server’s production headers. A clean archive passed frozen installation with lifecycle scripts disabled. The three npm dependency trees passed inspection and audit. Repeat on the integrated release revision.

Both themes passed 1,056 zoom views and 1,072 accessibility audits. All 1,344 contrast follow-ups passed. The focus sweep checks visible controls within the active dialog or page at 200% zoom with reduced motion enabled. Hands-on VoiceOver and participant comparisons were skipped under the maintainer decision in #1950.

Of the 216 unresolved rows at `b30b5817`, 197 have linked verification and 16 have a documented scope decision. Three partial rows remain. The post-publication check sits outside this group.

Cases 299–306 cover enrollment interruption, audit failure, operator recovery and simultaneous sign-out and reset. Case 204 forces the signed-in browser to reconnect through the local HTTPS proxy. The server now reports the bound loopback port. Each disposable test server can request a free port directly and reuse it after restart. Case 284 adds publication and completion of a launch briefing from a blank SOP. Cases 297 and 298 advance each session deadline independently in a disposable database and check the sign-in message and reconnect behavior in an idle browser. Case 296 restores an empty filtered List after reload, checks each persisted field, resets with the keyboard and checks a second account in the same browser.

[Pi host checks](PROVIDERS.md#what-the-local-pi-runner-can-do) at `0ec52a26` passed 14 installed-client scenarios. The five additional local runner checks covered success, error, cancellation, tool denial and a real on-device reply. The host can save a reviewed reply once. The test supplied approval and verified the exact contents. At `8b1ed8d2`, [five additional Chromium checks](https://github.com/BradGroux/veritas-kanban/pull/2330) covered the same outcomes from task chat. A reload preserved the active attempt and cancellation ended it after one provider call. At `c42878b1`, all [21 Pi qualification scenarios](https://github.com/BradGroux/veritas-kanban/pull/2332) passed, including the unprepared checkout and the production policy fixture. Both signed channels subsequently passed the Mac review and missing-action checks.

### Signed build 8 at f042cc20

The notarized download and installed private TestFlight app passed live cloud chat and [ten coding assignments each](https://github.com/BradGroux/veritas-kanban/issues/2207#issuecomment-8039992908). Nine clients used the matching action. Standalone Buzz required the separate action at `913f7183`. The [project icon correction](https://github.com/BradGroux/veritas-kanban/issues/2211#issuecomment-8040228734) followed at `f4c10a46`. Rebuild both packages and regenerate the captures from the final revision before sign-off.

### Remaining work from the 78-check review

The 78 original IDs at `d894e432` reconcile to 59 verified requirements, 16 scope changes and 3 unresolved requirements. The [worksheet](release-criteria.csv) records each result. The table lists issue numbers followed by the original checkbox line numbers. A zero identifies an issue tracked by title.

| Work remaining | Issue and lines | Count |
| --- | --- | ---: |
| Verify final packages, distribution and release evidence | #1950 (13–15) | 3 |

### Integrated review at 601f458c

The merge tree matches build 9 at `9d0a504d`. [Both installed channels](https://github.com/BradGroux/veritas-kanban/issues/1950#issuecomment-8042378689) passed all ten coding routes and live chat. The [dependency review](https://github.com/BradGroux/veritas-kanban/issues/1875#issuecomment-8042467718) covers the clean install and all three audits. The [first rollback rehearsal](https://github.com/BradGroux/veritas-kanban/issues/1950#issuecomment-8042481978) restored the task but missed the New Task form on the last launch. The complete repeat passed. The rehearsal now waits up to five seconds for the form after sending the shortcut once.

All seven [hosted HTML files and twelve videos](https://github.com/BradGroux/veritas-kanban/issues/1949#issuecomment-8042429900) matched the merged files. Chrome played each video to the end. Actions was disabled again after this check. The [milestone review](https://github.com/BradGroux/veritas-kanban/issues/1952#issuecomment-8042468055) reconciled all 101 issues. Final validation still requires signed artifacts matching the candidate revision.

[Signed download rollback](https://github.com/BradGroux/veritas-kanban/issues/1950#issuecomment-8030164493) passed between 7.0 builds 7 and 8. Both notarized apps restored the rehearsal task and its appearance after upgrade, rollback and a second upgrade. [Store continuity](https://github.com/BradGroux/veritas-kanban/issues/1950#issuecomment-8039865258) passed from download 7 to TestFlight 8 to download 8 and back to TestFlight 8.

[Mac window routing #2343](https://github.com/BradGroux/veritas-kanban/pull/2343) at `fd25dfed` passed a two-window debug exercise with an unsent personal draft and a signed-in local server. The Developer ID rehearsal checked both personal board links on loopback. The [private team check on both build 8 channels](https://github.com/BradGroux/veritas-kanban/issues/1900#issuecomment-8040161024) followed.

[Mac Settings #2344](https://github.com/BradGroux/veritas-kanban/pull/2344) at `fe6602f8` passed the delayed dialog exercise twice on Developer ID. The test uses a fictional key and cancels before dispatch. Live provider delivery and the TestFlight build remain separate checks.

At `03c6045b`, the installed 6.4 Mac exporter and the pinned 6.4 container each passed the [attachment rehearsal](../MIGRATION.md#rehearse-with-the-installed-mac-exporter) in Chrome and WebKit. Each run checked both an offline personal board and a disposable shared workspace. Two files with identical display names and distinct bytes retained their task associations through reload and shared recovery. At `d38f43aa`, the installed 6.4 app populated a synthetic workspace. Both browser runs matched all 147 files in an independent restore before the installed service reopened it and re-exported all 40 tables. No production database was accessed.

At `e6e50d03`, both locally signed Mac packages passed signature checks. The apps contained identical resources and matching executable UUIDs for arm64 and x86_64. The Developer ID app passed all 144 WebKit checks across two appearances and two window sizes. Project restoration, team access removal, Keychain storage and the Pi workflow with a simulated model passed. With a fictional task, OpenAI returned two replies. Both persisted, the task stayed unchanged and the cancellation and disconnect checks passed.

These local packages reuse build number 7. The installed TestFlight build 7 still contains `d2fd32aa`. The newer revision needs a fresh build number, Developer ID notarization and stapling, receipt-backed Store tests and live provider verification on the final packages.

At `2cb8d39e`, the strict reporter matched and passed all 378 standalone cases with Rex enabled. [Case 378](../../standalone/test/cloud-chat.test.js#L68) checks the total and open task counts separately in Chat. It covers empty, single, completed, mixed and multiple open tasks. The browser test runs independently of the live Mac provider checks.

At `c2707f02`, all 377 registered cases passed together with Rex enabled. The previous run at `7d259d45` passed 375 of 376. Case 297 returned to sign-in with no further frames or reconnects, but Playwright did not observe the socket close. Setup saved preferences in the same page, which could trigger a competing refresh. [Cases 297 and 298](https://github.com/BradGroux/veritas-kanban/pull/2354) now use a new page with the same login cookie. Both require a single navigation, browser close code 4401, closed state and Playwright closure. Both passed separately on Node 24 and 26.

[Case 377](https://github.com/BradGroux/veritas-kanban/pull/2355) confirmed one team plan concurrently from two workers. Only one owner, one setup audit record and one usable key resulted. Reusing the key failed. Separate pairs of local `vk operator` processes on Node 24 and 26 also preserved the first key on retry. The target host still needs a rehearsal.

[Workflow links #2352](https://github.com/BradGroux/veritas-kanban/pull/2352) at `f9d93d8d` passed 50 focused tests. Cases 375 and 376 followed each #1955 destination at 320 and 1440 pixels. Cases 92 and 93 opened an earlier review through Activity and confirmed its original evidence. Case 168 checked Automation visibility across all nine modes. The bundled Mac HTML also passed offline WebKit navigation from Library to Automation and from Activity to Decisions, including reload, at 320, 390, 640, 768, 1040 and 1440 pixels in both themes. Signed app verification remains separate. The broader sidebar requirements remain under #1884.

[Bookmarks #2351](https://github.com/BradGroux/veritas-kanban/pull/2351) restored 119 missing section targets in six files at `fd07203d`. Run `node scripts/check-64-bookmarks.mjs` with the `v6.4.0` tag available. All 299 inline section references across the 220 original Markdown files resolved. Chrome and WebKit each reached the intended section on all 119 local Pandoc GFM targets. [GitHub rendering](https://github.com/BradGroux/veritas-kanban/issues/1949#issuecomment-8027391182) at `v6.4.0` and `7d259d45` returned exactly one matching ID or named anchor for all 272 distinct destinations across 26 files. All 112 guide links also pointed to the original tagged sections. Pages reported `e92d389f` during that check. Verify the deployed revision after publication.

All 374 registered cases passed together at `c9c3a369` with Rex enabled. The previous run timed out in case 27 waiting for a second dispatch. A separate reproduction showed a theme save in the requesting browser could take keyboard focus away from the holder's decision. [Handoff #2350](https://github.com/BradGroux/veritas-kanban/pull/2350) preserves that focus for the same task, session, request and action. All 24 admission checks passed, including neutral focus on a replacement request and private delivery after restart.

At `615b5d52`, case 374 checked every field in 40 database export tables and both scoped exports. It rejected each of 108 same-count changes, missing or repeated workspaces and all three SQLite sidecar types. The [source comparison](../MIGRATION.md#compare-the-exports-with-the-source) also ran against the installed Mac and pinned container exporters. Both passed the original and restored comparisons in Chromium and WebKit with fictional data. A production restore still needs authorization and separate checks of files and records outside the export.

At `db7dbe8a` all 373 registered cases passed. [Recovery #2340](https://github.com/BradGroux/veritas-kanban/pull/2340) checks the committed workspace before startup. Case 363 caught all eight simulated failures. The installed Mac and container versions of 6.4 both passed export, rollback and import into personal and team boards. The 7.0 Compose rehearsal recovered a task on a new volume and checked it again on the original volume after rollback. The 2-, 10- and 25-client checks passed. All of these tests used fictional data. The maintainer approved the installed synthetic rehearsal for #1867.

At `644df4c9` all 373 registered cases passed after correcting five gate test locations. All four frozen installs and 142 repository and runner checks passed. The three npm audits had zero findings. [Replay evidence](https://github.com/BradGroux/veritas-kanban/pull/2330#issuecomment-8024562761).

At `81f1606b` all 373 standalone cases passed together. At `9155ce07` all 24 board checks and 120 repository tests passed. Cases 52 and 53 now hold the workspace response to check the loading message.

The Developer ID app passed all 855 resolver checks at `d825128e`. At `0e283628` the [Mac rehearsals](../../mac/README.md#build-and-check) covered four launches and two disposable team sessions. The first history check assumed a team permissions panel on a personal board. Opening General exercised back and forward on a page available locally. In team chat, a remote archive left the task open because the chat panel prevented refresh. Case 261 reproduced the bug. After the fix the archived room closed, the adjacent draft survived and revocation returned the user to sign-in. The server confirmed one message after retry. The release build and TestFlight receipt still require separate checks.

All 24 board cases passed at `84632fa6`. The Developer ID app at `060a146b` passed the native capture matrix. At `29337f20` a fourth launch opened a legacy task link from Home. Both were local rehearsals. All 373 cases passed at `32789d93` and all 120 repository tests passed at `071963cb`.

All 373 registered cases passed together at `0faf96c3`. The [private browser matrix](#private-browser-acceptance) tracks the subsequent 21 focused checks at `95c95673`.

At `5205fcf1` all 372 cases passed together with three workers. All 120 repository tests passed. The additional expanded browser run covered 1,710 links. The debug Mac app checked 855 native links. The [comparison](JOURNEYS.md#compare-task-navigation-with-64) lists every destination, including the corrected Changes link. Case 372 checked the downloaded patch against the source bytes.

At `84443cab` all 371 registered cases passed together with three workers. In the preceding 369-case run, case 351 timed out waiting for the destination after a role change. Cases 351 and 371 now exercise both orderings. A background refresh with the picker open reloads the workspace before selection. A role change during selection rechecks the destination with the new role.

Case 97 accepts live drafts on a Mac with Apple Intelligence available. From `standalone`, run `VK_MODEL_REVIEW=1 node --test test/gates.test.js`. The opt-in run fails if the local model is unavailable. The default run uses fixed text. Both paths verify that an activity entry cannot approve a task through either HTTP writer. The reviewer decision is scripted.

The full replay of the app at `c485139a` matched and passed cases 1–368 using three workers. The first run with five workers passed 367 and failed to launch Chrome for case 334. All six personal-workspace cases passed separately before the complete rerun. The new cases cover empty List commands, cross-project agent activity and overdue handoff dates. The provider supplied a controlled response. Signed distribution and live provider results remain separate.

The full replay at `dbec3c95` passed 365 registered cases. The additional repository and Mac runner suites passed 118 and 18 tests respectively. The debug native handler resolved all 855 combinations of presets, modes and optional tabs. This run preceded the historical-event message, which case 365 verifies on both web paths. The two signed build 7 clients predate these changes. Both require fresh verification on the integrated revision.

### Changes found by checking individual requirements

- **List order, #1937.** The original five column sorts omitted Blocked first and Due soon. The new controls include Original order. The tests compare tasks before and after sorting, restore two distinct user choices, and clear a blocker from a second tab while the row has focus.
- **Imports, #1943 and #1944.** The original browser test undid only the Jira batch. Separate offline Linear and GitHub cases check source IDs, repeated previews, selective archive and duplicate counts after reload. The quoted Jira fixture now includes Unicode.
- **Getting started, #1885.** The old test rejected creator credit. The new welcome page includes the credit and exposes one wordmark through the sidebar, header or guide. Keyboard checks open About and verify all six link targets in both appearances.
- **Command search, #1884.** Home opens My work, Playbooks opens Library SOPs, Activity opens Inbox and Team workspaces opens the workspace picker. The maintainer later revised the sidebar requirements. See #1884 lines 12 and 14 in the [worksheet](release-criteria.csv).

The eight standalone suites with a WebKit option passed 62 checks across Chrome and WebKit. Those tests overlap the 296-case run. For the additional overdue check, open VK-133 in a second tab using the board test fixture. Clear the blocker and check off both steps. In the first tab, confirm the card shows Ready for review and Overdue. Complete in the other tab, then check for Completed and the absence of both Overdue and the danger style on the date. Reopen, confirm both the next step and warning return, then repeat in Compact. Both engines passed this sequence.

### Mac checks after build 7

The [Keychain rehearsal](https://github.com/BradGroux/veritas-kanban/pull/2339) used fictional values across four separate launches each in debug and Developer ID at `2b826cbe`. [Settings checks](https://github.com/BradGroux/veritas-kanban/pull/2342) exercised opt-in persistence, cancellation, removal, WebKit reload, preview and disconnect. In the [live Developer ID exercise](https://github.com/BradGroux/veritas-kanban/pull/2346) at `72b787f9`, two OpenAI replies appeared in saved chat. Reopening required approval again. Cancellation left the task and reply count unchanged. The live key was session-only in the app.

[Window switching](https://github.com/BradGroux/veritas-kanban/pull/2343) preserved a personal draft and a separate server task in debug. Both links worked in Developer ID on loopback. [Both signed build 8 apps](https://github.com/BradGroux/veritas-kanban/issues/1900#issuecomment-8040161024) switched between the personal and private team windows with separate sign-ins. The team project remained isolated and SQLite showed no new projects or tasks.

### Signed build 7 at d2fd32aa

All 100 issues in the original milestone inventory matched the GitHub title and body hashes. The later tracking issue is #2211. The build 7 replay matched 296 cases, the additional browser run passed 62 tests and 102 tooling tests passed. The test added at 205c147d held a draft across recovery without changing application code.

Apple accepted the Developer ID build for notarization. Gatekeeper accepted the stapled app. We repeated every native scenario after stapling. All 144 passed, and the validator accepted both packages and the native and media evidence together. Acceptance review still blocked publication. A new commit or new package needs fresh evidence.

| Artifact | SHA-256 |
| --- | --- |
| Direct ZIP | `44ae59185cc074c30d712548f51056e960e4568b038f57e087ab5adbddfe470a` |
| Store PKG | `91588565f0c6e1442a3b42ae6f85a9ce344113cd2bc856627015b058059242c8` |
| Stapled app using the native report digest algorithm | `7cbc0ed9a57c54498be2e8506b8b93e40b7e9b053203dcffd1b2cb90a9cd8948` |

The [signed upgrade checks](https://github.com/BradGroux/veritas-kanban/issues/2130#issuecomment-8008249854) reopened a saved rehearsal task from two Developer ID build 6 revisions and the installed TestFlight build 6 in Developer ID build 7. Each run used a different appearance in the destination before opening the source task.

At that time, all eleven [coding routes](PROVIDERS.md#coding-clients) ran on both Developer ID and receipt-backed TestFlight build 7. On each build, nine produced a patch and passing test log. Claude Code lacked a signed-in account and Buzz Agent disconnected. See the [later signed results](PROVIDERS.md#build-15-verification) for what changed after build 7.

[Apple processed build 7](https://github.com/BradGroux/veritas-kanban/issues/2130#issuecomment-8009198726) and the internal group had one tester after assignment. [Package and receipt checks](https://github.com/BradGroux/veritas-kanban/issues/2130#issuecomment-8009242153) resolved the two additional installer records, #2194 and #2196. The installed TestFlight client and notarized app share revision d2fd32aa. The isolated task and saved appearance survived the upgrade from direct build 6 to TestFlight 7, then a switch to direct 7 and back to TestFlight 7. Keep the direct download and tap private.

### Earlier distribution rehearsal at f53187b5

The direct and Store builds used build number 6 locally. They differ from the earlier build 6 in TestFlight. Do not upload these packages or use the earlier receipt to certify them. Build the integrated revision with a new number.

A clean source archive passed the root frozen pnpm install, npm ci, dependency tree checks and npm audit in standalone, mac and mac/runner. All three audits reported zero advisories. This checks the selected trees on Apple silicon. Recheck the final revision and historical alert resolutions.

Apple accepted the direct build for notarization. Stapling changed the digest, so the second rehearsal repeated all 36 scenarios in both appearances at both sizes. All 144 passed. The combined validator accepted the matching native and media reports and checked the two packages, including installer readability and architecture UUIDs. The acceptance review blocked release with 368 unsigned records. No Store runtime result follows from an installer check.

| Local artifact | SHA-256 |
| --- | --- |
| Direct ZIP | `faa0f0f6fb13a89d98c4d58e9c9df93d6b7e8ffc97c6c8ca49d579774fb7e067` |
| Store PKG | `22a99226bb26bdce098050656f2d5cf88c6253c7a7d75d7bef5014bcb182293b` |
| Stapled app using the native report digest algorithm | `aabe37053fe6b0a43fc25cb04403909ca65fa7da9de223a556f66d2b1a592392` |

An isolated upgrade rehearsal preserved a task and its history from the previous build 6 client. The receiving app was a debug build. The file picker, new Store receipt and installed upgrade paths still require verification.

### Release decision

The 7.0 validator checks the frozen issue numbers, line numbers and requirement text. Source preflight checks the worksheet structure only. Full validation rejects unresolved rows, including locally supported rows awaiting integrated review. Record **Verified** with an evidence reference or **Rescoped** with a maintainer decision. The note links to the corresponding GitHub issue or PR comment. A single review can cover multiple rows. The validator checks the reference format. Reviewers still need to check the linked evidence. Only the hosted media check can wait until publication.

## Release notes and limits of evidence

| Claim in the [release notes](../releases/v7.0.0.md) | Evidence to reproduce | Outstanding acceptance |
| --- | --- | --- |
| Plan a brief and review a proposed change | [Brief checks](../../standalone/test/brief.test.js) | Check who can accept the edition and apply it. Track unaided reader trials separately in #2509. |
| Prepare a guide and record a demo | [Guide drafts](../../standalone/test/guide-draft.test.js), [recording and recovery](../../standalone/test/demo-runner.test.js) | Verify playback, captions and recovery on both installed builds. |
| Preview a workflow and connect a local caller | [Automation](../../standalone/test/automation.test.js), [Connection checks](../../standalone/test/connection-host.test.js) | Confirm permissions and receipts locally. External service trials remain in #2537. |
| Title-only task, owner, due date and checklist | [Walkthrough](../../standalone/test/walkthrough.test.js), [journeys](JOURNEYS.md) | Repeat on each installed final build. |
| Offline personal work, separate browser profiles and team backups | [Personal board](../../standalone/test/personal.test.js), [backup](../../standalone/test/personal-backup.test.js), [transfer](../../standalone/test/transfer.test.js) | Restore on a clean Mac and verify device boundaries. |
| Mac and browser share a team workspace | [Team setup](../TEAM-BROWSER.md) and Mac server smoke test | Test invitation, sign-in, concurrent edits and revocation on the real private network. Loopback is insufficient. |
| Calendar, individual subtask owners, independent and competing edits | [Task history](../../standalone/test/history.test.js), [reconciliation](../../standalone/test/reconcile.test.js), [team tests](../../standalone/test/team.test.js) | Check the installed clients together and retain before and after revisions. |
| SOPs, work products and review tied to a revision | [Playbooks](../../standalone/test/playbooks.test.js) and the two-profile walkthrough | Compare the original approval, returned revision and restored history on the integrated version. |
| Coding assignments, separate checkout, patch and tests | [Provider matrix](PROVIDERS.md), `node --test mac/runner/*.test.mjs` | Install the user action from scratch. Run every client in both channels. Record the client, model, original tree, patch, result and cancellation. Never count multiple Codex interfaces as independent providers. |
| Chat, charges, optional Keychain and skill export | [Chat contract](../../standalone/test/cloud-chat.test.js), [Library](../../standalone/test/library.test.js), [Mac verification](mac-acceptance.md) | Exercise setup, refusal, changed context, opt-in follow-ups, disconnect and restart on both signed builds. Build 6 predates the change. |
| 6.4 coexistence, export, import, reconciliation and rollback | [Runbook](../MIGRATION.md), [upgrade evidence](UPGRADE-AUDIT.md) | The installed exporter rehearsal uses fictional records and browser destinations. Test native file pickers, cancellation, repeated import, recovery and every unmapped entity separately. |

## Visual and media checks

The earlier f53187b5 launch pricing run compared 56 screens at nine widths in both themes. Of 1,008 comparisons, 316 matched exactly and 48 were within tolerance. Another 540 differed on screens the test already excludes from pixel failures. Review those separately. Backlog, Archive, Dashboard, About and the demo list each failed all 18 comparisons. The welcome page failed 14 more, bringing the total to 104. Keep the original prototype unchanged. A functional change needs its own recorded design decision and regression coverage.

The [per-screen comparison](visual-comparison.csv) also counts differences in browser text and controls across every case. A second pass compared body text as a multiset of lines and the ordered list of visible button, input, select and textarea elements, including their labels and disabled state. The 54 project failures add Calendar, 18 About failures add version history, and 18 demo failures change the example name and purpose. This explains the text changes only. Pixel equality cannot establish keyboard or screen reader parity. The welcome screen now includes creator credit. Its text and control lists differed in all 18 cases, including four within pixel tolerance. Across the matrix, 648 text comparisons and 848 control comparisons differed. Inspect those separately from pixel changes.

### Rechecking all 1,008 comparisons at f2588ce6

The [case-by-case log](visual-review.csv) links every original result to a fresh browser capture by width, theme and screen. We checked all 104 failures and 540 excluded differences plus the four other welcome variants. The 36 [screen descriptions](https://github.com/BradGroux/veritas-kanban/blob/f2588ce6b1e5ad35904f83c9fb6d02289fa39571/standalone/test/visual-review.js) explain the changes. The original prototype is untouched. No product feature was removed to reproduce an obsolete screen.

The original gallery was reviewed in contact sheets alongside text and control comparisons. A browser pass across the matrix found no horizontal page overflow, out-of-bounds controls without a scroll container, or unexpected button content overflow. These checks cannot establish visual quality at every zoom level or validate assistive technology.

The repeated capture fixes the clock, locale, time zone and fictional member ID. Two phone cases exceeded the budget when the comparison charged 64 pixels per changed tile. Smaller tiles at widths through 768 reduce overcounting. The 0.05% limit stays the same. Independent replay accepted all 648 recorded pairs. Regression tests deliberately changed and removed a feature and altered a previously unchanged region. Each mutation exceeded the limit.

The fresh full run had 315 exact matches. 602 exceeded the raw prototype tolerance. All 1,008 passed the [current comparison](../../standalone/test/visual.js) with zero whole-screen exclusions. Every changed tile counts at its full area against the budget. Use the [reproduction instructions](../../standalone/README.md#verification) to inspect the paired images. This is an engineering assessment on Chrome for macOS, with separate final design approval and signed-app testing outstanding.

The [flat icon fix](https://github.com/BradGroux/veritas-kanban/issues/2211#issuecomment-8040228734) removed the shadow and centered the glyph. Comparing every view against `913f7183` located 1,328 changed project icons in 648 views. The control also failed all 36 Activity and Library Actions comparisons. Removing just the two links added in `f9d93d8d` in a disposable copy restored all 36. We kept both links, updated their visual records and limited other record changes to tiles touching the icons. A fresh replay passed all 1,008 comparisons at the original tolerance. All 1,056 zoom checks passed with checks for icon edges on all four sides.

The [sidebar comparison](sidebar-review.csv) covers every route, width and theme on `c75d46b1`. Against the previous app images, 353 were identical, seven differed only along rounded edges and 648 exceeded the prototype comparison budget. I grouped all 655 changes by position and exact before and after pixel values and inspected all 42 distinct changes. Board Chat moves Library and the following sidebar rows down. Project symbols replace swatches or initials and leave less room for long titles in narrow headers.

Removing project symbols from a disposable copy left 560 failures. Removing the Board Chat sidebar entry too left one. The 390-pixel light task image matched the app capture exactly, but 32 pixels changed in the prototype, accounting for 208 pixels of tile area. The fixed-reference control column compares every control image with the first run’s prototype images. All 1,008 passed. Of the original 648 maps, 200 stayed unchanged and 448 changed. Another 200 cover desktop sidebars. A fresh independent replay with the original prototype and budget passed all 1,008. The inventory also passed 1,072 accessibility checks including 1,344 contrast follow-ups and 1,056 zoom checks. [#1948 line 14](https://github.com/BradGroux/veritas-kanban/issues/1948#issuecomment-8023875060) retains the VoiceOver deferral.

[Case 96 at 99cc2323](https://github.com/BradGroux/veritas-kanban/issues/1949#issuecomment-8025377313) checked the homepage, demo gallery, Mac support, privacy and 404 pages in light and dark mode at 320, 390, 640, 768, 1040 and 1440 pixels. No automated accessibility violations or horizontal overflow remained. All 12 clips have video only. Each player names its written alternative through `aria-describedby`. Manual assistive technology review remains separate.

The demo gallery test plays each local movie through the end. The media inventory records hashes for the docs, site, support links, embedded help, CLI, standalone examples, independent client, licenses and all tracked Markdown, MDX, reStructuredText, HTML, SVG, ICO and ICNS files. It also hashes and decodes tracked PNG, JPEG, WebP, GIF, WebM, MOV and MP4 files across the repository. These checks cannot certify editorial accuracy, provenance or production playback. Review the recordings against the release build and separately check the hosted player after publication.

## Private browser acceptance

The [original design](https://github.com/BradGroux/veritas-kanban/blob/2bdb234d/docs/architecture/REMOTE-BROWSER-PASSWORD-SESSIONS.md) defines ten scenarios. The numbers below refer to the [case register](release-cases.csv). See the [decision on retired device grants and edit shares](https://github.com/BradGroux/veritas-kanban/issues/2211#issuecomment-8029117481). Keep remote activation on hold.

| Scenario | Evidence on the redesigned app | What remains |
| --- | --- | --- |
| 1. Proxy and login | 3, 204 and 356 cover disabled mode, forwarding rules and a loopback TLS proxy with real browser saves. | [Chrome on a second Mac](https://github.com/BradGroux/veritas-kanban/issues/1883#issuecomment-8040228102) signed in, received a live task and signed out. Reload still required login. The server counts attempts per account and installation. The design assumed two proxy topologies and client IP attribution. |
| 2. Session lifetime | 2, 3, 5, 204, 297–298 and 305 cover rotation, cookie flags, restart, both deadlines, logout and reset. | [Trusted HTTPS on the host](https://github.com/BradGroux/veritas-kanban/issues/1883#issuecomment-8040089054) passed rotation, restart and logout. Both forced deadlines closed quiet sockets. |
| 3. Account changes | 2, 4, 7, 305–306 and 315 cover competing recoveries, password changes, removal, role transitions and live connections. | 305 also checks an operator reset while login is pending. One workspace runs per server. Workspace archival has no equivalent. |
| 4. Workspace boundaries | 3 tests HTTP and socket isolation across two stores. 5 checks browser ownership. 204 checks local operations under all five team roles. | 204 checks reads, writes and live subscription attempts using a second workspace ID for all five roles. |
| 5. Request origin | 3 and 204 check foreign origins, login, sibling sites, logout and local-only operations. | 3 also checks a missing socket origin and mixed credentials. The replacement uses exact origin and account binding on writes. |
| 6. Revocation in flight | 4, 7, 19, 297–298 and 330 cover quiet sockets, the next revision, queued dispatch and pending chat. | 205 checks removal while login, invitation acceptance, recovery and password rotation are pending. All four requests failed, the old session expired and no new cookie was delivered. The same four operations failed at the storage layer on the private host after revocation. |
| 7. Previous identities | 7, 266 and 356 check token invalidation, settings and retired credentials. | Re-enroll people and issue fresh credentials. Keep previous pairing records offline. See [original tables](ENTITIES.md). |
| 8. Restore | 228–231, 306, 311 and 363 cover snapshots, interrupted upgrade and restored access. | Installed 6.4 synthetic recovery passed at `d38f43aa` on Chrome and WebKit. |
| 9. Enrollment | 205–206, 230, 299–304, 360 and 377 cover reserved identities, failed commits, audit rollback, recovery and dry runs. | Concurrent enrollment over Serve produced one winner. Reuse of a removed identity failed. |
| 10. External links | 204 follows a link from a second site after the proxy restarts, reads the same workspace and checks the revoked profile. 3 checks foreign socket origin. | Chrome reopened the external link over trusted HTTPS after route restoration. |

To repeat the local route rollback, run `node --test test/private-https.test.js` from `standalone`. Case 204 withdraws the temporary listener, checks that Chrome loses access while the local sign-in endpoint still responds, then restores the same port. At `4c6cb59d`, Chrome resolves the test hostname to loopback. The certificate exception applies only to the public key generated for this run. A replacement listener with the same hostname and port but a different key received zero HTTP requests. Chrome rejected its certificate while the original session cookie was still present. After the original proxy returned, the active user reopened the board from a link and the revoked user saw sign-in. Verify normal certificate trust separately on the deployment host. No Tailscale setting changes.

## Before sign-off

1. Reconcile each acceptance criterion with its implementation, direct test result and any explicit scope decision. Keep unsupported or untested work open. Retain private logs outside the repository.
2. Integrate the reviewed PRs, freeze the source and repeat dependency, migration, accessibility, visual, provider, signing, clean-install and upgrade checks. Bind evidence to the exact revision and package hashes.
3. Verify Homebrew, notarization, TestFlight, privacy disclosures, review access, Store approval and rollback. Follow the [Mac acceptance procedure](mac-acceptance.md). Keep hosted Actions disabled.
4. Record human pilot comparisons and hands-on VoiceOver as deferred under #1950. Keep post-publication tag, tap, download and hosted playback checks separate.

## After authorized publication

Use a clean checkout of the approved revision. Record the results in [#1950](https://github.com/BradGroux/veritas-kanban/issues/1950) and link them from [#2372](https://github.com/BradGroux/veritas-kanban/issues/2372). Stop on any mismatch and identify the affected channel.

1. Run `node scripts/validate-release.mjs --source-only --github` to check the public tag, stable release status and release notes. Download `VERITAS-7.0.0-mac.zip` from the release into a fresh directory. Compare `shasum -a 256 VERITAS-7.0.0-mac.zip` with the approved ZIP hash in #1950 and any published checksum. Verify the extracted app’s signature and source revision before launching it.
2. Repeat the [Homebrew installation check](../../mac/README.md#check-the-staged-homebrew-cask) from the published tap. On a separate Mac profile, install from the Mac App Store and compare the version, build, signing identity and receipt with the Apple approval record. The Store download has its own identity.
3. Follow the [web setup instructions](../../standalone/README.md) from the published tag, including the [Compose path](CONTAINERS.md). Verify the reported version, a clean start and reopening saved work after a restart.
4. Run `node scripts/check-public-docs.mjs --list-links` from the approved checkout. It checks local files and lists each distinct GitHub file or raw asset URL for `main` and `v7.0.0`. Open each URL after publication. Compare the raw social preview image with the approved screenshot. Include the launch and round links on both landing pages and all seven tagged links in the [release notes](../releases/v7.0.0.md). Check the destination headings, including ChatGPT and launch.
5. Record the Pages revision and compare the hosted video hash, player source and social preview with the approved media. Play the public demo to the end and record its duration and any errors.

## Engineering results before integration

The launch-pricing changes in `ce56fbdd` passed 291 standalone tests on the second full run. The first run exposed the old gallery references and two navigation tests that depended on a particular task title. The separate Pi fixture still sent the previous scenario in two streamed fragments. After correcting that fixture, all four Pi 1.10.0 loopback cases passed. The additional run of every suite with a WebKit option passed 58 tests across Chromium and WebKit 27.2. These counts overlap.

| Check | Observed result | Boundary |
| --- | --- | --- |
| Source preflight | The standalone flag now passes. Full validation still rejects missing packages. | No release approval |
| Runner, release, native and media tests | 94 passed | Includes synthetic fixtures |
| Accessibility and zoom | 1,072 automated accessibility cases and 1,056 zoom cases with no reported failures | Human VoiceOver deferred |
| Docker | Persistence, restore and rollback passed on a disposable Compose project | Local Colima |
| 6.4 export | Installed Mac exporter and Docker image built from the 6.4.0 tag each passed export, rollback and both browser imports | Fictional data, no native import sheet |
| Mac debug | Server smoke, offline persistence, on-device response, cancellation, consent boundaries and isolated Keychain save, replace and removal passed | Later [Developer ID relaunch checks](#mac-checks-after-build-7) passed. Final builds pending |
| Action installation | Installed into fresh home directories with real npm. An invalid reinstall preserved the action checksum and removed the staged directory. | Existing host with Node and Git. Clean account checks remain open |

### Installed action checks

An action started with Node 24.24.0 ran its child checks under Homebrew Node 26.15.0. The [runner regression](../../mac/runner/runner.test.mjs) now checks the executable used by the provider subprocess, `node --test` and `npm test`. All 22 runner tests passed separately on both versions. A fresh temporary home with a real npm installation and a controlled CLI fixture ran the installed action and both order-total tests under Node 24.24.0. This verifies runtime selection. A fresh macOS account still needs its own installation check.

On December 24, 2026, the [updated action](https://github.com/BradGroux/veritas-kanban/pull/2348) at `24a810b6` passed nine of eleven live routes on Node 24.24.0 through the [installed action test](PROVIDERS.md#updating-and-checking-the-installed-action). Codex CLI, SDK and app server, Copilot, Grok Build, OpenClaw, Buzz Desktop and custom ACP each returned a patch that applied to the original revision and passed both tests. Custom ACP used Buzz Desktop’s Goose with Codex. OpenClaw used the isolated Codex plugin with `openai/gpt-6-astra`. Hermes v2026.9.24 also passed through Copilot ACP when the test wrapper allowed writes to the exact absolute path of the disposable implementation file. These routes share backends.

Two routes failed in that run. Claude Code 2.1.357 reported no login. [Signed assignments later passed on both channels](PROVIDERS.md#build-15-verification). Buzz Agent built from block/buzz revision `710ed9fff57878a1d69f809b80a6ee0416c53fc4` exited without configured credentials. These are installed action results on a configured host. Repeat the assignments from each signed app, including confirmation and attachment checks.

### Local capacity rehearsal

Run `node test/capacity.js` from `standalone/`. The [build 7 capacity run](https://github.com/BradGroux/veritas-kanban/issues/1910#issuecomment-8007864523) at `d2fd32aa` used Node 26.15.0 on Apple M5 with ten cores and 32 GiB. The table shows that run. The [later recovery test](https://github.com/BradGroux/veritas-kanban/issues/1910#issuecomment-8007897655) also held a draft across backup and restore. The configured limits in milliseconds were 500 for reads, 750 for writes, 1,500 for lag and 3,000 for reconnection. The test preserves two decision records per tier, retires approvals when reviewers lose access and exercises a competing review, restart, stale writes and role demotion. Each tier reported zero lost or duplicate operations and zero unexpected denials.

| Clients | Unique writes | Read p95 (ms) | Write p95 (ms) | Max lag (ms) | Reconnect (ms) |
| --- | --- | --- | --- | --- | --- |
| 2 | 10 | 6 | 10 | 11 | 997 |
| 10 | 50 | 5 | 14 | 16 | 998 |
| 25 | 125 | 18 | 58 | 72 | 1001 |

The run against e0cd1886 also interrupted enrollment after key delivery. Each retry found one owner and one audit event. Each delivered key worked once. The largest local tier exercised 25 clients. Deployment latency, hardware, datasets and network conditions can differ.

## Evidence by review pass

See [the individual requirements](release-criteria.csv) for test cases, limitations and issue comments.

- [Two import checks](https://github.com/BradGroux/veritas-kanban/pull/2229)
- [Three presence checks](https://github.com/BradGroux/veritas-kanban/pull/2230)
- [Board Chat retry](https://github.com/BradGroux/veritas-kanban/pull/2231)
- [Four Pi lifecycle and cleanup checks](https://github.com/BradGroux/veritas-kanban/pull/2232)
- [Conflict review, failed checks and 6.4 goal mapping](https://github.com/BradGroux/veritas-kanban/pull/2233)
- [Activity and Squad Chat attribution and retry](https://github.com/BradGroux/veritas-kanban/pull/2234)
- [Task Chat unread position and pending requests](https://github.com/BradGroux/veritas-kanban/pull/2235)
- [Verify workspace switches and account isolation on a shared device](https://github.com/BradGroux/veritas-kanban/pull/2236)
- [Distinguish Pi readiness states and preserve a configured default](https://github.com/BradGroux/veritas-kanban/pull/2237)
- [Home queue visibility and responsibility](https://github.com/BradGroux/veritas-kanban/pull/2238)
- [Running workflow state across procedure revisions](https://github.com/BradGroux/veritas-kanban/pull/2239)
- [Verify workflow review links and reject approval after cancellation](https://github.com/BradGroux/veritas-kanban/pull/2240)
- [Trace prior decisions across edits and reviewer changes](https://github.com/BradGroux/veritas-kanban/pull/2241)
- [Follow every check attempt and its original decision](https://github.com/BradGroux/veritas-kanban/pull/2242)
- [Reject permanent removal of either linked task](https://github.com/BradGroux/veritas-kanban/pull/2243)
- [Check the complete task change feed and document cursor recovery](https://github.com/BradGroux/veritas-kanban/pull/2244)
- [Find imported tasks by legacy ID and restore list search commands](https://github.com/BradGroux/veritas-kanban/pull/2245)
- [Open Board Chat from team navigation without losing linked drafts](https://github.com/BradGroux/veritas-kanban/pull/2246)
- [Rehearse 6.4 memberships, provider settings and interrupted restore](https://github.com/BradGroux/veritas-kanban/pull/2248)
- [Preserve the selected task and draft through a rejected touch move](https://github.com/BradGroux/veritas-kanban/pull/2249)
- [Check every task section by keyboard on phone and desktop](https://github.com/BradGroux/veritas-kanban/pull/2250)
- [Compare every permission preview with workspace decisions](https://github.com/BradGroux/veritas-kanban/pull/2251)
- [Verify Run preview, lease states and attempt history](https://github.com/BradGroux/veritas-kanban/pull/2252)
- [Check commit privacy in downloaded copies and workspace backups](https://github.com/BradGroux/veritas-kanban/pull/2253)
- [Show the assigned reviewer on Home and check local day boundaries](https://github.com/BradGroux/veritas-kanban/pull/2254)
- [Exercise every relationship kind across the CLI, MCP and portable copies](https://github.com/BradGroux/veritas-kanban/pull/2255)
- [Check offline draft recovery and session expiry on mobile](https://github.com/BradGroux/veritas-kanban/pull/2257)
- [Check exact proof versions, pending deliveries and revoked retry links](https://github.com/BradGroux/veritas-kanban/pull/2258)
- [Verify private HTTPS rotation and live session termination](https://github.com/BradGroux/veritas-kanban/pull/2259)
- [Preserve membership boundaries when the owner is unavailable](https://github.com/BradGroux/veritas-kanban/pull/2260)
- [Verify cancelled and recovered handoffs after restart and logout](https://github.com/BradGroux/veritas-kanban/pull/2261)
- [Check optional assignments and workspace data across all saved modes](https://github.com/BradGroux/veritas-kanban/pull/2262)
- [Verify workspace discovery and provider isolation](https://github.com/BradGroux/veritas-kanban/pull/2263)
- [Check project filters across two installations in one browser](https://github.com/BradGroux/veritas-kanban/pull/2264)
- [Exercise every forward transition and the limits of review exceptions](https://github.com/BradGroux/veritas-kanban/pull/2265)
- [Retire stale approvals on reviewer loss and task reopening](https://github.com/BradGroux/veritas-kanban/pull/2266)
- [Compare every journal field across backup and restore](https://github.com/BradGroux/veritas-kanban/pull/2267)
- [Verify displayed helper experience and data access](https://github.com/BradGroux/veritas-kanban/pull/2268)
- [Verify checklist review and single-step helper assignment](https://github.com/BradGroux/veritas-kanban/pull/2270)
- [Verify migrated project defaults and private notification settings](https://github.com/BradGroux/veritas-kanban/pull/2271)
- [Keep project identity visible when switching projects](https://github.com/BradGroux/veritas-kanban/pull/2272)
- [Exercise failed task edits and task section visibility](https://github.com/BradGroux/veritas-kanban/pull/2273)
- [Exercise stale project guides through access changes](https://github.com/BradGroux/veritas-kanban/pull/2274)
- [Verify one-use launch approval across sessions and roles](https://github.com/BradGroux/veritas-kanban/pull/2275)
- [Enumerate management rights and verify local-only controls](https://github.com/BradGroux/veritas-kanban/pull/2276)
- [Revalidate the live workspace before accepting presence](https://github.com/BradGroux/veritas-kanban/pull/2277)
- [Enforce exact request budget rollover and document proxy limits](https://github.com/BradGroux/veritas-kanban/pull/2278)
- [Check sidebar actions after restoring each saved mode](https://github.com/BradGroux/veritas-kanban/pull/2279)
- [Resolve identical short attempt labels across backup and restore](https://github.com/BradGroux/veritas-kanban/pull/2280)
- [Retire closed project pickers before immediate reopen](https://github.com/BradGroux/veritas-kanban/pull/2281)
- [Document launch views, conversations, ownership and offline imports](https://github.com/BradGroux/veritas-kanban/pull/2282)
- [Open legacy report links in the existing Home trends view](https://github.com/BradGroux/veritas-kanban/pull/2283)
- [Keep the saved appearance through personal workspace startup](https://github.com/BradGroux/veritas-kanban/pull/2284)
- [Verify each submitted starter in the reviewer Results screen](https://github.com/BradGroux/veritas-kanban/pull/2285)
- [Reject obsolete sign-in settings before creating a server workspace](https://github.com/BradGroux/veritas-kanban/pull/2286)
- [Preview provider messages and refuse stale instructions](https://github.com/BradGroux/veritas-kanban/pull/2287)
- [Withdraw review requests after eligibility changes](https://github.com/BradGroux/veritas-kanban/pull/2288)
- [Require the reviewed check history for decisions after retries](https://github.com/BradGroux/veritas-kanban/pull/2289)
- [Replay a lost agent launch and preserve a single result edit](https://github.com/BradGroux/veritas-kanban/pull/2290)
- [Reserve the team owner ID before insert-only enrollment](https://github.com/BradGroux/veritas-kanban/pull/2291)
- [Retire viewer approvals and pending reviews on restore](https://github.com/BradGroux/veritas-kanban/pull/2292)
- [Require an assigned reviewer for shared decisions](https://github.com/BradGroux/veritas-kanban/pull/2293)
- [Verify Board only settings across both build 7 client upgrades](https://github.com/BradGroux/veritas-kanban/pull/2294)
- [Rehearse interrupted migration and private storage recovery](https://github.com/BradGroux/veritas-kanban/pull/2295)
- [Restore keyboard outlines and verify focus at 200 percent zoom](https://github.com/BradGroux/veritas-kanban/pull/2296)
- [Verify migrated CLI and MCP clients against 6.4 exports](https://github.com/BradGroux/veritas-kanban/pull/2297)
- [Check personal Mac routing and network entitlements on upgrade](https://github.com/BradGroux/veritas-kanban/pull/2298)
- [Legacy navigation and timeline events](https://github.com/BradGroux/veritas-kanban/pull/2299)
- [Provider configuration recovery](https://github.com/BradGroux/veritas-kanban/pull/2300)
- [Three Inbox checks](https://github.com/BradGroux/veritas-kanban/pull/2228)
- [Two restore checks](https://github.com/BradGroux/veritas-kanban/pull/2227)
- [Review exceptions](https://github.com/BradGroux/veritas-kanban/pull/2225)
- [Active reassignment](https://github.com/BradGroux/veritas-kanban/pull/2224)
- [Concurrent review](https://github.com/BradGroux/veritas-kanban/pull/2223)
- [Two helper checks](https://github.com/BradGroux/veritas-kanban/pull/2222)
- [Two SOP checks](https://github.com/BradGroux/veritas-kanban/pull/2221)
- [Seven team and relationship checks](https://github.com/BradGroux/veritas-kanban/pull/2220)
- [Seven role, settings and archive checks](https://github.com/BradGroux/veritas-kanban/pull/2219)
- [Seven board and handoff checks](https://github.com/BradGroux/veritas-kanban/pull/2218)
- [Two navigation checks](https://github.com/BradGroux/veritas-kanban/issues/1884#issuecomment-8015305985)
- [Two backup checks](https://github.com/BradGroux/veritas-kanban/pull/2217)
- [Five session and onboarding checks](https://github.com/BradGroux/veritas-kanban/pull/2216)
- [Four report, picker and goal checks](https://github.com/BradGroux/veritas-kanban/pull/2215)
- [Four project guide, Home and planning checks](https://github.com/BradGroux/veritas-kanban/pull/2214)
- [Eleven enrollment, session and recovery checks](https://github.com/BradGroux/veritas-kanban/pull/2213)
- [two handoff checks](https://github.com/BradGroux/veritas-kanban/issues/1932#issuecomment-8014919633)
- [Three glossary and journey checks](https://github.com/BradGroux/veritas-kanban/issues/1953#issuecomment-8009646653)
- [one activation history check](https://github.com/BradGroux/veritas-kanban/issues/1877#issuecomment-8009739958)
- [Six phone, List and timing checks](https://github.com/BradGroux/veritas-kanban/issues/2211#issuecomment-8009516110)
- [four Library checks](https://github.com/BradGroux/veritas-kanban/issues/1959#issuecomment-8009597410)
- [two keyboard regression and review checks](https://github.com/BradGroux/veritas-kanban/issues/2211#issuecomment-8009308686)
- [one business walkthrough](https://github.com/BradGroux/veritas-kanban/issues/1950#issuecomment-8009226388)
- [Enrollment, workflow, account switching and session checks](https://github.com/BradGroux/veritas-kanban/issues/2211#issuecomment-8008152883)
- [85 original application and documentation checks](https://github.com/BradGroux/veritas-kanban/issues/2211#issuecomment-8007923711)
- [four signed rehearsal checks](https://github.com/BradGroux/veritas-kanban/issues/2190#issuecomment-8007858260)
- [Three capacity checks and the original pending draft gap](https://github.com/BradGroux/veritas-kanban/issues/1910#issuecomment-8007864523)
- [recovery with pending work](https://github.com/BradGroux/veritas-kanban/issues/1910#issuecomment-8007897655)

The reports above overlap. For example, the original 85-check report includes two checks with later evidence. The 16 rescoped entries cite five distinct comments.

## Build 12 integration run

All 387 standalone tests ran with Rex enabled, with no skips. The strict replay reporter matched the captured test events against the [387-case index](https://github.com/BradGroux/veritas-kanban/blob/7a0115fd/docs/v7/release-cases.csv) for that run. The run began at `c2c3a32f`. Cases 379–387 cover the native bridge UI, manual delivery, support reports and interrupted migration. The four delivery cases passed again after the timeline change at `f4b04b79`. Run `node test/upgrade-rehearsal.mjs` from standalone separately to exercise the earlier app and current workspace code.

All 32 Mac runner tests passed at `9360cecf`. A disposable installation checked ten provider profiles with four test choices. Three CLI tools required the isolated QA paths. Native setup and development launch checks passed at `95c7e184`. Setup only checks tool availability. Record live execution on both signed channels against the final revision before release.

Cases 388–392 were added after the integration run. All 14 migration tests passed at `19cfeb2b`. Repeated interrupted writes keep the operation ID on personal and shared boards. Stopping a retry preserves the record across a later import. File changes and reordered tasks invalidate the earlier selection. The index reached 392 cases at `8aa189f2`. Repeat the full suite on the final candidate before release.
