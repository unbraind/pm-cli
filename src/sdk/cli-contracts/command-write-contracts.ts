/**
 * @module sdk/cli-contracts/command-write-contracts
 *
 * Declares, for each command, what one invocation writes to a project and where.
 * The guard for an older pm reads nothing else, so a command that is missing here
 * counts as a write (pm-1o4d8t). A rule follows the handler of its command, not the
 * name of a flag: `--dry-run` counts only where the handler writes nothing with it.
 *
 * Not a write to a project: the global settings and queues of pm, and the caches
 * that every read may refresh.
 */
import { defaultConfigScope } from "../../core/config/positional-value.js";
import type { CommandInvocation } from "./command-invocation.js";
import { resolveSubcommandFlagContractsForCommand } from "./flag-contracts.js";

/** One place an invocation writes to, before it is resolved to a folder. */
export type CommandWriteTarget =
  | {
      /** The tracker the invocation selects. */
      kind: "tracker";
    }
  | {
      /** The tracker and workspace `pm init` is given. */
      kind: "init";
      /** Its operand: an id prefix, or a folder. */
      operand?: string;
      /** Folder given with `--workspace`. */
      workspace?: string;
    }
  | {
      /** The Git checkout `pm merge install` configures. */
      kind: "checkout";
    }
  | {
      /** A file or folder the command names. */
      kind: "path";
      /** Its path, relative to the current folder. */
      path: string;
    };

/** What a rule reads: the operands behind the declared words, and the options. */
type RuleInput = Pick<CommandInvocation, "operands" | "options">;

/** What one command writes for the given operands and options. */
type WriteRule = (input: RuleInput) => readonly CommandWriteTarget[];

const NOTHING: readonly CommandWriteTarget[] = [];
const TRACKER: readonly CommandWriteTarget[] = [{ kind: "tracker" }];

/** Whether one of the flags is given, with or without a value. */
function has({ options }: RuleInput, ...flags: readonly string[]): boolean {
  return flags.some((flag) => options.has(flag));
}

/** The last value given for a flag. */
function valueOf({ options }: RuleInput, flag: string): string | undefined {
  return options.get(flag)?.at(-1);
}

/** The first operand as a handler compares it with its action names. */
function actionOf({ operands }: RuleInput): string {
  return (operands[0] ?? "").trim().toLowerCase();
}

/** The file a flag names, when it is given. */
function writtenFile(input: RuleInput, flag: string): readonly CommandWriteTarget[] {
  const path = valueOf(input, flag);
  return path === undefined ? NOTHING : [{ kind: "path", path }];
}

const reads: WriteRule = () => NOTHING;
const writes: WriteRule = () => TRACKER;

/** Writes to the tracker when the condition holds. */
function writesWhen(condition: (input: RuleInput) => boolean): WriteRule {
  return (input) => (condition(input) ? TRACKER : NOTHING);
}

/** Writes to the tracker when one of the flags is given. */
function writesWith(...flags: readonly string[]): WriteRule {
  return writesWhen((input) => has(input, ...flags));
}

const writesUnlessDryRun = writesWhen((input) => !has(input, "--dry-run"));

/** A command whose first operand names an action: the listed actions only read, every other one writes. */
function writesExcept(readActions: readonly string[], otherwise: WriteRule = writes): WriteRule {
  return (input) => (readActions.includes(actionOf(input)) ? NOTHING : otherwise(input));
}

/** An entry is added by a text behind the item id, also `-` for stdin, or by one of the flags. */
const annotation = writesWhen((input) => input.operands.length > 1 || has(input, "--add", "--add-json", "--stdin", "--file", "--edit", "--delete"));

const linkedArtifact = writesWith("--add", "--add-glob", "--remove", "--migrate");

const CONFIG_READS = ["", "get", "list", "export"];
/** `pm config set <key>` leaves the scope out, and the key decides it. */
const config: WriteRule = ({ operands: [first = "", second] }) => {
  const [scope, action = ""] = first === "set" ? [defaultConfigScope(second), first] : [first, second];
  const onlyReads = CONFIG_READS.includes(first) || CONFIG_READS.includes(action.trim().toLowerCase());
  return onlyReads || scope.trim().toLowerCase() === "global" ? NOTHING : TRACKER;
};

/** Schema actions whose handler writes nothing with `--dry-run`; the other writing actions refuse the flag or ignore it. */
const PREVIEWED_SCHEMA_ACTIONS = ["rename-type", "rename-field", "remap-status", "policy-put", "policy-remove", "policy-mode"];
const schema = writesExcept(["", "list", "show", "show-status", "list-fields", "show-field", "policies", "policy-check", "policy-presets"], (input) => {
  if (actionOf(input) === "add-type" && has(input, "--infer")) return has(input, "--apply") ? TRACKER : NOTHING;
  return PREVIEWED_SCHEMA_ACTIONS.includes(actionOf(input)) ? writesUnlessDryRun(input) : TRACKER;
});

const merge: WriteRule = (input) => {
  if (actionOf(input) === "report") return NOTHING;
  if (actionOf(input) === "driver") {
    // Git runs the driver in the checkout: it writes the merged file, and a receipt beside the item. It has no preview.
    const itemPath = valueOf(input, "--item-path");
    return [".", valueOf(input, "--output") ?? input.operands[3] ?? ".", ...(itemPath === undefined ? [] : [itemPath])].map((path) => ({ kind: "path", path }));
  }
  if (has(input, "--dry-run")) return NOTHING;
  return actionOf(input) === "install" ? [{ kind: "checkout" }] : TRACKER;
};

/** Package actions that only read, whatever scope they are given. */
const PACKAGE_READS = ["explore", "list", "inventory", "catalog", "reload"];
const PACKAGE_ACTIONS = [...PACKAGE_READS, "init", "scaffold", "install", "uninstall", "describe", "doctor", "manage", "adopt", "adopt-all", "activate", "deactivate", "migrate", "upgrade"];

/** The action of a package command, given as an operand or in the older form as a flag, and the operands behind it. */
function packageAction(input: RuleInput): { action: string; target: string | undefined } {
  if (PACKAGE_ACTIONS.includes(actionOf(input))) return { action: actionOf(input), target: input.operands[1] };
  const flag = PACKAGE_ACTIONS.find((action) => has(input, `--${action}`));
  return { action: flag ?? actionOf(input), target: input.operands[0] };
}

/** Installed packages belong to the selected tracker, or to the global folder, which is no project. */
const packageState: WriteRule = (input) => (has(input, "--global") ? NOTHING : TRACKER);

/** Package actions with a rule of their own; every other one changes the state of the installed packages. */
const PACKAGE_RULES: Readonly<Record<string, (input: RuleInput, target: string | undefined) => readonly CommandWriteTarget[]>> = {
  "": (input) => (has(input, "--fix-managed-state") ? packageState(input) : NOTHING),
  describe: (input) => writtenFile(input, "--output"),
  doctor: (input) => (has(input, "--fix-managed-state") ? packageState(input) : NOTHING),
  init: (_, target = ".") => [{ kind: "path", path: target }],
  install: (input) => (has(input, "--dry-run") ? NOTHING : packageState(input)),
  manage: (input) => (has(input, "--fix-managed-state") ? packageState(input) : NOTHING),
  // The state of migrations belongs to the tracker, also for packages of the global scope.
  migrate: writesUnlessDryRun,
  scaffold: (_, target = ".") => [{ kind: "path", path: target }],
  upgrade: (input) => (has(input, "--cli-only", "--dry-run") ? NOTHING : packageState(input)),
};

const packages: WriteRule = (input) => {
  const { action, target } = packageAction(input);
  if (PACKAGE_READS.includes(action)) return NOTHING;
  return Object.hasOwn(PACKAGE_RULES, action) ? PACKAGE_RULES[action]!(input, target) : packageState(input);
};

/** Forms of `changelog generate` that print instead of writing the changelog. */
const CHANGELOG_PRINTS = ["--check", "--check-pending", "--check-preview", "--stdout", "--summary", "--changelog-json", "--suggest-semver"];
/** The installed pm-changelog package: it writes files of the current folder, or records in the tracker. */
const changelog: WriteRule = (input) => {
  const receipts = writtenFile(input, "--export-change-receipts");
  const action = actionOf(input);
  if (action === "generate") {
    const prints = has(input, ...CHANGELOG_PRINTS) || valueOf(input, "--format") === "json";
    return prints ? receipts : [...receipts, { kind: "path", path: valueOf(input, "--output") ?? "CHANGELOG.md" }];
  }
  if (action === "export") return [...receipts, ...writtenFile(input, "--output"), ...input.operands.slice(1, 2).map((path) => ({ kind: "path" as const, path }))];
  if (["", "audit", "contracts", "drift", "upgrades"].includes(action) || (action === "corrections" && input.operands[1] !== "append")) return receipts;
  return TRACKER;
};

/** A recorded observation inside the analytics document. A document that cannot be read counts as one. */
function recordsObservation(input: RuleInput): boolean {
  const document = valueOf(input, "--analytics");
  if (document === undefined) return false;
  try {
    const { observe } = JSON.parse(document) as { observe?: unknown };
    return observe !== undefined;
  } catch {
    return true;
  }
}

/** Every declared command by its stable name; the longest name that fits an invocation decides. */
const COMMAND_WRITE_RULES: ReadonlyMap<string, WriteRule> = new Map<string, WriteRule>([
  ...[
    "activity", "aggregate", "calendar", "comments-audit", "completion", "completion-statuses", "completion-tags", "completion-types",
    "context", "contracts", "dedupe-audit", "deps", "duplicates", "eval", "events", "files lookup", "get", "guide", "help", "history",
    "item", "list", "list-all", "list-blocked", "list-canceled", "list-closed", "list-draft", "list-in-progress", "list-open", "next",
    "ops", "search", "search-advanced", "telemetry", "workspace", "workspace position",
  ].map((command) => [command, reads] as const),
  ...[
    "append", "beads import", "claim", "close", "close-task", "copy", "create", "event", "item reopen", "meet", "pause-task", "reindex",
    "release", "remind", "restore", "start-task", "test-all", "test-runs-worker", "update",
  ].map((command) => [command, writes] as const),
  ...[
    "close-many", "delete", "gc", "history-author-acknowledge", "history-compact", "history-redact", "history-repair", "item complete",
    "item mutate", "update-many",
  ].map((command) => [command, writesUnlessDryRun] as const),
  ["assurance", writesExcept(["", "lineages", "list", "presets", "risk", "show", "verdicts"], (input) => {
    if (actionOf(input) === "derive") return writesWith("--apply")(input);
    return actionOf(input) === "run" ? writesUnlessDryRun(input) : TRACKER;
  })],
  ["changelog", changelog],
  ["comments", annotation],
  ["config", config],
  ["dedupe-merge", writesWhen((input) => has(input, "--apply") && !has(input, "--dry-run"))],
  ["docs", linkedArtifact],
  ["files", linkedArtifact],
  ["files discover", writesWith("--apply")],
  ["focus", writesWhen((input) => input.operands.length > 0 || has(input, "--clear"))],
  ["graph", writesWith("--clear", "--rebuild", "--save-baseline")],
  ["health", writesWith("--refresh-vectors")],
  ["history-attest", (input) => writtenFile(input, "--output")],
  ["init", (input) => [{ kind: "init", operand: input.operands[0], workspace: valueOf(input, "--workspace") }]],
  ["learnings", annotation],
  ["merge", merge],
  ["normalize", writesWith("--apply")],
  ["notes", annotation],
  ["package", packages],
  ["plan", writesExcept(["", "show"])],
  ["profile", writesExcept(["", "lint", "list", "show"], writesUnlessDryRun)],
  ["schema", schema],
  ["stats", writesWhen(recordsObservation)],
  ["templates", writesExcept(["", "list", "show"])],
  ["test", writesWith("--acknowledge-linked-tests", "--add", "--add-json", "--background", "--measure", "--remove", "--remove-index", "--run", "--update", "--update-index")],
  // `list` and `status` settle the record of a run whose worker is gone.
  ["test-runs", writesExcept(["logs"])],
  ["validate", writesWhen((input) => has(input, "--auto-fix", "--prune-missing") && !has(input, "--dry-run"))],
  // Creating and deleting a snapshot accept `--dry-run` and write all the same.
  ["workspace snapshot", writesExcept(["", "inspect", "list"], (input) => (actionOf(input) === "restore" ? writesUnlessDryRun(input) : TRACKER))],
]);

/** Other names of the same command, as words in front of its operands. */
const COMMAND_WORDS: Readonly<Record<string, readonly string[]>> = {
  cal: ["calendar"],
  ctx: ["context"],
  extension: ["package"],
  install: ["package", "install"],
  packages: ["package"],
  upgrade: ["package", "upgrade"],
};

/**
 * The places of a project one invocation writes to; none for a read. Undefined
 * for a command that is not declared, such as one of an extension: nothing is
 * known about it, so a caller has to count it as a write.
 */
export function resolveCommandWriteTargets({ operation, operands, options }: CommandInvocation): readonly CommandWriteTarget[] | undefined {
  const [first = "", ...others] = operation.split(" ");
  const words = [...(Object.hasOwn(COMMAND_WORDS, first) ? COMMAND_WORDS[first]! : [first]), ...others, ...operands];
  for (let length = Math.min(words.length, 2); length > 0; length -= 1) {
    const rule = COMMAND_WRITE_RULES.get(words.slice(0, length).join(" "));
    if (rule !== undefined) return rule({ operands: words.slice(length), options });
  }
  return undefined;
}

/** The flag that makes this very invocation write nothing, when its command has one. */
export function resolvePreviewFlag(invocation: CommandInvocation): "--dry-run" | undefined {
  const flag = "--dry-run";
  const previews = resolveCommandWriteTargets({ ...invocation, options: new Map([...invocation.options, [flag, []]]) });
  const accepted = resolveSubcommandFlagContractsForCommand(invocation.operation).some((contract) => contract.flag === flag);
  return accepted && previews?.length === 0 ? flag : undefined;
}
