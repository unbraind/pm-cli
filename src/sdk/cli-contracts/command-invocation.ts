/**
 * @module sdk/cli-contracts/command-invocation
 *
 * Reads what one command line says: the operation it names, its operands and its
 * options. Whether an option takes the next token comes from the declaration of
 * the command, so a value is never taken for an operand or a switch (pm-1o4d8t).
 */
import { normalizeBootstrapInvocation, parseBootstrapCommandPathName, removeLeadingCommandTerminator } from "../cli-bootstrap.js";
import { enrichCliFlagInvocationContracts } from "../flag-invocation-contracts.js";
import { resolvePmCommandOperation } from "./command-aliases.js";
import { cliFlagContractSpellings, GLOBAL_FLAG_CONTRACTS, hasSubcommandFlagContractsForCommand, resolveSubcommandFlagContractsForCommand } from "./flag-contracts.js";

/** What one invocation asks a command to do, however it was spelled. */
export interface CommandInvocation {
  /** Stable operation name: `config` for `pm workspace config`. */
  operation: string;
  /** Operands behind the command, in the order given. */
  operands: readonly string[];
  /**
   * Values of each option by its canonical flag, in the order given. A switch that
   * is on has none; any other value given to a switch is kept, because a handler
   * takes only a literal `true` for it.
   */
  options: ReadonlyMap<string, readonly string[]>;
}

/** How the parser reads one spelling of an option. */
interface OptionSpelling {
  /** Canonical flag the spelling belongs to. */
  flag: string;
  /** Whether it takes the next token always, unless that is an option, or never. */
  value: "required" | "optional" | "none";
}

/** Every option spelling the commands on a path accept, the last declaration before an earlier one and one of the host. */
function readOptionSpellings(...commandPaths: string[]): Map<string, OptionSpelling> {
  const contracts = commandPaths.flatMap((path) => enrichCliFlagInvocationContracts(path, [...GLOBAL_FLAG_CONTRACTS, ...resolveSubcommandFlagContractsForCommand(path)]));
  return new Map(contracts.flatMap((contract) => {
    const value = !contract.takes_value ? "none" : contract.value_required ? "required" : "optional";
    return cliFlagContractSpellings([contract]).map((spelling) => [spelling, { flag: contract.flag, value }] as const);
  }));
}

/** Flags that make any command print about itself instead of running. */
const INFORMATION_FLAGS = ["--help", "-h", "--version", "-V"];

/** Whether the parser reads a token as an option instead of as a word. */
function isOptionToken(token: string): boolean {
  return token.length > 1 && token.startsWith("-");
}

/** The words and options of a command line. */
interface CommandLine {
  words: string[];
  options: Map<string, string[]>;
}

/** Record the option at one position, and return the position of its last token. */
function readOption(tokens: readonly string[], index: number, { flag, value }: OptionSpelling, inline: string | undefined, options: Map<string, string[]>): number {
  const values = options.get(flag) ?? [];
  options.set(flag, values);
  if (inline !== undefined) {
    if (value !== "none" || inline !== "true") values.push(inline);
    return index;
  }
  const next = tokens[index + 1];
  if (value === "none" || next === undefined || (value === "optional" && isOptionToken(next))) return index;
  values.push(next);
  return index + 1;
}

/** Read every token up to a terminator by the declared spellings; what stands behind it are words. */
function readCommandLine(tokens: readonly string[], spellings: ReadonlyMap<string, OptionSpelling>, undeclared: OptionSpelling["value"]): CommandLine {
  const line: CommandLine = { words: [], options: new Map() };
  let index = 0;
  for (; index < tokens.length && tokens[index] !== "--"; index += 1) {
    const token = tokens[index]!;
    if (!isOptionToken(token)) {
      line.words.push(token);
      continue;
    }
    const equals = token.startsWith("--") ? token.indexOf("=") : -1;
    const name = equals < 0 ? token : token.slice(0, equals);
    index = readOption(tokens, index, spellings.get(name) ?? { flag: name, value: undeclared }, equals < 0 ? undefined : token.slice(equals + 1), line.options);
  }
  line.words.push(...tokens.slice(index + 1));
  return line;
}

/** The path of the command that runs. The bootstrap reads `package --init Doctor` as `package doctor`; the parser runs a subcommand only under its exact name. */
function readCommandPath(command: string[]): string | undefined {
  const commandPath = parseBootstrapCommandPathName(command);
  const [root, ...subcommands] = commandPath?.split(" ") ?? [];
  return subcommands.every((name) => command.includes(name)) ? commandPath : root;
}

/** Read a command line with one reading of the options its command does not declare. */
export function readCommandInvocationWith(argv: readonly string[], undeclared: OptionSpelling["value"]): CommandInvocation | undefined {
  const tokens = normalizeBootstrapInvocation([...argv]).argv;
  // The command can stand behind a terminator (`pm -- create x`); what follows it there are operands.
  const commandPath = readCommandPath(removeLeadingCommandTerminator(tokens));
  if (commandPath === undefined) return undefined;
  const pathLength = commandPath.split(" ").length;
  let line = readCommandLine(tokens, readOptionSpellings(commandPath), undeclared);
  // `item mutate` and the like have options of their own, although only their group is a command of the bootstrap.
  const leaf = `${commandPath} ${line.words[pathLength]}`;
  if (hasSubcommandFlagContractsForCommand(leaf)) line = readCommandLine(tokens, readOptionSpellings(commandPath, leaf), undeclared);
  const { options, words } = line;
  if (INFORMATION_FLAGS.some((flag) => options.has(flag))) return { operation: "help", operands: words, options };
  return { operation: resolvePmCommandOperation(commandPath), operands: words.slice(pathLength), options };
}

/**
 * Read a command line, or return undefined when it names no command. A request for
 * help is the operation `help`. Arguments the bootstrap refuses throw its refusal.
 * An option the command does not declare counts as a switch, because nothing says
 * that it takes a value.
 */
export function readCommandInvocation(argv: readonly string[]): CommandInvocation | undefined {
  return readCommandInvocationWith(argv, "none");
}

/**
 * The options a handler received, by the flags that give them. A key counts as its
 * flag in every spelling the command declares: `text` and `add` of `comments`, and
 * `fix_managed_state` as well as `fixManagedState`. A switch is on only under the key
 * every handler reads; under another spelling its value is kept, as for a value that
 * is no literal `true`.
 */
export function readHandlerOptions(operation: string, options: Readonly<Record<string, unknown>>): Map<string, readonly string[]> {
  const flags = new Map([...GLOBAL_FLAG_CONTRACTS, ...resolveSubcommandFlagContractsForCommand(operation)].flatMap((contract) => cliFlagContractSpellings([contract]).map((spelling) => [spelling, contract.flag] as const)));
  const given = new Map<string, readonly string[]>();
  for (const [key, value] of Object.entries(options)) {
    if (value === undefined || value === null || (Array.isArray(value) && value.length === 0)) continue;
    const name = key.replaceAll(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`).replaceAll("_", "-");
    const spelling = value === false ? `--no-${name}` : `--${name}`;
    const flag = flags.get(spelling) ?? spelling;
    const isSwitch = typeof value === "boolean" && /^[a-zA-Z0-9]+$/u.test(key) && flag === spelling;
    const values = isSwitch ? [] : (Array.isArray(value) ? value : [value]).map(String);
    given.set(flag, [...(given.get(flag) ?? []), ...values]);
  }
  return given;
}
