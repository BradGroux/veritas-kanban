# Use Codex with a task

Give a coding agent a bounded repository task and an independent check.

**Suggested owner** · Engineering lead · Review every 30 days

## Procedure

1. Read the repository AGENTS.md. Record the base commit, task ID and files in scope. Use a disposable checkout for testing.
2. Provide a reproduction and acceptance check. For duplicate issue imports, require two repositories with the same issue number and a second preview.
3. Inspect the diff and run the focused test. Attach the commit and test result to the task, then ask a reviewer to repeat the case.

## Verification and exceptions

Stop for unexpected file changes or missing credentials. Keep the working diff for review and never paste a session file into a prompt.

[7.0 handbook](README.md) · [Migration and recovery](MIGRATION.md) · [Original 6.4 procedure](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/SOP-codex-integration.md)
