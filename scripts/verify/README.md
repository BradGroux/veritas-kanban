# Local verification

Run `npm run test:planned` from standalone in a repository checkout. This runs every standalone test file in a separate Node process with Chrome and the usual optional tools. Use `TEST_REX="$(command -v rex)" npm run test:planned` for the Rex cases. Install the locked standalone dependencies first. Keep `npm test` and `npm run test:limited` for the uninstrumented paths, including standalone copies without the repository tooling.

From the repository root, use the following commands.

```sh
node scripts/verify/run.mjs --base=origin/main --plan
node scripts/verify/run.mjs --base=origin/main --workers=3 --tap
node scripts/verify/run.mjs --full
node scripts/verify/report.mjs
node scripts/verify/review.mjs --base=origin/main
node scripts/verify/review.mjs --history
node scripts/verify/hosted.mjs 2026-12-30T18:23:50Z 2026-12-30T19:00:00Z
node --test scripts/verify.test.mjs
```

## Decisions and limits

The planner compares exact revisions. Pass the reviewed base for a multi-commit branch. The default is the first parent. The plan records every proposed file and its reason before execution. Uncommitted work, ambiguous paths, structural changes, shared setup, missing inventory and incomplete input evidence widen the plan. Access and browser isolation stay in every proposal. The full switch ignores predictions and history. No option omits a test.

Literal imports, runtime module loads, common Node file reads and requests through shared Chrome profiles contribute owner evidence. Use a clean passing observation at the exact base in the same environment for public assets and demo inputs. The observer runs only inside test workers. It cannot establish complete coverage of subprocesses, service workers, other engines, generated input, platform code or arbitrary reads. Treat source matches as hints. The history command replays the static fallback without using future observations. A proposal miss remains a test failure. Investigate each miss before considering a narrower policy. Zero faults provide no estimate of recall.

The scheduler starts recent failures first, then affected files and longer files. Failure weight halves for each older observation. Up to seven compatible completed runs from the last 30 days supply per-file durations. The initial estimates in timings.json are median sums of top-level case milliseconds from the four 403-case runs in [the prior benchmark](https://github.com/BradGroux/veritas-kanban/issues/2562). They affect order only. Default to half the available CPUs, capped at three concurrent files to leave room for Chrome and servers. Node assigns each next file to a free worker. A temporary compile cache belongs to one invocation. Workers keep separate profiles and test directories.

Local records live under `git rev-parse --git-path verification-v1`. Each run keeps its plan, outcome, file times, observed paths, first failure and proposed misses. Elapsed milliseconds include planning through worker exit. CPU seconds cover the worker and children where the system time utility supports them. Report unmatched and failed runs separately. The report counts plans with missing outcomes as incomplete. They may still be active. It shows invalid receipts and dirty runs separately. Timing comparisons group complete, clean runs on the same tree with matching workers, environment, files and cases. Remove old records in that directory when no run is active. An empty history returns to seed ordering.

The staged hook measures net test growth across standalone tests and helpers, script tests, runner tests and Swift tests. The 184-line review threshold is the 90th percentile of the 29 positive changes after the initial standalone import through 5bfcffb3. Explain larger changes with VERITAS_TEST_GROWTH_REASON when committing and include the reason in review. Check the whole PR separately with the review command and `--reason`. Keep independent behavior checks even when a change exceeds the threshold. Only immutable Git comparison results can be reused for 24 hours, keyed to both trees, analysis code and Git version. A recorded pass never exempts a browser run, security gate or release check.

The hosted command uses authenticated gh for every Security Gates attempt, job and step in a closed UTC creation interval. It separates triggers and revisions. It reports workflow creation to final update, first runner wait, runner seconds, observed cache outcomes and an estimate using the [benchmark rates](https://github.com/BradGroux/veritas-kanban/issues/2551). Missing log evidence is unknown. Rates are historical four-core equivalents. Actual invoices, code scanning publication after workflow completion and Pages are outside these totals. PR attribution uses confirmed merges and only matching head runs inside the window. Partition windows if GitHub caps or changes the result set.

## Regression boundaries


- **access-policy, access, enrollment, expiry, isolation, private-https, settings-access, team**. Membership and session changes must reach only the correct board, client and role. Keep separate CLI, browser, transport, restart and storage observations.

- **activity, notifications, presence, room, chat-layout**. Messages, read positions and alerts must survive reconnect without leaking across accounts. Keep different actors, delivery states and viewport layouts.

- **admission, assignment-feedback, cloud-chat, deliveries, helpers, pi-isolation, pi-turn, pi, rex**. Requests must retain identity and completion state across retries, provider boundaries and interruption. Keep independent host and UI scenarios.

- **appearance, avatar, board, drawer, modes, settings, web**. Preferences, filters, layout and task details must remain usable after state changes. Keep viewport, theme, navigation and persistence cases.

- **archive, checklists, workflow, goals, planning, recurring, responsibilities, shift**. Task state, schedules, review and ownership must advance exactly once with the expected history. Keep failed writes, revision conflicts and actor differences.

- **artifact, history, recovery, reconcile, drafts, reload, personal-backup**. A stale update, failed save or restore must not lose or misattribute data. Keep checks on both sides of transitions and malformed-input variants.

- **browser-fixture**. Reusing one process must not share profiles or close another owner's context. Keep nested ownership and explicit cleanup.

- **catalog, gallery, guide, project-guide, library, playbooks, roadmap**. Published content and saved guidance must match the expected version, placement and access. Keep disk and UI checks separate.

- **compare-64, imports, migrate, portable, transfer**. Conversion must preserve relationships and content without applying an unconfirmed import. Keep old schemas and cancellation paths.

- **diagnostics, metrics, reports**. Totals and attached evidence must follow date, task and actor boundaries. Keep missing input, timezone and drill-down checks.

- **gates, home, onboarding, personal, projects**. Start and return to the right workspace online and offline. Keep process restart, distinct browser and device state cases.

- **git-evidence, github-journey, pilot, vk, walkthrough**. End-to-end commands and journeys must expose the expected durable state. Keep CLI and UI assertions, interactive input and recording-only timing separate.

- **links, picker, search**. Selecting or reopening a destination must respect current state and permissions. Keep direct links and keyboard input independent.

- **Repository scripts**. Keep rejection and success paths for policy, media, migration, native automation and release validation. Synthetic verifier fixtures exercise file changes, damaged assumptions and failures outside the proposal.
- **Mac runner and Swift**. Keep repeated installation, worktree isolation, assignment, platform and updater checks separate. Browser results cannot qualify packaged or installed apps.

See [the review record](https://github.com/BradGroux/veritas-kanban/issues/2565) for the campaign scope, retained checks and matched measurements.

## Pull request lifecycle

If several commits are ready for the same review, publish them together in one push. Each intermediate PR head can start CodeQL and Gitleaks, and cancellation still consumes runner time. Publish a separate revision whenever you need its check result, reviewer feedback or a checkpoint before proceeding. Verify the required checks on the exact final head before merging. See the [matched cancellation benchmarks](https://github.com/BradGroux/veritas-kanban/issues/2583).

Use `hosted.mjs` for a closed interval of Security Gates workflow activity. It also reports provisioned vCPU-seconds for known public runner classes. This measures allocated capacity. Its feedback clock uses the last workflow update. GitHub can change that timestamp after completion. Use `lifecycle.mjs` to reconcile a repository inventory that spans the lifetime of each PR.

```sh
node scripts/verify/lifecycle.mjs prs.jsonl runs.jsonl attempts pushes.jsonl suites checks.jsonl pr-push-evidence.jsonl
```

The inputs are saved GitHub metadata. Use authenticated GitHub CLI queries and save a fixed cutoff and file counts with the export. Include every page, event type and run attempt. Keep export artifacts outside tracked source. Record deleted or unavailable evidence separately.

- `prs.jsonl` contains one GraphQL pull request per line. Include timestamps, head and base refs, head repository name, merge commit, commit inventory and timeline events. Expand the selected timeline and commit pages.
- `runs.jsonl` contains the native repository Actions run records. Use the unfiltered inventory or split it by creation time and verify that all pages reconcile.
- `attempts` contains one JSON file per run ID with all native REST jobs. Include `run_id`, `run_attempt`, and set `completed` only when all attempts and job pages were retrieved. Missing or partial job detail yields unknown runner time. Put earlier run attempt metadata in the sibling run-attempts directory, named by run ID and attempt as ID-N.json. The latest run record supplies the final attempt.
- `pushes.jsonl` contains observed pushes with `repository`, `ref`, `at`, `head` when present, and `source`. Skip this input with a dash. The earliest retained observation is not proof of the first push.
- `suites` optionally contains GraphQL check suites saved by numeric check suite ID. Include `matchingPullRequests` and `checkRuns` with their requested nodes and counts. Skip this input with a dash.
- `checks.jsonl` optionally contains separate required check observations, one object per PR with `number` and `checks`. Keep the evidence of each head and the check's timing alongside the result.

The optional last input supplies corroborated branch creation evidence by PR number, with a `confirmedFirstPush` object containing `at` and provenance, or null. Keep this distinct from the earliest observable event. Include the linked branch activity in candidateActivity, with UTC time and push node ID where GitHub provides one. Activity snapshots can include merges into the head branch and branch deletion. These are useful context and do not receive runner allocations themselves.

A GitHub run association takes priority. Runs without one may have an inferred association from check suite membership or the head repository, branch, known revision and PR lifetime. A shared SHA alone does not attach a PR workflow. Verify inferred matches before using them to change policy. Merge checks match the target branch and the recorded merge commit.

The report exposes unmatched runs and separates review requests, review objects, workflow metadata, observed runner job starts, and post-merge checks. Workflow start metadata can equal creation even when no runner starts. Complete job evidence provides creation-to-last-runner-end when a runner was allocated. A review request is not a review start. For a human review GitHub usually exposes the request and submitted review. Separate required-check observations should be used with their revision when assessing merge readiness.
