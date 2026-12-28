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
import { findDeclaredExtensionFlag, type DeclaredExtensionFlag, type InvokedExtensionCommand } from "../extension-command-help.js";

/** The refusal of a command that misses required options. */
export const MISSING_OPTIONS_REFUSAL_CODE = "missing_required_option";

/** Stands for a value that only the caller knows. */
const VALUE_PLACEHOLDER = "<value>";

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

/** One registered option, by its spellings. */
interface ParsedOption {
  /** Short spelling with its dash. */
  short?: string;
  /** Long spelling with its dashes. */
  long?: string;
  /** Whether it reads a value. */
  required?: boolean;
  /** Whether it can read a value. */
  optional?: boolean;
}

/** Whether a registered option is the one a package declares, not another one that owns a spelling of it. */
function isDeclaredOption(option: ParsedOption, flag: DeclaredExtensionFlag): boolean {
  return [option.long, option.short].filter(Boolean).join(" ") === flag.spellings.join(" ") && (option.required === true || option.optional === true) === flag.takesValue;
}

/** The options the parser reads behind the invoked command. */
export interface ParsedCommandOptions {
  /** Options registered on the command itself; a declaration that collides with another one is not among them. */
  own: readonly ParsedOption[];
  /** Options of the commands above it. */
  inherited: readonly ParsedOption[];
}

/**
 * The arguments that supply the missing options, or undefined when one of them
 * is not certain to be read as such: an option that the caller typed already,
 * that reads several values, that its package hides, that the command did not
 * register, or that a command above it reads.
 */
function supplyMissingOptions(argv: readonly string[], missing: readonly string[], invoked: InvokedExtensionCommand, { own, inherited }: ParsedCommandOptions): string[] | undefined {
  const added: string[] = [];
  for (const spelling of missing) {
    const flag = findDeclaredExtensionFlag(invoked.descriptor, spelling);
    if (flag === undefined || !flag.isPlain || argv.some((token) => flag.spellings.some((name) => canSpell(token, name)))) return undefined;
    if (!own.some((option) => isDeclaredOption(option, flag))) return undefined;
    if (inherited.some(({ short, long }) => spelling === short || (long !== undefined && foldOptionKey(spelling) === foldOptionKey(long)))) return undefined;
    added.push(...(flag.takesValue ? [spelling, VALUE_PLACEHOLDER] : [spelling]));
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
 * several values, is hidden, was not registered because it collides with
 * another one, has the name of an option of a parent command, or is read by pm
 * as another one; and when the caller typed `<value>`, which could not be told
 * apart from the placeholder. The values the caller typed stay as they are, and
 * the command judges them.
 */
export function repairMissingOptionsRecovery(
  argv: readonly string[],
  message: string,
  code: string | undefined,
  recovery: PmCliErrorRecoveryPayload | undefined,
  invoked: InvokedExtensionCommand | undefined,
  options: ParsedCommandOptions,
): PmCliErrorRecoveryPayload | undefined {
  const missing = recovery?.missing ?? [];
  if (code !== MISSING_OPTIONS_REFUSAL_CODE || missing.length === 0 || recovery?.suggested_retry !== undefined) return recovery;
  if (invoked === undefined || invoked.isAmbiguous || message.includes("failed in extension handler (")) return recovery;
  const added = argv.some((token) => token.includes(VALUE_PLACEHOLDER)) ? undefined : supplyMissingOptions(argv, missing, invoked, options);
  if (added === undefined) return recovery;
  const retry = [...argv.slice(0, invoked.end), ...added, ...argv.slice(invoked.end)];
  if (!keepsAsWritten(retry, added)) return recovery;
  // A shell line that cannot carry every byte the caller typed would change it, so the arguments stand alone then.
  const isCopyable = isCopyableRetryArgv(retry.map((token) => (token === VALUE_PLACEHOLDER ? "value" : token)));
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
