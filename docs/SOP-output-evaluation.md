# Evaluate agent output

Use repeatable acceptance checks when the former scoring service is unavailable.

**Suggested owner** · Review lead · Review every 30 days

## Procedure

1. Agree on a correct example, an invalid input and an ambiguous case. Record the expected behavior for each before running the task.
2. Compare the submitted result against each case. For an importer, check valid rows, duplicate identities and missing project mappings.
3. Attach the evidence and mark each result passed, failed or unverified. Ask a reviewer to repeat the failing case.

## Verification and exceptions

Request changes for any unsupported claim. Preserve the original result with the revision so the reviewer can compare them.

[7.0 handbook](README.md) · [Migration and recovery](MIGRATION.md) · [Original 6.4 procedure](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/SOP-output-evaluation.md)
