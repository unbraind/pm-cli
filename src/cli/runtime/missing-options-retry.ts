/**
 * @module cli/runtime/missing-options-retry
 *
 * Completes a refusal for missing required options with a retry that adds every
 * one of them. Adding only the first made the retry fail again, once per
 * option (GH-1927).
 */
import type { PmCliErrorRecoveryPayload } from "../../sdk/runtime-primitives.js";
import { renderPmCommand } from "../argv-utils.js";
import { findDeclaredExtensionFlag, type InvokedExtensionCommand } from "../extension-command-help.js";

/** The refusal of a command that misses required options. */
export const MISSING_OPTIONS_REFUSAL_CODE = "missing_required_option";

/** Whether a token can spell a flag in any form the parsers read: in any case, alone, with `=`, or as one letter of a short group. */
function canSpell(token: string, spelling: string): boolean {
  if (spelling.startsWith("--")) return token.split("=", 1)[0].toLowerCase() === spelling.toLowerCase();
  return /^-[^-]/u.test(token) && token.includes(spelling.slice(1));
}

/**
 * Add each option `recovery.missing` names to the caller's own invocation: a
 * switch alone, any other option with a `<value>` placeholder. They follow the
 * name of the command directly, where the parser always reads an option: not the
 * value of an option the caller typed, and not an operand after `--`.
 *
 * A retry is offered only when it is certain to work. There is none for a
 * command or an option that is not declared, because the refusal then speaks for
 * another command, and none when the caller typed a missing option already: that
 * is a list without an entry, which only the caller can replace.
 */
export function repairMissingOptionsRecovery(
  argv: readonly string[],
  message: string,
  code: string | undefined,
  recovery: PmCliErrorRecoveryPayload | undefined,
  invoked: InvokedExtensionCommand | undefined,
): PmCliErrorRecoveryPayload | undefined {
  const missing = recovery?.missing ?? [];
  if (code !== MISSING_OPTIONS_REFUSAL_CODE || missing.length === 0 || recovery?.suggested_retry !== undefined) return recovery;
  if (invoked === undefined || message.includes("failed in extension handler (")) return recovery;
  const added: string[] = [];
  for (const spelling of missing) {
    const flag = findDeclaredExtensionFlag(invoked.descriptor, spelling);
    if (flag === undefined || argv.some((token) => flag.spellings.some((name) => canSpell(token, name)))) return recovery;
    added.push(...(flag.takesValue ? [spelling, "<value>"] : [spelling]));
  }
  return { ...recovery, suggested_retry: renderPmCommand([...argv.slice(0, invoked.end), ...added, ...argv.slice(invoked.end)]) };
}
