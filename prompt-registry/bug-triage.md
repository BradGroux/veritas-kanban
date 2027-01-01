# Triage a checkout bug

Customers see the wrong price after switching plans.

## Prompt

> Compare the two supplied checkout traces. Find the first step where the displayed total differs from the selected plan. Give me the shortest reproduction you can support, the expected and actual totals and the trace lines that show the difference. Keep customer identifiers out of the report.

## Check the response

If the traces show different currencies, ask for a matching pair before drawing a conclusion.

[Related procedure](../docs/SOP-user-feedback.md) · [All examples](README.md) · [Original 6.4 prompt](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/prompt-registry/bug-triage.md)
