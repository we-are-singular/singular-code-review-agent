import { opencodeAgent, type AgentProvider } from "@aml-jsx/sdk"
import { fileURLToPath } from "node:url"

export type CreateReviewProviderOptions = {
  model: string
  workspace: string
  usageDirectory?: string
  /** Review-owned OpenCode model catalog shared by every Agent. */
  modelsPath?: string
}

/** Creates an AML provider using the ACP executables supplied by the runtime image. */
export function createReviewProvider(options: CreateReviewProviderOptions): AgentProvider {
  return opencodeAgent({
    ...(options.usageDirectory ? { command: fileURLToPath(new URL("./opencode-usage.sh", import.meta.url)) } : {}),
    // The authored AML Parallel tree owns review fan-out. Native delegation
    // cannot access a parent session's invocation-scoped finding Tools.
    config: {
      // These sessions are disposable; generating titles adds unrecorded model usage.
      agents: { title: { disabled: true } },
      // Disable interactive CLI services that add startup/IO overhead in headless read-only reviews.
      automations: false,
      formatter: false,
      lsp: false,
      snapshots: false,
      warming: false,
      websearch: false,
      permissions: [
        { action: "external_directory", resource: "*", effect: "deny" },
        // The image installs these pinned skills outside the reviewed checkout.
        { action: "external_directory", resource: "/home/aml/.agents/skills/backend-architecture/*", effect: "allow" },
        { action: "external_directory", resource: "/home/aml/.agents/skills/frontend-architecture/*", effect: "allow" },
        { action: "browser", resource: "*", effect: "deny" },
        { action: "question", resource: "*", effect: "deny" },
        { action: "subagent", resource: "*", effect: "deny" },
        { action: "task", resource: "*", effect: "deny" }
      ]
    },
    directory: options.workspace,
    env: {
      ...(options.usageDirectory ? { REVIEW_OPENCODE_USAGE_DIRECTORY: options.usageDirectory } : {}),
      // Every Agent reads the review's pinned catalog. OpenCode would still
      // download a refresh per Agent, then ignore it in favour of this file.
      ...(options.modelsPath
        ? { OPENCODE_MODELS_PATH: options.modelsPath, OPENCODE_DISABLE_MODELS_FETCH: "true" }
        : {}),
      OPENCODE_DISABLE_AUTOUPDATE: "true",
      OPENCODE_DISABLE_CLAUDE_CODE: "1",
      OPENCODE_DISABLE_CLAUDE_CODE_PROMPT: "1",
      OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: "1",
      OPENCODE_DISABLE_FILEWATCHER: "1",
      // Reviewed repositories are untrusted input. Do not let their OpenCode
      // configuration start plugins or MCP processes with review credentials.
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
      // Eval runs point this at an ephemeral OpenCode login copy.
      ...(process.env.XDG_DATA_HOME ? { XDG_DATA_HOME: process.env.XDG_DATA_HOME } : {})
    },
    model: options.model
  })
}
