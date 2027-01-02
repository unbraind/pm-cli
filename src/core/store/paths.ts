/**
 * @module core/store/paths
 *
 * Reads and writes tracker storage with format-aware helpers for Paths.
 */
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  PM_DIRNAME,
  EXIT_CODE,
  SETTINGS_FILENAME,
  TYPE_TO_FOLDER,
} from "../shared/constants.js";
import { PmCliError } from "../shared/errors.js";
import { ownValue } from "../shared/primitives.js";
import { isFileAbsentError } from "../fs/fs-utils.js";
import { toDefaultFolder } from "../item/type-registry.js";
import type { ItemFormat, ItemType } from "../../types/index.js";

/** Public contract for item file extension by format, shared by SDK and presentation-layer consumers. */
export const ITEM_FILE_EXTENSION_BY_FORMAT: Record<
  ItemFormat,
  ".md" | ".toon"
> = {
  json_markdown: ".md",
  toon: ".toon",
};

const ITEM_FORMAT_BY_EXTENSION = {
  ".md": "json_markdown",
  ".toon": "toon",
} as const satisfies Record<string, ItemFormat>;

const NEARBY_TRACKER_SCAN_IGNORED_DIRECTORIES = new Set([
  ".git",
  "coverage",
  "dist",
  "node_modules",
]);

/** Public contract for item file extensions, shared by SDK and presentation-layer consumers. */
export const ITEM_FILE_EXTENSIONS: Array<
  keyof typeof ITEM_FORMAT_BY_EXTENSION
> = [".md", ".toon"];

/** Probe discovery candidates without turning inaccessible ancestors into fatal errors. */
function pathExists(pathValue: string): boolean {
  try {
    statSync(pathValue);
    return true;
  } catch {
    return false;
  }
}

/** Resolve physical ancestry while preserving the uncreated suffix of an initialization target. */
export function resolvePhysicalPath(cwd: string): string {
  let ancestor = path.resolve(cwd);
  const missing: string[] = [];
  while (path.dirname(ancestor) !== ancestor) {
    try {
      return path.join(realpathSync(ancestor), ...missing);
    } catch (error) {
      if (!isFileAbsentError(error)) throw error;
      missing.unshift(path.basename(ancestor));
      ancestor = path.dirname(ancestor);
    }
  }
  return path.join(realpathSync(ancestor), ...missing);
}

/** Distinguish an absent repository marker from a lookup failure that must stop discovery. */
function repositoryBoundaryExists(marker: string): boolean {
  try {
    statSync(marker);
    return true;
  } catch (error) {
    if (isFileAbsentError(error)) return false;
    throw error;
  }
}

// Adopting a bare <dir>/settings.json during implicit ancestor discovery must
// not let an unrelated tool's settings.json hijack tracker resolution (and
// receive pm writes), so root-layout candidates need a pm-specific marker.
// `pm init` always writes both markers; explicit --path/PM_PATH targets skip
// this check because they carry user intent.
/** Require tracker-specific markers before implicitly adopting a root-layout settings file. */
function isPmSettingsFile(settingsPath: string): boolean {
  try {
    return hasPmSettingsMarker(JSON.parse(readFileSync(settingsPath, "utf8")));
  } catch {
    return false;
  }
}

/** Return whether a parsed settings document carries a key that only pm writes. */
function hasPmSettingsMarker(parsed: unknown): boolean {
  return (
    typeof parsed === "object" &&
    parsed !== null &&
    !Array.isArray(parsed) &&
    ("id_prefix" in parsed || "item_format" in parsed)
  );
}

/**
 * List the top-level keys of a settings text that is not strict JSON: one with comments, or a damaged one, whose keys
 * count up to the damage. Strings and comments are read whole, so neither a commented nor a nested key is taken for one.
 */
function readTopLevelKeys(text: string): string[] {
  const keys: string[] = [];
  let depth = 0;
  let last: string | undefined;
  for (const [token, name] of text.matchAll(/"((?:[^"\\\n]|\\.)*)"|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|[{}[\]:,]/gu)) {
    // A comment may stand between a key and its colon.
    if (token.startsWith("/")) continue;
    if (token === ":" && depth === 1 && last !== undefined) keys.push(last);
    if (token === "{" || token === "[") depth += 1;
    if (token === "}" || token === "]") depth -= 1;
    last = name;
  }
  return keys;
}

/**
 * Return whether the settings.json of an explicitly named folder belongs to another tool (GH-1902): it holds keys, and
 * none of them is a pm marker. A file without any key, or one that cannot be read, says nothing about its owner and
 * does not count as foreign: health and the repair commands must reach a tracker whose settings are damaged.
 */
function isForeignSettingsFile(settingsPath: string): boolean {
  let raw: string;
  try {
    // Reading a pipe would wait for its writer.
    if (!statSync(settingsPath).isFile()) return false;
    raw = readFileSync(settingsPath, "utf8");
  } catch {
    return false;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return !hasPmSettingsMarker(parsed) && Object.keys(Object(parsed)).length > 0;
  } catch {
    const keys = readTopLevelKeys(raw);
    return keys.length > 0 && !keys.includes("id_prefix") && !keys.includes("item_format");
  }
}

/** Return whether a folder holds what only a tracker root does: item history, or the schema that `pm init` writes. */
function hasTrackerData(root: string): boolean {
  if (["statuses.json", "workflows.json"].some((name) => pathExists(path.join(root, "schema", name)))) return true;
  try {
    return readdirSync(path.join(root, "history")).some((name) => name.endsWith(".jsonl"));
  } catch {
    return false;
  }
}

/**
 * Resolve the folder a path value names. Whitespace around a value is an accident of quoting unless a folder of exactly
 * that name exists (pm-5fb5jz). A resolved root therefore stays the same root however often it is resolved again: by the
 * SDK, by a worker process, or in a command that pm printed. Windows has no names that end in whitespace, and a lookup
 * of one finds the folder without it.
 */
export function resolveNamedFolder(cwd: string, value: string): string {
  const isWindows = process.platform === "win32";
  const written = isWindows ? value.trimEnd() : value;
  const literal = path.resolve(cwd, written);
  // The lookup takes the unresolved spelling: resolving ` ../..` first would fold a missing ` ..` away.
  // Windows folds it away in every spelling, and has no folder of that name, because its names do not end in a dot.
  const isStrayDots = isWindows && /^\s+\.\.?(?:[\\/]|$)/u.test(written);
  const isNamed = selectedSpacedRoots.has(literal) || isDirectory(path.isAbsolute(written) ? written : `${cwd}${path.sep}${written}`);
  return isNamed && !isStrayDots ? literal : path.resolve(cwd, value.trim());
}

/** Roots selected in this process whose names end in whitespace, which stay selected while their folder is missing. */
const selectedSpacedRoots = new Set<string>();

function isDirectory(candidate: string): boolean {
  try {
    return statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Select the tracker root an explicitly named folder stands for. A project folder stands for the tracker in its
 * `.agents/pm`, and a settings.json that another tool wrote does not turn the project folder into a tracker (GH-1902).
 * Every other folder is taken as named, so `pm init --path <dir>`, existing roots and damaged roots keep working.
 */
function selectExplicitPmRoot(named: string): string {
  const nestedRoot = path.join(named, PM_DIRNAME);
  const settingsPath = getSettingsPath(named);
  // The default location is a tracker root, never a project, so a root selected below keeps selecting itself.
  if (named.toLowerCase().endsWith(path.join(path.sep, PM_DIRNAME))) return named;
  if (!pathExists(settingsPath)) {
    return pathExists(getSettingsPath(nestedRoot)) ? nestedRoot : named;
  }
  if (!isForeignSettingsFile(settingsPath)) return named;
  // Without a tracker below it, its data shows that this folder is one although its settings no longer say so. Any other
  // folder answers as not initialized, and an init creates the tracker beside the foreign file instead of rewriting it.
  return pathExists(getSettingsPath(nestedRoot)) || !hasTrackerData(named) ? nestedRoot : named;
}

/** Find a tracker in the current repository, retaining its local target when initialization is required. */
function discoverPmRootFromAncestors(cwd: string): string | undefined {
  let current = resolvePhysicalPath(cwd);
  while (true) {
    const candidateRoot = path.join(current, PM_DIRNAME);
    const candidateSettingsPath = path.join(candidateRoot, SETTINGS_FILENAME);
    if (pathExists(candidateSettingsPath)) {
      return candidateRoot;
    }
    // Root-layout trackers (`pm init <dir>` writes settings.json directly into
    // <dir>) must be discoverable too; otherwise implicit invocations — and the
    // pm_root handed to extensions — fall back to a non-existent
    // <cwd>/.agents/pm (GH-495).
    const rootLayoutSettingsPath = path.join(current, SETTINGS_FILENAME);
    if (
      pathExists(rootLayoutSettingsPath) &&
      isPmSettingsFile(rootLayoutSettingsPath)
    ) {
      return current;
    }
    // A nested checkout, worktree or submodule owns a separate context. Keep
    // missing-root recovery inside that repository instead of adopting its
    // enclosing repository's tracker. Explicit paths bypass discovery below.
    if (repositoryBoundaryExists(path.join(current, ".git"))) {
      return candidateRoot;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}

/** Resolve the tracker owned by the current workspace without honoring explicit CLI or PM_PATH overrides. */
export function resolveImplicitPmRoot(cwd: string): string {
  return discoverPmRootFromAncestors(cwd) ?? path.resolve(cwd, PM_DIRNAME);
}

/** Find a directly nested custom tracker root so recovery guidance can preserve existing data instead of recommending a second initialization. */
export function discoverNearbyPmRoot(
  cwd: string,
  excludedRoot?: string,
): string | undefined {
  const normalizedExcluded = excludedRoot
    ? path.resolve(excludedRoot)
    : undefined;
  try {
    return readdirSync(path.resolve(cwd), { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() &&
          !NEARBY_TRACKER_SCAN_IGNORED_DIRECTORIES.has(entry.name),
      )
      .map((entry) => path.join(path.resolve(cwd), entry.name))
      .filter((candidate) => candidate !== normalizedExcluded)
      .filter((candidate) => pathExists(getSettingsPath(candidate)))
      .filter((candidate) => isPmSettingsFile(getSettingsPath(candidate)))
      .sort((left, right) => left.localeCompare(right))[0];
  } catch {
    return undefined;
  }
}

/** Implements resolve pm root for the public runtime surface of this module. */
export function resolvePmRoot(cwd: string, cliPath?: string): string {
  const explicitPath = [cliPath, process.env.PM_PATH].find((value) => value?.trim());
  if (explicitPath) {
    // Without the step into `.agents/pm`, an agent passing the directory where it ran `pm init` hits a hard "tracker not
    // initialized" dead-end, while cwd discovery walks up to find the same tracker.
    const selected = selectExplicitPmRoot(resolveNamedFolder(cwd, explicitPath));
    if (selected !== selected.trimEnd()) selectedSpacedRoots.add(selected);
    return selected;
  }
  return resolveImplicitPmRoot(cwd);
}

/**
 * Render a resolved path as an argument that selects the same path on replay, even before the folder exists. A name
 * that begins or ends in whitespace gets a `./` before it or a `/.` after it, which trimming leaves alone and resolution
 * folds away. A folder that exists needs none of this: {@link resolveNamedFolder} takes its name as written.
 */
export function renderReplayablePath(resolved: string): string {
  const anchored = resolved === resolved.trimStart() ? resolved : `.${path.sep}${resolved}`;
  return anchored === anchored.trimEnd() ? anchored : `${anchored}${path.sep}.`;
}

/** A path as a command in the current directory takes it, or as it is where that directory has been removed. */
export function pathFromCurrentDirectory(target: string): string {
  try {
    return path.relative(process.cwd(), target) || ".";
  } catch {
    return target;
  }
}

const stagedTrackers = new Map<string, string>();

/**
 * Name the tracker a disposable copy stands for, so that a command printed
 * while pm works on the copy acts on the tracker itself (pm-gh1915). The
 * returned function ends this before the copy is deleted.
 */
export function registerStagedTracker(stagedRoot: string, pmRoot: string): () => void {
  // A guard can start a preview of the copy, whose commands are for the same tracker.
  stagedTrackers.set(stagedRoot, trackerForCommands(pmRoot));
  return () => void stagedTrackers.delete(stagedRoot);
}

/** The tracker a printed command has to select for this root: the one a staged copy stands for, else the root itself. */
export function trackerForCommands(pmRoot: string): string {
  return stagedTrackers.get(pmRoot) ?? pmRoot;
}

/**
 * The global arguments that make a printed command act on this tracker: none
 * where the current directory selects it (GH-1706). PM_PATH may be set for one
 * command only, so the command has to reach this tracker with it and without it.
 */
export function trackerScopeArgs(root: string): string[] {
  const pmRoot = trackerForCommands(root);
  const isSelectedBy = (lookup: (directory: string) => string): boolean => {
    try {
      return path.resolve(lookup(process.cwd())) === path.resolve(pmRoot);
    } catch {
      // A lookup that fails selects nothing, and the refusal this step belongs to goes on.
      return false;
    }
  };
  return isSelectedBy(resolvePmRoot) && isSelectedBy(resolveImplicitPmRoot) ? [] : ["--pm-path", renderReplayablePath(pathFromCurrentDirectory(pmRoot))];
}

/** Resolve the project workspace that owns a tracker root. */
export function resolveWorkspaceRoot(pmRoot: string): string {
  const normalizedRoot = path.resolve(pmRoot);
  const parent = path.dirname(normalizedRoot);
  return path.basename(normalizedRoot) === "pm" &&
    path.basename(parent) === ".agents"
    ? path.dirname(parent)
    : normalizedRoot;
}

/** Implements resolve global pm root for the public runtime surface of this module. */
export function resolveGlobalPmRoot(cwd: string): string {
  const envPath = process.env.PM_GLOBAL_PATH?.trim();
  const selected =
    envPath && envPath.length > 0
      ? envPath
      : path.join(os.homedir(), ".pm-cli");
  return path.resolve(cwd, selected);
}

/** Implements get settings path for the public runtime surface of this module. */
export function getSettingsPath(pmRoot: string): string {
  return path.join(pmRoot, SETTINGS_FILENAME);
}

/** Implements get type dir path for the public runtime surface of this module. */
export function getTypeDirPath(
  pmRoot: string,
  type: ItemType,
  typeToFolder: Record<string, string> = TYPE_TO_FOLDER,
): string {
  const folder = ownValue(typeToFolder, type) ?? toDefaultFolder(type);
  return path.join(pmRoot, folder);
}

/** Implements get item path for the public runtime surface of this module. */
export function getItemPath(
  pmRoot: string,
  type: ItemType,
  id: string,
  itemFormat: ItemFormat = "toon",
  typeToFolder: Record<string, string> = TYPE_TO_FOLDER,
): string {
  return path.join(
    getTypeDirPath(pmRoot, type, typeToFolder),
    `${id}${ITEM_FILE_EXTENSION_BY_FORMAT[itemFormat]}`,
  );
}

/** Every file an item of this id can be stored in, whatever its type and format. */
export function listItemPlaces(pmRoot: string, id: string, typeToFolder: Readonly<Record<string, string>>): string[] {
  return [...new Set(Object.values(typeToFolder))].flatMap((folder) => ITEM_FILE_EXTENSIONS.map((extension) => path.join(pmRoot, folder, `${id}${extension}`)));
}

/** Implements get item format from path for the public runtime surface of this module. */
export function getItemFormatFromPath(itemPath: string): ItemFormat | null {
  const normalizedItemPath = itemPath.replaceAll("\\", "/");
  const extension = path.posix
    .extname(normalizedItemPath)
    .toLowerCase() as keyof typeof ITEM_FORMAT_BY_EXTENSION;
  return ITEM_FORMAT_BY_EXTENSION[extension] ?? null;
}

/** Constrain stream identifiers to a single portable filename before any read or rewrite. */
export function getHistoryPath(pmRoot: string, id: string): string {
  if (!isSingleFileItemId(id)) {
    throw new PmCliError(
      "Invalid history item id: expected a single filename.",
      EXIT_CODE.USAGE,
    );
  }
  return path.join(pmRoot, "history", `${id}.jsonl`);
}

/**
 * Whether an id names exactly one file in a storage directory: no path
 * separator, drive or NUL character, and not a relative directory name. This
 * is the store's rule for ids it already holds, which imports can preserve,
 * and is wider than the grammar create accepts for a new id.
 */
export function isSingleFileItemId(id: string): boolean {
  return /^(?!\.{1,2}$)[^/\\:\0]+$/.test(id);
}

/** Implements get lock path for the public runtime surface of this module. */
export function getLockPath(pmRoot: string, id: string): string {
  return path.join(pmRoot, "locks", `${id}.lock`);
}

/** Where workspace snapshots keep their copies of the tracker's files, below its root. */
export const WORKSPACE_SNAPSHOT_FOLDER = "runtime/workspace-snapshots";

/** Implements get runtime path for the public runtime surface of this module. */
export function getRuntimePath(pmRoot: string): string {
  return path.join(pmRoot, "runtime");
}

/** Implements get test runs path for the public runtime surface of this module. */
export function getTestRunsPath(pmRoot: string): string {
  return path.join(getRuntimePath(pmRoot), "test-runs");
}

/** Implements get test runs records path for the public runtime surface of this module. */
export function getTestRunsRecordsPath(pmRoot: string): string {
  return path.join(getTestRunsPath(pmRoot), "runs");
}

/** Implements get test run record path for the public runtime surface of this module. */
export function getTestRunRecordPath(pmRoot: string, runId: string): string {
  return path.join(getTestRunsRecordsPath(pmRoot), `${runId}.json`);
}

/** Implements get test runs stdout path for the public runtime surface of this module. */
export function getTestRunsStdoutPath(pmRoot: string): string {
  return path.join(getTestRunsPath(pmRoot), "stdout");
}

/** Implements get test runs stderr path for the public runtime surface of this module. */
export function getTestRunsStderrPath(pmRoot: string): string {
  return path.join(getTestRunsPath(pmRoot), "stderr");
}

/** Implements get test run stdout path for the public runtime surface of this module. */
export function getTestRunStdoutPath(pmRoot: string, runId: string): string {
  return path.join(getTestRunsStdoutPath(pmRoot), `${runId}.log`);
}

/** Implements get test run stderr path for the public runtime surface of this module. */
export function getTestRunStderrPath(pmRoot: string, runId: string): string {
  return path.join(getTestRunsStderrPath(pmRoot), `${runId}.log`);
}

/** Implements get test runs results path for the public runtime surface of this module. */
export function getTestRunsResultsPath(pmRoot: string): string {
  return path.join(getTestRunsPath(pmRoot), "results");
}

/** Implements get test run result path for the public runtime surface of this module. */
export function getTestRunResultPath(pmRoot: string, runId: string): string {
  return path.join(getTestRunsResultsPath(pmRoot), `${runId}.json`);
}
