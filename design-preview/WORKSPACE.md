# VERITAS 7.0 workspace proposal

[Open the gallery](README.md) · [Download the prototype](Veritas-7.html) · [Give feedback](https://github.com/BradGroux/veritas-kanban/discussions/1857)

Start with the Desktop release board. Compare it with Home to see what deserves attention across projects. Sample edits reset on reload. Reset preview also clears the remembered board. Use fictional data in the import preview.

## Returning to work

1. Open Developer portal, choose List and select Blocked first. Filter by Claude. Switch to Desktop release, choose Compact and return to Developer portal. Each board keeps its own choices.
2. Close and reopen the same file in the same browser profile. Look for Developer portal, List, Blocked first and Claude. Clear the filter. When storage is unavailable the preview remains usable for this session.
3. On Desktop release, open List and move VK-133 from Blocked to In progress. Compare [waiting for approval](shots/phone-wait.png) with [ready to act](shots/phone-next.png). The owner, overdue date and check count stay the same.
4. On VK-138, complete the last check, then mark the task Done. The row moves from the next check to Ready for review to Completed. Completed rows drop active deadlines.

Only project selection, layout, sorting and structured filters are remembered by this offline preview. Searches, task text, messages and sign-in state stay out of saved preferences. The real client must check current membership and project access before restoring a view. An explicit task link takes precedence over a remembered board.

## Review across views

| Place                              | Finding                                                                                 | Preview change                                                                                                                                         |
| ---------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| List, Cards and Compact            | The same task could show only a category on one view and an actionable step on another. | Lead with a blocker on blocked work and the first unchecked step on active work. Keep dates visible. For an empty checklist fall back to the category. |
| Home, pinned work and task details | Status or ownership could hide the next step. A cleared reason could stay searchable.   | Use the same task summary, remove obsolete blocker text from active search and retain its history.                                                     |
| Filtering and sorting              | Changing projects discarded prior choices. Saved filters can also yield an empty list.  | Restore each project separately. Show the active filters, a clear action on empty lists and the sort direction to assistive technology.                |
| Team review                        | A returned task could look like ordinary work. A stale approval could outlive an edit.  | Show the requested changes on the team board. Recheck the reviewer and invalidate stale approval in the simulation.                                    |

The VK-133 example kept its row height before and after the status change in Chrome and WebKit at widths from 290 to 1440 CSS pixels. Long text can wrap or truncate. The drawer preserves full task details. Production sign-in, synchronization and desktop restart still require release testing.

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
