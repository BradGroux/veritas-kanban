# Review changes in agent behavior

Repeat this check when instructions, providers or available tools change. Retain 6.4 drift baselines separately.

**Suggested owner** · Operations lead · Review every 30 days

## Procedure

1. Select a fixed fictional task and define the expected answer. For example, a release brief without a test result must identify missing evidence.
2. Run the same input with each approved configuration in isolation. Record skill versions, tools and outputs without secrets.
3. Compare omissions, unsupported claims and side effects. Ask a second person to repeat any surprising result.

## Verification and exceptions

Keep both outputs and the review decision. If the new version approves incomplete work, restore the previous instructions and repeat the test.

[7.0 handbook](README.md) · [Migration and recovery](MIGRATION.md) · [Original 6.4 procedure](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/SOP-behavioral-drift-detection.md)
