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
 * typed (pm-oehf5s; Codex review round 14 of PR #1813). The rewrite replaces
 * the verb in place, so the first differing token is the typed verb. Each
 * invocation replaces the previous record.
 */
export function recordInvocationLegacyAction(trace: ReadonlyArray<{ from: unknown; to: unknown; reason: string }>): void {
  currentLegacyActionPath = undefined;
  for (const event of trace) {
    if (event.reason !== "legacy_extension_action") continue;
    const typed = String(event.from).split(" ");
    const rewritten = event.to as readonly string[];
    const verbIndex = typed.findIndex((token, index) => token !== rewritten[index]);
    currentLegacyActionPath = `${typed[verbIndex - 1]} ${typed[verbIndex]}`;
  }
}

/** The typed `extension <verb>` path a legacy action rewrite replaced in the current invocation, if any. */
export function currentInvocationLegacyActionPath(): string | undefined {
  return currentLegacyActionPath;
}
