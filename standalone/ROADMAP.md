# Veritas 7.0

## Web first
Build the standalone web product here, using the approved vk-redesign prototype as the visual and interaction baseline. The existing web app is outside this project. Keep its data and code intact. Compare all views at matching sizes and themes, then review the web design with Brad.

## Mac after web approval
Wait for Brad to finalize the web look and feel. Build an entirely new Mac app from the ground up in its own project. Leave the existing Mac application and its data intact.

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
