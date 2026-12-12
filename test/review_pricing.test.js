import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"

import { ReviewTelemetryCollector } from "../dist/lib/review-telemetry.js"
import { renderGitHubStepSummary } from "../dist/lib/render/github-summary.js"
import { writeReviewArtifacts } from "../eval/lib/review-artifacts.mjs"
import { buildEvalSummary } from "../eval/lib/analysis.mjs"
import { priceUsage } from "../eval/lib/pricing.mjs"
import modelPrices from "../dist/model-prices.json" with { type: "json" }
import sourceModelPrices from "../src/model-prices.json" with { type: "json" }

const model = "opencode-go/minimax-m3"
// OpenCode omits zero cache-write usage and separates reasoning from output.
const tokens = { inputTokens: 200, outputTokens: 160, thoughtTokens: 40, cachedReadTokens: 2000, totalTokens: 2400 }

function collect(samples, selectedModel = model, status = "ok") {
  const telemetry = new ReviewTelemetryCollector()
  samples.forEach((usage, index) => {
    const prompts = Array.isArray(usage) ? usage : [usage]
    const common = {
      runId: "fixture",
      spanId: `turn-${index}`,
      timestamp: 1,
      sequence: index + 1
    }
    for (const promptUsage of prompts) {
      telemetry.trace({
        ...common,
        type: "event",
        name: "acp.session.prompt.completed",
        attributes: promptUsage ? { usage: JSON.stringify(promptUsage) } : {}
      })
    }
    const lastUsage = prompts.at(-1)
    telemetry.trace({
      ...common,
      type: "span.end",
      kind: "agent",
      name: "agent.turn",
      status,
      durationMs: 1,
      attributes: status === "ok" && lastUsage ? { usage: JSON.stringify(lastUsage) } : {}
    })
  })
  telemetry.trace({
    runId: "fixture",
    spanId: "root",
    timestamp: 2,
    sequence: samples.length + 1,
    attributes: {},
    type: "span.end",
    kind: "evaluation",
    name: "evaluation",
    status,
    durationMs: 2
  })
  return telemetry.usage(selectedModel)
}

function result(usage) {
  return {
    status: "no-review",
    gate: { decision: "no-review", reason: "fixture", source: "deterministic" },
    body: "Ready.",
    generatedAt: "2026-09-11T12:00:00Z",
    repository: "owner/repo",
    prNumber: 1,
    provider: "opencode",
    model,
    attempts: [],
    durationMs: 2,
    usage,
    traceSummaries: [],
    providerCompletions: [],
    publication: [],
    publicationStatus: "completed",
    publicationError: null
  }
}

test("ACP turn totals become the displayed review estimate", () => {
  const usage = collect([tokens, tokens])
  assert.equal(usage.agentCalls, 2)
  assert.equal(usage.totalTokens, 4800)
  assert.equal(usage.cacheReadTokens, 4000)
  assert.ok(Math.abs(usage.estimatedCostUsd - 0.00084) < 1e-12)
  const summary = renderGitHubStepSummary(result(usage))
  assert.match(summary, /\| Estimated cost \| \$0\.0008 \|/u)
  assert.match(summary, /sum every model step of each Agent turn/u)
})

test("repair prompts contribute usage once without adding authored turns", () => {
  const usage = collect([[tokens, tokens]])
  assert.equal(usage.agentCalls, 1)
  assert.equal(usage.totalTokens, 4800)
  assert.equal(usage.cacheReadTokens, 4000)
  assert.ok(Math.abs(usage.estimatedCostUsd - 0.00084) < 1e-12)
})

test("completed prompt usage survives a later repair failure", () => {
  const usage = collect([[tokens]], model, "error")
  assert.equal(usage.agentCalls, 1)
  assert.equal(usage.totalTokens, 2400)
  assert.ok(Math.abs(usage.estimatedCostUsd - 0.00042) < 1e-12)
})

test("missing turns and invalid counters leave the estimate unavailable", () => {
  assert.equal(collect([]).estimatedCostUsd, null)
  assert.equal(collect([tokens, null]).estimatedCostUsd, null)
  for (const sample of [
    { ...tokens, inputTokens: null },
    { ...tokens, outputTokens: -1 },
    { ...tokens, cachedReadTokens: "2000" }
  ]) {
    assert.equal(collect([sample]).estimatedCostUsd, null)
  }
  for (const samples of [[[tokens, null]], [[null, tokens]], [[tokens, tokens], null]]) {
    assert.equal(collect(samples).estimatedCostUsd, null)
  }
})

test("unknown models fall back to twice the DeepSeek V4.1 Flash rates", () => {
  const fallback = "unknown/model"
  const usage = collect([tokens], fallback)
  assert.ok(Math.abs(usage.estimatedCostUsd - 0.000624) < 1e-12)
  assert.equal(collect([tokens], "toString").estimatedCostUsd, usage.estimatedCostUsd)
  assert.equal(priceUsage({ model: fallback, usage }).source, "default-rates")
})

test("DeepSeek Flash and its versioned name use the same fixed maximum rates", () => {
  const alias = collect([tokens], "opencode-go/deepseek-flash")
  const versioned = collect([tokens], "opencode-go/deepseek-v4.1-flash")
  assert.equal(alias.estimatedCostUsd, versioned.estimatedCostUsd)
  assert.ok(Math.abs(alias.estimatedCostUsd - 0.000312) < 1e-12)
  assert.equal(priceUsage({ model: "opencode-go/deepseek-flash", usage: alias }).costUsd, alias.estimatedCostUsd)
  assert.equal(priceUsage({ model: "opencode-go/deepseek-flash", usage: alias }).source, "price-table")
})

test("tuple arithmetic includes cache writes and separate reasoning exactly once", t => {
  modelPrices["fixture/model"] = [1, 2, 3, 4]
  sourceModelPrices["fixture/model"] = [1, 2, 3, 4]
  t.after(() => {
    delete modelPrices["fixture/model"]
    delete sourceModelPrices["fixture/model"]
  })
  const usage = collect(
    [
      {
        inputTokens: 1000000,
        outputTokens: 2000000,
        thoughtTokens: 1000000,
        cachedReadTokens: 3000000,
        cachedWriteTokens: 4000000
      }
    ],
    "fixture/model"
  )
  assert.equal(usage.estimatedCostUsd, 32)
  assert.equal(priceUsage({ model: "fixture/model", usage }).costUsd, 32)
})

test("two-value free-model tuples default both cache rates to zero", () => {
  const freeModel = "opencode-go/ox-alpha-free"
  const usage = collect([tokens], freeModel)
  assert.equal(usage.estimatedCostUsd, 0)
  assert.equal(priceUsage({ model: freeModel, usage }).costUsd, 0)
})

test("provider-reported cost stays authoritative for non-review pricing", () => {
  for (const costUsd of [0, 0.1234]) {
    const priced = priceUsage({ model, usage: collect([tokens]), reportedCostUsd: costUsd })
    assert.equal(priced.source, "provider")
    assert.equal(priced.costUsd, costUsd)
  }
})

test("eval exports carry review usage and the report prices it from the same table", t => {
  const directory = mkdtempSync(join(tmpdir(), "review-cost-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const usage = collect([tokens])
  const exported = writeReviewArtifacts(result(usage), directory, "2026-09-11T12:00:00Z")
  const stats = JSON.parse(readFileSync(exported.paths.stats, "utf8"))
  assert.equal(stats.totals.estimatedCostUsd, usage.estimatedCostUsd)
  assert.equal(Object.hasOwn(stats, "amlUsage"), false)
  assert.equal(Object.hasOwn(stats, "usageSource"), false)
  const summary = buildEvalSummary({
    runDir: directory,
    run: {
      status: "completed",
      jobs: [{ model, status: "completed", input: { slug: "fixture", ref: "owner/repo#1" }, files: exported.paths }]
    },
    judgments: []
  })
  assert.equal(summary.results[0].captureUsage.totalTokens, usage.totalTokens)
  assert.equal(summary.results[0].costUsd, usage.estimatedCostUsd)
  assert.equal(summary.results[0].costSource, "price-table")
})
