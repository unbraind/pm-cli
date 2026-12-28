/**
 * @module sdk/read-output/provenance
 *
 * Retains private invocation-origin evidence through SDK option normalization.
 */

/** Private invocation origin shared by SDK option construction and read-output resolution. */
export const READ_OUTPUT_INVOCATION_PROVENANCE = Symbol.for(
  "pm.readOutputInvocationProvenance",
);

/**
 * Private: the options a CLI handler receives after Commander synchronization,
 * which keep a key an extension override omitted (a preflight write flag). The
 * CLI records them on the command options so read-output admission and output
 * finalization judge what the handler runs (PR #1815 review).
 */
export const CLI_HANDLER_READ_OPTIONS = Symbol.for("pm.cliHandlerReadOptions");

/**
 * Private: whether the native handler runs the call, recorded by the dispatcher
 * that knows it, which admission and finalization read over the CLI registry
 * lookup. The CLI records it before a native fallback: an extension handler
 * that fails with an ordinary error declines the call and the native action
 * runs although the handler is still registered (Codex review round 23 of PR
 * #1815). SDK dispatch records it for every action: it runs its own handler for
 * a native action whatever CLI extension commands are active (round 25).
 */
export const DISPATCH_NATIVE_HANDLER_RUNS = Symbol.for("pm.dispatchNativeHandlerRuns");

/**
 * Private: a program made the read through `PmClient` or `runAction`. The
 * default output budget protects the context of an agent that reads command
 * output or an MCP answer. A program has no such context, so its reads get no
 * budget unless the call names one (GH-1916). The dispatcher records it for
 * every call the MCP server did not send, a client inside an extension
 * included: the host bounds what the extension returns.
 */
export const READ_CALLED_BY_PROGRAM = Symbol.for("pm.readCalledByProgram");

/**
 * Private: an extension hook replaced the command's page before projection: a
 * command-result override or an `output_format` service returned rows of its
 * own. The handler that ran is still native, but the rows are the hook's, in
 * its order, so no producer cursor is rebuilt from them (Codex review rounds 5
 * and 7 of PR #1869).
 */
export const READ_OUTPUT_PAGE_REPLACED_BY_EXTENSION = Symbol.for("pm.readOutputPageReplacedByExtension");

/**
 * The producer cursor a budget pass may rebase onto the rows it keeps: the
 * page's own `next_cursor`, else the `after` cursor the read continued from,
 * which a terminal page still positions. Output finalization reads the same
 * rule to know when a hook's rows must be compared (Codex review round 27 of
 * PR #1869).
 */
export function readOutputProducerCursorSource(page: Record<string, unknown>, options: Record<string, unknown>): unknown {
  return typeof page.next_cursor === "string" ? page.next_cursor : options.after;
}

/** Internal evidence that distinguishes caller aliases from forwarded command options. */
export interface PmReadOutputInvocationProvenance {
  /** Canonical include modes forwarded through command-local option keys. */
  canonical_include_modes: string[];
  /** Compatibility aliases observed before defaults or canonical forwarding. */
  explicit_legacy_aliases: string[];
  /** Whether the CLI captured the complete set of caller-supplied aliases. */
  cli_invocation_observed?: boolean;
  /** Whether an SDK helper constructed every command-local option itself. */
  sdk_invocation_observed?: boolean;
}

/** Mark a complete SDK helper request so internal command options are not reported as caller aliases. */
export function markCanonicalSdkReadOutputOptions<Options extends object>(
  options: Options,
  canonicalIncludeModes: readonly string[],
): Options {
  Reflect.set(options, READ_OUTPUT_INVOCATION_PROVENANCE, {
    canonical_include_modes: [...canonicalIncludeModes],
    explicit_legacy_aliases: [],
    sdk_invocation_observed: true,
  } satisfies PmReadOutputInvocationProvenance);
  return options;
}
