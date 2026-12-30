/**
 * @module sdk/runtime/action-command
 *
 * Says which command a call of an action runs. An action gives as named parameters
 * what a command line gives as words, and the declarations of what a command writes
 * read those words (pm-mcp-version-pin).
 */
import { defaultConfigScope } from "../../core/config/positional-value.js";
import { resolveDispatchedLifecycleAction, selectedLifecycleActions } from "../extension/lifecycle-action.js";
import { readRuntimeString, readRuntimeTarget } from "../runtime-input.js";
import { resolveFilesActionRoute } from "./files-route.js";

/** What the dispatcher hands to the handler of an action. */
export interface ActionCall {
  /** Parameters beside the options, as the caller gave them. */
  args: Readonly<Record<string, unknown>>;
  /** Options as the handler receives them. */
  options: Readonly<Record<string, unknown>>;
}

/** The command line an action call stands for. */
export interface ActionCommand {
  /** Stable name of the command. */
  command: string;
  /** Its operands, in the order of the command line. */
  operands: string[];
  /** Its options by handler key. */
  options: Record<string, unknown>;
  /** The command with the verb it runs, for messages. */
  name: string;
}

/** Reads the first of the named parameters that is given. */
type ReadParameter = (...keys: string[]) => string | undefined;

/** The words of one action: more of its name, and the operands. The first operand is its verb, when it has one. */
interface ActionWords {
  command?: string;
  operands: Array<string | undefined>;
  verb?: string;
}

/** Actions whose handler reads one record, with the options over the parameters beside them. Every other handler reads the parameters first. */
const OPTIONS_FIRST: ReadonlySet<string> = new Set(["assurance", "graph", "merge", "workspace"]);

/** The action of a package command: a flag that selects it stands beside the target, and else the target names it. */
function packageWords({ args, options }: ActionCall): ActionWords {
  const target = readRuntimeTarget(args, options);
  const verb = resolveDispatchedLifecycleAction(target, options);
  const byFlag = verb === undefined || selectedLifecycleActions(options).length > 0;
  return { command: "package", operands: [verb, byFlag ? target : undefined], verb };
}

/** An action with a verb and nothing behind it that decides what is written. */
const withVerb = (read: ReadParameter): ActionWords => {
  const verb = read("subcommand");
  return { operands: [verb], verb };
};

/** The words of the actions whose operands decide what is written, or where. */
const ACTION_WORDS: Readonly<Record<string, (read: ReadParameter, call: ActionCall) => ActionWords>> = {
  assurance: (read) => {
    const verb = read("subcommand") ?? read("assuranceAction") ?? read("operation");
    return { operands: [verb], verb };
  },
  config: (read) => {
    const [key, verb] = [read("key"), read("configAction") ?? read("action")];
    return { operands: [read("scope") ?? defaultConfigScope(key), verb, key], verb };
  },
  extension: (_, call) => packageWords(call),
  files: (_, { options }) => ({ command: { discover: "files discover", link: "files", lookup: "files lookup" }[resolveFilesActionRoute(options)], operands: [] }),
  "files-discover": () => ({ command: "files discover", operands: [] }),
  "files-lookup": () => ({ command: "files lookup", operands: [] }),
  focus: (_, { args }) => ({ operands: [readRuntimeString(args, "id")] }),
  init: (_, { args }) => ({ operands: [readRuntimeString(args, "prefix")] }),
  install: (_, { args, options }) => ({ operands: [readRuntimeTarget(args, options)] }),
  "item-reopen": () => ({ command: "item reopen", operands: [] }),
  merge: (read) => {
    const verb = read("subcommand");
    return { operands: [verb, read("artifact"), read("basePath"), read("oursPath")], verb };
  },
  package: (_, call) => packageWords(call),
  plan: withVerb,
  profile: withVerb,
  schema: withVerb,
  workspace: (read) => {
    const verb = read("snapshotAction") ?? read("snapshot_action");
    return { command: `workspace ${read("subcommand")}`, operands: [verb], verb };
  },
};

/**
 * One parameter as an option of the command. A switch beside the options is none a
 * handler reads, so it can add a write but never takes one away. A document stays
 * readable for the declaration that looks into it.
 */
function optionValue(value: unknown, isOption: boolean): unknown {
  if (value === true && !isOption) return "true";
  return typeof value === "object" && value !== null && !Array.isArray(value) ? JSON.stringify(value) : value;
}

/** Whether a key only repeats an option in snake case. The handler reads the option, which the dispatcher set from both. */
function repeatsOption(key: string, options: Readonly<Record<string, unknown>>): boolean {
  const camelCase = key.replaceAll(/_([a-z])/gu, (_, letter: string) => letter.toUpperCase());
  return camelCase !== key && Object.hasOwn(options, camelCase);
}

/** The command line a call of an action stands for. */
export function describeActionCommand(action: string, call: ActionCall): ActionCommand {
  const { args, options } = call;
  const sources = OPTIONS_FIRST.has(action) ? [options, args] : [args, options];
  const read: ReadParameter = (...keys) => keys.flatMap((key) => sources.map((source) => readRuntimeString(source, key))).find((value) => value !== undefined);
  const { command = action, operands, verb } = ACTION_WORDS[action]?.(read, call) ?? { operands: [] };
  const given = Object.entries({ ...args, ...options })
    .filter(([key]) => !["action", "cwd", "options", "path"].includes(key) && !repeatsOption(key, options))
    .map(([key, value]) => [key, optionValue(value, Object.hasOwn(options, key))]);
  // The merge driver writes to `outputPath`, whose flag is `--output`.
  const output = action === "merge" ? read("outputPath") ?? read("output") : undefined;
  return {
    command,
    operands: operands.filter((operand) => operand !== undefined),
    options: { ...Object.fromEntries(given), ...(output === undefined ? {} : { output }) },
    name: verb === undefined ? command : `${command} ${verb}`,
  };
}
