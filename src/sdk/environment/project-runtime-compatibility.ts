/**
 * @module sdk/project-runtime-compatibility
 *
 * Protects project mutations from an older PATH-resolved pm executable while
 * leaving diagnosis reads available.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import { BASELINE_ITEM_FORMAT_VERSION, requiredItemFormatVersion } from "../../core/item/item-format-version.js";
import { resolvePhysicalPath, resolvePmRoot, resolveWorkspaceRoot } from "../../core/store/paths.js";
import type { ItemMetadata } from "../../types/index.js";
import { findPmNamespacedCommand } from "../cli-contracts/command-aliases.js";
import { consumesBootstrapValue, findBootstrapCommandTokenIndex, GLOBAL_VALUE_CONSUMING_FLAGS } from "../cli-contracts/bootstrap-command-scanner.js";

export { PmCliError };

const PACKAGE_NAME = "@unbrained/pm-cli";
const MUTATING_COMMANDS = new Set([
  "append",
  "claim",
  "changelog",
  "close",
  "close-many",
  "close-task",
  "comments",
  "config",
  "copy",
  "create",
  "dedupe-merge",
  "delete",
  "deps",
  "docs",
  "extension",
  "event",
  "events",
  "files",
  "focus",
  "gc",
  "history-author-acknowledge",
  "history-compact",
  "history-redact",
  "history-repair",
  "init",
  "install",
  "item",
  "learnings",
  "meet",
  "merge",
  "normalize",
  "notes",
  "package",
  "packages",
  "pause-task",
  "plan",
  "profile",
  "reindex",
  "release",
  "remind",
  "restore",
  "schema",
  "start-task",
  "test",
  "test-all",
  "test-runs",
  "test-runs-worker",
  "telemetry",
  "templates",
  "twin",
  "update",
  "update-many",
  "upgrade",
  "vcs",
  "workspace",
]);
/** Options whose value is no operand: the global ones, and those that only narrow a listing. */
const VALUE_FLAGS = new Set([...GLOBAL_VALUE_CONSUMING_FLAGS, "--event-type", "--limit", "--since"]);
const VERSION_PATTERN = /\b(\d{4})\.(\d{1,2})\.(\d{1,2})(?:-(\d+))?\b/u;
/** First pm release whose history writer and reader support item-hash epoch 3. */
export const HISTORY_ITEM_HASH_VERSION_3_INTRODUCED_IN = "2026.8.31";

/** Return whether an invocation includes one of the exact mutation switches. */
function hasAnyToken(
  argv: readonly string[],
  tokens: readonly string[],
): boolean {
  return argv.some((token) => tokens.includes(token.split("=", 1)[0]));
}

/** An entry is added or changed by an option, or by text after the item id. */
function isAnnotationMutation(argv: readonly string[], positionals: readonly string[]): boolean {
  return (
    positionals.length > 1 ||
    hasAnyToken(argv, ["--add", "--add-json", "--body", "--comment", "--delete", "--edit", "--file", "--stdin", "--text"])
  );
}

/**
 * Classify package/extension compatibility aliases from subcommands and legacy
 * flags. `--global` changes the packages of the user, not of a project.
 */
function isPackageMutation(
  argv: readonly string[],
  positionals: readonly string[],
): boolean {
  if (!writesProjectScope(argv, positionals)) return false;
  // The action can also be a legacy option, and then the first operand is its target.
  const action = hasAnyToken(argv, ["--catalog", "--describe", "--doctor", "--explore", "--manage"]) ? "" : (positionals[0] ?? "");
  return (
    [
      "activate",
      "adopt",
      "adopt-all",
      "deactivate",
      "init",
      "install",
      "migrate",
      "reload",
      "uninstall",
    ].includes(action) ||
    hasAnyToken(argv, [
      "--activate",
      "--adopt",
      "--adopt-all",
      "--deactivate",
      "--fix-managed-state",
      "--init",
      "--install",
      "--output",
      "--reload",
      "--scaffold",
      "--uninstall",
    ])
  );
}

type MixedCommandClassifier = (
  argv: readonly string[],
  positionals: readonly string[],
) => boolean;

/** Actions that only read. Every other word writes, so a new action is guarded until it is listed here (pm-1o4d8t). */
const SCHEMA_READ_ACTIONS: ReadonlySet<string> = new Set(["list", "list-fields", "policies", "policy-check", "policy-presets", "show", "show-field", "show-status"]);
const ASSURANCE_READ_ACTIONS: ReadonlySet<string> = new Set(["lineages", "list", "presets", "risk", "show", "verdicts"]);

/** The global package scope and the global settings belong to no project. */
const writesProjectScope: MixedCommandClassifier = (argv) => !hasAnyToken(argv, ["--global"]);

const MIXED_COMMAND_CLASSIFIERS: Readonly<
  Record<string, MixedCommandClassifier>
> = {
  assurance: (argv, positionals) =>
    positionals.length > 0 &&
    (positionals[0] === "derive" ? hasAnyToken(argv, ["--apply"]) : !ASSURANCE_READ_ACTIONS.has(positionals[0])),
  changelog: (argv, positionals) => {
    if (positionals[0] === "generate") return !hasAnyToken(argv, ["--check"]);
    const exportIndex = argv.indexOf("export");
    return (
      positionals[0] === "export" &&
      (hasAnyToken(argv, ["--output"]) ||
        (exportIndex >= 0 &&
          argv[exportIndex + 1] !== undefined &&
          !argv[exportIndex + 1].startsWith("-")))
    );
  },
  comments: isAnnotationMutation,
  config: (_argv, positionals) =>
    (positionals[0] === "project" ? positionals[1] : positionals[0]) === "set",
  deps: () => false,
  docs: (argv) =>
    hasAnyToken(argv, ["--add", "--add-glob", "--migrate", "--remove"]),
  duplicates: () => false,
  events: () => false,
  extension: isPackageMutation,
  files: (argv, positionals) =>
    hasAnyToken(argv, ["--add", "--add-glob", "--migrate", "--remove"]) ||
    (positionals[0] === "discover" && hasAnyToken(argv, ["--apply"])),
  graph: (argv) => hasAnyToken(argv, ["--clear", "--rebuild", "--save-baseline"]),
  health: (argv) =>
    !hasAnyToken(argv, ["--check-only", "--no-refresh", "--skip-vectors"]),
  install: writesProjectScope,
  learnings: isAnnotationMutation,
  merge: (_argv, positionals) => positionals[0] !== "report",
  notes: isAnnotationMutation,
  package: isPackageMutation,
  packages: isPackageMutation,
  profile: (_argv, positionals) => positionals[0] === "apply",
  schema: (argv, positionals) =>
    positionals.length > 0 &&
    !SCHEMA_READ_ACTIONS.has(positionals[0]) &&
    !(hasAnyToken(argv, ["--infer"]) && !hasAnyToken(argv, ["--apply"])),
  telemetry: (_argv, positionals) =>
    positionals.slice(0, 2).some((token) => ["clear", "flush"].includes(token)),
  templates: (_argv, positionals) => positionals[0] === "save",
  test: (argv) =>
    hasAnyToken(argv, [
      "--update",
      "--update-index",
      "--add",
      "--add-json",
      "--background",
      "--measure",
      "--remove",
      "--remove-index",
      "--resume",
      "--run",
      "--stop",
    ]),
  upgrade: writesProjectScope,
  validate: (argv) => hasAnyToken(argv, ["--auto-fix", "--prune-missing"]),
  vcs: (_argv, positionals) =>
    ["abandon", "create", "merge", "propose", "ref-create"].includes(
      positionals[0] ?? "",
    ),
  workspace: (_argv, positionals) =>
    positionals[0] === "snapshot" &&
    ["create", "delete", "restore"].includes(positionals[1] ?? ""),
};

/** One discovered project pin that can prove the active executable is stale. */
export interface ProjectRuntimeVersionPin {
  /** Representative date-version extracted from the project declaration. */
  version: string;
  /** Redaction-safe origin of the pin. */
  source:
    | "package.json"
    | "installed-package"
    | "package-lock.json"
    | "pnpm-lock.yaml"
    | "yarn.lock";
  /** Whether the declaration selects one runtime, a minimum, or a bounded range. */
  constraint: "exact" | "minimum" | "range";
  /** Original package declaration when it conveys more than the representative version. */
  declaration?: string;
  /** Whether the declaration permits a reader that understands history item-hash epoch 3. */
  history_epoch_compatible?: boolean;
}

/** Structured result returned by the read-only compatibility probe. */
export interface ProjectRuntimeCompatibilityResult {
  /** Whether the invocation can write with the active runtime. */
  compatible: boolean;
  /** Active executable package version. */
  executing_version: string;
  /** Highest project pin discovered without exposing local paths. */
  project_version?: string;
  /** Origin of the highest project pin. */
  source?: ProjectRuntimeVersionPin["source"];
  /** Canonical command selected from the invocation. */
  command?: string;
  /** Whether the selected invocation can mutate project state. */
  mutating: boolean;
  /** Whether the active executable is older than the strongest project pin. */
  stale?: boolean;
  /** Whether this mutation would write a history epoch a project pin cannot read. */
  history_epoch_incompatible?: boolean;
  /** Item-hash epoch the executing runtime writes. */
  writer_item_hash_version?: 2 | 3;
  /** Project runtime declaration that cannot read the writer epoch. */
  incompatible_project_version?: string;
  /** Origin of the incompatible project runtime declaration. */
  incompatible_source?: ProjectRuntimeVersionPin["source"];
  /** Non-blocking diagnostic attached to stale read-only invocations. */
  warning?: ProjectRuntimeCompatibilityWarning;
  /** Whether the explicit one-invocation recovery override was accepted. */
  override_applied: boolean;
}

/** Structured, package-manager-neutral warning returned for a stale read. */
export interface ProjectRuntimeCompatibilityWarning {
  /** Stable warning code for filtering and automation. */
  code: "project_runtime_stale_read";
  /** Active executable package version. */
  executing_version: string;
  /** Strongest newer project version pin. */
  project_version: string;
  /** Redaction-safe origin of the project pin. */
  source: ProjectRuntimeVersionPin["source"];
  /** Concise explanation of the mismatch. */
  message: string;
  /** Package-manager-neutral recovery actions. */
  next_steps: string[];
}

/** Parse the supported date-version coordinates used by pm releases. */
function parseDateVersion(
  value: string,
): [number, number, number, number] | null {
  const match = value.match(VERSION_PATTERN);
  return match
    ? [
        Number(match[1]),
        Number(match[2]),
        Number(match[3]),
        Number(match[4] ?? 0),
      ]
    : null;
}

/** Compare pm date versions without accepting arbitrary semver-like prose. */
export function comparePmDateVersions(
  left: string,
  right: string,
): number | null {
  const leftParts = parseDateVersion(left);
  const rightParts = parseDateVersion(right);
  if (!leftParts || !rightParts) return null;
  for (let index = 0; index < leftParts.length; index += 1) {
    const delta = leftParts[index] - rightParts[index];
    if (delta !== 0) return Math.sign(delta);
  }
  return 0;
}

/** Resolve the item-hash epoch written by a known pm runtime release. */
export function historyItemHashVersionForRuntime(version: string): 2 | 3 {
  return comparePmDateVersions(
    version,
    HISTORY_ITEM_HASH_VERSION_3_INTRODUCED_IN,
  ) !== -1
    ? 3
    : 2;
}

/** Find the oldest declaration that cannot select a reader for the executing writer epoch. */
function findIncompatibleHistoryEpochPin(
  pins: readonly ProjectRuntimeVersionPin[],
  writerItemHashVersion: 2 | 3,
): (ProjectRuntimeVersionPin & Readonly<{ declaration: string }>) | undefined {
  if (writerItemHashVersion !== 3) return undefined;
  return pins
    .filter((pin) => pin.history_epoch_compatible === false)
    .map((pin) => ({ ...pin, declaration: pin.declaration ?? pin.version }))
    .sort(
      (left, right) =>
        comparePmDateVersions(left.version, right.version) as number,
    )[0];
}

/** Read one optional JSON object without turning absence or corruption into startup failure. */
function readJsonRecord(filePath: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    return typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Extract explicit comparator and hyphen upper bounds from one range branch. */
function rangeUpperBounds(
  alternative: string,
): Array<Readonly<{ inclusive: boolean; version: string }>> {
  const comparators = [
    ...alternative.matchAll(/(<=|<)\s*v?(\d{4}\.\d{1,2}\.\d{1,2}(?:-\d+)?)/gu),
  ].map((match) => ({ inclusive: match[1] === "<=", version: match[2]! }));
  const hyphen = alternative.match(
    /\b\d{4}\.\d{1,2}\.\d{1,2}(?:-\d+)?\s+-\s+v?(\d{4}\.\d{1,2}\.\d{1,2}(?:-\d+)?)/u,
  );
  return hyphen
    ? [...comparators, { inclusive: true, version: hyphen[1]! }]
    : comparators;
}

/** Classify whether a range is bounded and can select an epoch-3 reader. */
function analyzeHistoryEpochRange(specification: string): Readonly<{
  bounded: boolean;
  compatible: boolean;
}> {
  const alternativeBounds = specification
    .split("||")
    .map((alternative) => rangeUpperBounds(alternative));
  return {
    bounded: alternativeBounds.some((bounds) => bounds.length > 0),
    compatible: alternativeBounds.some((bounds) =>
      bounds.every((bound) => {
        const comparison = comparePmDateVersions(
          HISTORY_ITEM_HASH_VERSION_3_INTRODUCED_IN,
          bound.version,
        );
        return (
          comparison !== null &&
          (bound.inclusive ? comparison !== 1 : comparison === -1)
        );
      }),
    ),
  };
}

/** Read every pm dependency declaration without letting one dependency section hide another. */
function dependencyDeclarations(packageJson: Record<string, unknown>): string[] {
  return ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].flatMap((field) => {
    const dependencies = packageJson[field];
    if (typeof dependencies !== "object" || dependencies === null) return [];
    const value = (dependencies as Record<string, unknown>)[PACKAGE_NAME];
    return typeof value === "string" ? [value.trim()] : [];
  });
}

/** Extract every supported pm declaration without letting one section hide another. */
function dependencyPins(
  packageJson: Record<string, unknown>,
): Array<
  Pick<
    ProjectRuntimeVersionPin,
    "constraint" | "declaration" | "history_epoch_compatible" | "version"
  >
> {
  return dependencyDeclarations(packageJson).flatMap((specification) => {
    const version = /^[<!]/u.test(specification)
      ? undefined
      : specification.match(VERSION_PATTERN)?.[0];
    if (!version) return [];
    const exact = /^(?:=|v)?\d{4}\.\d{1,2}\.\d{1,2}(?:-\d+)?$/u.test(
      specification,
    );
    const range = analyzeHistoryEpochRange(specification);
    return [
      {
        version,
        constraint: exact ? "exact" : range.bounded ? "range" : "minimum",
        ...(exact ? {} : { declaration: specification }),
        history_epoch_compatible: exact
          ? comparePmDateVersions(
              version,
              HISTORY_ITEM_HASH_VERSION_3_INTRODUCED_IN,
            ) !== -1
          : range.compatible,
      },
    ];
  });
}

/** Read npm's exact installed package coordinate from package-lock.json. */
function packageLockPin(projectRoot: string): string | undefined {
  const lock = readJsonRecord(path.join(projectRoot, "package-lock.json"));
  const packages = lock?.packages;
  if (typeof packages !== "object" || packages === null) return undefined;
  const installed = (packages as Record<string, unknown>)[
    "node_modules/@unbrained/pm-cli"
  ];
  if (typeof installed !== "object" || installed === null) return undefined;
  const version = (installed as Record<string, unknown>).version;
  return typeof version === "string" ? version : undefined;
}

/** Read the exact coordinate from the matching text lockfile package block. */
function textLockPin(
  projectRoot: string,
  file: "pnpm-lock.yaml" | "yarn.lock",
): string | undefined {
  try {
    const lines = fs
      .readFileSync(path.join(projectRoot, file), "utf8")
      .split(/\r?\n/u);
    const packageLineIndex = lines.findIndex((line) =>
      line.includes(PACKAGE_NAME),
    );
    if (packageLineIndex < 0) return undefined;
    const packageIndent = lines[packageLineIndex].match(/^\s*/u)![0].length;
    const entry = [lines[packageLineIndex]];
    for (let index = packageLineIndex + 1; index < lines.length; index += 1) {
      const line = lines[index];
      const trimmed = line.trim();
      const indent = line.match(/^\s*/u)![0].length;
      if (trimmed.length > 0 && indent <= packageIndent) break;
      entry.push(line);
    }
    const entrySource = entry.join("\n");
    const explicitVersion = entrySource.match(
      /^\s*version(?::\s*|\s+)["']?(\d{4}\.\d{1,2}\.\d{1,2}(?:-\d+)?)/mu,
    )?.[1];
    return explicitVersion ?? entry[0].match(VERSION_PATTERN)?.[0];
  } catch {
    return undefined;
  }
}

/** Discover declared, installed, and lock-resolved versions without network I/O. */
export function discoverProjectRuntimeVersionPins(
  projectRoot: string,
): ProjectRuntimeVersionPin[] {
  const pins: ProjectRuntimeVersionPin[] = [];
  const projectPackage = readJsonRecord(path.join(projectRoot, "package.json"));
  if (projectPackage) {
    pins.push(
      ...dependencyPins(projectPackage).map((pin) => ({
        ...pin,
        source: "package.json" as const,
      })),
    );
  }
  const installedPackage = readJsonRecord(
    path.join(
      projectRoot,
      "node_modules",
      "@unbrained",
      "pm-cli",
      "package.json",
    ),
  );
  const installedVersion = installedPackage?.version;
  if (
    typeof installedVersion === "string" &&
    parseDateVersion(installedVersion)
  ) {
    pins.push({
      version: installedVersion,
      source: "installed-package",
      constraint: "exact",
      history_epoch_compatible:
        historyItemHashVersionForRuntime(installedVersion) === 3,
    });
  }
  const packageLockVersion = packageLockPin(projectRoot);
  if (packageLockVersion && parseDateVersion(packageLockVersion)) {
    pins.push({
      version: packageLockVersion,
      source: "package-lock.json",
      constraint: "exact",
      history_epoch_compatible:
        historyItemHashVersionForRuntime(packageLockVersion) === 3,
    });
  }
  for (const file of ["pnpm-lock.yaml", "yarn.lock"] as const) {
    const version = textLockPin(projectRoot, file);
    if (version) {
      pins.push({
        version,
        source: file,
        constraint: "exact",
        history_epoch_compatible:
          historyItemHashVersionForRuntime(version) === 3,
      });
    }
  }
  return pins;
}

/** The project that owns a tracker, with the pm versions it pins. */
export interface TrackerProjectRuntime {
  /** Folder whose manifests and lockfiles govern changes to the tracker. */
  projectRoot: string;
  /** Every pin found there; empty when the project pins no pm version. */
  pins: ProjectRuntimeVersionPin[];
}

/**
 * Find the project that governs changes to a tracker, wherever the command runs
 * (GH-1917). The tracker is the one a command selects: `path`, else PM_PATH,
 * else discovery from `cwd`. Starting at the tracker's own workspace, the nearest folder with a
 * pin counts, up to the root of the Git repository. Outside a repository, only
 * the nearest folder with a package.json counts besides the workspace, so a
 * manifest further up, in a home folder for example, never governs a project
 * that is not part of it.
 */
export function discoverTrackerProjectRuntime(selection: { cwd: string; path?: string }): TrackerProjectRuntime {
  const selected = resolvePmRoot(selection.cwd, selection.path);
  // Writes follow a link, so the folder it leads to counts first, and then the one that holds the link.
  const [workspaceRoot, linkingRoot] = [resolvePhysicalPath(selected), selected].map(resolveWorkspaceRoot);
  for (const projectRoot of new Set([...listGoverningFolders(workspaceRoot), ...listGoverningFolders(linkingRoot)])) {
    const pins = discoverProjectRuntimeVersionPins(projectRoot);
    if (pins.length > 0) return { projectRoot, pins };
  }
  return { projectRoot: workspaceRoot, pins: [] };
}

/** Folders whose manifest can govern a workspace, nearest first. */
function listGoverningFolders(workspaceRoot: string): string[] {
  const folders = [workspaceRoot];
  while (path.dirname(folders.at(-1)!) !== folders.at(-1)) folders.push(path.dirname(folders.at(-1)!));
  const holds = (name: string) => (folder: string): boolean => fs.existsSync(path.join(folder, name));
  const repository = folders.findIndex(holds(".git"));
  return repository >= 0 ? folders.slice(0, repository + 1) : [workspaceRoot, folders.find(holds("package.json")) ?? workspaceRoot];
}

/**
 * Refuse a guarded item format for a tracker whose project pins a pm that cannot
 * refuse it. The project is the one {@link discoverTrackerProjectRuntime} finds,
 * so a pin at the root of a repository also protects the trackers of its packages.
 */
export function assertTrackerItemFormatGuard(pmRoot: string, formatVersion: number): void {
  if (formatVersion <= BASELINE_ITEM_FORMAT_VERSION) return;
  assertProjectRuntimeFormatGuard(discoverTrackerProjectRuntime({ cwd: pmRoot, path: pmRoot }).projectRoot, formatVersion);
}

/** Refuse guarded-format writes while the owning project still selects a host predating format admission. */
export function assertProjectRuntimeFormatGuard(projectRoot: string, formatVersion: number): void {
  if (formatVersion <= 1) return;
  const { minVersion, lt } = createRequire(import.meta.url)("semver") as typeof import("semver");
  const declaration = dependencyDeclarations(readJsonRecord(path.join(projectRoot, "package.json")) ?? {}).find((specification) => {
    try {
      const minimum = minVersion(specification);
      return minimum !== null && lt(minimum, "2026.10.10");
    } catch {
      // Opaque package references are governed by their installed/lock-resolved pin.
      return false;
    }
  });
  const incompatible = declaration === undefined
    ? discoverProjectRuntimeVersionPins(projectRoot).find((pin) => comparePmDateVersions(pin.version, "2026.10.10") === -1)
    : { version: declaration, source: "package.json" };
  if (!incompatible) return;
  throw new PmCliError(`The project selects pm ${incompatible.version}, which cannot safely refuse item format ${formatVersion}.`, EXIT_CODE.CONFLICT, {
    code: "project_runtime_item_format_incompatible",
    reason: incompatible.source,
    required: "Upgrade project pins, installed SDKs, CI hosts and Git merge drivers before writing guarded item formats.",
    nextSteps: ["Use a pm runtime supporting the required item format throughout the project; preserve original item and history bytes, and never re-anchor history to satisfy an older host."],
  });
}

/**
 * Stamp the item format a newly written record needs, exactly as a later edit
 * would: a linked-test setup entry needs format 3 (GH-1671). Create and the SDK
 * import writer call it before serializing, and a project whose pinned pm
 * cannot refuse that format is refused before anything is written.
 */
export function stampRequiredItemFormat(metadata: ItemMetadata, pmRoot: string): void {
  const requiredFormat = requiredItemFormatVersion(metadata);
  if (requiredFormat <= BASELINE_ITEM_FORMAT_VERSION) return;
  assertTrackerItemFormatGuard(pmRoot, requiredFormat);
  metadata.pm_format_version = requiredFormat;
}

/** The command of an invocation under the short name of its operation, with its operands and options. */
interface InvocationReading {
  command: string;
  operands: string[];
  options: readonly string[];
}

/** Read an invocation once, so `pm workspace config set` and `pm config set` are the same command (pm-1o4d8t). */
function readInvocation(argv: readonly string[]): InvocationReading | undefined {
  const terminator = argv.indexOf("--");
  const options = terminator === -1 ? argv : argv.slice(0, terminator);
  const words: string[] = [];
  for (let index = findBootstrapCommandTokenIndex(options) ?? options.length; index < options.length; index += 1) {
    const token = options[index];
    if (VALUE_FLAGS.has(token) && consumesBootstrapValue(token, options[index + 1])) index += 1;
    else if (!token.startsWith("-")) words.push(token.toLowerCase());
  }
  // Every token after the terminator is an operand, and the command itself can be one of them.
  words.push(...argv.slice(options.length + 1).map((token) => token.toLowerCase()));
  if (words.length === 0) return undefined;
  const named = findPmNamespacedCommand(words);
  const [command, ...operands] = named ? [...named.alias.split(" "), ...words.slice(named.canonical_argv.length)] : words;
  return { command, operands, options };
}

/** Classify mutation-capable invocations while preserving explicit read modes. */
export function isProjectMutatingInvocation(argv: readonly string[]): boolean {
  const invocation = readInvocation(argv);
  if (!invocation || hasAnyToken(invocation.options, ["--help", "-h", "--dry-run"])) return false;
  const { command, operands, options } = invocation;
  return Object.hasOwn(MIXED_COMMAND_CLASSIFIERS, command)
    ? MIXED_COMMAND_CLASSIFIERS[command](options, operands)
    : MUTATING_COMMANDS.has(command);
}

/** One invocation to judge against the pm versions a project pins. */
export interface ProjectRuntimeCompatibilityOptions {
  /** Version of the running pm. */
  executingVersion: string;
  /** Folder of the project; {@link discoverTrackerProjectRuntime} finds the one that owns a tracker. */
  projectRoot: string;
  /** Pins already discovered in `projectRoot`; read from it when omitted. */
  pins?: readonly ProjectRuntimeVersionPin[];
  /** CLI arguments after the executable. */
  argv: readonly string[];
  /** Explicit recovery override for one invocation. */
  allowStale?: boolean;
}

/** The project's pins that the running version can be compared with, newest first. */
function comparablePins(options: ProjectRuntimeCompatibilityOptions): ProjectRuntimeVersionPin[] {
  return (options.pins ?? discoverProjectRuntimeVersionPins(options.projectRoot))
    .filter((pin) => comparePmDateVersions(pin.version, options.executingVersion) !== null)
    .sort((left, right) => comparePmDateVersions(right.version, left.version) as number);
}

/** Inspect whether one invocation is compatible with the project's newest pin. */
export function inspectProjectRuntimeCompatibility(options: ProjectRuntimeCompatibilityOptions): ProjectRuntimeCompatibilityResult {
  const command = readInvocation(options.argv)?.command;
  const mutating = isProjectMutatingInvocation(options.argv);
  const pins = comparablePins(options);
  const newest = pins[0];
  const stale =
    newest !== undefined &&
    comparePmDateVersions(options.executingVersion, newest.version) === -1;
  const writerItemHashVersion = historyItemHashVersionForRuntime(
    options.executingVersion,
  );
  const incompatibleEpochPin = findIncompatibleHistoryEpochPin(
    pins,
    writerItemHashVersion,
  );
  const historyEpochIncompatible =
    mutating && incompatibleEpochPin !== undefined;
  const warning =
    stale && !mutating
      ? {
          code: "project_runtime_stale_read" as const,
          executing_version: options.executingVersion,
          project_version: newest.version,
          source: newest.source,
          message:
            "This read is using an older pm runtime than the project requires.",
          next_steps: [
            `Run the command through the project's installed ${PACKAGE_NAME} ${newest.version}.`,
            "Install the project dependencies with its declared package manager if the local executable is missing.",
          ],
        }
      : undefined;
  return {
    compatible:
      !mutating ||
      (!stale && !historyEpochIncompatible) ||
      options.allowStale === true,
    executing_version: options.executingVersion,
    ...(newest
      ? { project_version: newest.version, source: newest.source }
      : {}),
    ...(command ? { command } : {}),
    mutating,
    stale,
    history_epoch_incompatible: historyEpochIncompatible,
    writer_item_hash_version: writerItemHashVersion,
    ...(incompatibleEpochPin
      ? {
          incompatible_project_version: incompatibleEpochPin.declaration,
          incompatible_source: incompatibleEpochPin.source,
        }
      : {}),
    ...(warning ? { warning } : {}),
    override_applied:
      mutating &&
      (stale || historyEpochIncompatible) &&
      options.allowStale === true,
  };
}

/** Name the file that holds the pin a refusal rests on, and the project it protects. */
function pinLocation(projectRoot: string, source: ProjectRuntimeVersionPin["source"] | undefined): { path: string; required: string } {
  const file = path.join(projectRoot, source === "installed-package" ? path.join("node_modules", PACKAGE_NAME, "package.json") : String(source));
  return { path: file, required: `Change the project in ${projectRoot} only with a pm version that fits its pin in ${file}.` };
}

/** Refuse stale mutations with a stable SDK error and package-neutral recovery. */
export function assertProjectRuntimeCompatibility(options: ProjectRuntimeCompatibilityOptions): ProjectRuntimeCompatibilityResult {
  const result = inspectProjectRuntimeCompatibility(options);
  if (result.compatible) return result;
  if (result.history_epoch_incompatible) {
    throw new PmCliError(
      `pm ${result.executing_version} cannot write item-hash epoch ${result.writer_item_hash_version} into a project pinned to pm ${result.incompatible_project_version}.`,
      EXIT_CODE.CONFLICT,
      {
        code: "project_runtime_history_epoch_incompatible",
        reason: result.incompatible_source,
        ...pinLocation(options.projectRoot, result.incompatible_source),
        why: `The pinned runtime cannot read item_hash_version ${result.writer_item_hash_version}; allowing the write would break its health and validation gates.`,
        nextSteps: [
          `Upgrade the project's ${PACKAGE_NAME} pin to ${HISTORY_ITEM_HASH_VERSION_3_INTRODUCED_IN} or newer before mutating tracker history.`,
          "For an intentional coordinated migration only, set PM_ALLOW_STALE_CLI=1 for this invocation and record why.",
          "Read-only commands remain available without an override.",
        ],
      },
    );
  }
  throw new PmCliError(
    `pm ${result.executing_version} cannot mutate a project pinned to newer pm ${result.project_version}.`,
    EXIT_CODE.CONFLICT,
    {
      code: "project_runtime_stale_mutation",
      reason: result.source,
      ...pinLocation(options.projectRoot, result.source),
      why: "An older runtime can write storage, history, and merge contracts it does not understand.",
      nextSteps: [
        `Run this command through the project's installed ${PACKAGE_NAME} ${result.project_version}.`,
        "For an intentional recovery only, set PM_ALLOW_STALE_CLI=1 for this invocation and record why.",
        "Read-only commands remain available without an override.",
      ],
    },
  );
}
