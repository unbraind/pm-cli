/**
 * @module sdk/runtime/action-command
 *
 * Says which command a call of an action runs. An action gives as named parameters
 * what a command line gives as words, and the declarations of what a command writes
 * read those words (pm-mcp-version-pin).
 *
 * A reading names each option that makes the handler of its action write, or keeps it
 * from writing, and takes it from the place and in the meaning of the handler. Every
 * other option is left out: it changes nothing about the verdict, whatever it holds.
 */
import path from "node:path";
import { defaultConfigScope } from "../../core/config/positional-value.js";
import { resolveDispatchedLifecycleAction, selectedLifecycleActions } from "../extension/lifecycle-action.js";
import { optionsOverArguments, readRuntimeString, readRuntimeTarget } from "../runtime-input.js";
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
  /** Those of its options that decide what it writes, by handler key. */
  options: ParameterRecord;
  /** The command with the verb it runs, for messages. */
  name: string;
  /** That verb as the call spells it. */
  verb?: string;
  /** Where the handler looks for its tracker, when that is not the selection of the call. */
  selection?: TrackerSelection;
}

/** A tracker named from a folder. */
export interface TrackerSelection {
  /** Folder the name is relative to; the one of the process when omitted. */
  cwd?: string;
  /** Its name; found from the folder when omitted. */
  path?: string;
}

/** What one action says beyond its name and a preview. */
interface ActionReading {
  command?: string;
  operands?: Array<string | undefined>;
  options?: ParameterRecord;
  selection?: TrackerSelection;
  verb?: string;
}

/** Switches a handler turns on with a literal `true` in one of the records, and with nothing else. */
const switches = (keys: readonly string[], ...records: ParameterRecord[]): ParameterRecord =>
  Object.fromEntries(keys.filter((key) => records.some((record) => record[key] === true)).map((key) => [key, true]));

/** Options that count as soon as they hold something. What they hold says nothing about a write. */
const given = (keys: readonly string[], record: ParameterRecord): ParameterRecord =>
  Object.fromEntries(keys.filter((key) => ![undefined, null, false].includes(record[key] as undefined) && !(Array.isArray(record[key]) && record[key].length === 0)).map((key) => [key, "given"]));

/** A text parameter of a handler that looks beside the options first. */
export function readBesideFirst({ args, options }: ActionCall, key: string): string | undefined {
  return readRuntimeString(args, key) ?? readRuntimeString(options, key);
}

/** An action whose handler reads its verb beside the options first. */
const readVerb = (call: ActionCall): ActionReading => {
  const verb = readBesideFirst(call, "subcommand");
  return { operands: [verb], verb };
};

/** An entry of an item is added, edited or deleted, or else the entries are listed. */
const readAnnotation = ({ options }: ActionCall): ActionReading => ({ options: { ...given(["add", "addJson", "delete", "edit", "file"], options), ...switches(["stdin"], options) } });

/** A link of an item is changed, or else the links are listed. */
const readLinks = ({ options }: ActionCall): ActionReading => ({ options: given(["add", "addGlob", "migrate", "remove"], options) });

/** The options a package command reads. `scope` selects the global folder as well as the switch does. */
const packageOptions = ({ options }: ActionCall): ParameterRecord => ({
  ...switches(["cliOnly", "fixManagedState", "global"], options),
  ...(options.scope === "global" ? { global: true } : {}),
});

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

/**
 * The merge driver writes to `outputPath`, whose flag is `--output`, and without one to
 * its own side. It shortens that name before it follows a link in it.
 */
const readMerge = (input: ParameterRecord): ActionReading => {
  const [verb, artifact, base, ours, theirOutput, output = theirOutput] = ["subcommand", "artifact", "basePath", "oursPath", "output", "outputPath"].map((key) => readRuntimeString(input, key));
  return { operands: [verb, artifact, base, ours && path.resolve(ours)], options: { itemPath: readRuntimeString(input, "itemPath"), output: output && path.resolve(output) }, verb };
};

const readWorkspace = (input: ParameterRecord): ActionReading => {
  const verb = readRuntimeString(input, "snapshotAction") ?? readRuntimeString(input, "snapshot_action");
  return { command: `workspace ${readRuntimeString(input, "subcommand")}`, operands: [verb], verb };
};

/** A handler that reads one record, with the options over the parameters beside them. */
const merged = (read: (input: ParameterRecord) => ActionReading) => ({ args, options }: ActionCall): ActionReading => read(optionsOverArguments(args, options));

/** The actions that write only for some of their calls, or whose place or name differs from their command. */
const ACTION_READINGS: Readonly<Record<string, (call: ActionCall) => ActionReading>> = {
  assurance: merged((input) => {
    const verb = ["subcommand", "assuranceAction", "operation"].map((key) => readRuntimeString(input, key)).find((value) => value !== undefined);
    return { operands: [verb], options: switches(["apply"], input), verb };
  }),
  comments: readAnnotation,
  config: (call) => {
    const key = readBesideFirst(call, "key");
    const verb = readBesideFirst(call, "configAction") ?? readRuntimeString(call.options, "action");
    return { operands: [readBesideFirst(call, "scope") ?? defaultConfigScope(key), verb, key], verb };
  },
  docs: readLinks,
  events: merged((input) => ({ selection: { cwd: readRuntimeString(input, "cwd"), path: readRuntimeString(input, "path") } })),
  extension: readPackageCommand,
  files: (call) => {
    const route = resolveFilesActionRoute(call.options);
    if (route === "link") return readLinks(call);
    return { command: `files ${route}`, options: switches(["apply"], call.options) };
  },
  "files-discover": ({ options }) => ({ command: "files discover", options: switches(["apply"], options) }),
  "files-lookup": () => ({ command: "files lookup" }),
  focus: ({ args, options }) => ({ operands: [readRuntimeString(args, "id")], options: switches(["clear"], args, options) }),
  graph: merged((input) => ({ options: switches(["saveBaseline"], input), verb: readRuntimeString(input, "subcommand") })),
  health: ({ options }) => ({ options: switches(["full", "refreshVectors", "skipVectors"], options) }),
  "history-attest": ({ options }) => ({ options: { output: readRuntimeString(options, "output") } }),
  init: ({ args, options }) => ({
    operands: [readRuntimeString(args, "prefix")],
    options: { agentGuidance: readRuntimeString(options, "agentGuidance"), workspace: readRuntimeString(options, "workspace"), ...(options.mergeFence === false ? { mergeFence: false } : {}) },
  }),
  install: readTarget,
  "item-reopen": () => ({ command: "item reopen" }),
  learnings: readAnnotation,
  merge: merged(readMerge),
  notes: readAnnotation,
  package: readPackageCommand,
  plan: readVerb,
  profile: readVerb,
  schema: (call) => ({ ...readVerb(call), options: switches(["apply", "infer"], call.args, call.options) }),
  // The command line gives a measurement inside a document.
  stats: ({ options }) => ({ options: { analytics: JSON.stringify({ observe: statsCommandOptionsFromRuntime(options).observe }) } }),
  telemetry: readVerb,
  test: ({ options }) => ({ options: { ...given(["add", "addJson", "measure", "remove", "removeIndex", "update", "updateIndex"], options), ...switches(["acknowledgeLinkedTests", "run"], options) } }),
  upgrade: readTarget,
  validate: ({ options }) => ({ options: switches(["autoFix", "pruneMissing"], options) }),
  workspace: merged(readWorkspace),
};

/** The command line a call of an action stands for. The dispatcher gives the handler a preview the caller asked for in any place. */
export function describeActionCommand(action: string, call: ActionCall): ActionCommand {
  const { command = action, operands = [], options, selection, verb } = ACTION_READINGS[action]?.(call) ?? {};
  return {
    command,
    operands: operands.filter((operand) => operand !== undefined),
    options: { ...options, ...switches(["dryRun"], call.options) },
    name: verb === undefined ? command : `${command} ${verb}`,
    verb,
    selection,
  };
}
