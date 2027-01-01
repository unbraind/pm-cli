/**
 * @module core/shared/command-types
 *
 * Provides shared primitives and utilities for Command Types.
 */
/** Carries process-wide CLI options shared by command handlers and runtime adapters. */
export interface GlobalOptions {
  /** Value that configures or reports json for this contract. */
  json?: boolean;
  /** Value that configures or reports quiet for this contract. */
  quiet?: boolean;
  /** Value that configures or reports no changed fields for this contract. */
  noChangedFields?: boolean;
  /** Preserve the legacy full mutation envelope and changed-fields array. */
  fullChangedFields?: boolean;
  /** Value that configures or reports id only for this contract. */
  idOnly?: boolean;
  /** Omit null and empty containers from JSON output. */
  lean?: boolean;
  /** Attach a bounded receipt attributing the emitted output token cost. */
  tokenAccounting?: boolean;
  /** Comma-separated fields whose bare values `--output-format plain` prints, one row per line. */
  plainFields?: string;
  /** Canonical comma-separated fields or sections retained in read output. */
  outputInclude?: string;
  /** Canonical maximum row count retained in read output. */
  outputLimit?: string;
  /** Canonical estimated-token ceiling for read output. */
  outputBudget?: string;
  /** Canonical renderer encoding for read output. */
  outputFormat?: "toon" | "json";
  /** Caller-carried cross-call budget and served-item state. */
  outputSession?: string;
  /** Opaque budget-compaction continuation cursor. */
  outputCursor?: string;
  /** Include the machine-readable row selector and TOON encoding contract. */
  outputRowContract?: boolean;
  /** Filesystem path used for path resolution. */
  path?: string;
  /** Value that configures or reports no extensions for this contract. */
  noExtensions?: boolean;
  /** Value that configures or reports no pager for this contract. */
  noPager?: boolean;
  /** Value that configures or reports profile for this contract. */
  profile?: boolean;
  /** Invocation-wide mutation author override. */
  author?: string;
  /**
   * CLI-parsed `--expect-hash` tokens (`<item_hash>` or `<id>=<item_hash>`).
   * Only the CLI invocation scope enforces them; direct `run*` SDK calls do not
   * read this field. SDK callers guard writes with `withExpectedItemRevisions`,
   * `PmClient.withExpectedItemRevisions`, or `runAction`/MCP `expectHash`.
   */
  expectHash?: string[];
  /** Fallback output format used when callers do not provide an override. */
  defaultOutputFormat?: "toon" | "json";
}
