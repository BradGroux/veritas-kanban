# Implement a pricing calculation

The checkout needs an annual savings figure.

## Prompt

> In the supplied checkout, update only the savings function in price.cjs. Inputs are integer cents. Return twelve monthly payments minus one annual payment. Keep the existing function signature and tests. Leave the changes in the checkout. VERITAS will run the tests. Stop if the inputs use different units.

## Check the response

For monthly 2400 and annual 24000, expect 4800. An annual price of 28800 gives zero. In **Results**, check that the patch changes only the savings function and that the test log covers both cases. If either case is missing, verify it separately before accepting the change.

[Related procedure](../docs/SOP-codex-integration.md) · [All examples](README.md) · [Original 6.4 prompt](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/prompt-registry/feature-development.md)
