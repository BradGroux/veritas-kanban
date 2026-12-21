# Session token costs

> Legacy workspace reference. The commands and screens below apply to the earlier stack. See the [VERITAS 7 handbook](../README.md) for current instructions.

Run `scripts/get-session-tokens.sh <sessionKey> <taskId> [agent]` with Bash, jq and a configured Clawdbot CLI. Add `--emit` before the session key to post one `run.tokens` event through `scripts/emit-telemetry.sh`. The helper always prints the session result as JSON. A missing session or failed lookup produces an error field and no event.

The optional `cost` field is in USD. Read `costSource` alongside it.

| Source      | Meaning                                                                                                                                               |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `reported`  | A nonnegative numeric session `cost`, including zero, takes precedence. A numeric cost supplied directly to the emitter also defaults to this source. |
| `estimated` | The helper multiplied the session's token counts by its bundled model rates. These are static estimates and can differ from an invoice.               |
| `unknown`   | No price was available. The event retains the token counts and omits `cost`.                                                                          |

Estimates require valid nonnegative integer input and output counts. Two explicit zeros are valid. Missing or malformed counts yield unknown cost unless the session supplies a numeric amount. Available counts are retained and missing counts are represented by zero in token fields.

The bundled rates in `scripts/get-session-tokens.sh` are USD per million tokens. Only the listed IDs and their eight-digit date suffixes match. The helper uses explicit `cacheTokens` when available. Otherwise it treats the positive remainder of total tokens after input and output as cache reads. It sums the three products and divides by one million.

| Model                              | Input | Output | Cache read |
| ---------------------------------- | ----: | -----: | ---------: |
| claude-opus-4-5                    |    15 |     75 |       1.50 |
| claude-sonnet-4, claude-3-5-sonnet |     3 |     15 |       0.30 |
| claude-3-5-haiku                   |  0.80 |      4 |       0.08 |
| claude-3-haiku                     |  0.25 |   1.25 |       0.03 |

For example, 100,000 input tokens on claude-sonnet-4 with no output or cache reads yield an estimated $0.30. The same counts on an unlisted model have unknown cost unless the session supplies an amount.

## Reading totals

Token, task, daily, agent and monthly budget metrics retain their numeric v1 fields as USD subtotals of known amounts. Read the accompanying `costSource` before displaying or comparing them. An `unknown` subtotal has no priced events, so its numeric placeholder of zero cannot establish that usage was free. A `partial` subtotal excludes unpriced usage. `mixed` combines multiple known sources. `unattributed` indicates a numeric value without a recorded source, including legacy events. Previously recorded amounts are retained because their origins cannot be inferred. Use JSON export for provenance.

The `vk usage` summary and `--agent` view read `totalCost` and `costSource` from the token metrics API. Older servers without totals display `Unknown`. The `--task` view labels partial amounts as known subtotals and suppresses incomplete per-run averages. Use `--json` to see the raw fields.

The task average includes only fully priced task entries. Per-run figures on incomplete entries cover known spend only. Agent recommendations exclude incomplete prices. If a cost limit is set, unpriced events raise at least a warning. Budget projections use the known subtotal divided by elapsed days and multiplied by days in the month. Token limits still include unpriced usage.

Pre-run task forecasts use fully priced historical task samples, including zero. When no usable samples exist, the prediction service keeps its $0.15 USD starting estimate and reports a sample size of zero. Project adjustments skip unpriced token events. Forecasts do not create or modify telemetry.

Run `node --test scripts/test-session-tokens.mjs` for synthetic session and emission checks. The fixtures replace both Clawdbot and curl and need no connection.
