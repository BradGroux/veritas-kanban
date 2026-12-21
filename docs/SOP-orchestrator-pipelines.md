# Rebuild a staged workflow

Reconstruct an old pipeline as an explicit procedure. The previous orchestrator configuration cannot be imported as an executable workflow.

**Suggested owner** · Engineering lead · Review every 30 days

## Procedure

1. List stages, dependencies, approval points and recovery steps. Start with build, test and release as separate stages.
2. Create an SOP with a check for each handoff. Link tasks that require independent ownership or review.
3. Rehearse on fictional data. Deliberately fail the test stage and check that the release owner withholds publication.

## Verification and exceptions

Record the failed rehearsal and the successful rerun. Keep deployment credentials outside the procedure and require independent release approval.

[7.0 handbook](README.md) · [Migration and recovery](MIGRATION.md) · [Original 6.4 procedure](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/SOP-orchestrator-pipelines.md)
