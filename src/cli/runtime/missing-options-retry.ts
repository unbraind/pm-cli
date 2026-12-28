/**
 * @module cli/runtime/missing-options-retry
 *
 * Completes a refusal for missing required options with a retry that adds every
 * one of them. Adding only the first made the retry fail again, once per
 * option (GH-1927).
 */
import type { PmCliErrorRecoveryPayload } from "../../sdk/runtime-primitives.js";
import { renderPmCommand } from "../argv-utils.js";

/**
 * Append each option `recovery.missing` names to the caller's own invocation:
 * a switch alone, any other option with a `<value>` placeholder. Appended last,
 * an option never becomes the value of one the caller typed, and it also
 * completes a list option that was given without an entry. `takesValue` returns
 * undefined for an option the invoked command does not declare; the refusal then
 * speaks for another command, which this invocation cannot repair.
 */
export function repairMissingOptionsRecovery(
  argv: readonly string[],
  message: string,
  code: string | undefined,
  recovery: PmCliErrorRecoveryPayload | undefined,
  takesValue: (flag: string) => boolean | undefined,
): PmCliErrorRecoveryPayload | undefined {
  const missing = recovery?.missing;
  if (code !== "missing_required_option" || missing === undefined || recovery?.suggested_retry !== undefined) return recovery;
  if (message.includes("failed in extension handler (")) return recovery;
  const arities = missing.map(takesValue);
  if (missing.length === 0 || arities.includes(undefined)) return recovery;
  const added = missing.flatMap((flag, index) => (arities[index] === true ? [flag, "<value>"] : [flag]));
  return { ...recovery, suggested_retry: renderPmCommand([...argv, ...added]) };
}
