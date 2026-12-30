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
import { cliFlagContractSpellings, GLOBAL_FLAG_CONTRACTS, resolveSubcommandFlagContractsForCommand } from "./flag-contracts.js";

/** What one invocation asks a command to do, however it was spelled. */
export interface CommandInvocation {
  /** Stable operation name: `config` for `pm workspace config`. */
  operation: string;
  /** Operands behind the command, in the order given. */
  operands: readonly string[];
  /** Values of each option by its canonical flag, in the order given; none for a switch. */
  options: ReadonlyMap<string, readonly string[]>;
}

/** How the parser reads one spelling of an option. */
interface OptionSpelling {
  /** Canonical flag the spelling belongs to. */
  flag: string;
  /** Whether it takes the next token always, unless that is an option, or never. */
  value: "required" | "optional" | "none";
}

/** Every option spelling a command accepts, a declaration of the command before one of the host. */
function readOptionSpellings(commandPath: string): Map<string, OptionSpelling> {
  const contracts = enrichCliFlagInvocationContracts(commandPath, [...GLOBAL_FLAG_CONTRACTS, ...resolveSubcommandFlagContractsForCommand(commandPath)]);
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

/**
 * Record the option at one position, and return the position of its last token.
 * An undeclared option counts as a switch, because nothing says that it takes a value.
 */
function readOption(tokens: readonly string[], index: number, spellings: ReadonlyMap<string, OptionSpelling>, options: Map<string, string[]>): number {
  const token = tokens[index]!;
  const equals = token.startsWith("--") ? token.indexOf("=") : -1;
  const spelling = equals < 0 ? token : token.slice(0, equals);
  const { flag, value } = spellings.get(spelling) ?? { flag: spelling, value: "none" };
  const values = options.get(flag) ?? [];
  options.set(flag, values);
  if (equals >= 0) {
    values.push(token.slice(equals + 1));
    return index;
  }
  const next = tokens[index + 1];
  if (value === "none" || next === undefined || (value === "optional" && isOptionToken(next))) return index;
  values.push(next);
  return index + 1;
}

/**
 * Read a command line, or return undefined when it names no command. A request for
 * help is the operation `help`. Arguments the bootstrap refuses throw its refusal.
 */
export function readCommandInvocation(argv: readonly string[]): CommandInvocation | undefined {
  const tokens = normalizeBootstrapInvocation([...argv]).argv;
  // The command can stand behind a terminator (`pm -- create x`); what follows it there are operands.
  const commandPath = parseBootstrapCommandPathName(removeLeadingCommandTerminator(tokens));
  if (commandPath === undefined) return undefined;
  const spellings = readOptionSpellings(commandPath);
  const words: string[] = [];
  const options = new Map<string, string[]>();
  let index = 0;
  for (; index < tokens.length && tokens[index] !== "--"; index += 1) {
    if (isOptionToken(tokens[index]!)) index = readOption(tokens, index, spellings, options);
    else words.push(tokens[index]!);
  }
  words.push(...tokens.slice(index + 1));
  if (INFORMATION_FLAGS.some((flag) => options.has(flag))) return { operation: "help", operands: words, options };
  return { operation: resolvePmCommandOperation(commandPath), operands: words.slice(commandPath.split(" ").length), options };
}
