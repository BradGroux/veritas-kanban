# Worker Handoff Prompt

> **6.4 only.** For VERITAS 7, start with the [agent instructions](../docs/v7/examples/AGENTS.md) and [skill example](../docs/v7/examples/SKILL.md). Review [how to migrate a prompt](../docs/SOP-prompt-registry.md) before reusing these instructions.

Use this when a PM agent assigns work to a worker agent.

---

## Managed worker

```text
Integration mode: Veritas-managed. Use the assigned attempt and worktree. Complete the task and return the result, verification and any blocker in your final response. The adapter records lifecycle transitions and telemetry.
```

Return the outcome through the harness. Leave registration, start, timers, telemetry and completion callbacks to Veritas. For example, a managed worker could return this report.

```text
Integration mode: Veritas-managed.
Task task_20260204_abc123. Implemented the Google sign-in flow in web/src/components/auth/. The focused login and logout tests passed. Live provider sign-in remains unverified. No blockers.
```

## External worker

For an independently launched board worker, choose the HTTP or CLI prompt below. If you already own a registered provider attempt, follow the [external attempt protocol](../docs/AGENTS-TEMPLATE.md#external-self-reporting-agents) with its exact attempt ID and runtime manifest digest. Neither board workflow completes that attempt.

### External self-reporting example

Use this HTTP alternative for a fresh, independently assigned board task with manual telemetry. The [PRD walkthrough](../docs/features/prd-driven-development.md#agent-execution-loop) shows the request bodies. Choose one workflow for the entire task.

```text
Integration mode: external self-reporting board worker, no provider attempt.
Confirm the task is assigned to you and there is no active run. Check that autoTelemetry, autoTimeTracking and autoCompleteOnSubtasks are off.
PATCH /api/tasks/<TASK-ID> to in-progress. Start the timer and post one run.started event.
Complete and verify the work. Update subtasks and satisfy the configured review gates.
Stop the timer, PATCH the task to done and confirm the status with GET /api/tasks/<TASK-ID>. Only after success, post one run.completed event.
Read GET /api/telemetry/events/task/<TASK-ID> to confirm one start and one completion for this run. If a request times out, check state before retrying.
Do not combine this sequence with the CLI workflow or provider callbacks.
```

### CLI prompt

```
Integration mode: external board worker, CLI lifecycle only. Use a fresh task with automatic timers and subtask auto-completion off. Meet any review gates before finishing.
The CLI updates board status and timers. With autoTelemetry on, the server generates the start and completion events from those status changes. Do not post them again.
You are assigned task <TASK-ID>: <TASK-TITLE>

## Context
<BRIEF-CONTEXT>

## Acceptance Criteria
<ACCEPTANCE-CRITERIA>

## Instructions
1. Run `vk begin <TASK-ID>` to start (sets in-progress + timer + agent status)
2. Complete the work according to acceptance criteria
3. Update subtasks as you complete them
4. When done, run `vk done <TASK-ID> "<SUMMARY>"` with a completion summary

## Constraints
- Do not modify scope without PM approval
- Escalate blockers immediately via `vk block <TASK-ID> "<REASON>"`
- Follow the proportional verification cadence in `AGENTS.md`; use focused
  checks for ordinary work and record the selected pull-request tier
## Resources
- API: http://localhost:3001/api
- Docs: docs/GETTING-STARTED.md
- Board: http://localhost:3000

Check the task status after the transition. Report back when complete or if blocked.
```

---

## CLI example

```
Integration mode: external board worker, CLI lifecycle only. Use a fresh task with automatic timers and subtask auto-completion off. Meet any review gates before finishing.
The CLI updates board status and timers. With autoTelemetry on, the server generates the start and completion events from those status changes. Do not post them again.
You are assigned task task_20260204_abc123: Implement OAuth login flow

## Context
Users need to authenticate via Google OAuth. Backend endpoints exist, need frontend integration.

## Acceptance Criteria
- [ ] Login button on landing page
- [ ] Redirect to Google OAuth
- [ ] Handle callback and store session
- [ ] Display user avatar when logged in
- [ ] Logout functionality

## Instructions
1. Run `vk begin task_20260204_abc123`
2. Implement the login flow in web/src/components/auth/
3. Run `vk done task_20260204_abc123 "Implemented OAuth with Google provider"`
4. Confirm status is done with GET /api/tasks/task_20260204_abc123.
```
