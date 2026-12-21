# Veritas 7.0

## Joint 7.0 release

Ship the [standalone web client and server](README.md) and the [SwiftUI Mac client](../mac/README.md) together. Release the Mac app on GitHub and the Mac App Store together. [Launch tracking](https://github.com/BradGroux/veritas-kanban/issues/2130) and [release acceptance](https://github.com/BradGroux/veritas-kanban/issues/1950) remain open.

Block publication on [workspace migration and recovery](https://github.com/BradGroux/veritas-kanban/issues/2159), [complete parity review](https://github.com/BradGroux/veritas-kanban/issues/2160), [API and CLI migration](https://github.com/BradGroux/veritas-kanban/issues/2152) and [Homebrew verification](https://github.com/BradGroux/veritas-kanban/issues/2156). Use the [migration runbook](../docs/MIGRATION.md).

Keep the 6.4 app, data and updater separate. Verify a fresh installation and coexistence with a populated 6.4 installation. Check recovery, offline relaunch, private team sign-in over Tailscale and concurrent changes on the same task. Test both Mac packages and confirm Store approval before publishing.

## Future chat
Voice support is planned. Start with explicit recording, cancellation and an editable transcript before sending in the current project thread. Decide on spoken responses and two-way voice separately.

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
