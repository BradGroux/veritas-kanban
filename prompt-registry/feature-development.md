# Feature Development Prompt

> **6.4 only.** For VERITAS 7, start with the [agent instructions](../docs/v7/examples/AGENTS.md) and [skill example](../docs/v7/examples/SKILL.md). Review [how to migrate a prompt](../docs/SOP-prompt-registry.md) before reusing these instructions.

Use this for end-to-end feature implementation.

---

## Managed worker

```text
Integration mode: Veritas-managed. Use the assigned attempt and worktree. Complete the task and return the result, verification and any blocker in your final response. The adapter records lifecycle transitions and telemetry.
```

## External worker

The prompt below assumes an independently launched board worker. Use the CLI lifecycle once. For an agent that owns a registered provider attempt, use the [external attempt protocol](../docs/AGENTS-TEMPLATE.md#external-self-reporting-agents) in place of the CLI lifecycle.

## Prompt

````
Integration mode: external board worker.
Implement feature: <FEATURE-TITLE>

## Task
<TASK-ID>

## Requirements
<REQUIREMENTS>

## Technical Context
- Stack: <TECH-STACK>
- Relevant files: <FILE-PATHS>
- Related features: <REFERENCES>

## Implementation Steps

1. **Understand** — Read the requirements and existing code
2. **Plan** — Outline the approach (update task description with plan)
3. **Implement** — Write the code in small, testable increments
4. **Test** — Verify functionality works as expected
5. **Document** — Update relevant docs/comments

## Deliverables
- [ ] Working implementation
- [ ] Unit tests (if applicable)
- [ ] Updated documentation
- [ ] Completion summary

## Constraints
- Follow existing code patterns in the codebase
- All new endpoints need auth middleware
- Changes affecting shared types go in `shared/src/`
- Follow the verification cadence in `AGENTS.md`: type-check touched packages
  and run focused regression tests during ordinary implementation
- Run the complete workspace suite only when deterministic CI selects it or at
  an explicit integration, critical-security, or release milestone

## Workflow
```bash
vk begin <TASK-ID>
# ... implement ...
pnpm --filter <TOUCHED-PACKAGE> typecheck
pnpm --filter <TOUCHED-PACKAGE> exec vitest run <FOCUSED-TEST>
vk done <TASK-ID> "Implemented <FEATURE>: <SUMMARY>"
```

````

---

## Example

```
Integration mode: external board worker.

Implement feature: Task time tracking

## Task

task_20260204_xyz789

## Requirements

- Start/stop timer per task
- Track total time across sessions
- Display in task detail panel
- CLI commands: vk time start/stop/show

## Technical Context

- Stack: React + Express + TypeScript
- Relevant files: server/src/services/task-service.ts, web/src/components/task/
- Related features: Task status updates

```
