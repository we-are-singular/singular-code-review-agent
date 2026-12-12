import modelPrices from "../model-prices.json" with { type: "json" }
import type { ReviewUsage } from "./review-telemetry.js"

/** Rates applied to any model missing from the table, so a new model still produces a comparable estimate. */
const FALLBACK_MODEL = "opencode-go/deepseek-v4.1-flash"
const FALLBACK_MULTIPLIER = 2

/**
 * Resolves USD-per-million rates for a model. Unknown models fall back to twice the
 * DeepSeek V4.1 Flash rates rather than dropping the estimate.
 */
export function resolveModelRates(model: string): { rates: readonly number[]; defaulted: boolean } {
  const prices = modelPrices as Record<string, number[]>
  const known = prices[model]
  if (Array.isArray(known)) {
    return { rates: known, defaulted: false }
  }
  const fallback = prices[FALLBACK_MODEL] ?? []
  return { rates: fallback.map(rate => rate * FALLBACK_MULTIPLIER), defaulted: true }
}

/** Applies fixed USD-per-million rates to normalized, disjoint token counters. */
export function estimateCostUsd(
  model: string,
  usage: Pick<ReviewUsage, "inputTokens" | "outputTokens" | "reasoningTokens" | "cacheReadTokens" | "cacheWriteTokens">
): number {
  const { rates } = resolveModelRates(model)
  const [input = 0, output = 0, read = 0, write = 0] = rates
  // OpenCode separates reasoning from output and cache hits/writes from input.
  return (
    ((usage.inputTokens ?? 0) * input +
      ((usage.outputTokens ?? 0) + (usage.reasoningTokens ?? 0)) * output +
      (usage.cacheReadTokens ?? 0) * read +
      (usage.cacheWriteTokens ?? 0) * write) /
    1_000_000
  )
}
