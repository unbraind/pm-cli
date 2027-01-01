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
import { type ArgvOptionScope, type LooseCommandFlagDefinition, collectLooseCommandOptionKeysForDefinitions, findOptionWithoutValue, parseLooseCommandOptions } from "../../sdk/extension/command-options.js";

const OWN_REFUSALS = new WeakMap<Command, ReadonlySet<string>>();
const PACKAGE_FLAGS = new WeakMap<Command, LooseCommandFlagDefinition[]>();

/** Leave these options to the command, whose own refusal knows which call was meant. */
export function declareOwnMissingValueRefusal(command: Command, spellings: readonly string[]): void {
  OWN_REFUSALS.set(command, new Set(spellings));
}

/** Record every flag a package declares for a command, also one Commander does not know, such as a hidden one. */
export function recordPackageFlags(command: Command, definitions: readonly LooseCommandFlagDefinition[]): void {
  PACKAGE_FLAGS.set(command, [...(PACKAGE_FLAGS.get(command) ?? []), ...definitions]);
}

/** The command and every command above it, which all read their options from its words. */
export function commandLineage(command: Command): Command[] {
  return command.parent ? [command, ...commandLineage(command.parent)] : [command];
}

/** The option a command registered under a spelling. */
function registeredOption(command: Command, spelling: string): Option | undefined {
  return command.options.find(({ long, short }) => long === spelling || short === spelling);
}

/** Whether Commander reads a word as an option of the command or of one above it, or pm as a request for help. */
function isRegisteredWord(command: Command, word: string): boolean {
  const [spelling, attached] = [word.split("=", 1)[0]!, word.startsWith("--") && word.includes("=")];
  return word === "--help" || word === "-h" || commandLineage(command).some((entry) => {
    const option = registeredOption(entry, attached ? spelling : word);
    return option !== undefined && (!attached || option.required || option.optional);
  });
}

/**
 * Whether the loose parser, which reads what Commander leaves over for the command of a package, reads a word as one of
 * the declared flags: it also takes `--Dry-Run`, `-dry-run`, `--no-dry-run`, `--dry-run=true` and `-d=true`. Commander
 * splits a word such as `-ofile` first when it knows the letter, so that stays a value.
 */
function isLooseWord(command: Command, word: string): boolean {
  const flags = PACKAGE_FLAGS.get(command);
  if (flags === undefined || Reflect.get(command, "_allowUnknownOption") !== true) return false;
  if (!word.startsWith("--") && word[2] !== "=" && registeredOption(command, word.slice(0, 2)) !== undefined) return false;
  const declared = collectLooseCommandOptionKeysForDefinitions(flags);
  return Object.keys(parseLooseCommandOptions([word])).some((key) => declared.has(key));
}

/** How a value that is the name of an option is written for an option. */
function attachedForm({ long, short }: Option): string {
  return long ? `${long}=<value>` : `${short}<value>`;
}

/**
 * Refuse the first option of a command that would take another option as its value, as one at the end of the line is
 * refused. `running` is the command that runs: one above it reads its own options first, also among the words of the
 * command below, so what it took is judged once more when that one is known.
 */
export function refuseOptionWithoutValue(command: Command, scope: ArgvOptionScope, running: Command = command): void {
  const own = OWN_REFUSALS.get(command);
  const missing = findOptionWithoutValue(scope, (word, spelling) => own?.has(spelling) !== true && (isRegisteredWord(running, word) || isLooseWord(running, word)));
  if (missing === undefined) return;
  const option = registeredOption(command, missing.spelling)!;
  command.error(`error: option '${option.flags}' argument missing: the next word is the option ${missing.word.split("=", 1)[0]!}. Write ${attachedForm(option)} for a value that is the name of an option.`, { code: "commander.optionMissingArgument" });
}
