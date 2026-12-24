# Review task transitions

Replace historical lifecycle hooks with explicit checks. A status change does not prove an external job ran.

**Suggested owner** · Engineering lead · Review every 30 days

## Procedure

1. Inventory the old trigger, actor, conditions and expected side effect. Disable duplicate execution before cutover.
2. Turn each required step into an SOP check with a named owner. For a release, require tests before changing the task to review.
3. Perform the transition in a test project. Check the task history and verify external results at the destination.

## Follow a transition from a 7.0 script

A shared server records changes in task history and sends inbox notices to eligible recipients. A script can read the committed changes with a signed-in `vk` session. The old outbound hook configuration stays in the 6.4 backup. VERITAS does not resume webhook delivery on import.

```sh
vk api changes limit=50
# Save the returned cursor after processing the page.
vk api changes "cursor=$CURSOR" limit=50
# Replace 1 with the task ID from an event.
printf '%s\n' '{"task":1}' | vk api history --stdin
```

Match the event sequence number to the history row. Page through older rows with `before` if needed. A field name tells you what changed. Check the corresponding task revision and decision before acting. Never treat an activity message or an inbox notice as proof of approval.

| Earlier trigger | What to check in 7.0 |
| --- | --- |
| `onCreated` | The event kind is `created`. Ignore records loaded during the initial inventory. |
| `onStarted` | The status field `s` changed to 1. |
| `onBlocked` | A change to `block` can also mean the blocker cleared. Check the task and stop if its revision has moved on. |
| `onCompleted` | The status changed to 3. Verify the accepted work revision separately if review is required. |
| `onArchived` | The location field `bin` changed to `archive`. |

Process every page while `more` is true. Keep the cursor with the workspace and record which events already caused an external action. An expired cursor requires a fresh inventory. Reconcile external results before resuming so a restore cannot trigger duplicate deliveries.

## Verification and exceptions

If a required hook has no equivalent, document the manual owner and retain the original configuration. Block cutover until the owner accepts the replacement.

[7.0 handbook](README.md) · [Migration and recovery](MIGRATION.md) · [Original 6.4 procedure](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/SOP-lifecycle-hooks.md)
