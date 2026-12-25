/**
 * @module sdk/merge/install
 *
 * Installs the tracker's git merge configuration into a repository: a fenced
 * `.gitattributes` block mapping every mergeable tracker artifact class to a
 * pm merge driver, plus the local `git config` driver definitions that make
 * those attributes effective. Idempotent and re-runnable; schema type
 * mutations refresh the fenced block automatically once it is installed.
 */
import { assertInitializedTracker } from "../environment/tracker-preflight.js";
import { isFileMissingError, readFileIfExists, writeFileAtomic } from "../../core/fs/fs-utils.js";
import { access, lstat, readFile, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { pathExists } from "../../core/fs/fs-utils.js";
import { resolveItemTypeRegistry } from "../../core/item/type-registry.js";
import { acquireLock } from "../../core/lock/lock.js";
import { resolvePmPackageRootFromModule } from "../../core/packages/root.js";
import { EXIT_CODE } from "../../core/shared/constants.js";
import type { GlobalOptions } from "../../core/shared/command-types.js";
import { PmCliError } from "../../core/shared/errors.js";
import { resolveAuthor } from "../../core/shared/author.js";
import { nowIso } from "../../core/shared/time.js";
import { resolveNamedFolder, resolvePmRoot } from "../../core/store/paths.js";
import {
  readSettings,
  resolveGovernanceKnobs,
} from "../../core/store/settings.js";
import { isPathOutsideRoot } from "../workspace.js";
import { resolveSourceContextWritePolicy } from "../environment/source-context.js";

import {
  gitWorkspaceEnvironment,
  resolveMergeDriverConfigScope,
  stripGitPathTerminator,
  writeMergeDriverGitConfig,
} from "./worktree-config.js";
import { discoverProjectRuntimeVersionPins } from "../environment/project-runtime-compatibility.js";

const execFileAsync = promisify(execFile);

/** Opening marker for the pm-owned merge-driver `.gitattributes` block. */
export const PM_GITATTRIBUTES_START = "# pm-cli:merge-drivers:start";
/** Closing marker for the pm-owned merge-driver `.gitattributes` block. */
export const PM_GITATTRIBUTES_END = "# pm-cli:merge-drivers:end";
/** Opening marker for the versioned fence that older releases leave untouched. */
export const PM_GITATTRIBUTES_V2_START = "# pm-cli:merge-drivers:v2:start";
/** Closing marker for the versioned fence that older releases leave untouched. */
export const PM_GITATTRIBUTES_V2_END = "# pm-cli:merge-drivers:v2:end";

const MERGE_FENCE_LOCK_ID = "merge-fence";
const MERGE_ATTRIBUTES_LOCK_ID = "merge-attributes";

/**
 * Quote one argument for the shell used by Git merge-driver configuration.
 *
 * Git executes configured driver strings through a shell even when the
 * original `pm merge install` process was launched directly. Single-quoting
 * both the Node executable and bundled CLI path prevents spaces or shell
 * metacharacters in either installation path from changing the command.
 */
function quoteMergeDriverArgument(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

/** Resolve a version-matched Bun target, excluding known disposable bunx copies. Filesystem and process failures propagate so the candidate loop can try another launcher. */
async function resolveMatchingBunLauncher(
  candidate: string,
  version: string,
): Promise<string | undefined> {
  const resolvedCandidate = await realpath(candidate);
  if (/(?:^|[\\/])bun-node-[^\\/]+[\\/]bun(?:\.exe)?$/iu.test(resolvedCandidate)) {
    return undefined;
  }
  const { stdout } = await execFileAsync(candidate, ["--version"], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 10_000,
  });
  return stdout.trim() === version ? resolvedCandidate : undefined;
}

/** Preserve a durable absolute runtime launcher across later Git merges.
 * Bun package runners may expose their source binary through npm_execpath even
 * when execPath is a temporary bunx copy. A directly invoked Bun binary is
 * also usable when absent from PATH. Reject known bunx temporary copies and
 * require every candidate to match the live Bun version.
 */
async function resolveMergeDriverCliCommand(): Promise<string> {
  const packageRoot = resolvePmPackageRootFromModule(import.meta.url, [
    "../../..",
  ]);
  let executable = process.execPath;
  let bunLauncherFound = false;
  const runtimeIdentity = await realpath(process.execPath);
  const bunVersion = (process.versions as Record<string, string | undefined>).bun;
  const pathCandidates = (process.env.PATH ?? "")
    .split(path.delimiter)
    .filter((directory) => path.isAbsolute(directory))
    .map((directory) =>
      path.join(
        directory,
        bunVersion === undefined
          ? path.basename(process.execPath)
          : process.platform === "win32" ? "bun.exe" : "bun",
      ),
    );
  const candidates =
    bunVersion === undefined
      ? pathCandidates
      : [process.env.npm_execpath ?? "", ...pathCandidates, runtimeIdentity].filter(
          (candidate) =>
            path.isAbsolute(candidate) &&
            /^(?:bun|bun\.exe)$/iu.test(path.basename(candidate)),
        );
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK);
      if (bunVersion !== undefined) {
        const launcher = await resolveMatchingBunLauncher(candidate, bunVersion);
        if (launcher !== undefined) {
          executable = launcher;
          bunLauncherFound = true;
          break;
        }
        continue;
      }
      if (
        candidate !== runtimeIdentity &&
        (await realpath(candidate)) === runtimeIdentity
      ) {
        executable = candidate;
        break;
      }
    } catch {
      // Missing, inaccessible, or dangling PATH entries cannot be launchers.
    }
  }
  if (bunVersion !== undefined && !bunLauncherFound) {
    throw new PmCliError(
      "Cannot install Bun merge drivers without a durable executable matching the current Bun version.",
      EXIT_CODE.DEPENDENCY_FAILED,
      {
        code: "merge_bun_launcher_unavailable",
        why: "The current Bun process may be a temporary bunx launcher that Git cannot reuse after this command exits.",
        nextSteps: [
          "Run with a durable version-matched Bun executable, expose one on an absolute PATH entry, or invoke pm through a Bun runner that publishes an absolute npm_execpath.",
          "Retry pm merge install, then check pm health --strict-exit before merging branches.",
        ],
      },
    );
  }
  return `${quoteMergeDriverArgument(executable)} ${quoteMergeDriverArgument(path.join(packageRoot, "dist", "cli.js"))}`;
}

const MERGE_DRIVER_DEFINITIONS = [
  {
    key: "pm-item-toon",
    name: "pm field-aware TOON item document merge",
    artifact: "item",
    itemPath: "%P",
  },
  {
    key: "pm-item-markdown",
    name: "pm field-aware JSON-markdown item document merge",
    artifact: "item",
    itemPath: "%P",
  },
  {
    key: "pm-history",
    name: "pm append-only history stream merge",
    artifact: "history",
    itemPath: undefined,
  },
  {
    key: "pm-relationship",
    name: "pm append-only relationship event store merge",
    artifact: "relationship",
    itemPath: undefined,
  },
  {
    key: "pm-json",
    name: "pm key-level JSON config merge",
    artifact: "json",
    itemPath: undefined,
  },
] as const;

/** Control whether merge installation writes the fence and clone-local drivers or only previews the same configuration. */
export interface MergeInstallOptions {
  /** Preview the `.gitattributes` and `git config` changes without writing anything. */
  dryRun?: boolean;
  /** Explicitly install an owned merge-aware pre-commit hook for authenticated lossless settlement. */
  preCommitHook?: boolean;
}

/** Installation or preview evidence identifying the selected workspace, fence coverage, and exact Git driver commands. */
export interface MergeInstallResult {
  /** Whether the installation completed (or, for dry runs, would complete) without errors. */
  ok: boolean;
  /** Whether this run was a preview only. */
  dry_run: boolean;
  /** Canonical filesystem identity of the repository root the merge configuration was installed into. */
  workspace_root: string;
  /** Canonical filesystem identity of the tracker root covered by the merge configuration. */
  pm_root?: string;
  /** `.gitattributes` reconciliation outcome. */
  gitattributes: {
    path: string;
    changed: boolean;
    patterns: string[];
    /** Stable schema source used to derive committed item-folder mappings. */
    schema_scope: "project";
  };
  /** Local `git config` merge-driver definitions applied (or previewed). */
  git_config: Array<{ key: string; value: string }>;
  /** Explicitly requested clone-local hook; omitted by the default hook-free installation. */
  settlement_hook?: { path: string; changed: boolean };
  /** Guidance for completing the multi-branch workflow setup. */
  guidance: string[];
  /** ISO 8601 timestamp recording when generated occurred. */
  generated_at: string;
}

/** Resolved tracker and workspace selection for one merge-install invocation. */
export interface MergeInstallContextResolution {
  /** Tracker root selected without performing filesystem writes. */
  pm_root: string;
  /** Starting path used to discover the enclosing Git workspace. */
  workspace_start: string;
  /** Whether complete inherited source coordinates were present. */
  source_coordinates_available: boolean;
  /** Whether inherited source coordinates were selected. */
  source_context_selected: boolean;
  /** Source-coordinate write policy active for the invocation. */
  source_policy: ReturnType<typeof resolveSourceContextWritePolicy>;
}

/** Resolve explicit, inherited-source, and current-workspace precedence without I/O. */
export function resolveMergeInstallContext(options: {
  cwd: string;
  explicitPath?: string;
  dryRun: boolean;
  environment: Readonly<Record<string, string | undefined>>;
}): MergeInstallContextResolution {
  const { explicitPath } = options;
  const sourceWorkspaceRoot =
    options.environment.PM_SOURCE_WORKSPACE_ROOT?.trim();
  const sourcePmRoot = options.environment.PM_SOURCE_PM_PATH?.trim();
  const sourcePolicy = resolveSourceContextWritePolicy(options.environment);
  const sourceCoordinatesAvailable = Boolean(
    sourceWorkspaceRoot && sourcePmRoot,
  );
  const sourceContextSelected =
    explicitPath === undefined &&
    sourceCoordinatesAvailable &&
    (options.dryRun || sourcePolicy.source_writes_allowed);
  if (explicitPath !== undefined) {
    const pmRoot = resolvePmRoot(options.cwd, explicitPath);
    return {
      pm_root: pmRoot,
      workspace_start: pmRoot,
      source_coordinates_available: sourceCoordinatesAvailable,
      source_context_selected: false,
      source_policy: sourcePolicy,
    };
  }
  if (sourceContextSelected) {
    return {
      // The source tracker is exactly the folder named, never one below it. Both coordinates share the process directory.
      pm_root: resolveNamedFolder(process.cwd(), options.environment.PM_SOURCE_PM_PATH as string),
      workspace_start: path.resolve(sourceWorkspaceRoot as string),
      source_coordinates_available: true,
      source_context_selected: true,
      source_policy: sourcePolicy,
    };
  }
  return {
    pm_root: sourceCoordinatesAvailable
      ? resolvePmRoot(options.cwd, ".agents/pm")
      : resolvePmRoot(options.cwd),
    workspace_start: options.cwd,
    source_coordinates_available: sourceCoordinatesAvailable,
    source_context_selected: false,
    source_policy: sourcePolicy,
  };
}

/** Result of auditing clone-local driver definitions behind a committed fence. */
export interface MergeDriverConfigurationAuditResult {
  /** Whether every required driver definition exactly matches this installation. */
  status: "ok" | "missing" | "drift";
  /** Required Git configuration keys that are absent. */
  missing_keys: string[];
  /** Driver keys whose configured commands do not match the installed CLI. */
  drifted_keys: string[];
}

/** Resolve the enclosing Git worktree root or return null outside Git. */
export async function findGitWorkspaceRoot(
  cwd: string,
): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["rev-parse", "--show-toplevel"],
      {
        cwd,
        env: gitWorkspaceEnvironment(),
        encoding: "utf8",
        windowsHide: true,
        timeout: 10_000,
      },
    );
    // Strip only Git's line terminator: a worktree directory name may end in whitespace.
    return await realpath(stripGitPathTerminator(stdout));
  } catch {
    return null;
  }
}

/** Require a discoverable Git worktree before any merge configuration is planned or written. */
async function resolveGitWorkspaceRoot(cwd: string): Promise<string> {
  const workspaceRoot = await findGitWorkspaceRoot(cwd);
  if (workspaceRoot === null) {
    throw new PmCliError(
      "pm merge install requires a git repository (merge drivers are git configuration).",
      EXIT_CODE.USAGE,
    );
  }
  return workspaceRoot;
}

/** Express a repository-relative path with portable Git attribute separators. */
function toPosixRelative(fromPath: string, toPath: string): string {
  return path.relative(fromPath, toPath).split(path.sep).join("/");
}

/** Escape literal path components without disabling the installer-owned recursive and extension globs. */
function literalGitAttributePath(value: string): string {
  return value.replace(/[\\*?[\]!]/gu, "\\$&");
}

/** Encode one Git attributes pattern with C-style quoting so whitespace, backslashes, and quotation marks remain part of the repository path instead of being parsed as attribute separators. */
function quoteGitAttributePattern(value: string): string {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

/** Parse the installer's shell-quoted argument and escaped apostrophes, returning null for an incomplete or differently quoted token. */
function readSingleQuotedArgument(
  command: string,
  offset: number,
): { value: string; nextOffset: number } | null {
  if (command[offset] !== "'") {
    return null;
  }
  let value = "";
  for (let index = offset + 1; index < command.length; index += 1) {
    if (command.startsWith(`'"'"'`, index)) {
      value += "'";
      index += 4;
      continue;
    }
    if (command[index] === "'") {
      return { value, nextOffset: index + 1 };
    }
    value += command[index];
  }
  return null;
}

/** Reject version-pin drift and sibling-worktree runtimes while accepting independent installations. */
async function isMergeDriverWorkspaceCompatible(
  packageRoot: string,
  workspaceRoot: string,
  version: unknown,
): Promise<boolean> {
  const exactPins = discoverProjectRuntimeVersionPins(workspaceRoot).filter(
    (pin) => pin.constraint === "exact",
  );
  if (exactPins.some((pin) => pin.version !== version)) return false;
  const driverWorkspace = await findGitWorkspaceRoot(packageRoot);
  if (
    driverWorkspace !== null &&
    driverWorkspace !== (await realpath(workspaceRoot))
  ) {
    const commonDirectories = await Promise.all(
      [driverWorkspace, workspaceRoot].map(async (cwd) => {
        const result = await execFileAsync(
          "git",
          ["rev-parse", "--path-format=absolute", "--git-common-dir"],
          { cwd, env: gitWorkspaceEnvironment(), timeout: 10_000 },
        );
        return realpath(result.stdout.trim());
      }),
    );
    if (commonDirectories[0] === commonDirectories[1]) return false;
  }
  return true;
}

/** Validate executable paths, the pm package identity, exact pins and worktree ownership without executing the configured driver. */
async function isPortableMergeDriverCommand(
  configured: string,
  expectedSuffix: string,
  workspaceRoot: string,
): Promise<boolean> {
  const nodeArgument = readSingleQuotedArgument(configured, 0);
  if (nodeArgument === null || configured[nodeArgument.nextOffset] !== " ") {
    return false;
  }
  const cliArgument = readSingleQuotedArgument(
    configured,
    nodeArgument.nextOffset + 1,
  );
  if (
    cliArgument === null ||
    configured.slice(cliArgument.nextOffset) !== expectedSuffix ||
    !/^(?:node|bun)(?:\.exe)?$/iu.test(path.basename(nodeArgument.value)) ||
    path.basename(cliArgument.value) !== "cli.js" ||
    path.basename(path.dirname(cliArgument.value)) !== "dist"
  ) {
    return false;
  }
  if (
    !(await pathExists(nodeArgument.value)) ||
    !(await pathExists(cliArgument.value))
  ) {
    return false;
  }
  try {
    const packageRoot = path.dirname(path.dirname(cliArgument.value));
    const manifest = JSON.parse(
      await readFile(path.join(packageRoot, "package.json"), "utf8"),
    ) as {
      name?: unknown;
      bin?: string | Record<string, unknown> | null;
      version?: unknown;
    };
    const pmBin =
      typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.pm;
    if (
      !(await isMergeDriverWorkspaceCompatible(
        packageRoot,
        workspaceRoot,
        manifest.version,
      ))
    )
      return false;
    return manifest.name === "@unbrained/pm-cli" && pmBin === "dist/cli.js";
  } catch {
    return false;
  }
}

/**
 * Build the complete fenced `.gitattributes` pattern list for a tracker rooted
 * at `trackerRelativeRoot` (git-root-relative POSIX path, empty when the
 * tracker root IS the git root). This is the single coverage contract shared
 * by `pm merge install` (which writes the fence) and the validate
 * merge-fence-drift detection (which compares the committed fence against the
 * active schema's type folders), so schema-added custom types can never
 * silently diverge from the installed fence without a warning.
 */
export function buildMergeAttributePatterns(
  trackerRelativeRoot: string,
  typeFolders: string[],
): string[] {
  const prefix =
    trackerRelativeRoot.length > 0 ? `${literalGitAttributePath(trackerRelativeRoot)}/` : "";
  // Package-owned types can register folders at runtime, and a branch can
  // contain their items before the receiving branch has installed the package.
  // Fence every tracker TOON/Markdown item first; the explicit per-type rows
  // below remain useful diagnostics for registry drift and override nothing.
  const patterns: string[] = [
    `${quoteGitAttributePattern(`${prefix}**/*.toon`)} merge=pm-item-toon`,
    `${quoteGitAttributePattern(`${prefix}**/*.md`)} merge=pm-item-markdown`,
  ];
  for (const folder of typeFolders) {
    const literalFolder = literalGitAttributePath(folder);
    patterns.push(
      `${quoteGitAttributePattern(`${prefix}${literalFolder}/*.toon`)} merge=pm-item-toon`,
    );
    patterns.push(
      `${quoteGitAttributePattern(`${prefix}${literalFolder}/*.md`)} merge=pm-item-markdown`,
    );
  }
  // RelationshipEventStore deliberately accepts a caller-chosen relativePath
  // anywhere below the tracker root. Cover all tracker JSONL first, then let
  // the more-specific history rule below override it. This keeps custom event
  // stores protected without guessing package-owned paths.
  patterns.push(
    `${quoteGitAttributePattern(`${prefix}**/*.jsonl`)} merge=pm-relationship`,
  );
  patterns.push(
    `${quoteGitAttributePattern(`${prefix}history/*.jsonl`)} merge=pm-history`,
  );
  patterns.push(
    `${quoteGitAttributePattern(`${prefix}settings.json`)} merge=pm-json`,
  );
  patterns.push(
    `${quoteGitAttributePattern(`${prefix}**/*.json`)} merge=pm-json`,
  );
  // Extensions are package assets, not tracker item streams. The broad
  // fallback patterns above intentionally protect unknown contributed item
  // folders. Use Git's built-in driver for package assets: unsetting merge
  // selects binary conflict behavior even for ordinary source text.
  patterns.push(`${quoteGitAttributePattern(`${prefix}extensions/**`)} merge=text`);
  // The managed extension inventory is tracker state rather than package
  // content, so restore its structured JSON driver after the asset exclusion.
  patterns.push(
    `${quoteGitAttributePattern(`${prefix}extensions/.managed-extensions.json`)} merge=pm-json`,
  );
  return patterns;
}

/** Locate every managed fence so one tracker can be updated without erasing its siblings. */
function managedMergeBlocks(content: string): Array<{
  start: number;
  end: number;
  lines: string[];
  closed: boolean;
}> {
  const blocks: Array<{
    start: number;
    end: number;
    lines: string[];
    closed: boolean;
  }> = [];
  let cursor = 0;
  while (cursor < content.length) {
    const legacyStart = content.indexOf(PM_GITATTRIBUTES_START, cursor);
    const versionedStart = content.indexOf(PM_GITATTRIBUTES_V2_START, cursor);
    const start =
      legacyStart === -1
        ? versionedStart
        : versionedStart === -1
          ? legacyStart
          : Math.min(legacyStart, versionedStart);
    if (start === -1) break;
    const versioned = start === versionedStart;
    const startMarker = versioned
      ? PM_GITATTRIBUTES_V2_START
      : PM_GITATTRIBUTES_START;
    const endMarker = versioned
      ? PM_GITATTRIBUTES_V2_END
      : PM_GITATTRIBUTES_END;
    const closing = content.indexOf(endMarker, start + startMarker.length);
    const end = closing === -1 ? content.length : closing + endMarker.length;
    blocks.push({
      start,
      end,
      closed: closing !== -1,
      lines: content
        .slice(start + startMarker.length, closing === -1 ? end : closing)
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
    });
    cursor = end;
  }
  return blocks;
}

/** Match exact generated lines or a legacy direct type-folder row for this tracker. */
function blockBelongsToTracker(
  lines: string[],
  patterns: string[],
  trackerRelativeRoot: string,
): boolean {
  const ownedPatterns = new Set(patterns);
  const prefix = quoteGitAttributePattern(
    trackerRelativeRoot.length > 0 ? `${trackerRelativeRoot}/` : "",
  ).slice(0, -1);
  return lines.some((line) =>
    ownedPatterns.has(line) ||
    (line.startsWith(prefix) &&
      /^[^/]+\/\*\.(?:toon|md)" merge=pm-item-(?:toon|markdown)$/u.test(
        line.slice(prefix.length),
      )),
  );
}

/** Replace only this tracker's managed fence, preserving sibling fences and user attributes. Serialize writes in the Git directory; dry runs acquire no write lock and publish no file. */
async function reconcileGitattributesBlock(
  workspaceRoot: string,
  trackerRelativeRoot: string,
  patterns: string[],
  dryRun: boolean,
): Promise<{ path: string; changed: boolean }> {
  const gitattributesPath = path.join(workspaceRoot, ".gitattributes");
  // Every tracker in this worktree writes the same file. Serialize the whole
  // read/modify/write transaction through its Git directory, not a tracker lock.
  const gitDirectory = dryRun
    ? null
    : stripGitPathTerminator(
        (
          await execFileAsync("git", ["rev-parse", "--absolute-git-dir"], {
            cwd: workspaceRoot,
            env: gitWorkspaceEnvironment(),
            encoding: "utf8",
            windowsHide: true,
            timeout: 10_000,
          })
        ).stdout,
      );
  const releaseLock =
    gitDirectory === null
      ? null
      : await acquireLock(
          gitDirectory,
          MERGE_ATTRIBUTES_LOCK_ID,
          120,
          "merge-fence",
          false,
          true,
          5_000,
        );
  try {
    const current = (await readFileIfExists(gitattributesPath)) ?? "";
    const block = [
      PM_GITATTRIBUTES_V2_START,
      ...patterns,
      PM_GITATTRIBUTES_V2_END,
    ].join("\n");
    const blocks = managedMergeBlocks(current);
    const owned = blocks.filter((candidate) =>
      blockBelongsToTracker(candidate.lines, patterns, trackerRelativeRoot),
    );
    // A legacy fence with no directory-scoped patterns carries no tracker
    // owner. Never infer that a lone non-default tracker belongs to default.
    if (
      owned.length === 0 &&
      trackerRelativeRoot === ".agents/pm" &&
      blocks.length === 1 &&
      blocks[0].lines.every((line) => !line.includes("/"))
    ) {
      owned.push(blocks[0]);
    }
    let next: string;
    if (owned.length > 0) {
      const first = owned[0];
      next = current;
      for (const duplicate of owned.slice(1).reverse()) {
        next = `${next.slice(0, duplicate.start)}${next.slice(duplicate.end)}`;
      }
      next = `${next.slice(0, first.start)}${block}${next.slice(first.end)}`;
    } else {
      const prefix = current.trimEnd();
      next = `${prefix.length > 0 ? `${prefix}\n\n` : ""}${block}\n`;
    }
    // Git ignores a symlinked .gitattributes in the working tree, so a fence in
    // its target protects nothing: the atomic write replaces the link with a
    // regular file holding the target's lines and the block (GH-1759). An
    // unchanged block means the file exists, so lstat cannot miss it here.
    if (next === current && !(await lstat(gitattributesPath)).isSymbolicLink()) {
      return { path: gitattributesPath, changed: false };
    }
    if (!dryRun) {
      await writeFileAtomic(gitattributesPath, next);
    }
    return { path: gitattributesPath, changed: true };
  } finally {
    await releaseLock?.();
  }
}

/** Result of comparing the committed merge-fence block against the coverage the active schema requires. */
export interface MergeFenceAuditResult {
  /** Audit outcome: no fence installed (nothing to audit), fence matches, or fence drifted from the active schema/type folders. */
  status: "not_installed" | "ok" | "drift";
  /** `.gitattributes` file containing the fence, when one was found. */
  path?: string;
  /** Expected attribute lines absent from the committed fence (for example a schema-added type folder). */
  missing_patterns: string[];
  /** Committed fence lines no longer produced by the coverage contract (for example a removed type folder). */
  stale_patterns: string[];
  /** Stable schema source used to derive the expected committed fence. */
  schema_scope: "project";
}

/** Resolve merge-fence folders from built-ins plus persisted project schema only. */
export function resolveProjectMergeTypeFolders(
  settings: Awaited<ReturnType<typeof readSettings>>,
): string[] {
  const registry = resolveItemTypeRegistry(settings, null);
  return [...new Set(Object.values(registry.type_to_folder))].sort(
    (left, right) => left.localeCompare(right),
  );
}

/** Options for {@link auditMergeAttributeFence}. */
export interface MergeFenceAuditOptions {
  /**
   * Top level of the Git worktree that holds the tracker, as
   * {@link findGitWorkspaceRoot} reports it. Git never reads a
   * `.gitattributes` above its own top level, so the walk stops there
   * (GH-1759). Omit it to resolve the worktree from the tracker root; pass
   * `null` for a tracker outside any Git worktree, which keeps the bounded
   * filesystem walk.
   */
  gitWorkspaceRoot?: string | null;
}

/** Canonical path of a directory, or null when it cannot be resolved. */
async function realDirectory(directory: string): Promise<string | null> {
  try {
    return await realpath(directory);
  } catch {
    return null;
  }
}

/** Whether `directory` is `root` or below it, judged by native path components. */
function isWithinDirectory(root: string, directory: string): boolean {
  const relative = path.relative(root, directory);
  return relative === "" || (!path.isAbsolute(relative) && relative.split(path.sep)[0] !== "..");
}

/**
 * Read a working-tree `.gitattributes` the way Git does: only a regular
 * file, never through a symbolic link (Git stopped following in-tree
 * attribute symlinks in 2.32). Null when absent or not readable as one.
 */
async function readWorktreeAttributeFile(candidate: string): Promise<string | null> {
  try {
    return (await lstat(candidate)).isFile() ? await readFile(candidate, "utf8") : null;
  } catch {
    return null;
  }
}

/** Read any `.gitattributes` at a path, for a tracker outside Git. */
async function readAttributeFile(candidate: string): Promise<string | null> {
  try {
    return await readFile(candidate, "utf8");
  } catch {
    return null;
  }
}

/**
 * Where the fence walk runs. Inside a Git worktree it starts at the tracker's
 * canonical path and ends at the worktree's canonical top level, the only
 * directories whose attribute files Git consults for the tracker (GH-1759);
 * null when the tracker is not inside that worktree or cannot be resolved.
 * Outside Git it is the logical tracker path, with no top level.
 */
async function resolveFenceWalk(
  resolvedRoot: string,
  gitWorkspaceRoot: string | null | undefined,
): Promise<{ trackerRoot: string; topLevel: string | null } | null> {
  const requested = gitWorkspaceRoot === undefined ? await findGitWorkspaceRoot(resolvedRoot) : gitWorkspaceRoot;
  if (requested === null) return { trackerRoot: resolvedRoot, topLevel: null };
  const [trackerRoot, topLevel] = await Promise.all([realDirectory(resolvedRoot), realDirectory(requested)]);
  if (trackerRoot === null || topLevel === null || !isWithinDirectory(topLevel, trackerRoot)) return null;
  return { trackerRoot, topLevel };
}

/**
 * The nearest attribute file on the walk that holds a managed block. Inside
 * Git the walk ends at the top level however deep the tracker sits; outside
 * Git it stops after eight levels.
 */
async function findManagedFenceFile(walk: {
  trackerRoot: string;
  topLevel: string | null;
}): Promise<{ directory: string; content: string } | null> {
  const read = walk.topLevel === null ? readAttributeFile : readWorktreeAttributeFile;
  let directory = walk.trackerRoot;
  for (let depth = 0; walk.topLevel !== null || depth < 8; depth += 1) {
    const content = await read(path.join(directory, ".gitattributes"));
    if (content !== null && (content.includes(PM_GITATTRIBUTES_V2_START) || content.includes(PM_GITATTRIBUTES_START))) {
      return { directory, content };
    }
    const parent = path.dirname(directory);
    if (parent === directory || (walk.topLevel !== null && path.relative(walk.topLevel, directory) === "")) {
      return null;
    }
    directory = parent;
  }
  return null;
}

/**
 * Audit the committed `.gitattributes` merge fence against the coverage the
 * active schema requires, without touching git configuration. Inside a Git
 * worktree the fence file is discovered by walking the tracker's canonical
 * path up to the worktree's top level and reading only regular attribute
 * files, the files Git applies: a matching fence in an enclosing, different
 * repository, or one reached through a symlink, never counts (GH-1759).
 * Outside Git the walk is bounded at eight levels. A `drift` result means
 * items of some type folder (or a tracker JSONL store) would merge under
 * git's default text driver despite the fence being installed.
 */
export async function auditMergeAttributeFence(
  pmRoot: string,
  typeFolders: string[],
  options: MergeFenceAuditOptions = {},
): Promise<MergeFenceAuditResult> {
  const walk = await resolveFenceWalk(path.resolve(pmRoot), options.gitWorkspaceRoot);
  const fence = walk === null ? null : await findManagedFenceFile(walk);
  if (walk === null || fence === null) {
    return {
      status: "not_installed",
      missing_patterns: [],
      stale_patterns: [],
      schema_scope: "project",
    };
  }
  const fenceDirectory = fence.directory;
  const fenceContent = fence.content;
  const fencePath = path.join(fenceDirectory, ".gitattributes");
  const relativeRoot = toPosixRelative(fenceDirectory, walk.trackerRoot);
  const blocks = managedMergeBlocks(fenceContent);
  const expected = buildMergeAttributePatterns(relativeRoot, typeFolders);
  const owned = blocks.filter((block) =>
    blockBelongsToTracker(block.lines, expected, relativeRoot),
  );
  const committed = owned.flatMap((block) => (block.closed ? block.lines : []));
  const committedSet = new Set(committed);
  const expectedSet = new Set(expected);
  const missing = expected.filter((line) => !committedSet.has(line));
  const stale = committed.filter((line) => !expectedSet.has(line));
  return {
    status:
      owned.length !== 1 ||
      !owned[0].closed ||
      missing.length > 0 ||
      stale.length > 0
        ? "drift"
        : "ok",
    path: fencePath,
    missing_patterns: missing,
    stale_patterns: stale,
    schema_scope: "project",
  };
}

/** Audit the clone-local Git driver commands without executing a merge. */
export async function auditMergeDriverConfiguration(
  workspaceRoot: string,
): Promise<MergeDriverConfigurationAuditResult> {
  const missingKeys: string[] = [];
  const driftedKeys: string[] = [];
  for (const definition of MERGE_DRIVER_DEFINITIONS) {
    const key = `merge.${definition.key}.driver`;
    const expectedSuffix = ` merge driver ${definition.artifact} "%O" "%A" "%B"${definition.itemPath === undefined ? "" : ` --item-path ${definition.itemPath}`}`;
    try {
      const { stdout } = await execFileAsync("git", ["config", "--get", key], {
        cwd: workspaceRoot,
        env: gitWorkspaceEnvironment(),
        encoding: "utf8",
        windowsHide: true,
        timeout: 10_000,
      });
      const configured = stdout.trim();
      if (
        !(await isPortableMergeDriverCommand(
          configured,
          expectedSuffix,
          workspaceRoot,
        ))
      ) {
        driftedKeys.push(key);
      }
    } catch {
      missingKeys.push(key);
    }
  }
  return {
    status:
      missingKeys.length > 0
        ? "missing"
        : driftedKeys.length > 0
          ? "drift"
          : "ok",
    missing_keys: missingKeys,
    drifted_keys: driftedKeys,
  };
}

/** Outcome of an automatic merge-fence refresh attempted after a schema type mutation. */
export interface MergeFenceRefreshOutcome {
  /** What happened: the fence was rewritten, already matched, was never installed (actionable hint), or there is no git repository to configure. */
  status: "refreshed" | "unchanged" | "not_installed" | "no_git";
  /** `.gitattributes` path examined, when a git repository was found. */
  path?: string;
}

/**
 * Refresh the fenced `.gitattributes` merge-driver block after a schema type
 * mutation, but only when `pm merge install` already ran (the fence markers
 * are present). Without this, custom item types registered after install
 * would write items into folders with no merge attribute — silently
 * reintroducing the whole-file conflict class for exactly those items. Repos
 * that never installed the fence get a `not_installed` outcome so callers can
 * surface an actionable hint instead of mutating git configuration nobody
 * asked for.
 */
export async function refreshMergeAttributeFenceIfInstalled(
  pmRoot: string,
): Promise<MergeFenceRefreshOutcome> {
  let workspaceRoot: string;
  try {
    workspaceRoot = await resolveGitWorkspaceRoot(path.resolve(pmRoot));
  } catch {
    return { status: "no_git" };
  }
  const trackerRelativeRoot = toPosixRelative(
    workspaceRoot,
    path.resolve(pmRoot),
  );
  const lockSettings = await readSettings(pmRoot);
  const owner = resolveAuthor(undefined, lockSettings.author_default);
  const releaseLock = await acquireLock(
    pmRoot,
    MERGE_FENCE_LOCK_ID,
    lockSettings.locks.ttl_seconds,
    owner,
    false,
    resolveGovernanceKnobs(lockSettings).force_required_for_stale_lock,
    lockSettings.locks.wait_ms,
  );
  try {
    const gitattributesPath = path.join(workspaceRoot, ".gitattributes");
    let current: string;
    try {
      current = await readFile(gitattributesPath, "utf8");
    } catch (error: unknown) {
      if (
        error instanceof Error &&
        "code" in error &&
        isFileMissingError(error)
      ) {
        return { status: "not_installed", path: gitattributesPath };
      }
      throw error;
    }
    if (
      !current.includes(PM_GITATTRIBUTES_V2_START) &&
      !current.includes(PM_GITATTRIBUTES_START)
    ) {
      return { status: "not_installed", path: gitattributesPath };
    }
    // Re-read after acquiring the dedicated fence lock so every concurrent
    // refresher computes from the latest committed type registry.
    const settings = await readSettings(pmRoot);
    const typeFolders = resolveProjectMergeTypeFolders(settings);
    const outcome = await reconcileGitattributesBlock(
      workspaceRoot,
      trackerRelativeRoot,
      buildMergeAttributePatterns(trackerRelativeRoot, typeFolders),
      false,
    );
    return {
      status: outcome.changed ? "refreshed" : "unchanged",
      path: outcome.path,
    };
  } finally {
    await releaseLock();
  }
}

/**
 * Install (or preview) the repository merge configuration for tracker data:
 * writes the fenced merge-driver block into `.gitattributes` (committed and
 * shared with every branch) and defines the `merge.pm-*.driver` entries in the
 * repository-local git config (per-clone, so every collaborator runs this once
 * per checkout). Requires an initialized tracker and a git repository.
 */
export async function runMergeInstall(
  options: MergeInstallOptions,
  global: GlobalOptions,
): Promise<MergeInstallResult> {
  const context = resolveMergeInstallContext({
    cwd: process.cwd(),
    explicitPath: global.path,
    dryRun: options.dryRun === true,
    environment: process.env,
  });
  const pmRoot = context.pm_root;
  await assertInitializedTracker(pmRoot);
  const workspaceRoot = await resolveGitWorkspaceRoot(context.workspace_start);
  return installMergeFence({
    pmRoot,
    workspaceRoot,
    dryRun: options.dryRun === true,
    preCommitHook: options.preCommitHook === true,
  });
}

/** Serialize pm installers across a clone's worktrees, then re-read their selected configuration layer. Unchanged definitions require no Git write, so an unrelated writer cannot turn an idempotent install into a lock failure. */
async function installMergeDriverConfiguration(workspaceRoot: string, entries: Array<{ key: string; value: string }>): Promise<void> {
  const commonDirectory = (await execFileAsync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd: workspaceRoot, env: gitWorkspaceEnvironment(), timeout: 10_000,
  })).stdout.trim();
  const release = await acquireLock(commonDirectory, "merge-driver-config", 120, "merge-install", false, true, 5_000);
  try {
    const scope = await resolveMergeDriverConfigScope(workspaceRoot);
    let stdout: string;
    try {
      stdout = (await execFileAsync("git", ["config", scope, "--null", "--get-regexp", "."], {
        cwd: workspaceRoot, env: gitWorkspaceEnvironment(), timeout: 10_000,
      })).stdout;
    } catch (error: unknown) {
      if (typeof error !== "object" || error === null || !("code" in error) || error.code !== 1) throw error;
      stdout = "";
    }
    const current = new Map(stdout.split("\0").filter(Boolean).map((entry) => {
      const separator = entry.indexOf("\n");
      return [entry.slice(0, separator), entry.slice(separator + 1)];
    }));
    for (const entry of entries) {
      if (current.get(entry.key) !== entry.value) {
        await writeMergeDriverGitConfig(workspaceRoot, [scope, entry.key, entry.value]);
      }
    }
  } finally {
    await release();
  }
}

/**
 * Install merge safety for an initialized tracker without depending on the
 * caller's cwd or global CLI path resolution. This is the SDK primitive used
 * by fresh init and by the `pm merge install` adapter.
 */
export async function installMergeFence(options: {
  pmRoot: string;
  workspaceRoot: string;
  dryRun?: boolean;
  preCommitHook?: boolean;
}): Promise<MergeInstallResult> {
  const pmRoot = path.resolve(options.pmRoot);
  const workspaceRoot = path.resolve(options.workspaceRoot);
  const dryRun = options.dryRun === true;
  // Git for Windows may report a worktree through an 8.3 short path while
  // Node resolves the tracker through its long path. Compare filesystem
  // identities rather than those two equivalent spellings so a valid
  // in-repository tracker is not rejected as external.
  let canonicalPmRoot: string;
  let canonicalWorkspaceRoot: string;
  try {
    [canonicalPmRoot, canonicalWorkspaceRoot] = await Promise.all([
      realpath(pmRoot),
      realpath(workspaceRoot),
    ]);
  } catch (error: unknown) {
    throw new PmCliError(
      `Cannot resolve tracker root ${pmRoot} or workspace root ${workspaceRoot}: ${String(error)}`,
      EXIT_CODE.NOT_FOUND,
      {
        code: "merge_root_not_found",
        nextSteps: [
          "Initialize the tracker and ensure both paths are accessible.",
          'Retry "pm merge install" from the repository workspace.',
        ],
      },
    );
  }
  const trackerRelativeRoot = toPosixRelative(
    canonicalWorkspaceRoot,
    canonicalPmRoot,
  );
  if (isPathOutsideRoot(trackerRelativeRoot)) {
    throw new PmCliError(
      `Tracker root ${pmRoot} is outside the git repository ${workspaceRoot}; there is nothing to configure for this repository.`,
      EXIT_CODE.USAGE,
    );
  }

  const settings = await readSettings(canonicalPmRoot);
  const typeFolders = resolveProjectMergeTypeFolders(settings);
  const patterns = buildMergeAttributePatterns(
    trackerRelativeRoot,
    typeFolders,
  );
  const gitConfigEntries: Array<{ key: string; value: string }> = [];
  const cliCommand = await resolveMergeDriverCliCommand();
  const settlementHook = options.preCommitHook === true
    ? await import("./settlement-hook.js").then(async (hooks) => ({
        plan: await hooks.prepareMergeSettlementHook(canonicalWorkspaceRoot, `${cliCommand} --pm-path ${quoteMergeDriverArgument(trackerRelativeRoot || ".")}`),
        write: hooks.writeMergeSettlementHook,
      }))
    : undefined;
  for (const definition of MERGE_DRIVER_DEFINITIONS) {
    gitConfigEntries.push({
      key: `merge.${definition.key}.name`,
      value: definition.name,
    });
    gitConfigEntries.push({
      key: `merge.${definition.key}.driver`,
      value: `${cliCommand} merge driver ${definition.artifact} "%O" "%A" "%B"${definition.itemPath === undefined ? "" : ` --item-path ${definition.itemPath}`}`,
    });
  }
  if (!dryRun) {
    try {
      await installMergeDriverConfiguration(canonicalWorkspaceRoot, gitConfigEntries);
    } catch {
      throw new PmCliError(
        `Cannot install repository-local merge drivers in ${canonicalWorkspaceRoot}. Ensure the repository Git config is writable and no other Git process holds its lock, then retry.`,
        EXIT_CODE.DEPENDENCY_FAILED,
        {
          code: "merge_git_config_unwritable",
          why: "pm merge install must persist clone-local driver commands before publishing their shared .gitattributes mappings.",
          nextSteps: [
            "Make the repository Git config writable or wait for the process holding its lock to finish.",
            'Retry "pm merge install"; the operation is idempotent.',
            'Use "pm merge install --dry-run --json" when the workspace is intentionally read-only.',
          ],
        },
      );
    }
  }
  // Publish the shared attribute fence only after the clone-local commands are
  // usable. A read-only or locked Git config therefore cannot leave a newly
  // activated fence pointing at drivers that this clone has not installed.
  const gitattributes = await reconcileGitattributesBlock(
    canonicalWorkspaceRoot,
    trackerRelativeRoot,
    patterns,
    dryRun,
  );
  if (settlementHook !== undefined && !dryRun) await settlementHook.write(settlementHook.plan);

  return {
    ok: true,
    dry_run: dryRun,
    workspace_root: canonicalWorkspaceRoot,
    pm_root: canonicalPmRoot,
    gitattributes: {
      path: gitattributes.path,
      changed: gitattributes.changed,
      patterns,
      schema_scope: "project",
    },
    git_config: gitConfigEntries,
    ...(settlementHook === undefined ? {} : { settlement_hook: { path: settlementHook.plan.path, changed: settlementHook.plan.changed } }),
    guidance: [
      "Commit .gitattributes so every branch and collaborator shares the merge mapping.",
      'git config is per-clone: each collaborator (and each fresh worktree/clone) runs "pm merge install" once.',
      'After merging branches, run "pm merge reconcile --dry-run" to inspect the complete receipt and history repair, then apply "pm merge reconcile"; use --force only after explicitly accepting any discarded values.',
      "Custom item types registered later refresh this fence automatically (pm schema add-type/remove-type); rerun pm merge install only after out-of-band type-folder edits.",
    ],
    generated_at: nowIso(),
  };
}
