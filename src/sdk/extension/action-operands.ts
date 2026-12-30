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
import type { ExtensionCommandArgumentDefinition } from "../../core/extensions/extension-types.js";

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

/** One action call of a package command. */
export interface PackageActionCall {
  /** Action name of the call. */
  action: string;
  /** Command path the action runs. */
  command: string;
  /** Operands the command declares. */
  declared: readonly ExtensionCommandArgumentDefinition[];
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
    return { ...input, operands: Array.isArray(inOrder) ? inOrder.map(String).filter((entry) => entry.length > 0) : [] };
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
