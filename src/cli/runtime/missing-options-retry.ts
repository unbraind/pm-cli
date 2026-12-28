/**
 * @module cli/runtime/missing-options-retry
 *
 * Completes a refusal for missing required options with a retry that adds every
 * one of them. Adding only the first made the retry fail again, once per
 * option (GH-1927).
 */
import type { PmCliErrorRecoveryPayload } from "../../sdk/runtime-primitives.js";
import { normalizeBootstrapInvocation } from "../../sdk/cli-bootstrap.js";
import { renderPmCommand } from "../argv-utils.js";
import { findDeclaredExtensionFlag, type InvokedExtensionCommand } from "../extension-command-help.js";

/** The refusal of a command that misses required options. */
export const MISSING_OPTIONS_REFUSAL_CODE = "missing_required_option";

/** An option name as the most tolerant parser compares it: without dashes, underscores and case. */
function foldOptionName(token: string): string {
  return token.split("=", 1)[0].replaceAll(/[-_]/gu, "").toLowerCase();
}

/** Whether a token can spell a flag in any form the parsers read: alone, with `=`, or as one letter of a short group. */
function canSpell(token: string, spelling: string): boolean {
  if (!token.startsWith("-")) return false;
  const name = foldOptionName(spelling);
  return foldOptionName(token) === name || (/^-[^-]/u.test(token) && name.length === 1 && token.toLowerCase().includes(name));
}

/** Whether an argument ends the values of an option that reads several: any option does, an operand or a negative number does not. */
function endsOptionValues(token: string | undefined): boolean {
  return token === undefined || /^-\D/u.test(token);
}

/** The arguments that supply the missing options, or undefined where the parser would not read them as such. */
function supplyMissingOptions(argv: readonly string[], missing: readonly string[], invoked: InvokedExtensionCommand): string[] | undefined {
  const added: string[] = [];
  let readsSeveral = false;
  for (const spelling of missing) {
    const flag = findDeclaredExtensionFlag(invoked.descriptor, spelling);
    if (flag === undefined || argv.some((token) => flag.spellings.some((name) => canSpell(token, name)))) return undefined;
    added.push(...(flag.takesValue ? [spelling, "<value>"] : [spelling]));
    readsSeveral = flag.variadic;
  }
  return readsSeveral && !endsOptionValues(argv[invoked.end]) ? undefined : added;
}

/**
 * Add each option `recovery.missing` names to the caller's own invocation: a
 * switch alone, any other option with a `<value>` placeholder. They follow the
 * name of the command directly, where the parser always reads an option: not the
 * value of an option the caller typed, and not an operand after `--`.
 *
 * There is no retry where one would be refused for its form: for a command or an
 * option that is not declared, because the refusal then speaks for another
 * command; when the caller typed a missing option already, which is a list
 * without an entry that only the caller can replace; when an added option would
 * read the caller's operands as more values; and when pm takes the name of an
 * option for a misspelled global one. The values the caller typed stay as they
 * are, and the command judges them.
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
  const added = supplyMissingOptions(argv, missing, invoked);
  if (added === undefined) return recovery;
  const retry = [...argv.slice(0, invoked.end), ...added, ...argv.slice(invoked.end)];
  if (normalizeBootstrapInvocation(retry).trace.some((event) => event.reason === "flag_typo")) return recovery;
  return { ...recovery, suggested_retry: renderPmCommand(retry) };
}
