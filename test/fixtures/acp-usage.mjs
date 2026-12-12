// Offline integration probe. Run in the stock reviewer image with --network none;
// docs/cost-telemetry.md contains the exact command. No real model is contacted.
// It proves that OpenCode v2 ACP turn usage sums every model request of the turn.
import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AmlRuntime, Agent, Parallel, opencodeAgent } from "@aml-jsx/sdk"
import { jsx } from "@aml-jsx/sdk/jsx-runtime"

import { ReviewTelemetryCollector } from "../../dist/lib/review-telemetry.js"

const mode = process.env.FIXTURE_MODE ?? "normal"
assert.ok(["normal", "retry", "parallel"].includes(mode))
const root = mkdtempSync(join(tmpdir(), "review-acp-usage-"))
const readPath = join(root, "context.txt")
writeFileSync(readPath, "A local fixture for the read tool.\n")
const requests = []
let failedOnce = false
const server = createServer(async (req, res) => {
  let raw = ""
  for await (const chunk of req) raw += chunk
  const body = JSON.parse(raw)
  const main = body.tools?.some(tool => tool.function?.name === "read") === true
  const continuation = body.messages.some(message => message.role === "tool")
  if (main && continuation && !failedOnce && mode === "retry") {
    failedOnce = true
    requests.push({ main, status: 503, tokens: null })
    res.writeHead(503, { "content-type": "application/json", "retry-after": "0" })
    res.end(JSON.stringify({ error: { message: "Fixture failure", type: "api_error" } }))
    return
  }
  const step = continuation ? 2 : 1
  // OpenCode reports input excluding cache, and output excluding reasoning.
  const served = {
    total: 1200 * step,
    input: 100 * step,
    completion: 100 * step,
    reasoning: 20 * step,
    cached: 1000 * step
  }
  requests.push({ main, status: 200, ...served })
  assert.ok(requests.length <= 8, "unexpected model loop")
  res.writeHead(200, { "content-type": "text/event-stream" })
  const chunk = (delta, finish_reason = null, extra = {}) =>
    res.write(
      `data: ${JSON.stringify({
        id: `fixture-${requests.length}`,
        object: "chat.completion.chunk",
        created: 1,
        model: "counter",
        choices: [{ index: 0, delta, finish_reason }],
        ...extra
      })}\n\n`
    )
  const callRead = main && !continuation
  chunk({ role: "assistant" })
  chunk(
    callRead
      ? {
          tool_calls: [
            {
              index: 0,
              id: "read-1",
              type: "function",
              function: {
                name: "read",
                arguments: JSON.stringify({ filePath: readPath })
              }
            }
          ]
        }
      : { content: "Fixture complete." }
  )
  chunk({}, callRead ? "tool_calls" : "stop", {
    usage: {
      prompt_tokens: 1100 * step,
      completion_tokens: 100 * step,
      total_tokens: served.total,
      prompt_tokens_details: { cached_tokens: served.cached },
      completion_tokens_details: { reasoning_tokens: served.reasoning }
    }
  })
  res.end("data: [DONE]\n\n")
})
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))

try {
  const telemetry = new ReviewTelemetryCollector()
  const provider = opencodeAgent({
    directory: root,
    model: "fixture/counter",
    env: {
      OPENCODE_DISABLE_MODELS_FETCH: "true",
      OPENCODE_DISABLE_AUTOUPDATE: "true",
      OPENCODE_DISABLE_PROJECT_CONFIG: "true"
    },
    config: {
      agents: { title: { disabled: true } },
      provider: {
        fixture: {
          npm: "@ai-sdk/openai-compatible",
          options: { baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKey: "fixture-only" },
          models: {
            counter: {
              name: "Counter",
              limit: { context: 128000, output: 8192 },
              cost: { input: 1, output: 2, cache_read: 0.1, cache_write: 0.2 }
            }
          }
        }
      },
      tools: { "*": false, read: true },
      small_model: "fixture/counter"
    }
  })
  const runtime = new AmlRuntime({ agentProvider: provider, trace: telemetry.trace })
  const agent = () => jsx(Agent, { children: `Read ${readPath}, then respond with Fixture complete.` })
  await runtime.evaluate(mode === "parallel" ? jsx(Parallel, { children: [agent(), agent()] }) : agent(), {
    signal: AbortSignal.timeout(60000)
  })

  const usage = telemetry.usage("fixture/counter")
  const count = mode === "parallel" ? 2 : 1
  const served = requests.filter(request => request.status === 200 && request.main)
  const sum = key => served.reduce((total, request) => total + request[key], 0)
  assert.ok(
    requests.every(request => request.main),
    "title generation must not make auxiliary requests"
  )
  assert.equal(served.length, 2 * count)
  assert.equal(usage.agentCalls, count)
  // The whole point of the probe: ACP reports the turn, not its final request.
  assert.equal(usage.totalTokens, sum("total"))
  assert.equal(usage.inputTokens, sum("input"))
  assert.equal(usage.outputTokens, sum("completion") - sum("reasoning"))
  assert.equal(usage.reasoningTokens, sum("reasoning"))
  assert.equal(usage.cacheReadTokens, sum("cached"))
  console.log(JSON.stringify({ mode, requests, usage }, null, 2))
} finally {
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
}
