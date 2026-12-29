# Planning trial baseline at 11ba34a3

[V00](https://github.com/BradGroux/veritas-kanban/issues/2392) covers the starting point for the [six cases](https://github.com/BradGroux/veritas-kanban/issues/2391). Complete the baseline before reading the proposed instructions. Keep the scoring notes away from the participant until the first attempt ends.

## V00-A · What to record

Use a fresh copy for each attempt. Start the clock when the operator sees the goal and starting records. At each checkpoint below, record elapsed seconds, the action taken, any error, the first request for help and the exact help received. Count each click, shortcut or completed text edit once. Keep setup and reset time separate. Stop at the stated finish or record where work stopped. Leave missing measures blank. A blank never counts as zero.

| Case | Start | Checkpoints in order | Finish |
|---|---|---|---|
| T1 Customer launch | Open the offer and three drafts | Compare prices and units, start review, change the terms, inspect the recipient copy | Record what needs a new review and what can go out |
| T2 Supplier choice | Read the rota and two proposals | Trace each claim, check export evidence, collect objections, compare options | Save a decision, trial limit and reason to reconsider |
| T3 Service problem | Read the two messages | Match order IDs, reconcile totals, check whether a replacement started | Record one case, remaining uncertainty and the next safe action |
| T4 Meeting | Receive the notes twice | Separate ideas from commitments, resolve names, review assignments, inspect the recap | Count saved actions and check the proposed recipient text |
| T5 Software change | Open the same result in two clients | Start a note, expire the exception, change the work, disconnect, retry and reconnect | Reload both clients and compare decisions, check and draft |
| T6 Spelling | Open the saved task offline with no provider | Edit the title, save, reopen offline | Read the corrected title and record any extra prompts |

Record the first attempt before helping. Keep failed attempts and repeat on a new copy with the same inputs. Stop on a false approval, an unapproved action, missing work or a duplicate change. Preserve the evidence and resolve the cause before expanding. Never send a real message or place an order.

## V00-B · Existing product

These observations describe the original trial build. Use the [current trial guide](run.md) to record a new attempt. Keep those observations separate from the original results.

Source 11ba34a3449fadff5130ad7972d5821a2efbb61c. Local automation by Codex on macOS 27.2.1. Web checks used Node 26.15.1 and Chrome 159.0.8154.113. The Mac check uses the local Swift debug app and bundled web client. This record does not certify either signed channel.

| Client and role | Task and goal | Review and delivery | What the pilot still needs to establish |
|---|---|---|---|
| Personal web, local owner | Offline title edit survived reload. Objective checks retained evidence. A backup preserved work and history. | Manual delivery survived reload. Personal work has no second signed-in teammate. | Measure the quick edit. Check coverage of unlinked outcomes. Run multi-account cases on the shared server. |
| Shared web, test owner | Title edit survived reload. Planning retained estimate and destination. The objective tests retained check evidence. | Revision, actor and destination matter to approval. Manual delivery records separate approval, confirmation and recovery. | Test repeated input, independent account views, changed terms, objections, disconnected drafts and recipient privacy. |
| Mac, personal owner | The personal board bundles the same task and goal UI. Native storage and window handling need separate checks. | The bundled client includes task review and manual delivery. Multi-account review requires a shared workspace. | Measure offline reopening and repeat the shared cases in connected windows. Direct and Store results remain untested. |

Reproduce from standalone with `node --test --test-concurrency=2 test/{goals,planning,deliveries,workflow,personal-backup}.test.js` in zsh. All 20 tests passed. For the title check, create “Correct the shiping address”, open the task, disconnect the personal browser, choose Edit task, correct “shipping”, save and reload. Repeat online on a shared board. Both kept the correction. The Mac command from mac is `bash script/build_and_run.sh --verify`. The debug app passed personal save, reload, backup, history, erasure and isolation. Local server sign-in, live updates, reload and returning to the personal draft also passed. No human timing was inferred.

## V00-C · Who collects missing observations

The maintainer operates each role with a separate test account. The maintainer records T1–T6 on the current build, the procedure trial and each retest. Codex tracks the build, reset and technical checks. All six human observations are untested. Account switching can demonstrate access boundaries. It cannot measure independent judgment or a first encounter with unfamiliar instructions. Those observations remain untested for the maintainer to collect with other readers.

Allow 45 minutes per role and 100 MB per disposable workspace. No paid calls. At the limit, stop and record what remains. Compare the same cases and roles by confirmed problems, missed outcomes, incorrect decisions, duplicate or lost changes, help and elapsed time. Compare T6 by action count and median time. Record the owner's V05 decision before changing the product.
