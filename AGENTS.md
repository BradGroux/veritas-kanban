# AGENTS.md — Canonical Agent Instructions for Veritas Kanban

> **Canonical source.** Contributors and harnesses with repository-instruction discovery read
> this file first. Provider profiles may require an explicit copy of instructions.
> Harness-specific supplements (for example `CLAUDE.md`) extend, never duplicate or contradict,
> these rules. See `docs/v7/examples/AGENTS.md` for a scoped example.
>
> **Version:** 7.0.0
> **Freshness policy:** update within two working days of any toolchain or architecture change.
> Run `pnpm check:pnpm-settings` to detect unsupported manifest settings. Check runtime versions, provider names and test commands against the manifests, picker and runner separately.

---

## VERITAS 7 comes first

Follow the [Rust release plan](docs/v7/rust/README.md) for 7.0. Preserve reference behavior and frozen acceptance records. Use the native quick start for Rust work. Retain each Node reference command until the matching native checks pass.

Read the [handbook](docs/README.md), [standards](docs/v7/STANDARDS.md) and [current workspace contracts](standalone/README.md). The Rust server, CLI and workers live in `crates/`. The shared browser and Node reference server live in `standalone/`. The SwiftUI and WebKit client lives in mac/. The Electron build belongs to 6.4. Preserve the existing GitHub, cadence, security and publication rules below across both stacks.

- Never use edge highlights. Keep icons flat and centered, use fills for selection and preserve keyboard focus rings. Check the sidebar, header and picker in both themes.
- Use the [pinned Rust toolchain](rust-toolchain.toml) and a C compiler for bundled SQLite. From the repository root, follow the [native quick start](README.md#start-the-web-app). Select a test for the changed behavior, for example `cargo test --locked -p veritas-cli session_cookie_names_require_the_exact_workspace_format` for workspace cookie binding. See the [native development guide](docs/v7/rust/NATIVE.md) for paired checks.
- Use Node 24 or newer for the reference server, JavaScript checks, Mac asset build and optional coding action. The web app, Mac asset build and optional coding action have separate npm locks in `standalone/`, `mac/` and `mac/runner/`. From standalone/ use `npm ci`, `npm start` and focused `node --test test/guide.test.js` checks as applicable. Run the full verification plan at release.
- Use [Mac build instructions](mac/README.md) for Swift 6 and macOS 14 or later. Validate direct and Store packages independently. Include `--direct-zip` and `--store-pkg` with absolute paths in the full 7.0 release validation command below.
- Protect the distinction between local drafts and committed work. Exercise collisions with separate profiles. Use disposable directories and fictional accounts. Keep provider secrets, signing material and recovery data outside the repository.
- Update journeys, worked examples and transcripts with behavior changes. Report actual coverage and unverified environments separately. The [sample AGENTS.md](docs/v7/examples/AGENTS.md) is for a product launch.

## Mac agent checks

Keep the [provider matrix](docs/v7/PROVIDERS.md) in sync with the picker and action. For development, install test dependencies with `(cd mac/runner && npm ci --ignore-scripts --omit=optional)`. Run `node --test mac/runner/*.test.mjs`. Record live runner, Mac debug, Developer ID and Store evidence separately. Use only disposable repositories for rehearsals. Never place provider credentials in tasks or logs.

For [Mac providers](docs/v7/PROVIDERS.md), match the installed action to the app revision. Keep chat, read-only review and coding assignments separate in tests and docs. Record each distribution, client and result. Require the patch and passing verification log in Results before reporting a successful assignment.

## Migrating an existing workspace

Read the [migration runbook](docs/MIGRATION.md) and [entity dictionary](docs/v7/ENTITIES.md) before touching data. Use only authorized, isolated copies. Run the [offline source comparison](docs/MIGRATION.md#compare-the-exports-with-the-source) for the full 6.4 export and all workspace exports together. Check every task and dependency, plus the original-only entities and file hashes. Keep cutover on hold if a source copy, scope or independent recovery check is missing. Keep source and destination separately restorable. [Compare every restored file root](docs/MIGRATION.md#verify-the-complete-64-restore-before-starting-it) before startup and verify revocations before reconnecting clients. Pair each workspace’s tasks.json with the rehearsal.json generated from that exact export. Check the full backupId in the private download before resuming. Use the same reviewed conversion as the app. Never bypass version, role or history checks with direct writes.

For each missing mapping, record the source ID, affected count, protected archive location, workaround, owner and verification status in a private reconciliation log. Stop cutover for any unresolved requirement. Never transfer secrets, replay jobs, invent approvals, publish private records or infer consent to discard unsupported data. Report missing coverage on the release issue with sanitized totals. Test cancellation, collisions, repeated requests, offline reopening and restoration before marking migration complete.

## Runtime requirements

Use Node 24 or newer with the pinned pnpm for root checks. Use npm in each of the three package directories. For the earlier workspace use the [previous checkout](https://github.com/BradGroux/veritas-kanban/tree/4a72f7af945529eb6d6ea79640d2b9b99f5415e5).

Run `node --run check:local` from the root. It runs `check:public-docs`, `check:catalog` and `check:security-gates` in order and stops at the first failure. Each remains available through pnpm. Install dependencies separately in standalone/ and mac/. Use the version-specific verification commands above.

## GitHub workflow

- Run local checks first. Check workflow triggers before pushing, opening a PR or merging. Get maintainer approval before any remote test and verify results on the tested revision. Security Gates runs CodeQL and Gitleaks. Rust checks runs formatting, Clippy, tests and known crate advisories on pull requests that touch Rust. Its results are advisory. Keep the full standalone suite local when test selection is uncertain. Do not add or enable workflows, change billing or require new checks without maintainer approval.
- When the final revision is already prepared and an intermediate revision needs no review or checkpoint, push the prepared commits together. Push revisions separately when a check, review or checkpoint is needed before continuing. Preserve all required checks for the revision being reviewed or merged.

- Use the authenticated GitHub CLI (`gh`) as the default interface for GitHub issues, pull
  requests, releases, workflow runs, and API calls.
- Use `git` for local repository operations and `gh` for GitHub-hosted state.
- Do not loop through alternate connectors or permission paths while `gh` is authenticated and
  can perform the operation.
- Fall back only when `gh` is unavailable or cannot support the required operation. Report the
  exact blocker before changing paths.
- Source every published GitHub release body from `docs/releases/vX.Y.Z.md` and pass that file
  to `gh release create` or `gh release edit` with `--notes-file`.
- Never hand-author or repair a release body with `--notes`, the GitHub editor, or a raw API
  body. Edit the reviewed source file first, validate it, and publish that exact file.
- Keep each prose paragraph and list item on one logical Markdown source line. Separate blocks
  with blank lines. Do not hard-wrap release prose or add carriage returns, trailing-space hard
  breaks, literal escaped newlines, HTML `<br>` tags, or blockquotes.
- Prefer compact, natural paragraphs over bullet-per-sentence formatting. Use lists only for
  genuinely parallel items. Keep rendered prose blocks concise so they do not become walls of
  text on GitHub's release index.
- For 7.0, use `node scripts/validate-release.mjs --version 7.0.0 --source-only` for source checks. For release acceptance, run the [packaged verification command](docs/v7/mac-acceptance.md#reproduce-the-evidence) on the clean publication checkout with both distributions and fresh native and media manifests. Rebuild and recapture after a revision change. The source preflight cannot certify a package. The `--skip-build-output` flag cannot bypass native or media evidence. After publication use `--github` to compare the tag and release body with the reviewed revision.
- After publication, inspect both the releases index and tag page. Raw Markdown validation does
  not replace a rendered-format check.

---

## Sustainable execution cadence

- Keep each issue and pull request to one independently shippable behavior. When implementation
  reveals a separable UI surface, secondary integration, refactor, or hardening follow-up, open
  a linked issue instead of expanding the active pull request.
- Re-scope before continuing when an issue no longer fits one coherent review, an unexpected
  subsystem becomes necessary, or verification work is larger than the behavior being changed.
- At the 45-minute delivery checkpoint, if the issue is not pull-request ready, stop adding scope
  and report the concrete cause. Split independent remaining work into linked issues, or continue
  only when the next step is required to preserve correctness of the current behavior.
- During ordinary implementation, use source inspection, changed-file formatting/linting, and
  touched-package type checking. Do not run workspace unit, coverage, E2E, desktop packaging, or
  Docker contract tests between implementation PRs.
- For focused 7.0 diagnostics use Node’s test runner with explicit files, such as `cd standalone && node --test test/drafts.test.js`. Only in the older Vitest workspace, when a maintainer explicitly declares a focused diagnostic milestone, run the exact Vitest slice
  once with
  `pnpm --filter <package> exec vitest run <exact-test-files>`. Do not use
  `pnpm --filter <package> test -- <test-files>` or
  `pnpm --filter <package> test -- --run <test-files>`; package wrappers can ignore that file
  boundary and expand into the entire package suite.
- Do not rerun an unchanged passing gate after documentation, comments, or formatting-only edits.
  Rerun only the checks affected by the later change.
- Use the complete workspace suite once at an explicit integration, critical-security, or release
  milestone. Run the 7.0 checks locally. Historical `ci:full` labels and scheduled workflows do not establish release readiness.
- Record local verification and exact evidence on each pull request.
- Do not wait for optional desktop packaging, artifact previews, or release workflows when the
  change does not touch their product boundary. They are evidence only when declared relevant.
- Add enough regression coverage to prove the behavior and its meaningful failure modes. Test
  count is not a quality target.

---

## Architecture and security

Use [the v7 standards](docs/v7/STANDARDS.md) for implementation, verification and handoff. Never commit personal data, credentials, private findings or distribution keys. See [SECURITY.md](SECURITY.md). Use a disposable workspace for all examples and tests. Check backups on a separate directory before any migration.
