/**
 * @module sdk/governance/gc
 *
 * Implements the pm gc command surface and its agent-facing runtime behavior.
 */
import { assertInitializedTracker } from "../environment/tracker-preflight.js";
import fs from "node:fs/promises";
import path from "node:path";
import { runCheckpointGc } from "../../core/checkpoint/checkpoint-gc.js";
import { runWorkspaceTransactionGc } from "../workspace-transaction-gc.js";
import {
  runActiveOnIndexHooks,
  runActiveOnReadHooks,
  runActiveOnWriteHooks,
} from "../../core/extensions/index.js";
import { isFileMissingError, pathExists } from "../../core/fs/fs-utils.js";
import { runLockGc } from "../../core/lock/lock-gc.js";
import { resolveAuthor } from "../../core/shared/author.js";
import { EXIT_CODE } from "../../core/shared/constants.js";
import type { GlobalOptions } from "../../core/shared/command-types.js";
import { PmCliError } from "../../core/shared/errors.js";
import { nowIso } from "../../core/shared/time.js";
import { findIndexBuildFiles, isRedirectedRuntimeDirectory } from "../../core/store/index-build-leftovers.js";
import {resolvePmRoot } from "../../core/store/paths.js";
import { readSettings } from "../../core/store/settings.js";

const GC_SCOPE_VALUES = [
  "index",
  "embeddings",
  "runtime",
  "locks",
  "checkpoints",
  "transactions",
] as const;
type GcScope = (typeof GC_SCOPE_VALUES)[number];
const WORKSPACE_SNAPSHOT_TEMP_RETENTION_MS = 24 * 60 * 60 * 1_000;

interface GcTarget {
  scope: GcScope;
  relativePath: string;
  kind: "file" | "directory";
}

const GC_TARGETS: readonly GcTarget[] = [
  {
    scope: "index",
    relativePath: "index/manifest.json",
    kind: "file",
  },
  {
    scope: "embeddings",
    relativePath: "search/embeddings.jsonl",
    kind: "file",
  },
  {
    scope: "embeddings",
    relativePath: "search/vectorization-status.json",
    kind: "file",
  },
  {
    scope: "embeddings",
    relativePath: "search/lancedb",
    kind: "directory",
  },
  {
    // Removing embeddings invalidates the whole semantic index, so the queued
    // background-refresh work is also meaningless: a worker draining a stale
    // queue against an empty ledger would rebuild a partial, inconsistent index
    // (only the queued items vectorized). Clear the queue and its gate so the
    // next mutation re-seeds from a clean slate. See core/search/background-refresh.ts.
    scope: "embeddings",
    relativePath: "search/pending-refresh.json",
    kind: "file",
  },
  {
    scope: "embeddings",
    relativePath: "search/pending-refresh.gate.lock",
    kind: "directory",
  },
  {
    scope: "runtime",
    relativePath: "runtime/test-runs",
    kind: "directory",
  },
  {
    scope: "runtime",
    relativePath: "runtime/history-drift-cache.json",
    kind: "file",
  },
  {
    // What a strict history check verified before (pm-29ymfn); the next one replays every stream in full.
    scope: "runtime",
    relativePath: "runtime/history-verification-receipts.json",
    kind: "file",
  },
  {
    // Derived stream bounds for bounded activity reads (GH-1664); the next
    // activity or context read rebuilds them.
    scope: "runtime",
    relativePath: "runtime/history-stream-summary.json",
    kind: "file",
  },
  {
    // Digests of unchanged streams for event pages (GH-1967); the next page hashes every stream once.
    scope: "runtime",
    relativePath: "runtime/history-stream-digests.json",
    kind: "file",
  },
] as const;

/** Documents the gc command options payload exchanged by command, SDK, and package integrations. */
export interface GcCommandOptions {
  /** Value that configures or reports dry run for this contract. */
  dryRun?: boolean;
  /** Value that configures or reports scope for this contract. */
  scope?: string[];
}

/** Documents the gc locks summary payload exchanged by command, SDK, and package integrations. */
export interface GcLocksSummary {
  /** Value that configures or reports scanned for this contract. */
  scanned: number;
  /** Value that configures or reports removed for this contract. */
  removed: number;
  /** Value that configures or reports retained for this contract. */
  retained: number;
}

/** Documents the gc checkpoints summary payload exchanged by command, SDK, and package integrations. */
export interface GcCheckpointsSummary {
  /** Value that configures or reports scanned for this contract. */
  scanned: number;
  /** Value that configures or reports removed for this contract. */
  removed: number;
  /** Value that configures or reports retained for this contract. */
  retained: number;
  /** Value that configures or reports retention days for this contract. */
  retention_days: number;
}

/** Documents the gc transactions summary payload exchanged by command, SDK, and package integrations. */
export interface GcTransactionsSummary {
  /** Value that configures or reports scanned for this contract. */
  scanned: number;
  /** Value that configures or reports removed for this contract. */
  removed: number;
  /** Value that configures or reports retained for this contract. */
  retained: number;
  /** Value that configures or reports retention days for this contract. */
  retention_days: number;
}

/** Documents the gc result payload exchanged by command, SDK, and package integrations. */
export interface GcResult {
  /** Whether the operation completed without a blocking failure. */
  ok: boolean;
  /** Value that configures or reports dry run for this contract. */
  dry_run: boolean;
  /** Value that configures or reports scope for this contract. */
  scope: GcScope[];
  /** Value that configures or reports removed for this contract. */
  removed: string[];
  /** Value that configures or reports retained for this contract. */
  retained: string[];
  /** Value that configures or reports warnings for this contract. */
  warnings: string[];
  /** Value that configures or reports guidance for this contract. */
  guidance: string[];
  /** Present only when the locks scope was selected. Summarizes the stale-lock sweep. */
  locks?: GcLocksSummary;
  /** Present only when the checkpoints scope was selected. Summarizes the rollback-checkpoint sweep. */
  checkpoints?: GcCheckpointsSummary;
  /** Present only when the transactions scope was selected. Summarizes the workspace-transaction journal sweep. */
  transactions?: GcTransactionsSummary;
  /** ISO 8601 timestamp recording when generated occurred. */
  generated_at: string;
}

async function removeCacheFile(
  pmRoot: string,
  target: GcTarget,
  dryRun: boolean,
): Promise<{ removed: boolean; redirected?: true; warnings: string[] }> {
  const relativePath = target.relativePath;
  const absolutePath = path.join(pmRoot, relativePath);
  const warnings = await runActiveOnReadHooks({
    path: absolutePath,
    scope: "project",
  });
  // Checked after the hook and right before removal, so a runtime/ redirected
  // since gc began (by a hook or a concurrent migration) is never followed.
  if (target.scope === "runtime" && (await isRedirectedRuntimeDirectory(pmRoot))) {
    return { removed: false, redirected: true, warnings };
  }
  try {
    // Never follow a link: a cache target that is one (even circular or
    // dangling) is retained with a warning instead of aborting gc.
    const stats = await fs.lstat(absolutePath);
    if (target.kind === "file" && !stats.isFile()) {
      return {
        removed: false,
        warnings: [...warnings, `not_a_file:${relativePath}`],
      };
    }
    if (target.kind === "directory" && !stats.isDirectory()) {
      return {
        removed: false,
        warnings: [...warnings, `not_a_directory:${relativePath}`],
      };
    }
    if (dryRun) {
      return {
        removed: true,
        warnings,
      };
    }
    if (target.kind === "file") {
      await fs.unlink(absolutePath);
    } else {
      await fs.rm(absolutePath, { recursive: true, force: true });
    }
    const writeWarnings = await runActiveOnWriteHooks({
      path: absolutePath,
      scope: "project",
      op: "gc:remove",
    });
    return {
      removed: true,
      warnings: [...warnings, ...writeWarnings],
    };
  } catch (error: unknown) {
    if (isFileMissingError(error)) {
      return {
        removed: false,
        warnings,
      };
    }
    throw error;
  }
}

/**
 * Remove the selected path-based targets. A runtime/ that is a link or
 * junction leads out of the tracker, so nothing under it is removed, whichever
 * target names it, and the workspace snapshot temp sweep is skipped too.
 */
async function removePathTargets(
  pmRoot: string,
  scopes: readonly string[],
  dryRun: boolean,
): Promise<{ removed: string[]; retained: string[]; warnings: string[] }> {
  const removed: string[] = [];
  const retained: string[] = [];
  const warnings: string[] = [];
  let runtimeRedirected = false;
  for (const target of GC_TARGETS.filter((candidate) => scopes.includes(candidate.scope))) {
    if (target.scope === "runtime" && runtimeRedirected) {
      retained.push(target.relativePath);
      continue;
    }
    const result = await removeCacheFile(pmRoot, target, dryRun);
    runtimeRedirected ||= result.redirected === true;
    (result.removed ? removed : retained).push(target.relativePath);
    warnings.push(...result.warnings);
  }
  // Re-checked once more, since the last target's hooks ran after its check.
  if (scopes.includes("runtime") && !runtimeRedirected) runtimeRedirected = await isRedirectedRuntimeDirectory(pmRoot);
  if (runtimeRedirected) {
    warnings.push("redirected_runtime_directory:runtime");
  } else if (scopes.includes("runtime")) {
    for (const sweep of [sweepIndexBuilds, sweepWorkspaceSnapshotTemps]) {
      const result = await sweep(pmRoot, dryRun);
      removed.push(...result.removed);
      retained.push(...result.retained);
      warnings.push(...result.warnings);
      // Hooks run in a sweep as well, and one of them may have redirected the folder.
      if (await isRedirectedRuntimeDirectory(pmRoot)) {
        warnings.push("redirected_runtime_directory:runtime");
        break;
      }
    }
  }
  return { removed, retained, warnings };
}

/** Remove the temporary databases of index builds whose process was stopped, and keep those of a build that runs. */
async function sweepIndexBuilds(
  pmRoot: string,
  dryRun: boolean,
): Promise<{ removed: string[]; retained: string[]; warnings: string[] }> {
  const { abandoned, active } = await findIndexBuildFiles(pmRoot);
  const removed: string[] = [];
  const retained: string[] = [];
  const warnings: string[] = [];
  for (const name of active) {
    warnings.push(...(await runActiveOnReadHooks({ path: path.join(pmRoot, "runtime", name), scope: "project" })));
    retained.push(`runtime/${name}`);
  }
  for (const name of abandoned) {
    const target: GcTarget = { scope: "runtime", relativePath: `runtime/${name}`, kind: "file" };
    const result = await removeCacheFile(pmRoot, target, dryRun);
    (result.removed ? removed : retained).push(target.relativePath);
    warnings.push(...result.warnings);
  }
  return { removed, retained, warnings };
}

async function sweepWorkspaceSnapshotTemps(
  pmRoot: string,
  dryRun: boolean,
): Promise<{ removed: string[]; retained: string[]; warnings: string[] }> {
  const roots = [
    {
      relativePath: "runtime/workspace-snapshots/objects",
      prefix: ".create-",
    },
    {
      relativePath: "runtime/workspace-snapshots/refs",
      prefix: ".ref-",
    },
  ] as const;
  const removed: string[] = [];
  const retained: string[] = [];
  const warnings: string[] = [];
  const staleBefore = Date.now() - WORKSPACE_SNAPSHOT_TEMP_RETENTION_MS;
  for (const root of roots) {
    const absoluteRoot = path.join(pmRoot, root.relativePath);
    if (!(await pathExists(absoluteRoot))) {
      continue;
    }
    const names = (await fs.readdir(absoluteRoot))
      .filter((name) => name.startsWith(root.prefix))
      .sort();
    for (const name of names) {
      const relativePath = path.posix.join(root.relativePath, name);
      const absolutePath = path.join(absoluteRoot, name);
      warnings.push(
        ...(await runActiveOnReadHooks({
          path: absolutePath,
          scope: "project",
        })),
      );
      const stats = await fs.stat(absolutePath).catch((error: unknown) => {
        if (isFileMissingError(error)) {
          return undefined;
        }
        throw error;
      });
      if (!stats) {
        continue;
      }
      if (stats.mtimeMs > staleBefore) {
        retained.push(relativePath);
        continue;
      }
      removed.push(relativePath);
      if (dryRun) {
        continue;
      }
      await fs.rm(absolutePath, { recursive: true, force: true });
      warnings.push(
        ...(await runActiveOnWriteHooks({
          path: absolutePath,
          scope: "project",
          op: "gc:workspace_snapshot_temp_remove",
        })),
      );
    }
  }
  return { removed, retained, warnings };
}

function parseScopes(raw: string[] | undefined): GcScope[] {
  if (!raw || raw.length === 0) {
    return [...GC_SCOPE_VALUES];
  }
  const tokens = raw
    .flatMap((entry) => entry.split(","))
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
  if (tokens.length === 0) {
    throw new PmCliError(
      `--scope requires at least one value (${GC_SCOPE_VALUES.join(",")})`,
      EXIT_CODE.USAGE,
    );
  }
  const resolved = new Set<GcScope>();
  for (const token of tokens) {
    if (!(GC_SCOPE_VALUES as readonly string[]).includes(token)) {
      throw new PmCliError(
        `Invalid --scope value "${token}". Expected one or more of: ${GC_SCOPE_VALUES.join(", ")}`,
        EXIT_CODE.USAGE,
      );
    }
    resolved.add(token as GcScope);
  }
  return GC_SCOPE_VALUES.filter((scope) => resolved.has(scope));
}

/** What the next command has to do again after a cache below `runtime/` was removed. */
const RUNTIME_CACHE_GUIDANCE: ReadonlyArray<readonly [file: string, guidance: string]> = [
  ["runtime/history-drift-cache.json", 'History drift cache was removed; the next "pm health" run performs a full history-drift re-scan.'],
  ["runtime/history-verification-receipts.json", 'History verification receipts were removed; the next "pm validate --check-history-drift" replays every stream in full.'],
  ["runtime/history-stream-summary.json", 'History stream summary was removed; the next "pm activity" or "pm context" read parses every history stream once to rebuild it.'],
  ["runtime/history-stream-digests.json", 'History stream digests were removed; the next process that reads "pm events" hashes every history stream once.'],
];

function buildGcGuidance(params: {
  dryRun: boolean;
  scopes: GcScope[];
  removed: string[];
}): string[] {
  const guidance: string[] = [];
  if (params.dryRun) {
    guidance.push("Dry-run preview only: no cache artifacts were deleted.");
  }
  const searchScopeSelected =
    params.scopes.includes("index") || params.scopes.includes("embeddings");
  const searchArtifactsAffected = params.removed.some(
    (entry) =>
      entry === "index/manifest.json" ||
      entry === "search/embeddings.jsonl" ||
      entry === "search/vectorization-status.json" ||
      entry === "search/lancedb" ||
      entry === "search/pending-refresh.json" ||
      entry === "search/pending-refresh.gate.lock",
  );
  if (searchScopeSelected && searchArtifactsAffected) {
    guidance.push(
      'Search artifacts were removed; the semantic index (including any queued background refresh) is invalidated. Run "pm install search-advanced --project" if reindex is unavailable, then "pm reindex --mode keyword" (and "--mode semantic" when semantic search is enabled) before search-heavy workflows.',
    );
  }
  guidance.push(...RUNTIME_CACHE_GUIDANCE.filter(([file]) => params.removed.includes(file)).map(([, text]) => text));
  if (
    !params.dryRun &&
    params.removed.some((entry) => entry.startsWith("checkpoints/"))
  ) {
    guidance.push(
      'Aged rollback checkpoints were removed; their "pm update-many"/"pm close-many --rollback" windows are no longer recoverable.',
    );
  }
  if (
    !params.dryRun &&
    params.removed.some((entry) => entry.startsWith("transactions/"))
  ) {
    guidance.push(
      "Aged terminal workspace-transaction journals were removed; replaying those transactionIds re-executes their idempotent steps instead of short-circuiting.",
    );
  }
  return guidance;
}

/** Implements run gc for the public runtime surface of this module. */
export async function runGc(
  global: GlobalOptions,
  options: GcCommandOptions = {},
): Promise<GcResult> {
  const pmRoot = resolvePmRoot(process.cwd(), global.path);
  await assertInitializedTracker(pmRoot);

  const settings = await readSettings(pmRoot);
  const dryRun = options.dryRun === true;
  const scopes = parseScopes(options.scope);
  const { removed, retained, warnings } = await removePathTargets(pmRoot, scopes, dryRun);

  // The locks scope is not a path-based GC_TARGET: it sweeps the locks/ directory
  // and removes only locks whose own embedded ttl has expired (crashed-process
  // debris), retaining active and unparseable locks. See core/lock/lock-gc.ts.
  let locksSummary: GcLocksSummary | undefined;
  if (scopes.includes("locks")) {
    const lockResult = await runLockGc(pmRoot, {
      dryRun,
      hooks: {
        onRead: (lockPath) =>
          runActiveOnReadHooks({ path: lockPath, scope: "project" }),
        onWrite: (lockPath) =>
          runActiveOnWriteHooks({
            path: lockPath,
            scope: "project",
            op: "gc:lock_remove",
          }),
      },
    });
    removed.push(...lockResult.removed);
    retained.push(...lockResult.retained);
    warnings.push(...lockResult.warnings);
    locksSummary = {
      scanned: lockResult.scanned,
      removed: lockResult.removed.length,
      retained: lockResult.retained.length,
    };
  }

  // The checkpoints scope is also not a path-based GC_TARGET: it sweeps
  // checkpoints/ and removes only rollback checkpoints older than the configured
  // checkpoints.retention_days, retaining active and unparseable files. See
  // core/checkpoint/checkpoint-gc.ts.
  // The transactions scope sweeps transactions/sdk/ and removes only terminal
  // (committed/compensated) workspace-transaction journals older than the
  // shared recovery-receipt retention, retaining in-flight and unparseable
  // journals, and every journal while a transaction runs. See
  // sdk/workspace-transaction-gc.ts.
  let transactionsSummary: GcTransactionsSummary | undefined;
  if (scopes.includes("transactions")) {
    const retentionDays = settings.checkpoints.retention_days;
    const transactionResult = await runWorkspaceTransactionGc(pmRoot, {
      dryRun,
      retentionDays,
      author: resolveAuthor(undefined, settings.author_default),
      hooks: {
        onRead: (journalPath) =>
          runActiveOnReadHooks({ path: journalPath, scope: "project" }),
        onWrite: (journalPath) =>
          runActiveOnWriteHooks({
            path: journalPath,
            scope: "project",
            op: "gc:transaction_journal_remove",
          }),
      },
    });
    removed.push(...transactionResult.removed);
    retained.push(...transactionResult.retained);
    warnings.push(...transactionResult.warnings);
    transactionsSummary = {
      scanned: transactionResult.scanned,
      removed: transactionResult.removed.length,
      retained: transactionResult.retained.length,
      retention_days: retentionDays,
    };
  }

  let checkpointsSummary: GcCheckpointsSummary | undefined;
  if (scopes.includes("checkpoints")) {
    const retentionDays = settings.checkpoints.retention_days;
    const checkpointResult = await runCheckpointGc(pmRoot, {
      dryRun,
      retentionDays,
      hooks: {
        onRead: (checkpointPath) =>
          runActiveOnReadHooks({ path: checkpointPath, scope: "project" }),
        onWrite: (checkpointPath) =>
          runActiveOnWriteHooks({
            path: checkpointPath,
            scope: "project",
            op: "gc:checkpoint_remove",
          }),
      },
    });
    removed.push(...checkpointResult.removed);
    retained.push(...checkpointResult.retained);
    warnings.push(...checkpointResult.warnings);
    checkpointsSummary = {
      scanned: checkpointResult.scanned,
      removed: checkpointResult.removed.length,
      retained: checkpointResult.retained.length,
      retention_days: retentionDays,
    };
  }

  warnings.push(
    ...(await runActiveOnIndexHooks({
      mode: dryRun ? "gc:dry-run" : "gc",
      total_items: GC_TARGETS.filter((target) => scopes.includes(target.scope)).length,
    })),
  );
  const guidance = buildGcGuidance({
    dryRun,
    scopes,
    removed,
  });

  return {
    ok: warnings.length === 0,
    dry_run: dryRun,
    scope: scopes,
    removed,
    retained,
    warnings,
    ...(locksSummary ? { locks: locksSummary } : {}),
    ...(checkpointsSummary ? { checkpoints: checkpointsSummary } : {}),
    ...(transactionsSummary ? { transactions: transactionsSummary } : {}),
    guidance,
    generated_at: nowIso(),
  };
}
