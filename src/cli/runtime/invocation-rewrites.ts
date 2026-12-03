/**
 * @module cli/runtime/invocation-rewrites
 *
 * Bare `key=value` / `key:value` tokens the current CLI invocation promoted to
 * canonical flags before Commander parsed it. A refusal can then name the
 * rewrite and suggest an explicit flag instead of repeating the command the
 * caller just ran (GH-1741).
 */

/** One positional token the bootstrap normalizer promoted to a flag. */
export interface PromotedInvocationToken {
  /** The token exactly as the caller supplied it. */
  from: string;
  /** The canonical flag it became, such as `--doc`. */
  flag: string;
}

let currentPromotions: readonly PromotedInvocationToken[] = [];

/** Record the current invocation's bare-key promotions; each invocation replaces the previous record. */
export function recordInvocationPromotions(trace: ReadonlyArray<{ from: unknown; to: unknown; reason: string }>): void {
  currentPromotions = trace.flatMap((event) =>
    event.reason === "bare_key_value" && typeof event.from === "string" && Array.isArray(event.to) && typeof event.to[0] === "string"
      ? [{ from: event.from, flag: event.to[0].split("=")[0]! }]
      : []);
}

/** The bare-key promotions of the current invocation, empty outside a CLI invocation. */
export function currentInvocationPromotions(): readonly PromotedInvocationToken[] {
  return currentPromotions;
}

let currentLegacyActionPath: string | undefined;

/**
 * Record the `extension <verb>` path a legacy action rewrite turned into the
 * root flag form (`pm extension manage --offline` parses as `pm extension
 * --manage`), so revision-guard admission judges the operation the caller
 * typed (pm-oehf5s; Codex review rounds 14-15 of PR #1813). The trace's typed
 * form is a joined string whose tokens may contain spaces (a quoted
 * `--pm-path`), so the verb is read from the exact rewritten token array: the
 * one `--<verb>` token whose unprefixed spelling reproduces the typed form.
 * Each invocation replaces the previous record.
 */
export function recordInvocationLegacyAction(trace: ReadonlyArray<{ from: unknown; to: unknown; reason: string }>): void {
  currentLegacyActionPath = undefined;
  for (const event of trace) {
    if (event.reason !== "legacy_extension_action") continue;
    const rewritten = event.to as readonly string[];
    const verbIndex = rewritten.findIndex(
      (token, index) => token.startsWith("--") && [...rewritten.slice(0, index), token.slice(2), ...rewritten.slice(index + 1)].join(" ") === event.from,
    );
    currentLegacyActionPath = `${rewritten[verbIndex - 1]} ${rewritten[verbIndex]!.slice(2)}`;
  }
}

/** The typed `extension <verb>` path a legacy action rewrite replaced in the current invocation, if any. */
export function currentInvocationLegacyActionPath(): string | undefined {
  return currentLegacyActionPath;
}
