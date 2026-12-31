/** @module sdk/extension/install-plan Bounded read-only estimates of the directory snapshot an install will copy. */
import fs from "node:fs/promises";
import path from "node:path";
import { isPathWithinDirectory } from "../../core/fs/path-utils.js";
import { PM_CLI_PACKAGE_NAME } from "../../core/packages/root.js";
import { PmCliError } from "../../core/shared/errors.js";
import { EXIT_CODE } from "../../core/shared/constants.js";
import { includesExtensionCopyPath } from "./copy-scope.js";
import { resolveCanonicalExtensionInstallDestination } from "./install-runtime.js";
import { pathExists, readOptionalRegularFile } from "../../core/fs/fs-utils.js";
import { areDirectoriesEquivalent, isDirectory, type ResolvedInstallSource } from "./install-sources.js";
import { listPublishedFiles, type PublishedFiles, type PublishedFilesAnswer } from "./published-files.js";

/** Limits filesystem enumeration independently of the size of the source tree. */
export interface ExtensionCopyPlanOptions {
  /** Maximum directory entries inspected; defaults to 10,000. */
  maxEntries?: number;
  /** Maximum directory nesting inspected; defaults to 64. */
  maxDepth?: number;
  /** Cancels between filesystem operations and closes every open directory handle. */
  signal?: AbortSignal;
  /**
   * Leave out `node_modules`; by default only a destination nested in the source excludes it. An install decides this
   * from the source: only a local directory whose package bundles nothing leaves them out, and `false` counts as bundling there.
   */
  skipDependencies?: boolean;
}

/** Observed logical file bytes, excluding dependency installation, metadata writes, and symlink targets. */
export interface ExtensionCopyPlan {
  /** Snapshot policy shared with the actual copy operation. */
  copy_scope: "directory_snapshot" | "nested_filtered_snapshot" | "in_place";
  /** Absolute source directory used by the copy. */
  source_directory: string;
  /** Absolute destination, resolved through existing parent symlinks. */
  destination_directory: string;
  /** Regular files included in the observed snapshot. */
  files: number;
  /** Sum of observed regular-file logical sizes; a lower bound when incomplete. */
  bytes: number;
  /** Included directories, excluding the source root. */
  directories: number;
  /** Included symlinks; targets are never traversed. */
  symlinks: number;
  /** Included special filesystem entries, whose copy support is platform dependent. */
  other_entries: number;
  /** Entries inspected, including exclusions. */
  scanned_entries: number;
  /** Entries excluded by the nested-destination policy. */
  excluded_entries: number;
  /** Included entries under conventional dependency, VCS, build, or coverage directories. */
  development_entries: number;
  /** True only when enumeration finished within both limits. */
  complete: boolean;
  /** Why enumeration ended; incomplete counts are never presented as totals. */
  stop_reason: "complete" | "entry_limit" | "depth_limit";
  /** Effective maximum directory entries inspected. */
  max_entries: number;
  /** Effective maximum directory nesting inspected. */
  max_depth: number;
  /** True when `node_modules` is neither counted nor copied. */
  skips_dependencies: boolean;
  /** `node_modules` directories left out. */
  excluded_dependency_trees: number;
  /** Up to three top-level directories holding the most counted entries, largest first. */
  largest_directories: { path: string; entries: number }[];
  /** Present when the copy holds exactly the files that `npm pack` lists, and not a snapshot of the directory. */
  npm_pack?: {
    /** Top-level entries of the directory without a published file, at most twenty. */
    left_out: string[];
  };
}

const DEVELOPMENT_DIRECTORIES = new Set(["node_modules", ".git", "dist", "build", "coverage"]);

/** Source identity, copy cost, and a script-free packed alternative for one resolved install. */
export interface ExtensionInstallPlan {
  /** Distinguishes an explicit directory snapshot from an unpacked archive or remote source. */
  source_mode: "directory" | "archive" | "npm" | "github";
  /** Original archive size before unpacking, when supplied as a local file. */
  archive_bytes?: number;
  /** Bounded enumeration of the exact selected extension directory. */
  copy: ExtensionCopyPlan;
  /** Declared runtime dependencies of a package whose `node_modules` this directory install leaves out. */
  skipped_dependencies?: string[];
  /** The directory of the package, when the extension lies in a folder below it. */
  package_directory?: string;
  /** Why a directory is copied as a whole although its package could be packed. */
  whole_directory?: {
    /** npm gave no list, or its list leaves out files the extension starts from. */
    reason: "npm_unavailable" | "required_files";
    /** Files the extension needs and npm does not publish. */
    files: string[];
  };
  /** Suggested argument-vector workflow; substitute the pack result filename before installation. */
  packed_alternative?: {
    cwd: string;
    pack: { command: "npm"; args: string[] };
    install: { command: "pm"; args: string[] };
    archive_argument: "pack_result[0].filename";
  };
}

/** Read the caller's scan controls by name, since a getter or an inherited one does not survive a spread, and set the dependency policy. */
export function withDependencyPolicy(options: ExtensionCopyPlanOptions | undefined, skipDependencies: boolean | undefined): ExtensionCopyPlanOptions {
  return { maxEntries: options?.maxEntries, maxDepth: options?.maxDepth, signal: options?.signal, skipDependencies };
}

/** Estimate a resolved install before destination writes. Source resolution may have prepared a temporary archive or remote tree. */
export async function buildExtensionInstallPlan(
  resolved: ResolvedInstallSource,
  destination: string,
  scope: "project" | "global",
  options?: ExtensionCopyPlanOptions,
): Promise<ExtensionInstallPlan> {
  return (await prepareExtensionInstall(resolved, destination, scope, options)).plan;
}

/** The plan of an install and, for a directory that npm can pack, the files the copy takes. */
export async function prepareExtensionInstall(
  resolved: ResolvedInstallSource,
  destination: string,
  scope: "project" | "global",
  options?: ExtensionCopyPlanOptions,
  listFiles: typeof listPublishedFiles = listPublishedFiles,
): Promise<{ plan: ExtensionInstallPlan; published?: PublishedFiles }> {
  const { mode, archiveBytes } = await readSourceMode(resolved);
  const packageRoot = resolved.source_root ?? resolved.directory;
  const directory: LocalDirectoryCopy = mode === "directory"
    ? await planLocalDirectoryCopy(packageRoot, resolved.directory, destination, options, listFiles)
    : { copy: await planExtensionDirectoryCopy(resolved.directory, destination, withDependencyPolicy(options, undefined)), receipt: {} };
  const plan: ExtensionInstallPlan = {
    source_mode: mode,
    ...(archiveBytes === undefined ? {} : { archive_bytes: archiveBytes }),
    copy: directory.copy,
    ...directory.receipt,
  };
  if (mode !== "directory") return { plan };
  if (prefersPackedArchive(plan, directory.lacksDependencies === true) && await pathExists(path.join(packageRoot, "package.json"))) plan.packed_alternative = packedAlternative(packageRoot, scope);
  if (!plan.copy.complete) throw incompleteSourceScanError(plan, scope);
  return { plan, ...(directory.published === undefined ? {} : { published: directory.published }) };
}

/** Tell a local directory from an archive, whose size belongs to the plan. */
async function readSourceMode({ source }: ResolvedInstallSource): Promise<{ mode: ExtensionInstallPlan["source_mode"]; archiveBytes?: number }> {
  if (source.kind !== "local") return { mode: source.kind };
  const stat = await fs.stat(source.absolute_path);
  return stat.isDirectory() ? { mode: "directory" } : { mode: "archive", archiveBytes: stat.size };
}

/** The copy of a local directory, the files npm publishes where they decide it, and what the plan says about both. */
interface LocalDirectoryCopy {
  copy: ExtensionCopyPlan;
  published?: PublishedFiles;
  /** The published files need runtime dependencies that npm would install beside an archive. */
  lacksDependencies?: boolean;
  receipt: Pick<ExtensionInstallPlan, "skipped_dependencies" | "package_directory" | "whole_directory">;
}

/**
 * Plan the copy of a local directory: the files npm publishes from it, or the directory as
 * it is. A package that bundles dependencies is always copied as it is, because their links
 * and executables below `node_modules` are not in npm's list.
 */
async function planLocalDirectoryCopy(packageRoot: string, directory: string, destination: string, options: ExtensionCopyPlanOptions | undefined, listFiles: typeof listPublishedFiles): Promise<LocalDirectoryCopy> {
  const dependencies = await resolveDirectoryDependencyScope(packageRoot, directory, options);
  const answer = dependencies.bundled || await isInstallInPlace(directory, destination) ? undefined : await listFiles(packageRoot, directory, options?.signal);
  const published = answer !== undefined && "published" in answer ? answer.published : undefined;
  const copyOptions = withDependencyPolicy(options, !dependencies.bundled);
  const copy = published === undefined
    ? await planExtensionDirectoryCopy(directory, destination, copyOptions)
    : await planPublishedCopy(directory, destination, published, copyOptions);
  const lacksDependencies = dependencies.archived && published !== undefined;
  const below = !(await areDirectoriesEquivalent(packageRoot, directory));
  // An extension in a folder below also leaves the tree of its package behind, unless it stays below it, where Node still finds it.
  const staysBelow = isPathWithinDirectory(await fs.realpath(packageRoot), copy.destination_directory);
  const leavesAbove = below && !staysBelow && await isDirectory(path.join(packageRoot, "node_modules"));
  const skipped = copy.excluded_dependency_trees > 0 ? dependencies.runtime : leavesAbove ? dependencies.package : [];
  return {
    copy, published, lacksDependencies,
    receipt: { ...(skipped.length > 0 ? { skipped_dependencies: skipped } : {}), ...(below ? { package_directory: packageRoot } : {}), ...wholeDirectoryReason(answer) },
  };
}

/** The commands that pack a package without its scripts and install the archive. */
function packedAlternative(packageRoot: string, scope: "project" | "global"): NonNullable<ExtensionInstallPlan["packed_alternative"]> {
  return {
    cwd: packageRoot,
    pack: { command: "npm", args: ["pack", "--ignore-scripts", "--json"] },
    install: { command: "pm", args: ["package", "install", "<archive-filename>", `--${scope}`] },
    archive_argument: "pack_result[0].filename",
  };
}

/** Whether a directory is its own destination, so that nothing is copied. */
async function isInstallInPlace(directory: string, destination: string): Promise<boolean> {
  return areDirectoriesEquivalent(await fs.realpath(directory), await resolveCanonicalExtensionInstallDestination(destination));
}

/** Say why a package that has a name and a version is copied as a directory. */
function wholeDirectoryReason(answer: PublishedFilesAnswer | undefined): Pick<ExtensionInstallPlan, "whole_directory"> {
  return answer === undefined || "published" in answer ? {} : { whole_directory: { reason: answer.whole_folder, files: [...answer.files] } };
}

/**
 * Whether the archive is the better source: it brings the runtime dependencies a
 * directory leaves out, and a snapshot can be incomplete, large or full of development
 * files. A copy of the published files holds what the archive does.
 */
function prefersPackedArchive({ copy }: ExtensionInstallPlan, lacksDependencies: boolean): boolean {
  if (!copy.complete || lacksDependencies) return true;
  return copy.npm_pack === undefined && (copy.development_entries > 0 || copy.bytes >= 16 * 1024 * 1024);
}

/**
 * Decide what a local directory install does with `node_modules`. Only a working directory holds a development tree: an
 * archive holds what npm packed, a repository what it tracks, and a retained rollback backup the dependencies that worked.
 */
async function resolveDirectoryDependencyScope(packageRoot: string, directory: string, options: ExtensionCopyPlanOptions | undefined): Promise<JoinedDependencyScope> {
  options?.signal?.throwIfAborted();
  const declared = await readPackageDependencyScope(packageRoot, directory);
  return options?.skipDependencies === false || isInstallBackup(await fs.realpath(directory)) ? { ...declared, bundled: true } : declared;
}

/** Refuse an incomplete snapshot, naming the directories that hold most of what was counted and the packed route. */
function incompleteSourceScanError(plan: ExtensionInstallPlan, scope: "project" | "global"): PmCliError {
  const { copy } = plan;
  const limit = copy.stop_reason === "entry_limit"
    ? `${copy.max_entries} entries`
    : `${copy.max_depth} directory levels`;
  const largest = copy.largest_directories.map((directory) => `${directory.path}: ${directory.entries} entries`).join(", ");
  return new PmCliError(
    `Local extension source scan stopped at ${limit}${largest === "" ? "" : ` (largest counted: ${largest})`}; the directory snapshot is incomplete and installation was refused. ${plan.packed_alternative ? "Pack the package with npm pack --ignore-scripts --json, then install its archive." : "Install a smaller source directory or a packed archive."}`,
    EXIT_CODE.USAGE,
    {
      code: "extension_install_incomplete_source_scan",
      reason: copy.stop_reason,
      nextSteps: plan.packed_alternative
        ? [`Run npm pack --ignore-scripts --json from the package root, then pm package install <archive-filename> --${scope}.`]
        : ["Choose a smaller source directory or install a packed archive."],
    },
  );
}

/** Name a string-keyed manifest member's keys; any other value names none. */
function manifestKeys(value: unknown): string[] {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? Object.keys(value) : [];
}

/** What a local directory install knows about the dependencies of its source. */
interface DependencyScope {
  /** The package or the caller keeps `node_modules`. */
  bundled: boolean;
  /** The package root declares some that npm installs beside an archive, which it does for all but peers. */
  archived: boolean;
  /** Declared runtime dependencies, without the pm host that every install links. */
  runtime: string[];
}

/** The declarations of a package and of its extension joined, and those of the package alone. */
interface JoinedDependencyScope extends DependencyScope {
  /** What the package root declares. */
  package: string[];
}

/** Whether a directory lies in the backup an install retains when it cannot restore the previous copy. */
function isInstallBackup(directory: string): boolean {
  return path.resolve(directory).split(path.sep).some((segment) => segment.startsWith(".pm-extension-install-backup-"));
}

/** Join the dependency declarations of the package root and of an extension directory with its own manifest. */
async function readPackageDependencyScope(packageRoot: string, directory: string): Promise<JoinedDependencyScope> {
  const scopes = await Promise.all([...new Set([packageRoot, directory].map((entry) => path.resolve(entry)))].map(readManifestDependencies));
  return { bundled: scopes.some((scope) => scope.bundled), archived: scopes[0]!.archived, runtime: [...new Set(scopes.flatMap((scope) => scope.runtime))], package: [...new Set(scopes[0]!.runtime)] };
}

/** Read whether one manifest bundles its dependencies, and which runtime ones it declares. */
async function readManifestDependencies(packageRoot: string): Promise<DependencyScope> {
  let manifest: Record<string, unknown> = {};
  try {
    const raw = await readOptionalRegularFile(path.join(packageRoot, "package.json"));
    // npm reads a manifest with a byte order mark too.
    manifest = { ...JSON.parse(raw?.replace(/^\uFEFF/u, "") ?? "{}") as Record<string, unknown> };
  } catch {
    // An unreadable or malformed manifest declares nothing; the installer reports it where it needs the manifest.
  }
  const bundle = manifest.bundleDependencies ?? manifest.bundledDependencies;
  const names = (...members: unknown[]): string[] => members.flatMap(manifestKeys).filter((name) => name !== PM_CLI_PACKAGE_NAME);
  return {
    bundled: bundle === true || (Array.isArray(bundle) && bundle.length > 0),
    archived: names(manifest.dependencies, manifest.optionalDependencies).length > 0,
    runtime: names(manifest.dependencies, manifest.optionalDependencies, manifest.peerDependencies),
  };
}

/** Warn when a package that npm could pack was copied as a directory, because its archive then holds other files. */
export function describeWholeDirectory(plan: ExtensionInstallPlan | undefined): string[] {
  const whole = plan?.whole_directory;
  if (whole === undefined) return [];
  if (whole.reason === "npm_unavailable") return ["extension_published_files_unknown:npm_unavailable: npm did not list the files it would publish, so the directory was copied as it is, without .git and unbundled node_modules."];
  return [`extension_files_not_published:${whole.files.join(",")}: npm leaves out files the extension starts from, so the directory was copied as it is. Name them in the files list of package.json, or an install of the published package fails.`];
}

/** Entries that no extension starts from: the dependencies have a warning of their own, and npm reads the others itself. */
const NEVER_NEEDED: ReadonlySet<string> = new Set(["node_modules", ".gitignore", ".npmignore", ".npmrc"]);

/** Name what a copy of the published files left out, for an extension that did not start from it. */
export function describeLeftOutFiles(plan: ExtensionInstallPlan | undefined): string[] {
  if (plan?.copy.npm_pack === undefined) return [];
  const leftOut = plan.copy.npm_pack.left_out.filter((name) => !NEVER_NEEDED.has(name));
  // A file can also be missing below a folder that is published in part, which the top level does not show.
  return leftOut.length === 0
    ? ["extension_unpublished_files_left_out: the extension did not activate, and the install copied only the files npm publishes. Compare npm pack --dry-run with the files it imports."]
    : [`extension_unpublished_files_left_out:${leftOut.join(",")}: the extension did not activate, and npm does not publish these entries of its directory. Name what it needs in the files list of package.json.`];
}

/** Warn about declared runtime dependencies a directory install left out, naming the manifest change that ships them. */
export function describeSkippedDependencies(plan: ExtensionInstallPlan | undefined): string[] {
  if (plan?.skipped_dependencies === undefined) return [];
  return [`extension_dependencies_not_copied:${plan.skipped_dependencies.join(",")}: ${skippedDependencyReason(plan)}.`];
}

/** Why a directory install left dependencies out, and what brings them. */
function skippedDependencyReason(plan: ExtensionInstallPlan): string {
  const archive = "npm pack the package and install the archive, which installs all but peer dependencies";
  // An archive without a file the extension starts from does not work. One brings nothing that only the extension declares.
  const packed = plan.packed_alternative !== undefined && plan.whole_directory?.reason !== "required_files";
  // A tree of its own, beside the extension, is left out like that of any other directory. One that is copied stays the only one, from an archive as well.
  if (plan.package_directory !== undefined && plan.copy.excluded_dependency_trees === 0) {
    return `a directory install copies the folder of the extension and not the node_modules of the package above it; ${packed && plan.copy.skips_dependencies ? archive : "ship what it imports among the files of the extension"}`;
  }
  if (plan.copy.copy_scope === "nested_filtered_snapshot") return "an install into the package's own directory never copies node_modules";
  return `a directory install leaves out node_modules; ${plan.copy.npm_pack !== undefined && packed && plan.package_directory === undefined ? `${archive}, or declare bundleDependencies` : "declare bundleDependencies to copy it"}`;
}

/** Whether a path is or lies in a conventional dependency, VCS, build or coverage directory. */
function isDevelopmentEntry(segments: readonly string[]): boolean {
  return segments.some((segment) => DEVELOPMENT_DIRECTORIES.has(segment));
}

/** The limit that the next published file would exceed. */
function reachedLimit(plan: ExtensionCopyPlan, depth: number, counted: number): "depth_limit" | "entry_limit" | undefined {
  if (depth > plan.max_depth) return "depth_limit";
  return counted >= plan.max_entries ? "entry_limit" : undefined;
}

/** The size of a file; undefined for one that is gone or is no file. */
async function readFileSize(file: string): Promise<number | undefined> {
  const stat = await fs.lstat(file).catch(() => undefined);
  return stat?.isFile() === true ? stat.size : undefined;
}

/** Count the files npm publishes from a directory, within the limits that hold for a directory scan. */
async function planPublishedCopy(sourceDirectory: string, destinationDirectory: string, published: PublishedFiles, options: ExtensionCopyPlanOptions): Promise<ExtensionCopyPlan> {
  const plan = await startExtensionCopyPlan(sourceDirectory, destinationDirectory, options);
  const source = plan.source_directory;
  const topLevel = new Map<string, number>();
  const folders = new Set<string>();
  let refused = 0;
  for (const file of published.files) {
    options.signal?.throwIfAborted();
    const segments = file.split("/");
    const candidate = path.join(source, ...segments);
    // What the destination never takes, such as a tracker with thousands of items, does not count toward the limits.
    if (!includesExtensionCopyPath(source, plan.destination_directory, candidate, plan.copy_scope === "nested_filtered_snapshot")) {
      plan.scanned_entries += 1;
      plan.excluded_entries += 1;
      refused += 1;
      continue;
    }
    const reached = reachedLimit(plan, segments.length, plan.scanned_entries - refused);
    if (reached !== undefined) {
      plan.complete = false;
      plan.stop_reason = reached;
      break;
    }
    plan.scanned_entries += 1;
    const size = await readFileSize(candidate);
    options.signal?.throwIfAborted();
    if (size === undefined) {
      plan.excluded_entries += 1;
      continue;
    }
    plan.files += 1;
    plan.bytes += size;
    if (isDevelopmentEntry(segments)) plan.development_entries += 1;
    if (segments.length > 1) topLevel.set(segments[0]!, (topLevel.get(segments[0]!) ?? 0) + 1);
    for (let depth = 1; depth < segments.length; depth += 1) folders.add(segments.slice(0, depth).join("/"));
  }
  const names = await fs.readdir(source);
  options.signal?.throwIfAborted();
  const copied = [...folders].map((folder) => folder.split("/"));
  plan.directories = copied.length;
  plan.development_entries += copied.filter(isDevelopmentEntry).length;
  plan.largest_directories = largestDirectories(topLevel);
  plan.skips_dependencies = !copied.some((folder) => folder.includes("node_modules"));
  plan.excluded_dependency_trees = names.includes("node_modules") && !copied.some((folder) => folder[0] === "node_modules") ? 1 : 0;
  const leftOut = names.filter((name) => name !== ".git" && !published.files.has(name) && !published.folders.has(name)).sort();
  plan.npm_pack = { left_out: leftOut.slice(0, 20) };
  return plan;
}

/** The three top-level directories with the most counted entries. */
function largestDirectories(topLevel: ReadonlyMap<string, number>): ExtensionCopyPlan["largest_directories"] {
  return [...topLevel].sort((left, right) => right[1] - left[1]).slice(0, 3).map(([directoryPath, entries]) => ({ path: directoryPath, entries }));
}

/** Inspect one directory tree without copying files, executing code, following symlinks, or collecting an unbounded path list. */
export async function planExtensionDirectoryCopy(
  sourceDirectory: string,
  destinationDirectory: string,
  options: ExtensionCopyPlanOptions = {},
): Promise<ExtensionCopyPlan> {
  const plan = await startExtensionCopyPlan(sourceDirectory, destinationDirectory, options);
  if (plan.copy_scope === "in_place") return plan;
  const topLevel = new Map<string, number>();
  await scanExtensionCopyDirectory(plan.source_directory, 0, plan, options.signal, topLevel);
  plan.largest_directories = largestDirectories(topLevel);
  return plan;
}

/** Validate the limits, resolve both directories and start an empty count. */
async function startExtensionCopyPlan(sourceDirectory: string, destinationDirectory: string, options: ExtensionCopyPlanOptions): Promise<ExtensionCopyPlan> {
  const { maxEntries = 10_000, maxDepth = 64, signal, skipDependencies } = options;
  if (![maxEntries, maxDepth].every((value) => Number.isSafeInteger(value) && value > 0)) {
    throw new PmCliError("maxEntries and maxDepth must be positive safe integers.", EXIT_CODE.USAGE);
  }
  signal?.throwIfAborted();
  const source = await fs.realpath(sourceDirectory);
  const destination = await resolveCanonicalExtensionInstallDestination(destinationDirectory);
  const installInPlace = await areDirectoriesEquivalent(source, destination);
  signal?.throwIfAborted();
  const scope = installInPlace ? "in_place"
    : isPathWithinDirectory(source, destination) ? "nested_filtered_snapshot" : "directory_snapshot";
  return {
    copy_scope: scope, source_directory: source, destination_directory: destination,
    files: 0, bytes: 0, directories: 0, symlinks: 0, other_entries: 0,
    scanned_entries: 0, excluded_entries: 0, development_entries: 0,
    complete: true, stop_reason: "complete", max_entries: maxEntries, max_depth: maxDepth,
    skips_dependencies: scope === "nested_filtered_snapshot" || (scope === "directory_snapshot" && skipDependencies === true), excluded_dependency_trees: 0, largest_directories: [],
  };
}

/** Fold entries into a bounded receipt, releasing iterator handles on early completion or failure. */
async function scanExtensionCopyDirectory(directory: string, depth: number, plan: ExtensionCopyPlan, signal: AbortSignal | undefined, topLevel: Map<string, number>): Promise<void> {
  signal?.throwIfAborted();
  const handle = await fs.opendir(directory);
  for await (const entry of handle) {
    signal?.throwIfAborted();
    if (plan.scanned_entries >= plan.max_entries) {
      plan.complete = false;
      plan.stop_reason = "entry_limit";
      return;
    }
    plan.scanned_entries += 1;
    const candidate = path.join(directory, entry.name);
    if (!includesExtensionCopyPath(plan.source_directory, plan.destination_directory, candidate, plan.copy_scope === "nested_filtered_snapshot", plan.skips_dependencies)) {
      plan.excluded_entries += 1;
      if (entry.name === "node_modules" && !entry.isFile()) plan.excluded_dependency_trees += 1;
      continue;
    }
    const segments = path.relative(plan.source_directory, candidate).split(path.sep);
    if (isDevelopmentEntry(segments)) plan.development_entries += 1;
    if (depth > 0) topLevel.set(segments[0]!, (topLevel.get(segments[0]!) ?? 0) + 1);
    await countExtensionCopyEntry(candidate, depth, plan, signal, topLevel);
    if (!plan.complete) return;
  }
}

/** Count one included filesystem entry and recurse only into real directories. */
async function countExtensionCopyEntry(candidate: string, depth: number, plan: ExtensionCopyPlan, signal: AbortSignal | undefined, topLevel: Map<string, number>): Promise<void> {
  const stat = await fs.lstat(candidate);
  signal?.throwIfAborted();
  if (stat.isDirectory()) {
    plan.directories += 1;
    if (depth + 1 >= plan.max_depth) {
      plan.complete = false;
      plan.stop_reason = "depth_limit";
      return;
    }
    await scanExtensionCopyDirectory(candidate, depth + 1, plan, signal, topLevel);
  } else if (stat.isFile()) {
    plan.files += 1;
    plan.bytes += stat.size;
  } else if (stat.isSymbolicLink()) {
    plan.symlinks += 1;
  } else {
    plan.other_entries += 1;
  }
}
