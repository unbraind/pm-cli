/**
 * @module cli/runtime/missing-options-retry
 *
 * Completes a refusal for missing required options with a retry that adds every
 * one of them. Adding only the first made the retry fail again, once per
 * option (GH-1927).
 */
import type { PmCliErrorRecoveryPayload } from "../../sdk/runtime-primitives.js";
import { normalizeBootstrapInvocation } from "../../sdk/cli-bootstrap.js";
import { isCopyableRetryArgv, renderPmCommand } from "../argv-utils.js";
import { findDeclaredExtensionFlag, type InvokedExtensionCommand } from "../extension-command-help.js";

/** The refusal of a command that misses required options. */
export const MISSING_OPTIONS_REFUSAL_CODE = "missing_required_option";

/** An option name as the most tolerant parser compares it: without dashes, underscores and case. */
function foldOptionName(token: string): string {
  return token.split("=", 1)[0].replaceAll(/[-_]/gu, "").toLowerCase();
}

/** The value an option sets: `--no-pager` and `--pager` set the same one. */
function foldOptionKey(spelling: string): string {
  return foldOptionName(spelling.replace(/^--no-/u, "--"));
}

/** Whether a token can spell a flag in any form the parsers read: alone, with `=`, or as one letter of a short group. */
function canSpell(token: string, spelling: string): boolean {
  if (!token.startsWith("-")) return false;
  const name = foldOptionName(spelling);
  return foldOptionName(token) === name || (/^-[^-]/u.test(token) && name.length === 1 && token.toLowerCase().includes(name));
}

/** One option of a command above the invoked one, by its spellings. */
interface ParentOption {
  /** Short spelling with its dash. */
  short?: string;
  /** Long spelling with its dashes. */
  long?: string;
}

/**
 * The arguments that supply the missing options, or undefined when one of them
 * is not certain to be read as such: an option that the caller typed already,
 * that reads several values, that its package hides, or that pm reads itself.
 */
function supplyMissingOptions(argv: readonly string[], missing: readonly string[], invoked: InvokedExtensionCommand, parentOptions: readonly ParentOption[]): string[] | undefined {
  const added: string[] = [];
  for (const spelling of missing) {
    const flag = findDeclaredExtensionFlag(invoked.descriptor, spelling);
    if (flag === undefined || !flag.isPlain || argv.some((token) => flag.spellings.some((name) => canSpell(token, name)))) return undefined;
    if (parentOptions.some(({ short, long }) => spelling === short || (long !== undefined && foldOptionKey(spelling) === foldOptionKey(long)))) return undefined;
    added.push(...(flag.takesValue ? [spelling, "<value>"] : [spelling]));
  }
  return added;
}

/**
 * Add each option `recovery.missing` names to the caller's own invocation: a
 * switch alone, any other option with a `<value>` placeholder. They follow the
 * name of the command directly, where the parser always reads an option: not the
 * value of an option the caller typed, and not an operand after `--`.
 *
 * There is no retry where one could be refused for its form: for a command or an
 * option that is not declared, because the refusal then speaks for another
 * command; when the caller typed a missing option already, which is a list
 * without an entry that only the caller can replace; for an option that reads
 * several values, is hidden, or has the name of an option of a parent command, or is read by pm as another one. The
 * values the caller typed stay as they are, and the command judges them.
 */
export function repairMissingOptionsRecovery(
  argv: readonly string[],
  message: string,
  code: string | undefined,
  recovery: PmCliErrorRecoveryPayload | undefined,
  invoked: InvokedExtensionCommand | undefined,
  parentOptions: readonly ParentOption[],
): PmCliErrorRecoveryPayload | undefined {
  const missing = recovery?.missing ?? [];
  if (code !== MISSING_OPTIONS_REFUSAL_CODE || missing.length === 0 || recovery?.suggested_retry !== undefined) return recovery;
  if (invoked === undefined || invoked.isAmbiguous || message.includes("failed in extension handler (")) return recovery;
  const added = supplyMissingOptions(argv, missing, invoked, parentOptions);
  if (added === undefined) return recovery;
  const retry = [...argv.slice(0, invoked.end), ...added, ...argv.slice(invoked.end)];
  if (!keepsAsWritten(retry, added)) return recovery;
  // A shell line that cannot carry every byte the caller typed would change it, so the arguments stand alone then.
  const isCopyable = isCopyableRetryArgv(retry.map((token) => (token === "<value>" ? "value" : token)));
  return { ...recovery, ...(isCopyable ? { suggested_retry: renderPmCommand(retry) } : { suggested_retry_args: retry }) };
}

/** Whether pm hands added options to the command as they are, instead of reading them as another option or refusing them. */
function keepsAsWritten(retry: readonly string[], added: readonly string[]): boolean {
  try {
    return `\0${normalizeBootstrapInvocation([...retry]).argv.join("\0")}\0`.includes(`\0${added.join("\0")}\0`);
  } catch {
    return false;
  }
}
