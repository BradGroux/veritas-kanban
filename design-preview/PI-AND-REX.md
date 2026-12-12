# Pi and Rex in VERITAS 7.0

**Pi is planned for 7.0 as an opt-in executor. Rex is a proposed optional terminal companion.** The [prototype](Veritas-7.html) simulates both. In VK-133, choose Run → Executor → Pi and Follow run → Rex terminal. Change the executor to see how the same terminal view could work with other agents.

[Light example](shots/task-pi-rex.png) · [Dark example](shots/task-pi-rex-dark.png) · [Provider settings](shots/settings-agents.png)

## What works today

The [6.4 provider list](../docs/AGENT-PROVIDERS.md) has no Pi adapter. VK can speak ACP v1. Pi's own RPC protocol differs from ACP. A [third-party ACP bridge](https://zed.dev/acp/agent/pi) is a compatibility experiment until it passes VK's session, permission and cancellation tests.

An isolated Pi 1.8.0 probe using ephemeral state, disabled tools, extensions and MCP returned successful responses for `get_state`, `get_session_stats` and an idle `abort`. It did not run a model, cancel active work or test an ACP bridge. The Rex CLI review covered version 1.0.2-preview.3 and its documented command surface. No live sessions were opened or inspected.

## Pi delivery criteria

1. Register a disabled-by-default Pi profile in Settings → Agents. Preserve existing routing. Detect the binary, supported RPC version, model readiness and policy compatibility separately. Show “Model setup required” when appropriate.
2. Launch [Pi RPC](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md) directly in the assigned worktree. Use a private per-attempt session and explicit environment. Reject unsupported tool policies before dispatch. Keep extensions, project discovery and unapproved tools disabled. Require enforceable isolation and approval before allowing writes.
3. Subscribe before sending a prompt. Correlate responses by ID and map tool activity, messages, usage and errors into VK's ordered run journal. Handle a prompt consumed without starting a run. For Pi 1.8.0, wait for `agent_settled` across retries, then verify the outcome and required evidence before advancing the task.
4. Bound abort and process cleanup. Only offer resume for a verified session tied to the same workspace, task and attempt. Test model failure, interruption, retries, malformed output, concurrent tasks and restart without duplicate work.
5. Gate availability on a real model-backed task, active cancellation, denial before side effects, verified worktree isolation and accurate results in web and desktop. Retain the normal board experience when Pi is absent.

## Rex extension options

| Priority | Experience                                                                                                                                                       | Boundary                                                                                                                                                                                                              |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First    | Open a read-only run monitor in a new Rex tab for a selected local session. Offer a return link to the VK task.                                                  | Use the [CLI](https://www.superlogical.com/rex/docs/automate/cli) with explicit session ID, worktree and direct arguments. Store the returned window and block IDs per attempt. Never take over an existing terminal. |
| Next     | Report working, awaiting approval, failed and finished states through the [Program Status Protocol](https://www.superlogical.com/rex/docs/build/program-status). | Emit short, sanitized status summaries from VK. Keep approval and completion in VK. No terminal scraping or raw transcript export.                                                                                    |
| Later    | Restore the monitoring view after a restart using the [Program Resume Protocol](https://www.superlogical.com/rex/docs/build/program-resume).                     | Revalidate access and attempt identity. Reconnect the viewer only. Never repeat the prompt or restart execution automatically.                                                                                        |

Rex documents [Pi skill support](https://www.superlogical.com/rex/docs/automate/agent-skill) without a Pi hook. Keep the monitor independent of agent skills so it also works for Codex and Claude Code. Treat terminal control by an agent as a separate opt-in capability.

Test missing Rex, stale IDs, disconnects, two simultaneous tasks, access revocation and a closed tab. None should change the underlying run or disclose another task's data. Start on the local desktop. Defer remote attachment until host identity and authorization are explicit.
