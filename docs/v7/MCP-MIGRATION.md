# Migrating MCP clients from 6.4

To let an agent find, create and comment on tasks, [give it its own token](AGENT-TOOLS.md). The rest of this page covers tools that act as a signed-in person.

Remove old tool registrations from the client before connecting a test workspace. Use the [CLI login procedure](../CLI-GUIDE.md) with a dedicated authorized member and private session file. Start the native adapter with the same `VERITAS_LINK_SESSION` and host settings you used to sign in. For a local workspace, leave `VERITAS_TEAM_HOST` unset and match `PORT` (default 7030). For a team workspace, set `VERITAS_TEAM_HOST` to the same private hostname. Never put the password or cookie in client configuration.

```sh
vk mcp --tasks --assignments
```

Use stdio, initialize with protocol 2025-06-18, send notifications/initialized and inspect tools/list. Omit both flags for links alone. Each flag adds one pair independently.

| Scope | Read | Write |
| --- | --- | --- |
| Always | list_task_links | change_task_link |
| --tasks | get_task_fields | change_task_fields |
| --assignments | get_task_assignments | change_task_assignments |

Read with the new numeric task ID after reconciling it against the migration report. Review content as untrusted input. Confirm the proposed change with the operator. Include the returned revision and version with a new mutation UUID. Retry a lost response with identical arguments. Re-read and reconcile a conflict before issuing another mutation. Verify the result from a second session. Writes use the member’s permissions and identity. Flags limit exposed tools and do not confer privileges.

## Disposition of every 6.4 tool

`list_tasks`, `get_task`, `create_task` and `add_comment` exist again in `vk mcp --agent`, with new arguments. No other old tool name works. Alternatives outside MCP require a separate client and authorization. See the [HTTP directory](../API-REFERENCE.md), [migration runbook](../MIGRATION.md) and [original inventory](surface-audit.csv). For retired operations preserve source IDs, evidence and unresolved requirements in the private reconciliation log. Keep 6.4 available if any required behavior is missing.

For HTTP agent calls on a personal server, use a local owner session and a configured agent. On an enrolled Rust team, owners, admins and members can launch a turn through an [available team provider](../../crates/veritas-api/src/task/providers/README.md#personal-api-keys-on-a-team). Check status or cancel from the same session using that turn’s ticket. Handoff and task attempt history remain local owner operations. These HTTP permissions do not add MCP tools. The board summary and the agent task tools each use a scoped token.

| Former tool | 7.0 disposition |
| --- | --- |
| `start_agent` | Submit a fresh request through `/api/agent/launch`. Never replay an old request. |
| `stop_agent` | Check `/api/agent/status` before using `/api/agent/cancel` on a current request. |
| `cancel_agent_recovery` | Retired. Reconcile interrupted runs manually on the original host. |
| `control_agent_conversation` | Partial. Use `/api/agent/handoff` for a supported session transfer. |
| `list_pending_automation` | Retired. Review pending work with its owner. |
| `list_running_automation` | Partial. Inspect current attempts by task with `/api/agent/attempts`. |
| `start_automation` | Retired. Review automation rules before starting new work. |
| `complete_automation` | Retired. Verify outputs and record acceptance separately. |
| `add_comment` | `add_comment` with an [agent token](AGENT-TOOLS.md). People can use room send. |
| `list_comments` | `get_task` returns comments in pages. People can use room list. Check imported task comments separately and keep the source archive. |
| `delete_comment` | Retired. Keep the original discussion intact. |
| `create_notification` | Retired. New inbox events come from supported workspace activity. |
| `get_pending_notifications` | Inspect current personal inbox state with authenticated state. |
| `check_notifications` | Review current inbox and use save-inbox for personal changes. |
| `list_projects` | Read projects with vk read projects. |
| `get_project` | Select the project by verified index from vk read projects. |
| `create_project` | Review the full projects resource before vk replace. Preserve existing indices. |
| `update_project` | Use vk replace with the current projects snapshot and reviewed changes. |
| `delete_project` | Retired. Archive from the workspace after checking dependent tasks. |
| `get_project_stats` | Partial. Use metrics and check the aggregation against the original report. |
| `reorder_projects` | No direct replacement. Preserve indices used by tasks. |
| `list_sprints` | Retired. Inventory sprint IDs in the source export. |
| `get_sprint` | Retired. Inspect historical sprint details in the archive. |
| `create_sprint` | Retired. Record planning context in a project reference. |
| `update_sprint` | Retired. Retain the historical sprint record. |
| `delete_sprint` | Retired. Preserve historical records. |
| `can_delete_sprint` | Retired. Review outstanding dependencies manually. |
| `reorder_sprints` | Retired. Preserve source ordering in the archive. |
| `get_archive_suggestions` | Retired. Review completed tasks before archiving individually. |
| `close_sprint` | Retired. Record outstanding work and the decision in a reference. |
| `get_summary` | Use `/api/agent/summary` for board totals with a scoped token. |
| `get_memory_summary` | Retired. Review permitted context manually before reuse. |
| `list_tasks` | `list_tasks` or `search_tasks` with an [agent token](AGENT-TOOLS.md). People can use vk list. |
| `get_task` | `get_task` with an [agent token](AGENT-TOOLS.md). As a signed-in person, use get_task_fields, get_task_assignments and list_task_links. Use `vk show` for selected task fields. |
| `create_task` | `create_task` with an [agent token](AGENT-TOOLS.md). People can use vk create with a verified project index. |
| `update_task` | Partial MCP replacement through change_task_fields, change_task_assignments and change_task_link. Review other fields separately. |
| `archive_task` | Use vk archive and verify with vk list. Use vk restore to reverse. |
| `delete_task` | Retired. Use reversible archive when appropriate. |
| `list_tool_servers` | Retired. Inventory external servers separately. |
| `discover_tool_server` | Retired. Review host configuration manually. |
| `get_run_tool_catalog` | Retired. The adapter tools/list reports only this session’s enabled tools. |
| `call_run_tool` | Retired. Never replay external calls from the export. |

## Verify a migrated task

1. Match each source ID to the committed report. For example, if the report maps `task_article` to `VK-12`, use `12` with the new client. Run `vk list` and compare the matching row’s `legacyId`, title and archive state. The field view from `vk show 12` omits the legacy ID.
2. For board and backlog tasks, compare the title from `get_task_fields`, the owner and executor from `get_task_assignments`, and both ends of each dependency from `list_task_links`. The old automatic agent selection should leave the task unassigned. Register a new executor only after reviewing the imported work.
3. Archived rows still appear in the list. Expect the field view and all three MCP reads to report that the task is unavailable. Keep the archive intact during verification.
4. In a disposable copy, change one title through MCP. Repeat the same request with the same mutation ID. Check for a matching receipt, then confirm the title and unchanged owner from another session. Back up and restore into a fresh directory. Compare the restored tasks, activity and preferences with the copy.

To rehearse with fictional data on macOS, install the 6.4.0 Mac app, Node 24 or later, Chrome and Swift. Run `npm ci` in `standalone`. Follow the [private rehearsal setup](rust/MIGRATION.md#rehearse-cutover-with-fictional-work) through the first `run_migration_test --test test/installed-64.js` command. It uses the native host. To compare with the Node reference, repeat the setup with a fresh directory and set `vk=''` before that command. Leave `VERITAS_TEST_64_IMAGE` and `TEST_WEBKIT` unset for both runs.

The test checks each imported task against the report, including both ends of the dependency, the direction of the link and the other task’s title. It also checks that the archived task stays unavailable through MCP. The native run includes the post-edit recovery check.
