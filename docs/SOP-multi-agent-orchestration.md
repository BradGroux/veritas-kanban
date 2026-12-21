# Coordinate agent handoffs

Use separate tasks when agents produce independently verifiable results.

**Suggested owner** · Project manager · Review every 30 days

## Procedure

1. Create one task per change and link prerequisites. For an API and UI change agree on the response format first.
2. Give each agent a separate working copy and a narrow file scope. Record the starting revision and expected output on its task.
3. Check attempts before handing over. Compare the outputs and run an integration test against the combined revision.

## Verification and exceptions

If both agents changed the same field, preserve each proposal and ask the owner to select a result. Record the final revision and checks.

[7.0 handbook](README.md) · [Migration and recovery](MIGRATION.md) · [Original 6.4 procedure](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/SOP-multi-agent-orchestration.md)
