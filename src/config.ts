/** Model used when neither the CLI nor the environment selects one. */
export const DEFAULT_REVIEW_MODEL = "opencode-go/deepseek-v4.1-flash"

/** Matches the six specialist review lanes that AML evaluates in parallel. */
export const DEFAULT_REVIEW_CONCURRENCY = 6

/** Prevents bundled review policies from growing into unexpectedly large model instructions. */
export const REVIEW_POLICY_INCLUDE_LIMIT_BYTES = 32_768

/** Lets AML stage oversized request evidence instead of injecting it directly into a prompt. */
export const REVIEW_CONTEXT_INLINE_LIMIT_BYTES = 50_000

/** Above this PR-wide added/deleted line count, show only headers for deleted files. */
export const REVIEW_DELETED_CONTENT_THRESHOLD = 10_000
