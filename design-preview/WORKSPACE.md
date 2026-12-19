# VERITAS 7.0 workspace proposal

[Open the gallery](README.md) · [Download the prototype](Veritas-7.html) · [Give feedback](https://github.com/BradGroux/veritas-kanban/discussions/1857)

Start with the Desktop release board. Compare it with Home to see what deserves attention across projects. All example data resets on reload. Use fictional data in the import preview.

## First implementation priorities

| Feature         | Try in the prototype                                                                                                         | Before shipping                                                                                                                                                                                                   |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home            | Review overdue work, upcoming dates, blockers, approvals, agent sessions and recent edits. Open VK-212 in the other project. | Filter every row and total by workspace access. Use local dates and a per-user last-visit marker. Keep approvals distinct from ordinary blockers.                                                                 |
| Field history   | In VK-133 change the owner, then restore only the earlier description. The owner stays changed.                              | Store structured before and after values with actor and time. Recheck revision and permissions at confirmation. Restore as a new edit. Never replay a run or approval.                                            |
| Agent ownership | Open VK-138 → Run and request a handoff. The holder remains visible while the request is pending.                            | Build on execution leases. Distinguish assignment from active session identity. Test competing claims, stale clients, expiry, reconnect, cancellation and an authorized takeover. Keep claim credentials private. |
| Git evidence    | Open VK-133 → Git. Copy the full ID, unlink it, then enter abc2145 to try a second sample.                                   | Resolve commit objects in the authorized local repository. Reject ambiguous or missing IDs. Store the full hash and committer time with offset. Keep local paths private and make remote navigation opt-in.       |

## Workspace and integration tools

| Feature            | Try in the prototype                                                                                         | Before shipping                                                                                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Project workspaces | Pin a task, switch boards through Projects and collapse a navigation group.                                  | Persist pins, accent, icon, collapsed groups and view preferences per user and project. Remove inaccessible pins after permission changes.                                  |
| Universal search   | Use Quick find for “reconnect code”, “Security”, “Developer portal” or “Show list view”.                     | Index authorized titles, IDs, descriptions, labels, project names, settings and actions. Recheck access on selection. Exclude archived records by default.                  |
| Keyboard controls  | Focus a card. Use F2 to rename, brackets to change stage, D to complete and Alt + 1 or 2 to switch projects. | Verify platform conflicts, focus restoration, assistive technology and text entry. Keep equivalent pointer controls and enforce normal completion rules.                    |
| Change feed        | Enter 82 as the last seen sequence, pause updates, add a sample event and resume.                            | Provide an authorized, ordered stream with durable cursors, retry deduplication and explicit recovery for expired cursors. Exclude secrets, private paths and session keys. |
| Offline import     | Preview Jira CSV, Linear CSV and GitHub JSON. Reimport the same sample to see duplicates skipped.            | Add file selection, column mapping, per-row validation and an import report. Preserve existing tasks, scope external IDs to their origins and support rollback.             |

## Preview limits

The browser simulates sessions, approvals, handoffs, Git lookup and connector delivery. The change feed demonstrates selected edits within the current tab. The import preview reads pasted IDs and titles for up to 100 rows and skips duplicate IDs within a project and format. No real repository, terminal, agent or issue tracker is contacted.
