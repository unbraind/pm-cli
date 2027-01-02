/**
 * @module sdk/cli-contracts/command-write-contracts
 *
 * Declares, for each command, what one invocation writes to a project and where.
 * The guard for an older pm reads nothing else, so a command that is missing here
 * counts as a write (pm-1o4d8t). A rule follows the handler of its command, not the
 * name of a flag: `--dry-run` counts only where the handler writes nothing with it.
 *
 * Not a write to a project: the global settings and queues of pm, and the caches
 * that every read may refresh. The search index is none of these: only a command
 * for it rebuilds it after `gc`, and the pm of the project searches with it.
 */
import { defaultConfigScope } from "../../core/config/positional-value.js";
import type { CommandInvocation } from "./command-invocation.js";
import { GRAPH_SUBCOMMAND_VALUES, MERGE_SUBCOMMAND_VALUES } from "./enum-contracts.js";
import { PACKAGE_OWNED_COMMANDS, resolveSubcommandFlagContractsForCommand } from "./flag-contracts.js";
import { PM_POSITIONAL_ACTION_CONTRACTS } from "./grammar-contracts.js";

/** One place an invocation writes to, before it is resolved to a folder. */
export type CommandWriteTarget =
  | {
      /** The tracker the invocation selects. */
      kind: "tracker";
      /**
       * Set when no item, history or setting changes: `derived-files` are rebuilt by pm or describe a process of this
       * machine, `test-results` become part of an item only where `testing.record_results_to_items` is on, and an
       * `unknown-action` is a word the command does not know and refuses itself.
       */
      only?: "derived-files" | "test-results" | "unknown-action";
    }
  | {
      /** The tracker and workspace `pm init` is given. */
      kind: "init";
      /** Its operand: an id prefix, or a folder. */
      operand?: string;
      /** Folder given with `--workspace`. */
      workspace?: string;
      /** Whether a new tracker also gets its merge drivers installed in the checkout around it. */
      mergeFence: boolean;
      /** Whether files of the workspace are written, such as its `.gitignore`. */
      workspaceFiles: boolean;
    }
  | {
      /** The Git checkout `pm merge install` configures. */
      kind: "checkout";
    }
  | {
      /** The merge drivers of the checkout around the tracker, when they are installed there: they list its type folders. */
      kind: "merge-fence";
    }
  | {
      /** The Git repository around the tracker: its index, and the merge receipts of the clone. */
      kind: "repository";
    }
  | {
      /** The receipt of a merged item, in the clone the driver runs in and beside the item. Outside a repository there is none. */
      kind: "merge-receipt";
      /** Path of the item, as Git hands it to the driver. */
      itemPath: string;
    }
  | {
      /** A file or folder the command names. */
      kind: "path";
      /** Its path as it was given, relative to the current folder. */
      path: string;
    };

/** What a rule reads: the operands behind the declared words, and the options. */
type RuleInput = Pick<CommandInvocation, "operands" | "options">;

/** What one command writes for the given operands and options; undefined for a subcommand it does not know. */
type WriteRule = (input: RuleInput) => readonly CommandWriteTarget[] | undefined;

const NOTHING: readonly CommandWriteTarget[] = [];
const TRACKER: readonly CommandWriteTarget[] = [{ kind: "tracker" }];
const DERIVED_FILES: readonly CommandWriteTarget[] = [{ kind: "tracker", only: "derived-files" }];
const TEST_RESULTS: readonly CommandWriteTarget[] = [{ kind: "tracker", only: "test-results" }];
const UNKNOWN_ACTION: readonly CommandWriteTarget[] = [{ kind: "tracker", only: "unknown-action" }];

/** Whether one of the flags is given in any way. It decides where the flag adds a write. */
function has({ options }: RuleInput, ...flags: readonly string[]): boolean {
  return flags.some((flag) => options.has(flag));
}

/** Whether one of the switches is on, as a handler reads it. It decides where the switch takes a write away. */
function isOn({ options }: RuleInput, ...flags: readonly string[]): boolean {
  return flags.some((flag) => options.get(flag)?.length === 0);
}

/** The last value given for a flag. */
function valueOf({ options }: RuleInput, flag: string): string | undefined {
  return options.get(flag)?.at(-1);
}

/** The first operand as a handler compares it with its action names. */
function actionOf({ operands }: RuleInput): string {
  return (operands[0] ?? "").trim().toLowerCase();
}

/** A place named by a path as it is given. */
function place(path: string): readonly CommandWriteTarget[] {
  return [{ kind: "path", path }];
}

/** The file a flag names, when it is given. */
function writtenFile(input: RuleInput, flag: string): readonly CommandWriteTarget[] {
  const path = valueOf(input, flag);
  return path === undefined ? NOTHING : place(path);
}

const reads: WriteRule = () => NOTHING;
const writes: WriteRule = () => TRACKER;
/** A name that only groups commands: alone it prints help, and a subcommand nobody declares stays unknown. */
const group: WriteRule = ({ operands }) => (operands.length === 0 ? NOTHING : undefined);

/** Writes to the tracker when the condition holds. */
function writesWhen(condition: (input: RuleInput) => boolean): WriteRule {
  return (input) => (condition(input) ? TRACKER : NOTHING);
}

/** Writes to the tracker when one of the flags is given. */
function writesWith(...flags: readonly string[]): WriteRule {
  return writesWhen((input) => has(input, ...flags));
}

const writesUnlessDryRun = writesWhen((input) => !isOn(input, "--dry-run"));

/** A command whose first operand names an action: the listed actions only read, every other one writes. */
function writesExcept(readActions: readonly string[], otherwise: WriteRule = writes): WriteRule {
  return (input) => (readActions.includes(actionOf(input)) ? NOTHING : otherwise(input));
}

/** The same for a command whose actions are all known, so that any other word is no action of it. */
function actionsOf(actions: readonly string[], rule: WriteRule): WriteRule {
  return (input) => (["", ...actions].includes(actionOf(input)) ? rule(input) : UNKNOWN_ACTION);
}

/** The actions a command declares in the grammar. */
const declaredActions = (command: string): string[] => PM_POSITIONAL_ACTION_CONTRACTS.filter(({ parent }) => parent === command).map(({ action }) => action);

/** An entry is added by a text behind the item id, also `-` for stdin, or by one of the flags. */
const annotation = writesWhen((input) => input.operands.length > 1 || has(input, "--add", "--add-json", "--stdin", "--file", "--edit", "--delete"));

const linkedArtifact = writesWith("--add", "--add-glob", "--remove", "--migrate");

const CONFIG_READS = ["", "get", "list", "export"];
/** `pm config set <key>` leaves the scope out, and the key decides it. */
const config: WriteRule = ({ operands: [first = "", second] }) => {
  const [scope, action = ""] = first === "set" ? [defaultConfigScope(second), first] : [first, second];
  const verb = action.trim().toLowerCase();
  if (CONFIG_READS.includes(first) || CONFIG_READS.includes(verb) || scope.trim().toLowerCase() === "global") return NOTHING;
  return verb === "set" ? TRACKER : UNKNOWN_ACTION;
};

/** Schema actions whose handler writes nothing with `--dry-run`; the other writing actions refuse the flag or ignore it. */
const PREVIEWED_SCHEMA_ACTIONS = ["policy-mode", "policy-put", "policy-remove", "remap-status", "rename-field", "rename-type"];
/** Every other schema action that writes. Any other word is the name of a type to add (`pm schema Bug`). */
const SCHEMA_WRITES = ["add-field", "add-fields", "add-status", "apply-preset", "policy-approve", "remove-field", "remove-status", "remove-type"];
/** A type has a folder, which the merge drivers of the checkout list. */
const TYPE_CHANGE: readonly CommandWriteTarget[] = [...TRACKER, { kind: "merge-fence" }];
const schema = writesExcept(["", "list", "list-fields", "policies", "policy-check", "policy-presets", "show", "show-field", "show-status"], (input) => {
  const action = actionOf(input);
  if (PREVIEWED_SCHEMA_ACTIONS.includes(action)) return writesUnlessDryRun(input);
  if (SCHEMA_WRITES.includes(action)) return action === "remove-type" ? TYPE_CHANGE : TRACKER;
  if (isOn(input, "--infer")) return has(input, "--apply") ? TRACKER : NOTHING;
  return TYPE_CHANGE;
});

/** What a merge driver writes: the merged file, and for an item a receipt. It has no preview. */
function mergeDriverTargets(input: RuleInput): readonly CommandWriteTarget[] {
  const [, artifact, , ours = "."] = input.operands;
  const itemPath = artifact?.trim().toLowerCase() === "item" ? valueOf(input, "--item-path") : undefined;
  return [...place(valueOf(input, "--output") ?? ours), ...(itemPath === undefined ? [] : [{ kind: "merge-receipt", itemPath } as const])];
}

const merge: WriteRule = (input) => {
  if (actionOf(input) === "report") return NOTHING;
  if (actionOf(input) === "driver") return mergeDriverTargets(input);
  if (isOn(input, "--dry-run")) return NOTHING;
  if (!MERGE_SUBCOMMAND_VALUES.some((action) => action === actionOf(input))) return UNKNOWN_ACTION;
  return actionOf(input) === "install" ? [{ kind: "checkout" }] : [...TRACKER, { kind: "repository" }];
};

/** Installed packages belong to the selected tracker, or to the global folder, which is no project. */
const packageState = (input: RuleInput): readonly CommandWriteTarget[] => (isOn(input, "--global") ? NOTHING : TRACKER);
const packageRepair = (input: RuleInput): readonly CommandWriteTarget[] => (has(input, "--fix-managed-state") ? packageState(input) : NOTHING);
const scaffold = (_: RuleInput, target = "."): readonly CommandWriteTarget[] => place(target);

/** What each package action writes, given the operand behind it. A package command without an action lists what there is. */
const PACKAGE_ACTIONS: Readonly<Record<string, (input: RuleInput, target?: string) => readonly CommandWriteTarget[]>> = {
  "": packageRepair,
  activate: packageState,
  adopt: packageState,
  "adopt-all": packageState,
  catalog: () => NOTHING,
  deactivate: packageState,
  describe: (input) => writtenFile(input, "--output"),
  doctor: packageRepair,
  explore: () => NOTHING,
  init: scaffold,
  install: (input) => (isOn(input, "--dry-run") ? NOTHING : packageState(input)),
  inventory: () => NOTHING,
  list: () => NOTHING,
  manage: packageRepair,
  // The state of migrations belongs to the tracker, also for packages of the global scope.
  migrate: (input) => (isOn(input, "--dry-run") ? NOTHING : TRACKER),
  reload: () => NOTHING,
  scaffold,
  uninstall: packageState,
  upgrade: (input) => (isOn(input, "--cli-only", "--dry-run") ? NOTHING : packageState(input)),
};

/** An action stands behind the noun, or is a flag of the older form, which wins over a target of the same name. */
const packages: WriteRule = (input) => {
  const [first = "", second] = input.operands;
  const flags = Object.keys(PACKAGE_ACTIONS).filter((action) => has(input, `--${action}`));
  const isSubcommand = Object.hasOwn(PACKAGE_ACTIONS, first) && first !== "";
  const actions = isSubcommand ? [first, ...flags] : flags.length > 0 ? flags : [actionOf(input)];
  return actions.flatMap((action) => (Object.hasOwn(PACKAGE_ACTIONS, action) ? PACKAGE_ACTIONS[action]!(input, isSubcommand ? second : input.operands[0]) : packageState(input).length === 0 ? NOTHING : UNKNOWN_ACTION));
};

/** Forms of `changelog generate` that print instead of writing the changelog. */
const CHANGELOG_PRINTS = ["audit-evidence", "changelog-json", "check", "check-pending", "check-preview", "stdout", "suggest-semver", "summary"].map((name) => `--${name}`);
/** The installed pm-changelog package: it writes files of the current folder, or records in the tracker. */
const changelog: WriteRule = (input) => {
  const action = actionOf(input);
  const receipts = ["audit", "export", "generate"].includes(action) ? writtenFile(input, "--export-change-receipts") : NOTHING;
  // Receipts are all that a run writes which exports them.
  if (receipts.length > 0) return receipts;
  if (action === "generate") {
    const prints = isOn(input, ...CHANGELOG_PRINTS) || valueOf(input, "--format")?.trim().toLowerCase() === "json";
    return prints ? NOTHING : place(valueOf(input, "--output") ?? "CHANGELOG.md");
  }
  if (action === "export") return [...writtenFile(input, "--output"), ...input.operands.slice(1, 2).flatMap(place)];
  if (["", "audit", "contracts", "drift", "upgrades"].includes(action) || (action === "corrections" && input.operands[1] !== "append")) return NOTHING;
  return TRACKER;
};

/** A recorded observation inside the analytics document. A document that cannot be read counts as one. */
function recordsObservation(input: RuleInput): boolean {
  const document = valueOf(input, "--analytics");
  if (document === undefined) return false;
  try {
    const { observe } = JSON.parse(document) as { observe?: unknown };
    return observe !== undefined && !(Array.isArray(observe) && observe.length === 0);
  } catch {
    return true;
  }
}

/** What `pm init` creates. With the guidance only reported, it leaves the files of the workspace alone. */
const init: WriteRule = (input) => {
  const workspaceFiles = valueOf(input, "--agent-guidance")?.trim().toLowerCase() !== "status";
  return [{ kind: "init", operand: input.operands[0], workspace: valueOf(input, "--workspace"), mergeFence: workspaceFiles && !isOn(input, "--no-merge-fence"), workspaceFiles }];
};

/** Commands whose rule also judges their subcommands, which run as commands of their own, by the names it knows. */
const COMMAND_FAMILIES: Readonly<Record<string, readonly string[]>> = {
  changelog: ["audit", "contracts", "corrections", "drift", "export", "generate", "milestone create", "upgrades"],
  package: Object.keys(PACKAGE_ACTIONS),
  templates: ["list", "save", "show"],
  "test-runs": ["list", "logs", "resume", "status", "stop"],
};

/** What a command for background test runs writes: the record of the process, and the results of a run it resumes. */
const testRuns: WriteRule = (input) => (actionOf(input) === "resume" ? TEST_RESULTS : DERIVED_FILES);

/** What `pm test` writes: the linked tests of an item, or only the results of a run. */
const linkedTests: WriteRule = (input) => {
  if (has(input, "--acknowledge-linked-tests", "--add", "--add-json", "--remove", "--remove-index", "--update", "--update-index")) return TRACKER;
  return has(input, "--background", "--measure", "--run") ? TEST_RESULTS : NOTHING;
};

/** What `pm graph` writes: a baseline of an analysis it knows. */
const graph: WriteRule = (input) => {
  if (!has(input, "--save-baseline")) return NOTHING;
  return input.operands.length === 0 || GRAPH_SUBCOMMAND_VALUES.some((action) => action === actionOf(input)) ? TRACKER : UNKNOWN_ACTION;
};

/** Every declared command by its stable name; the longest name that fits an invocation decides. */
const COMMAND_WRITE_RULES: ReadonlyMap<string, WriteRule> = new Map<string, WriteRule>([
  ...[
    "activity", "aggregate", "calendar", "comments-audit", "completion", "completion-statuses", "completion-tags", "completion-types",
    "context", "contracts", "dedupe-audit", "deps", "duplicates", "eval", "events", "files lookup", "get", "guide", "help", "history",
    "list", "list-all", "list-blocked", "list-canceled", "list-closed", "list-draft", "list-in-progress", "list-open", "next",
    "search", "search-advanced", "telemetry", "workspace position",
  ].map((command) => [command, reads] as const),
  ...["item", "ops", "workspace"].map((command) => [command, group] as const),
  ...[
    "append", "beads import", "claim", "close", "close-task", "copy", "create", "event", "item reopen", "meet", "pause-task",
    "release", "remind", "restore", "start-task", "todos import", "update",
  ].map((command) => [command, writes] as const),
  ...[
    "close-many", "delete", "gc", "history-author-acknowledge", "history-compact", "history-redact", "history-repair", "item complete",
    "item mutate", "update-many",
  ].map((command) => [command, writesUnlessDryRun] as const),
  // The index of the search is built from the items. The worker keeps the record of its run, and runs a command of its own.
  ...["reindex", "test-runs-worker"].map((command) => [command, () => DERIVED_FILES] as const),
  ["assurance", actionsOf(declaredActions("assurance"), writesExcept(["", "lineages", "list", "presets", "risk", "show", "verdicts"], (input) => {
    if (actionOf(input) === "derive") return writesWith("--apply")(input);
    return actionOf(input) === "run" ? writesUnlessDryRun(input) : TRACKER;
  }))],
  ["changelog", changelog],
  ["comments", annotation],
  ["config", config],
  ["dedupe-merge", writesWhen((input) => has(input, "--apply") && !isOn(input, "--dry-run"))],
  ["docs", linkedArtifact],
  ["files", linkedArtifact],
  ["files discover", writesWith("--apply")],
  ["focus", writesWhen((input) => input.operands.length > 0 || has(input, "--clear"))],
  ["graph", graph],
  // The vectors of the search are built from the items.
  ["health", (input) => (has(input, "--refresh-vectors") && !(isOn(input, "--skip-vectors") && !has(input, "--full")) ? DERIVED_FILES : NOTHING)],
  ["history-attest", (input) => writtenFile(input, "--output")],
  ["init", init],
  ["learnings", annotation],
  ["merge", merge],
  ["normalize", writesWith("--apply")],
  ["notes", annotation],
  ["package", packages],
  ["plan", actionsOf(declaredActions("plan"), writesExcept(["", "show"]))],
  ["profile", actionsOf(["apply", "lint", "list", "show"], writesExcept(["", "lint", "list", "show"], writesUnlessDryRun))],
  ["schema", schema],
  ["stats", writesWhen(recordsObservation)],
  ["templates", actionsOf(COMMAND_FAMILIES.templates!, writesExcept(["", "list", "show"]))],
  ["test", linkedTests],
  ["test-all", () => TEST_RESULTS],
  // `list` and `status` settle the record of a run whose worker is gone.
  ["test-runs", actionsOf(COMMAND_FAMILIES["test-runs"]!, writesExcept(["logs"], testRuns))],
  // The Markdown files go to a folder below the current one.
  ["todos export", (input) => place(valueOf(input, "--folder")?.trim() || ".pm/todos")],
  ["validate", writesWhen((input) => has(input, "--auto-fix", "--prune-missing") && !isOn(input, "--dry-run"))],
  // Creating and deleting a snapshot accept `--dry-run` and write all the same.
  ["workspace snapshot", actionsOf(declaredActions("workspace snapshot"), writesExcept(["", "inspect", "list"], (input) => (actionOf(input) === "restore" ? writesUnlessDryRun(input) : TRACKER)))],
]);

/** Whether the rule of a command judges a longer command below it. A package can add one that it says nothing about. */
function judgesSubcommand(name: string, subcommand: string): boolean {
  return Object.hasOwn(COMMAND_FAMILIES, name) && COMMAND_FAMILIES[name]!.includes(subcommand);
}

/** Other names of the same command, as words in front of its operands. */
const COMMAND_WORDS: Readonly<Record<string, readonly string[]>> = {
  cal: ["calendar"],
  ctx: ["context"],
  extension: ["package"],
  install: ["package", "install"],
  packages: ["package"],
  upgrade: ["package", "upgrade"],
};

/** Whether a package provides a command whose writes are declared here, so that its handler is known. */
export function isDeclaredPackageCommand(operation: string): boolean {
  return PACKAGE_OWNED_COMMANDS.has(operation) || /^(?:beads|changelog|todos)(?: |$)/u.test(operation);
}

/**
 * The places of a project one invocation writes to; none for a read. Undefined
 * for a command that is not declared, such as one of an extension: nothing is
 * known about it, so a caller has to count it as a write.
 */
export function resolveCommandWriteTargets({ operation, operands, options }: CommandInvocation): readonly CommandWriteTarget[] | undefined {
  const [first = "", ...others] = operation.split(" ");
  const command = [...(Object.hasOwn(COMMAND_WORDS, first) ? COMMAND_WORDS[first]! : [first]), ...others];
  const words = [...command, ...operands];
  for (let length = Math.min(words.length, 2); length > 0; length -= 1) {
    const name = words.slice(0, length).join(" ");
    const rule = COMMAND_WRITE_RULES.get(name);
    if (rule !== undefined && (length >= command.length || judgesSubcommand(name, command.slice(length).join(" ")))) return rule({ operands: words.slice(length), options });
  }
  return undefined;
}

/** What an invocation changes that someone has to answer for: an item, a history or a setting, or at most the recorded results of tests. */
export function resolveRecordChange(invocation: CommandInvocation): "records" | "test-results" | undefined {
  const written = (resolveCommandWriteTargets(invocation) ?? []).flatMap((target) => (target.kind === "tracker" ? [target.only] : []));
  if (written.includes(undefined)) return "records";
  return written.includes("test-results") ? "test-results" : undefined;
}

/** The flag that makes this very invocation write nothing, when its command has one. */
export function resolvePreviewFlag(invocation: CommandInvocation): "--dry-run" | undefined {
  const flag = "--dry-run";
  const previews = resolveCommandWriteTargets({ ...invocation, options: new Map([...invocation.options, [flag, []]]) });
  const names = [invocation.operation, `${invocation.operation} ${invocation.operands[0]}`];
  const accepted = names.some((name) => resolveSubcommandFlagContractsForCommand(name).some((contract) => contract.flag === flag));
  return accepted && previews?.length === 0 ? flag : undefined;
}
