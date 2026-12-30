/**
 * @module sdk/environment/project-runtime-pins
 *
 * Finds the pm versions a project pins and the project that owns a tracker or a
 * folder, and guards the item formats an older pm cannot refuse. The module reads
 * no command line, so the item store can use it without loading the commands.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import { BASELINE_ITEM_FORMAT_VERSION, requiredItemFormatVersion } from "../../core/item/item-format-version.js";
import { resolvePhysicalPath, resolvePmRoot, resolveWorkspaceRoot } from "../../core/store/paths.js";
import type { ItemMetadata } from "../../types/index.js";

/** Name of the package whose version a project pins. */
export const PM_PACKAGE_NAME = "@unbrained/pm-cli";
const VERSION_PATTERN = /\b(\d{4})\.(\d{1,2})\.(\d{1,2})(?:-(\d+))?\b/u;
/** First pm release whose history writer and reader support item-hash epoch 3. */
export const HISTORY_ITEM_HASH_VERSION_3_INTRODUCED_IN = "2026.8.31";

/** First pm release that refuses an item format it cannot read. */
const ITEM_FORMAT_ADMISSION_INTRODUCED_IN = "2026.10.10";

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
export function findIncompatibleHistoryEpochPin(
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
    const value = (dependencies as Record<string, unknown>)[PM_PACKAGE_NAME];
    return typeof value === "string" ? [value.trim()] : [];
  });
}

/** The pin of a range that starts with no full version (`2026.9.x`, `<2027 >=2026.9`): the lowest version it allows, if it has one. */
function partialRangePin(specification: string): ReturnType<typeof dependencyPins> {
  const range = /\d{4}/u.test(specification) ? analyzeSemverRange(specification) : null;
  if (range === null || parseDateVersion(range.lowest.version) === null) return [];
  return [{ version: range.lowest.version, constraint: range.bounded ? "range" : "minimum", declaration: specification, history_epoch_compatible: range.readsHistoryEpoch }];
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
    if (!version) return partialRangePin(specification);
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
      line.includes(PM_PACKAGE_NAME),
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
 * (GH-1917). The tracker is `pmRoot`, or the one a command selects: `path`, else
 * PM_PATH, else discovery from `cwd`. Starting at the tracker's own workspace,
 * the nearest folder that pins pm counts, up to the root of the Git repository.
 * Outside a repository, only the nearest folder with a package.json counts
 * besides the workspace, so a manifest further up, in a home folder for example,
 * never governs a project that is not part of it.
 */
export function discoverTrackerProjectRuntime(selection: { cwd: string; path?: string } | { pmRoot: string }): TrackerProjectRuntime {
  return nearestPinnedFolder(listTrackerProjectFolders("pmRoot" in selection ? selection.pmRoot : resolvePmRoot(selection.cwd, selection.path)));
}

/** Find the project that governs a file or folder outside a tracker, by the same rule: the nearest pin up to the root of the repository. */
export function discoverFolderProjectRuntime(location: string): TrackerProjectRuntime {
  let folder = location;
  while (!isFolder(folder) && path.dirname(folder) !== folder) folder = path.dirname(folder);
  return nearestPinnedFolder(listGoverningFolders(folder));
}

/** Whether a folder exists at a place. */
function isFolder(location: string): boolean {
  return fs.statSync(location, { throwIfNoEntry: false })?.isDirectory() === true;
}

/** The root of the repository a folder lies in, judged by its own pins alone; none outside a repository. */
export function discoverRepositoryRuntime(folder: string): TrackerProjectRuntime | undefined {
  const projectRoot = listGoverningFolders(resolvePhysicalPath(folder)).at(-1)!;
  return fs.existsSync(path.join(projectRoot, ".git")) ? { projectRoot, pins: discoverProjectRuntimeVersionPins(projectRoot) } : undefined;
}

/** The first of the folders that pins pm, or the first of them without a pin. */
function nearestPinnedFolder(folders: string[]): TrackerProjectRuntime {
  for (const projectRoot of folders) {
    const pins = discoverProjectRuntimeVersionPins(projectRoot);
    if (pins.length > 0) return { projectRoot, pins };
  }
  return { projectRoot: folders[0], pins: [] };
}

/** Folders for the place a path leads to, then for the path as it is named: writes follow a link, so the place comes first. */
function listPhysicalAndNamed(target: string, list: (root: string) => string[]): string[] {
  return [...new Set([resolvePhysicalPath(target), target].flatMap(list))];
}

/** Folders that can hold the pin of a tracker, nearest first. */
function listTrackerProjectFolders(pmRoot: string): string[] {
  return listPhysicalAndNamed(pmRoot, (root) => listGoverningFolders(resolveWorkspaceRoot(root)));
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
 * Whether each pm declaration of a manifest allows a version that cannot refuse
 * a guarded item format, also for a range that names no version (`*`). Opaque
 * references (`latest`, `workspace:*`) are left out; the installed or locked
 * version governs them.
 */
function readItemFormatAdmissions(projectRoot: string): Array<{ declaration: string; allowsOlder: boolean }> {
  return dependencyDeclarations(readJsonRecord(path.join(projectRoot, "package.json")) ?? {}).flatMap((declaration) => {
    const range = analyzeSemverRange(declaration);
    return range === null ? [] : [{ declaration, allowsOlder: range.lowest.major < 2026 || comparePmDateVersions(range.lowest.version, ITEM_FORMAT_ADMISSION_INTRODUCED_IN) === -1 }];
  });
}

/** What a declared range allows, or null for a reference that is no range. Loads semver only when a project declares pm. */
function analyzeSemverRange(declaration: string): { lowest: { major: number; version: string }; bounded: boolean; readsHistoryEpoch: boolean } | null {
  const { intersects, minVersion, validRange } = createRequire(import.meta.url)("semver") as typeof import("semver");
  const lowest = validRange(declaration) === null ? null : minVersion(declaration);
  if (lowest === null) return null;
  return { lowest, bounded: !intersects(declaration, ">=9999.0.0"), readsHistoryEpoch: intersects(declaration, `>=${HISTORY_ITEM_HASH_VERSION_3_INTRODUCED_IN}`) };
}

/**
 * Refuse a guarded item format for a tracker whose project pins a pm that cannot
 * refuse it. The project is the one {@link discoverTrackerProjectRuntime} finds,
 * so a pin at the root of a repository also protects the trackers of its packages.
 */
export function assertTrackerItemFormatGuard(pmRoot: string, formatVersion: number): void {
  if (formatVersion <= BASELINE_ITEM_FORMAT_VERSION) return;
  const projectRoot = listTrackerProjectFolders(pmRoot).find((folder) => readItemFormatAdmissions(folder).length > 0 || discoverProjectRuntimeVersionPins(folder).length > 0);
  if (projectRoot !== undefined) assertProjectRuntimeFormatGuard(projectRoot, formatVersion);
}

/** Refuse guarded-format writes while the owning project still selects a host predating format admission. */
export function assertProjectRuntimeFormatGuard(projectRoot: string, formatVersion: number): void {
  if (formatVersion <= 1) return;
  const declaration = readItemFormatAdmissions(projectRoot).find((admission) => admission.allowsOlder)?.declaration;
  const incompatible = declaration === undefined
    ? discoverProjectRuntimeVersionPins(projectRoot).find((pin) => comparePmDateVersions(pin.version, ITEM_FORMAT_ADMISSION_INTRODUCED_IN) === -1)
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
