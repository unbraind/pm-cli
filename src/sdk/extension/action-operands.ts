/**
 * @module sdk/extension/action-operands
 *
 * Gives the command of a package its operands when an SDK client or MCP runs it as
 * an action (pm-gh1940). The published contract names each operand, so a call can
 * name them too; `args` holds all of them in order, as on the command line.
 */
import { renderPmCommand } from "../../core/shared/command-line.js";
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import type { ExtensionCommandArgumentDefinition, RegisteredExtensionCommandDefinition } from "../../core/extensions/extension-types.js";

/** Names of an action call that pm takes out of it before a command gets its options, without case and separators. */
const HOST_PARAMETERS: ReadonlySet<string> = new Set(["action", "args", "author", "cwd", "expecthash", "force", "fullchangedfields", "idonly", "inputresponses", "noextensions", "options", "path", "requeststate", "tokenaccounting"]);

/** Names pm_run declares as one text, which a list of operands cannot use. */
const TEXT_PARAMETERS: ReadonlySet<string> = new Set(["id", "query", "reason", "subcommand"]);

/**
 * Whether a call can name the operands of a command. It cannot when a name already
 * has a meaning, because pm reads it itself or it is an option of the command, or
 * when two operands share it. Such a command takes its operands as `args`.
 */
export function hasNamedOperands(declared: ReadonlyArray<Pick<ExtensionCommandArgumentDefinition, "name" | "variadic">>, isOption: (name: string) => boolean): boolean {
  const names = declared.map(({ name }) => name.replace(/[-_]/gu, "").toLowerCase());
  return new Set(names).size === names.length
    && !names.some((name) => HOST_PARAMETERS.has(name) || name.startsWith("output"))
    && !declared.some(({ name, variadic }) => isOption(name) || (variadic === true && TEXT_PARAMETERS.has(name)));
}

/** How many operands a call has to give at least: those up to the last one that is needed, since each has its place. */
export function neededOperandCount(declared: ReadonlyArray<Pick<ExtensionCommandArgumentDefinition, "required">>): number {
  return declared.reduce((count, { required }, index) => (required === true ? index + 1 : count), 0);
}

/** What a package command states about its operands. */
export interface OperandDeclaration {
  /** Command path. */
  command: string;
  /** Operands in the order the command takes them. */
  arguments: ReadonlyArray<Pick<ExtensionCommandArgumentDefinition, "name" | "required" | "variadic">>;
  /** Whether the package states them at all. A command that does not reads whatever it gets. */
  arguments_declared?: true;
  /** What the package tells a caller after a mistake. */
  failure_hints?: readonly string[];
}

/** The command line of a package command with its operands: needed ones in angle brackets, others in square ones. */
export function renderOperandUsage(declaration: OperandDeclaration): string {
  const operands = declaration.arguments.map(({ name, required, variadic }) => {
    const label = variadic === true ? `${name}...` : name;
    return required === true ? `<${label}>` : `[${label}]`;
  });
  return ["pm", declaration.command, ...operands].join(" ");
}

/** Refuse operands a package command has no place for, naming them and the usage. A blank one, as an unset shell variable leaves it, says nothing. */
function refuseOperandsBeyondDeclaration(declaration: OperandDeclaration, operands: readonly string[]): void {
  if (declaration.arguments.some(({ variadic }) => variadic === true)) return;
  const extra = operands.filter((value) => value.trim().length > 0).slice(declaration.arguments.length);
  if (extra.length === 0) return;
  const count = declaration.arguments.length;
  const hints = (declaration.failure_hints ?? []).map((hint) => ` ${hint}`).join("");
  throw new PmCliError(`Too many arguments for extension command '${declaration.command}': ${extra.join(" ")}. Usage: ${renderOperandUsage(declaration)}${hints}`, EXIT_CODE.USAGE, {
    code: "too_many_arguments",
    required: count === 0 ? "Leave the arguments out; this command takes none." : `Give at most ${count} ${count === 1 ? "argument" : "arguments"}, and quote a value that holds spaces.`,
    nextSteps: [`Run ${renderPmCommand([...declaration.command.split(" "), "--help"])} for its arguments and options.`],
  });
}

/**
 * The arguments that can be nothing but operands: those in front of the first option, and
 * everything behind `--`. An option left in the arguments is one pm does not know, so each
 * word behind it may belong to it. A number below zero is no option.
 */
function certainOperands(args: readonly string[]): readonly string[] {
  const terminator = args.indexOf("--");
  const typed = terminator < 0 ? args : args.slice(0, terminator);
  const option = typed.findIndex((value) => /^-(?!$|\.?\d)/u.test(value));
  return [...(option < 0 ? typed : typed.slice(0, option)), ...(terminator < 0 ? [] : args.slice(terminator + 1))];
}

type OwnedCommand = Pick<RegisteredExtensionCommandDefinition, "command" | "layer" | "name">;

const commandPathOf = (command: string): string => command.trim().toLowerCase().split(/\s+/u).join(" ");

/**
 * The flattened names of package commands, each with the command it stands for: `csv-export export`
 * is `csv export` where one package registers both.
 */
export function buildCanonicalExtensionAliases(handlers: readonly OwnedCommand[], definitions: readonly OwnedCommand[]): Map<string, string> {
  const aliases = new Map<string, string>();
  for (const handler of handlers) {
    const alias = commandPathOf(handler.command);
    const canonical = definitions.find((definition) => {
      const [root, ...rest] = commandPathOf(definition.command).split(" ");
      return definition.layer === handler.layer && definition.name === handler.name && [`${root}-${rest.at(-1) ?? root}`, ...rest].join(" ") === alias;
    });
    // The last handler of a path is the one that runs, so one of another package ends the flattened name.
    if (canonical) aliases.set(alias, commandPathOf(canonical.command));
    else aliases.delete(alias);
  }
  return aliases;
}

/** The registration that states the operands of the handler a command runs, for a flattened name that of the command it stands for. */
export function findOperandDeclaration(command: string, handlers: readonly OwnedCommand[], definitions: readonly RegisteredExtensionCommandDefinition[]): RegisteredExtensionCommandDefinition | undefined {
  const path = commandPathOf(command);
  // The last handler of a path is the one that runs, and only its own package can have named it otherwise.
  const winner = handlers.filter((handler) => commandPathOf(handler.command) === path).at(-1);
  const stated = winner && buildCanonicalExtensionAliases([winner], definitions).get(path);
  return definitions.filter((definition) => (stated === undefined ? commandPathOf(definition.command) === path : commandPathOf(definition.command) === stated && definition.layer === winner?.layer && definition.name === winner.name)).at(-1);
}

/**
 * Refuse extra operands before the handler of a package command runs, whoever calls it
 * (pm-gh1958). Only what can be nothing else counts, so a valid call is never refused; a
 * handler without a declaration gets what was typed, as it always did.
 */
export function refuseExtraOperands(declaration: OperandDeclaration | undefined, args: readonly string[]): void {
  if (declaration?.arguments_declared === true) refuseOperandsBeyondDeclaration(declaration, certainOperands(args));
}

/** One action call of a package command. */
export interface PackageActionCall {
  /** Action name of the call. */
  action: string;
  /** Command path the action runs. */
  command: string;
  /** Operands the command declares. */
  declared: readonly ExtensionCommandArgumentDefinition[];
  /** Refuse a list of operands the command has no place for. */
  admitOperands: (args: readonly string[]) => void;
  /** Whether a call can mean an option of the command by a name. */
  isOption: (name: string) => boolean;
  /** Whether the command gets names it does not declare as options, because it declares no option at all. */
  takesAnyOption: boolean;
  /** The call itself. */
  args: Readonly<Record<string, unknown>>;
  /** Its `options` record. */
  options: Readonly<Record<string, unknown>>;
}

/** What the handler of a package command gets from a call. */
export interface PackageActionInput extends Pick<PackageActionCall, "args" | "options"> {
  /** Operands in the order the command declares them. */
  operands: string[];
}

/** Refuse a call over its operands, with where the inputs of the action are described. */
function refuseOperands({ action, command }: PackageActionCall, code: string, problem: string, required: string): never {
  throw new PmCliError(`Action ${action} ${problem}.`, EXIT_CODE.USAGE, {
    code,
    required,
    nextSteps: [`Run ${renderPmCommand(["contracts", "--command", command, "--full", "--json"])} for the inputs of this action.`],
  });
}

/** The texts and numbers a value holds, a list only where the command declares one; undefined when it cannot be an operand. */
function operandTexts(value: unknown, variadic: boolean | undefined): string[] | undefined {
  const entries: unknown[] = variadic === true && Array.isArray(value) ? value : [value];
  return entries.every((entry) => typeof entry === "string" || typeof entry === "number") ? entries.map(String) : undefined;
}

/** Text of one operand value; undefined when the call leaves it out. */
function readOperand(call: PackageActionCall, { name, variadic }: ExtensionCommandArgumentDefinition, value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  const texts = operandTexts(value, variadic);
  if (texts === undefined) {
    const kind = variadic === true ? "text or a list of texts" : "text";
    refuseOperands(call, "invalid_argument_value", `needs ${kind} for its operand ${name}`, `Give ${name} as ${kind}.`);
  }
  return texts.length === 0 ? undefined : texts;
}

/** An operand as a property of the call, with a placeholder for its value. */
function placeholder({ name, variadic }: ExtensionCommandArgumentDefinition): string {
  return `${JSON.stringify(name)}: ${JSON.stringify(variadic === true ? [`<${name}>`] : `<${name}>`)}`;
}

/**
 * Read the operands of a call: all of them from `args`, or each by its name. An
 * operand that is left out would move the ones behind it, so it is asked for. A
 * handler that gets any name as an option keeps the operand there too, where it may
 * have looked for it so far, and a value there that cannot be an operand is an option
 * only. A command whose operands a call cannot name gets the call as it is.
 */
export function readPackageActionInput(call: PackageActionCall): PackageActionInput {
  const { declared } = call;
  const input: Record<"args" | "options", Record<string, unknown>> = { args: { ...call.args }, options: { ...call.options } };
  const inOrder = input.options.args ?? input.args.args;
  const holdsOptionValue = call.takesAnyOption && declared.some(({ name, variadic }) => [input.args, input.options].some((source) => Object.hasOwn(source, name) && operandTexts(source[name], variadic) === undefined));
  if (inOrder !== undefined || holdsOptionValue || !hasNamedOperands(declared, call.isOption)) {
    const given = Array.isArray(inOrder) ? inOrder.flatMap((entry) => [String(entry)]) : [];
    // Judged with its empty values, since one can be the value of the option in front of it.
    call.admitOperands(given);
    return { ...input, operands: given.filter((entry) => entry.length > 0) };
  }
  const values = declared.map((argument) => {
    let value: string[] | undefined;
    // As with options, the value in options is the one that counts.
    for (const source of [input.options, input.args]) {
      if (!Object.hasOwn(source, argument.name)) continue;
      value ??= readOperand(call, argument, source[argument.name]);
      if (!call.takesAnyOption) delete source[argument.name];
    }
    return value;
  });
  const count = Math.max(neededOperandCount(declared), ...values.map((value, index) => (value === undefined ? 0 : index + 1)));
  const missing = declared.filter((_, index) => index < count && values[index] === undefined);
  if (missing.length > 0) {
    refuseOperands(call, "missing_required_argument", `needs its ${missing.length === 1 ? "operand" : "operands"} ${missing.map(({ name }) => name).join(", ")}`,
      `Add ${missing.map(placeholder).join(", ")} to the call, or pass all its operands in order as args.`);
  }
  return { ...input, operands: values.flatMap((value) => value ?? []) };
}
