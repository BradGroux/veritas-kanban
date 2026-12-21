# Review task transitions

Replace historical lifecycle hooks with explicit checks. A status change does not prove an external job ran.

**Suggested owner** · Engineering lead · Review every 30 days

## Procedure

1. Inventory the old trigger, actor, conditions and expected side effect. Disable duplicate execution before cutover.
2. Turn each required step into an SOP check with a named owner. For a release, require tests before changing the task to review.
3. Perform the transition in a test project. Check the task history and verify external results at the destination.

## Verification and exceptions

If a required hook has no equivalent, document the manual owner and retain the original configuration. Block cutover until the owner accepts the replacement.

[7.0 handbook](README.md) · [Migration and recovery](MIGRATION.md) · [Original 6.4 procedure](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/SOP-lifecycle-hooks.md)
