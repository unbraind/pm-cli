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
/** Where in the line a command handed the rest to the command it found there. It reads no option behind that name. */
const STOPPED = new WeakMap<Command, number>();
const PACKAGE_FLAGS = new WeakMap<Command, LooseCommandFlagDefinition[]>();

/** Leave these options to the command, whose own refusal knows which call was meant. */
export function declareOwnMissingValueRefusal(command: Command, spellings: readonly string[]): void {
  OWN_REFUSALS.set(command, new Set(spellings));
}

/** Record for this line at which name of a command below it a command stopped reading, if at any. */
export function recordStop(command: Command, position: number | undefined): void {
  if (position === undefined) STOPPED.delete(command);
  else STOPPED.set(command, position);
}

/** The part of a line a command and those above it read: behind the last name one of them stopped at, and up to its own. */
export function partOfLine(command: Command, line: readonly string[]): readonly string[] {
  const starts = commandLineage(command).slice(1).map((above) => (STOPPED.get(above) ?? -1) + 1);
  return line.slice(Math.max(0, ...starts), STOPPED.get(command));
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

/** The option a word of the line stands for: the outermost command that reads it and registered it takes it. */
function optionOfLine(running: Command, spelling: string): Option | undefined {
  return commandLineage(running).filter((command) => command === running || !STOPPED.has(command)).reverse().map((command) => registeredOption(command, spelling)).find((option) => option !== undefined);
}

const isSwitch = (option: Option | undefined): boolean => option !== undefined && !option.required && !option.optional;

/** Whether a letter can stand behind a shared hyphen: a switch, and as the last one also help or an option that takes the next word. */
const isMember = (option: Option | undefined, letter: string, isLast: boolean): boolean => (isLast ? option !== undefined || letter === "h" : isSwitch(option));

/**
 * Whether Commander reads a word as options of the line, or pm as a request for help. Switches can share a hyphen
 * (`-vd`), and a letter can have a value behind `=`. A word such as `-ofile` stays a value, because free text looks like it.
 */
function isRegisteredWord(running: Command, word: string): boolean {
  if (word === "--help" || word === "-h" || optionOfLine(running, word) !== undefined) return true;
  if (word[2] === "=" && !word.startsWith("--")) return optionOfLine(running, word.slice(0, 2)) !== undefined;
  if (!word.startsWith("--")) return word.length > 2 && [...word.slice(1)].every((letter, index, letters) => isMember(optionOfLine(running, `-${letter}`), letter, index === letters.length - 1));
  const option = word.includes("=") ? optionOfLine(running, word.split("=", 1)[0]!) : undefined;
  return option !== undefined && !isSwitch(option);
}

/**
 * Whether the loose parser, which reads what Commander leaves over for the command of a package, reads a word as one of
 * the declared flags: it also takes `--Dry-Run`, `-dry-run`, `--no-dry-run` and `--dry-run=true`. Commander splits a
 * word such as `-ofile` first when it knows the letter, so that stays a value.
 */
function isLooseWord(command: Command, word: string): boolean {
  const flags = PACKAGE_FLAGS.get(command);
  if (flags === undefined || Reflect.get(command, "_allowUnknownOption") !== true) return false;
  if (!word.startsWith("--") && registeredOption(command, word.slice(0, 2)) !== undefined) return false;
  const declared = collectLooseCommandOptionKeysForDefinitions(flags);
  return Object.keys(parseLooseCommandOptions([word])).some((key) => declared.has(key));
}

/** How a value that is the name of an option is written for an option. */
function attachedForm({ long, short }: Option): string {
  return long ? `${long}=<value>` : `${short}<value>`;
}

/**
 * Refuse the first option of a line that would take another option as its value, as one at the end of the line is
 * refused. The line is judged as it was typed, by the options of the command that runs: each command above it takes its
 * own options out first, so behind `--body --json Bug` the next word would be `Bug`, and one that shares an option with
 * the command below would take a word that only the latter knows as an option.
 */
export function refuseOptionWithoutValue(running: Command, scopeOf: (optionOf: ArgvOptionScope["optionOf"]) => ArgvOptionScope): void {
  const own = OWN_REFUSALS.get(running);
  // The refusal of the command sees only the value that is left: a later one replaces it, and a word the program takes out never gets there.
  const isOwn = (word: string, spelling: string): boolean => own?.has(spelling) === true && running.getOptionValue(optionOfLine(running, spelling)!.attributeName()) === word;
  const scope = scopeOf((spelling) => {
    const option = optionOfLine(running, spelling);
    return option && { arity: option.required ? "required" : option.optional ? "optional" : "none", key: option.attributeName(), variadic: option.variadic };
  });
  const missing = findOptionWithoutValue(scope, (word, spelling) => !isOwn(word, spelling) && (isRegisteredWord(running, word) || isLooseWord(running, word)));
  if (missing === undefined) return;
  const option = optionOfLine(running, missing.spelling)!;
  running.error(`error: option '${option.flags}' argument missing: the next word is the option ${missing.word.split("=", 1)[0]!}. Write ${attachedForm(option)} for a value that is the name of an option.`, { code: "commander.optionMissingArgument" });
}
