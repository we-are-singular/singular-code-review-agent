# Cost and token accounting

`src/model-prices.json` is the shared model-to-price map for production summaries and eval reports. Each value is `[input, output, cacheRead?, cacheWrite?]` in USD per million tokens; omitted cache rates default to zero. It stores fixed rates, with no time or context schedules. DeepSeek uses the highest published rates at all times. Add or replace a row when a model is added or tested; the Git revision identifies the snapshot.

The price snapshot was fetched from [Models.dev's API](https://models.dev/api.json) on 2026-09-11, with DeepSeek set to the highest rates in [OpenCode Go's published table](https://opencode.ai/docs/go/#usage-limits): `[0.30, 1.20, 0.006]`. Models.dev is the [catalog consumed by OpenCode](https://github.com/anomalyco/opencode/blob/v1.18.18/packages/core/src/models-dev.ts), which fetches it from `models.opencode.ai` by default. OpenCode's public `/zen/go/v1/models` endpoint lists model IDs but exposes no prices. These are approximate fixed values, not a claim about the Go account's actual charges or allowances.

## Token counts

Token counts come from OpenCode's ACP `PromptResponse.usage`, forwarded unchanged by AML and summed per completed prompt in `ReviewTelemetryCollector.usage()`. OpenCode v2 builds that usage from the whole turn: [`record_step`](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/cli-rs/crates/acp/src/translate.rs#L642) adds every `SessionStepEnded` and every `SessionStepFailed` that reported tokens, and [`response`](https://github.com/anomalyco/opencode/blob/v2.5.1/packages/cli-rs/crates/acp/src/translate.rs#L313) emits the summed turn totals. Tool-loop continuations and retried requests are therefore counted.

OpenCode normalizes the counters: input excludes cache reads and writes, output excludes reasoning, and zero fields are omitted. `estimatedCostUsd` stays null when any completed prompt is missing usable counters, so a partial sample is never priced as a whole review.

Not counted: child-session work (subagents and child compactions) and requests that failed without recorded usage. The reviewer denies `task` and `subagent` and disables title generation, so the main loop is the whole turn.

## Cost estimates

`estimateCostUsd` applies the price map to the available counters and is shared by production summaries and eval reports. Reasoning is charged at the output rate, matching OpenCode's normalization. A model missing from the map falls back to twice the `opencode-go/deepseek-v4.1-flash` rates, so a newly added model still produces a comparable estimate instead of `n/a`; `resolveModelRates` reports whether that fallback was used, and eval reports label it `default-rates`.

ACP usage carries no per-step model identity, so every step is priced at the configured review model. Estimates are fixed-rate approximations, not a reconciled provider bill.

The Go API advertises `deepseek-flash`; [OpenCode maps that name to DeepSeek V4.1 Flash](https://github.com/anomalyco/opencode/blob/dev/packages/stats/core/src/domain/model-normalization.ts). Both names have explicit entries in the map with the same fixed maximum rates. Models.dev lists `deepseek-v4.1-flash` but omits the alias, so OpenCode can select only the versioned name. Adding prices does not make a model selectable.

## Offline verification

`test/fixtures/acp-usage.mjs` drives one Agent turn against a local fake OpenAI-compatible endpoint, with no provider credentials or paid inference. It asserts that the ACP totals equal the sum of every served model request, that a retried request contributes only its successful attempt, and that two parallel Agents stay separate. Run it from the repository root after `npm run build`:

```bash
for mode in normal retry parallel; do
  docker run --rm --network none -e FIXTURE_MODE="$mode" \
    --mount "type=bind,source=$PWD/test/fixtures/acp-usage.mjs,target=/usr/local/lib/singular-code-review/test/fixtures/acp-usage.mjs,readonly" \
    --mount "type=bind,source=$PWD/dist,target=/usr/local/lib/singular-code-review/dist,readonly" \
    --entrypoint node singular-code-review:eval \
    /usr/local/lib/singular-code-review/test/fixtures/acp-usage.mjs || break
done
```

Measured on 2026-12-12 with `wearesingular/aml-agent-sandbox:0.7.0-opencode` (OpenCode v2.5.1) and AML SDK 0.10.0:

| Scenario                             | Model requests | ACP total tokens |
| ------------------------------------ | -------------: | ---------------: |
| Read tool followed by final response |              2 |            3,600 |
| Same loop with one HTTP 503 retry    |              2 |            3,600 |
| Two parallel Agents                  |              4 |            7,200 |

These are deterministic fixture counters, not a measured production multiplier.

## History

OpenCode v1 built `PromptResponse.usage` from the turn's final assistant message only, so a turn with tool calls reported one request of many ([OpenCode #41660](https://github.com/anomalyco/opencode/issues/41660)). The reviewer carried a temporary override that redirected each Agent's database and re-read stored `step-finish` parts. OpenCode v2 changed its database schema and fixed the ACP aggregation, so that override was removed on 2026-12-12 and the reviewer's published usage is AML's ACP accounting. Do not reintroduce a database reader for this purpose without a new measured gap.

## Comparing a real Go trace

Before a live test, agree on one model and one review target with the operator. Retain its start/end time, reviewed commit, provider session IDs, and raw usage in private artifacts, then compare all matching provider requests, including tool continuations, auxiliary requests, failures, and retries. Use the same account and time window. Publish only anonymized totals; an incomplete UI excerpt cannot establish billed cost or a universal correction multiplier.
