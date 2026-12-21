# Agent policy checks

Before giving an agent a task, the owner reviews the requested access. The 6.4 policy engine has no direct replacement.

**Suggested owner** · Security lead · Review every 30 days

## Procedure

1. Write down the inputs, intended output and forbidden side effects. For a release review, allow reading the brief and producing a list of missing checks.
2. Read the skill and each action in the Library. An action description grants no access. Confirm the actual host permissions and available tools separately.
3. Ask for a read-only dry run. Review proposed changes before authorizing any external write.

## Verification and exceptions

Attach the approved scope and observed result. If the host offers broader access than intended, withhold the run until the operator narrows it.

[7.0 handbook](README.md) · [Migration and recovery](MIGRATION.md) · [Original 6.4 procedure](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/SOP-agent-policy-engine.md)
