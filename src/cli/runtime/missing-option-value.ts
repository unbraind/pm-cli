/**
 * @module cli/runtime/missing-option-value
 *
 * Refuses an option whose value is missing and that would take the next option
 * as its value (GH-1963). Commander gives a required value whatever word comes
 * next, so `todos export --output --include-closed` wrote a file with the name
 * of the second option and dropped it, and a `--dry-run` taken that way let the
 * command write. Only a word the command itself reads as an option is refused:
 * any other word that starts with a hyphen stays a value, and so does
 * everything written as `--option=value`.
 */
import type { Command, Option } from "commander";
import { type ArgvOptionScope, findOptionWithoutValue, toLooseOptionKey } from "../../sdk/extension/command-options.js";

const OWN_REFUSALS = new WeakMap<Command, ReadonlySet<string>>();

/** Leave these options to the command, whose own refusal knows which call was meant. */
export function declareOwnMissingValueRefusal(command: Command, spellings: readonly string[]): void {
  OWN_REFUSALS.set(command, new Set(spellings));
}

/** The command and every command above it, which all read their options from its words. */
export function commandLineage(command: Command): Command[] {
  return command.parent ? [command, ...commandLineage(command.parent)] : [command];
}

/** The option a command registered under a spelling. */
function registeredOption(command: Command, spelling: string): Option | undefined {
  return command.options.find(({ long, short }) => long === spelling || short === spelling);
}

/**
 * Whether a command reads a word as an option: one it or a command above it registered, or help. The loose parser,
 * which reads what Commander leaves over for the command of a package, also takes a flag in another case and
 * `--no-<flag>` for a switch.
 */
function readsAsOption(command: Command, word: string): boolean {
  const spelling = word.split("=", 1)[0]!;
  if (["--help", "-h"].includes(spelling) || commandLineage(command).some((entry) => registeredOption(entry, spelling) !== undefined)) return true;
  if (Reflect.get(command, "_allowUnknownOption") !== true || !spelling.startsWith("--")) return false;
  const isNegation = spelling.startsWith("--no-");
  const key = toLooseOptionKey(spelling.slice(isNegation ? 5 : 2));
  return command.options.some((option) => toLooseOptionKey((option.long ?? "").slice(2)) === key && (!isNegation || option.isBoolean()));
}

/** Refuse the first option of a command that would take another option as its value, as one at the end of the line is refused. */
export function refuseOptionWithoutValue(command: Command, scope: ArgvOptionScope): void {
  const own = OWN_REFUSALS.get(command);
  const missing = findOptionWithoutValue(scope, (word, spelling) => own?.has(spelling) !== true && readsAsOption(command, word));
  if (missing === undefined) return;
  const { flags } = registeredOption(command, missing.spelling)!;
  command.error(`error: option '${flags}' argument missing: the next word is the option ${missing.word.split("=", 1)[0]!}. Write ${missing.spelling}=<value> for a value that is the name of an option.`, { code: "commander.optionMissingArgument" });
}
