/** @module sdk/extension/install-plan Bounded read-only estimates of the directory snapshot an install will copy. */
import fs from "node:fs/promises";
import path from "node:path";
import { isPathWithinDirectory } from "../../core/fs/path-utils.js";
import { PM_CLI_PACKAGE_NAME } from "../../core/packages/root.js";
import { PmCliError } from "../../core/shared/errors.js";
import { EXIT_CODE } from "../../core/shared/constants.js";
import { includesExtensionCopyPath } from "./copy-scope.js";
import { resolveCanonicalExtensionInstallDestination } from "./install-runtime.js";
import { pathExists, readFileIfExists } from "../../core/fs/fs-utils.js";
import { areDirectoriesEquivalent, type ResolvedInstallSource } from "./install-sources.js";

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
   * from the source: only a local directory whose package bundles nothing leaves them out, and `false` keeps them there.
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
  /** Up to three top-level directories holding the most counted entries, largest first. */
  largest_directories: { path: string; entries: number }[];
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
  /** True when an archive install would install every one of `skipped_dependencies`. */
  archive_restores_dependencies?: boolean;
  /** Suggested argument-vector workflow; substitute the pack result filename before installation. */
  packed_alternative?: {
    cwd: string;
    pack: { command: "npm"; args: string[] };
    install: { command: "pm"; args: string[] };
    archive_argument: "pack_result[0].filename";
  };
}

/** Estimate a resolved install before destination writes. Source resolution may have prepared a temporary archive or remote tree. */
export async function buildExtensionInstallPlan(
  resolved: ResolvedInstallSource,
  destination: string,
  scope: "project" | "global",
  options?: ExtensionCopyPlanOptions,
): Promise<ExtensionInstallPlan> {
  const localStat = resolved.source.kind === "local" ? await fs.stat(resolved.source.absolute_path) : undefined;
  const sourceMode = resolved.source.kind === "local" ? localStat!.isDirectory() ? "directory" : "archive" : resolved.source.kind;
  const packageRoot = resolved.source_root ?? resolved.directory;
  const dependencies = sourceMode === "directory" ? await resolveDirectoryDependencyScope(packageRoot, resolved.directory, options) : undefined;
  const copy = await planExtensionDirectoryCopy(resolved.directory, destination, { ...options, skipDependencies: dependencies === undefined ? undefined : !dependencies.bundled });
  const plan: ExtensionInstallPlan = {
    source_mode: sourceMode,
    ...(sourceMode === "archive" ? { archive_bytes: localStat!.size } : {}),
    copy,
    ...skippedRuntimeDependencies(copy, dependencies),
  };
  if (sourceMode === "directory" && prefersPackedArchive(plan) && await pathExists(path.join(packageRoot, "package.json"))) {
    plan.packed_alternative = {
      cwd: packageRoot,
      pack: { command: "npm", args: ["pack", "--ignore-scripts", "--json"] },
      install: { command: "pm", args: ["package", "install", "<archive-filename>", `--${scope}`] },
      archive_argument: "pack_result[0].filename",
    };
  }
  if (sourceMode === "directory" && !copy.complete) throw incompleteSourceScanError(plan, scope);
  return plan;
}

/** Whether a directory snapshot is incomplete, large, holds development files or leaves out runtime dependencies. */
function prefersPackedArchive(plan: ExtensionInstallPlan): boolean {
  const { complete, development_entries, bytes } = plan.copy;
  return !complete || plan.archive_restores_dependencies === true || development_entries > 0 || bytes >= 16 * 1024 * 1024;
}

/**
 * Decide what a local directory install does with `node_modules`. Only a working directory holds a development tree: an
 * archive holds what npm packed, a repository what it tracks, and a retained rollback backup the dependencies that worked.
 */
async function resolveDirectoryDependencyScope(packageRoot: string, directory: string, options: ExtensionCopyPlanOptions | undefined): Promise<DependencyScope> {
  return options?.skipDependencies === false || isInstallBackup(await fs.realpath(directory)) ? { bundled: true, runtime: [], restorable: false } : await readPackageDependencyScope(packageRoot, directory);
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
  /** The whole tree is copied. */
  bundled: boolean;
  /** Declared runtime dependencies whose installed tree is left out. */
  runtime: string[];
  /** An archive install would install all of them. */
  restorable: boolean;
}

/** Whether a directory lies in the backup an install retains when it cannot restore the previous copy. */
function isInstallBackup(directory: string): boolean {
  return path.resolve(directory).split(path.sep).some((segment) => segment.startsWith(".pm-extension-install-backup-"));
}

/** Join the dependency declarations of the package root and of an extension directory with its own manifest. */
async function readPackageDependencyScope(packageRoot: string, directory: string): Promise<DependencyScope> {
  const scopes = await Promise.all([...new Set([packageRoot, directory].map((entry) => path.resolve(entry)))].map(readManifestDependencies));
  const copiesDependencies = await pathExists(path.join(directory, "node_modules"));
  return {
    bundled: scopes.some((scope) => scope.bundled),
    // Without an installed tree there is nothing to leave out.
    runtime: copiesDependencies ? [...new Set(scopes.flatMap((scope) => scope.runtime))] : [],
    // An archive install reads the root manifest only, installs no peers, and copies only the extension directory.
    restorable: scopes.length === 1 && scopes[0]!.peers.length === 0,
  };
}

/** Read whether one manifest bundles its dependencies, and which runtime ones an archive install would install. */
async function readManifestDependencies(packageRoot: string): Promise<{ bundled: boolean; runtime: string[]; peers: string[] }> {
  const raw = await readFileIfExists(path.join(packageRoot, "package.json"));
  let manifest: Record<string, unknown> = {};
  try {
    manifest = { ...JSON.parse(raw ?? "{}") as Record<string, unknown> };
  } catch {
    // A malformed manifest declares nothing; the installer reports it where it needs the manifest.
  }
  const bundle = manifest.bundleDependencies ?? manifest.bundledDependencies;
  return {
    bundled: bundle === true || (Array.isArray(bundle) && bundle.length > 0),
    runtime: [manifest.dependencies, manifest.optionalDependencies, manifest.peerDependencies].flatMap(manifestKeys).filter((name) => name !== PM_CLI_PACKAGE_NAME),
    peers: manifestKeys(manifest.peerDependencies).filter((name) => name !== PM_CLI_PACKAGE_NAME),
  };
}

/** Name the runtime dependencies a directory copy leaves out; an in-place install copies nothing and leaves none out. */
function skippedRuntimeDependencies(copy: ExtensionCopyPlan, dependencies: DependencyScope | undefined): Pick<ExtensionInstallPlan, "skipped_dependencies" | "archive_restores_dependencies"> {
  if (dependencies === undefined || dependencies.bundled || dependencies.runtime.length === 0 || copy.copy_scope === "in_place") return {};
  return { skipped_dependencies: dependencies.runtime, archive_restores_dependencies: dependencies.restorable };
}

/** Warn about declared runtime dependencies a directory install left out, naming the manifest change that ships them. */
export function describeSkippedDependencies(plan: ExtensionInstallPlan | undefined): string[] {
  if (plan?.skipped_dependencies === undefined) return [];
  return [`extension_dependencies_not_copied:${plan.skipped_dependencies.join(",")}: a directory install leaves out node_modules; declare bundleDependencies to copy it${plan.archive_restores_dependencies === true ? ", or pack the package with npm pack --ignore-scripts and install the archive, which installs them" : ""}.`];
}

/** Inspect one directory tree without copying files, executing code, following symlinks, or collecting an unbounded path list. */
export async function planExtensionDirectoryCopy(
  sourceDirectory: string,
  destinationDirectory: string,
  options: ExtensionCopyPlanOptions = {},
): Promise<ExtensionCopyPlan> {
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
  const plan: ExtensionCopyPlan = {
    copy_scope: scope, source_directory: source, destination_directory: destination,
    files: 0, bytes: 0, directories: 0, symlinks: 0, other_entries: 0,
    scanned_entries: 0, excluded_entries: 0, development_entries: 0,
    complete: true, stop_reason: "complete", max_entries: maxEntries, max_depth: maxDepth,
    skips_dependencies: scope !== "in_place" && (skipDependencies ?? scope === "nested_filtered_snapshot"), largest_directories: [],
  };
  if (scope === "in_place") return plan;
  const topLevel = new Map<string, number>();
  await scanExtensionCopyDirectory(source, 0, plan, signal, topLevel);
  plan.largest_directories = [...topLevel].sort((left, right) => right[1] - left[1]).slice(0, 3).map(([directoryPath, entries]) => ({ path: directoryPath, entries }));
  return plan;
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
      continue;
    }
    const segments = path.relative(plan.source_directory, candidate).split(path.sep);
    if (segments.some((segment) => DEVELOPMENT_DIRECTORIES.has(segment))) plan.development_entries += 1;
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
