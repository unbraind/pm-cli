/**
 * @module sdk/runtime/action-command
 *
 * Says which command a call of an action runs. An action gives as named parameters
 * what a command line gives as words, and the declarations of what a command writes
 * read those words (pm-mcp-version-pin). Each reading here is the one of the handler:
 * most handlers take their options from one record and ignore the same name beside it.
 */
import { defaultConfigScope } from "../../core/config/positional-value.js";
import { LIFECYCLE_CLI_ONLY_KEYS } from "../cli-contracts/lifecycle-alias-contracts.js";
import { resolveDispatchedLifecycleAction, selectedLifecycleActions } from "../extension/lifecycle-action.js";
import { readRuntimeString, readRuntimeTarget } from "../runtime-input.js";
import { statsCommandOptionsFromRuntime } from "../runtime-stats-options.js";
import { resolveFilesActionRoute } from "./files-route.js";

type ParameterRecord = Record<string, unknown>;

/** What the dispatcher hands to the handler of an action. */
export interface ActionCall {
  /** Parameters beside the options, as the caller gave them. */
  args: ParameterRecord;
  /** Options as the handler receives them. */
  options: ParameterRecord;
}

/** The command line an action call stands for. */
export interface ActionCommand {
  /** Stable name of the command. */
  command: string;
  /** Its operands, in the order of the command line. */
  operands: string[];
  /** Its options by handler key. */
  options: ParameterRecord;
  /** The command with the verb it runs, for messages. */
  name: string;
}

/** Where one action differs from a command of the same name that reads nothing but its options. */
interface ActionReading {
  command?: string;
  operands?: Array<string | undefined>;
  options?: ParameterRecord;
  verb?: string;
}

/** A text parameter of a handler that looks beside the options first. */
function readBesideFirst({ args, options }: ActionCall, key: string): string | undefined {
  return readRuntimeString(args, key) ?? readRuntimeString(options, key);
}

/** The switches a handler turns on from either place, over the options it receives. */
function withEitherSwitch({ args, options }: ActionCall, ...keys: string[]): ParameterRecord {
  return { ...options, ...Object.fromEntries(keys.map((key) => [key, args[key] === true || options[key] === true ? true : undefined])) };
}

/** An action whose handler reads its verb beside the options first. */
const readVerb = (call: ActionCall): ActionReading => {
  const verb = readBesideFirst(call, "subcommand");
  return { operands: [verb], verb };
};

/** The options a package command reads: `scope` selects the global folder as well as the switch, and only the CLI writes `output`. */
function packageOptions({ options }: ActionCall): ParameterRecord {
  const read = Object.fromEntries(Object.entries(options).filter(([key]) => !LIFECYCLE_CLI_ONLY_KEYS.has(key)));
  return options.scope === "global" ? { ...read, global: true } : read;
}

/** A package command: a flag that selects its action stands beside the target, and else the target names it. */
const readPackageCommand = (call: ActionCall): ActionReading => {
  const target = readRuntimeTarget(call.args, call.options);
  const verb = resolveDispatchedLifecycleAction(target, call.options);
  // Without an action the handler refuses the call, so its target says nothing about a write.
  const operand = verb !== undefined && selectedLifecycleActions(call.options).length > 0 ? target : undefined;
  return { command: "package", operands: [verb, operand], options: packageOptions(call), verb };
};

/** A package command that is an action of its own. */
const readTarget = (call: ActionCall): ActionReading => ({ operands: [readRuntimeTarget(call.args, call.options)], options: packageOptions(call) });

/** The merge driver writes to `outputPath`, whose flag is `--output`, and without one to its own side. */
const readMerge = (input: ParameterRecord): ActionReading => {
  const verb = readRuntimeString(input, "subcommand");
  const output = readRuntimeString(input, "outputPath") ?? readRuntimeString(input, "output");
  return { operands: [verb, ...["artifact", "basePath", "oursPath"].map((key) => readRuntimeString(input, key))], options: { ...input, output }, verb };
};

const readWorkspace = (input: ParameterRecord): ActionReading => {
  const verb = readRuntimeString(input, "snapshotAction") ?? readRuntimeString(input, "snapshot_action");
  return { command: `workspace ${readRuntimeString(input, "subcommand")}`, operands: [verb], options: input, verb };
};

/** A handler that reads one record, with the options over the parameters beside them. */
const merged = (read: (input: ParameterRecord) => ActionReading) => ({ args, options }: ActionCall): ActionReading => read({ ...args, ...options });

/** The actions that read more than their options, or run under another name. */
const ACTION_READINGS: Readonly<Record<string, (call: ActionCall) => ActionReading>> = {
  assurance: merged((input) => {
    const verb = ["subcommand", "assuranceAction", "operation"].map((key) => readRuntimeString(input, key)).find((value) => value !== undefined);
    return { operands: [verb], options: input, verb };
  }),
  config: (call) => {
    const key = readBesideFirst(call, "key");
    const verb = readBesideFirst(call, "configAction") ?? readRuntimeString(call.options, "action");
    return { operands: [readBesideFirst(call, "scope") ?? defaultConfigScope(key), verb, key], verb };
  },
  extension: readPackageCommand,
  files: ({ options }) => ({ command: { discover: "files discover", link: "files", lookup: "files lookup" }[resolveFilesActionRoute(options)] }),
  "files-discover": () => ({ command: "files discover" }),
  "files-lookup": () => ({ command: "files lookup" }),
  focus: (call) => ({ operands: [readRuntimeString(call.args, "id")], options: withEitherSwitch(call, "clear") }),
  graph: merged((input) => ({ options: input })),
  init: ({ args }) => ({ operands: [readRuntimeString(args, "prefix")] }),
  install: readTarget,
  "item-reopen": () => ({ command: "item reopen" }),
  merge: merged(readMerge),
  package: readPackageCommand,
  plan: readVerb,
  profile: readVerb,
  schema: (call) => ({ ...readVerb(call), options: withEitherSwitch(call, "apply", "infer") }),
  // The command line gives a measurement inside a document.
  stats: ({ options }) => ({ options: { analytics: JSON.stringify({ observe: statsCommandOptionsFromRuntime(options).observe }) } }),
  upgrade: readTarget,
  workspace: merged(readWorkspace),
};

/** Leave out a second spelling in snake case of an option that is there; the dispatcher read it, and the handler does not. */
function withoutTwins(options: ParameterRecord): ParameterRecord {
  const camelCase = (key: string) => key.replaceAll(/_([a-z])/gu, (_, letter: string) => letter.toUpperCase());
  return Object.fromEntries(Object.entries(options).filter(([key]) => camelCase(key) === key || !Object.hasOwn(options, camelCase(key))));
}

/** The command line a call of an action stands for. */
export function describeActionCommand(action: string, call: ActionCall): ActionCommand {
  const { command = action, operands = [], options = call.options, verb } = ACTION_READINGS[action]?.(call) ?? {};
  return {
    command,
    operands: operands.filter((operand) => operand !== undefined),
    options: withoutTwins(options),
    name: verb === undefined ? command : `${command} ${verb}`,
  };
}
