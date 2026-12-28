# Veritas 7.0

## Current 7.0 backlog

Finish planning and review (#2391), documentation and demo recording (#2449), and connections and automation (#2465) before submitting another Mac build. Track the [106 child issues and dependencies](../docs/v7/workstream-criteria.json) separately from earlier acceptance results. Keep #2211 on hold.

## Joint 7.0 release

Ship the [standalone web client and server](README.md) and the [SwiftUI Mac client](../mac/README.md) together. Release the Mac app on GitHub and the Mac App Store together. [Launch tracking](https://github.com/BradGroux/veritas-kanban/issues/2130) and [release acceptance](https://github.com/BradGroux/veritas-kanban/issues/1950) remain open.

Block publication on [workspace migration and recovery](https://github.com/BradGroux/veritas-kanban/issues/2159), [complete parity review](https://github.com/BradGroux/veritas-kanban/issues/2160), [API and CLI migration](https://github.com/BradGroux/veritas-kanban/issues/2152) and [Homebrew verification](https://github.com/BradGroux/veritas-kanban/issues/2156). Use the [migration runbook](../docs/MIGRATION.md).

Keep the 6.4 app, data and updater separate. Verify a fresh installation and coexistence with a populated 6.4 installation. Check recovery, offline relaunch, private team sign-in over Tailscale and concurrent changes on the same task. Test both Mac packages and confirm Store approval before publishing.

## Build 12 release requirements

The [delivery index](https://github.com/BradGroux/veritas-kanban/issues/1952) moves the planned 7.1 and 7.2 work into 7.0. These are acceptance requirements. Each issue tracks implementation and verification separately.

- Check coding setup and the selected Git worktree. Explain interruptions and resource limits. Include offline help and a private support preview (#2373 through #2378).
- Prepare a delivery, record the outcome and link any corrections. Rehearse a pricing change and a deployment with missing acknowledgements (#1967, #1969, #1970, #1978, #2379).
- Recover upgrades after interruption and show current version information offline (#1987, #2380, #2381).

## Release checklist in priority order

All rows block publication. The linked issues carry the current evidence and outstanding checks. A merged implementation still needs verification on the final build.

| Priority | Acceptance check | Issue |
| --- | --- | --- |
| P0 | [Reconcile release claims](../docs/v7/RELEASE-AUDIT.md) against the integrated build | [#2211](https://github.com/BradGroux/veritas-kanban/issues/2211) |
| P0 | Verify local server access, Mac chat, coding assignments and consent on both signed builds | [#2203](https://github.com/BradGroux/veritas-kanban/issues/2203), [#2205](https://github.com/BradGroux/veritas-kanban/issues/2205), [#2207](https://github.com/BradGroux/veritas-kanban/issues/2207), [#2209](https://github.com/BradGroux/veritas-kanban/issues/2209) |
| P0 | Recover a complete personal board in a fresh profile | [#2167](https://github.com/BradGroux/veritas-kanban/issues/2167) |
| P0 | Guide the upgrade and download a record of every conversion and exception | [#2168](https://github.com/BradGroux/veritas-kanban/issues/2168) |
| P0 | Check capacity and handle large workspaces without losing relationships | [#2169](https://github.com/BradGroux/veritas-kanban/issues/2169) |
| P0 | Transfer approved work between personal and team boards with a visibility preview | [#2170](https://github.com/BradGroux/veritas-kanban/issues/2170) |
| P0 | Verify discovery, installation, migration, rollback and recovery with real 6.4 installations | [#2159](https://github.com/BradGroux/veritas-kanban/issues/2159) |
| P0 | Cover redesigned workflows in HTTP and vk, with tested 6.4 script replacements | [#2152](https://github.com/BradGroux/veritas-kanban/issues/2152) |
| P1 | Map all 42 historical MCP tools and verify the supported set | [#2171](https://github.com/BradGroux/veritas-kanban/issues/2171) |
| P1 | Restore Docker and Compose delivery, persistence and recovery | [#2164](https://github.com/BradGroux/veritas-kanban/issues/2164) |
| P1 | Report backup health and warn before storage limits | [#2172](https://github.com/BradGroux/veritas-kanban/issues/2172) |
| P1 | Preview and download sanitized support diagnostics | [#2173](https://github.com/BradGroux/veritas-kanban/issues/2173) |
| P1 | Provide offline release history and upgrade guidance | [#2174](https://github.com/BradGroux/veritas-kanban/issues/2174) |
| P1 | Rehearse Mac upgrades and distribution changes | [#2175](https://github.com/BradGroux/veritas-kanban/issues/2175) |
| P1 | Retire obsolete documentation and update pinned SOPs | [#2141](https://github.com/BradGroux/veritas-kanban/issues/2141) |
| P1 | Synchronize the demo gallery, handbook, examples and verified recordings | [#2142](https://github.com/BradGroux/veritas-kanban/issues/2142) |
| P1 | Reconcile changed behavior and every legacy entry point | [#2160](https://github.com/BradGroux/veritas-kanban/issues/2160) |
| Release | Verify Homebrew alongside 6.4 | [#2156](https://github.com/BradGroux/veritas-kanban/issues/2156) |
| Release | Verify clean builds, dependencies, accessibility, web, native and media evidence against the final revision | [#1950](https://github.com/BradGroux/veritas-kanban/issues/1950) |
| Release | Confirm Store approval and coordinate the signed downloads and web release | [#2130](https://github.com/BradGroux/veritas-kanban/issues/2130) |

Keep private backups and real user data out of issues and recordings. For every supported path, verify cancellation, interrupted writes, a second attempt, recovery on a fresh destination and agreement with the source inventory. Report unsupported paths explicitly. Keep hosted Actions disabled. Record any checks that can only happen after publication separately from preflight evidence.

### Earlier acceptance checks

Use the offline writing project and shared software project from [#1978](https://github.com/BradGroux/veritas-kanban/issues/1978) and [#1987](https://github.com/BradGroux/veritas-kanban/issues/1987) to rehearse 6.4 upgrades, rollback, denied access and preservation of evidence. Apply the stable identity, duplicate handling, read-only preview and human conflict review checks from [#1972](https://github.com/BradGroux/veritas-kanban/issues/1972) and [#1973](https://github.com/BradGroux/veritas-kanban/issues/1973) to imports and transfers in 7.0. Keep future delivery management, live connectors, incident tracking and impact analysis on their existing milestones.

## Future chat
Voice support is planned. Start with explicit recording, cancellation and an editable transcript before sending in the current project thread. Decide on spoken responses and two-way voice separately.

## Messages in future 7.x builds

These steps are outside the 7.0 release checklist. Neither has a target release.

1. **Native Messages sharing on macOS.** Add a Share in Messages action that opens a draft with a short task summary. The user chooses recipients, edits the draft and sends or cancels in Messages. Verify both Mac distributions with the sandbox enabled and no connector installed.
2. **Optional self-hosted iMessage notifications.** Evaluate [ehmo/imsg](https://github.com/ehmo/imsg) as a separate connector that operators install and users opt into. Start with outbound mentions and review requests. Respect task mutes and notification preferences, keep Apple credentials in the connector and preserve Inbox delivery if the connector goes offline. Review licensing, device registration, renewal and account risks before distribution.

## Standalone web scope for individuals and small teams

All four phases are implemented in the standalone web app. The [user guide](GUIDE.md#plan-work-with-a-small-team) covers daily use. The [recovery notes](README.md#scheduled-workspace-recovery) cover operation on a server. Keep current workspace roles, watchers, assignment and conflict protection. Verify personal and shared behavior, permissions, narrow layouts and recovery before release.

### 1. Core work
- Set a task priority, enforce dependencies and notify people when work unblocks.
- Create one level of independently assignable subtasks. Show progress on the parent.
- Edit multiple selected tasks and browse deadlines on a monthly calendar.

### 2. Agent oversight
- Reuse agent profiles, instructions and skills. Review approvals and execution history.
- Pause all agent work and set one monthly workspace run budget with warnings and an optional hard limit.
- Keep skill versions, compare them and restore earlier instructions.

### 3. Reliability
- Schedule daily server backups and verify integrity. Report failures in Settings.
- Preserve offline edits and retry safely on reconnect. Keep drafts local to the browser.
- Archive and restore Library items. Export the workspace audit log.

### 4. Everyday usability
- Expand search, recent items, Library favorites, notification snoozing and personal saved filters.
- Extend field restoration, live editing awareness, empty states and contextual help.
- Use My work for attention, approvals, active agents, blockers, approaching deadlines and recent completions. Omit empty groups and unconfigured agents.

## Scope limits
Defer milestones and custom fields. Leave out extra follower features, out-of-office delegation, formal offboarding, project permissions, agent performance analytics, workload and Gantt views, duplicate detection, cross-device draft sync, a conflict inbox, configurable retention, standalone dashboards, daily digests, custom shortcuts and shared filters.
