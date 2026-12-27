/**
 * @module sdk/history-compact
 *
 * Implements the pm history compact command surface and its agent-facing runtime behavior.
 */
import { itemRevisionConflictRowFields, type ItemRevisionConflictRowFields } from "./lifecycle/item-revision.js";
import fs from "node:fs/promises";
import { resolveHistoryHashAlgorithm } from "../core/history/digest.js";
import path from "node:path";
import {
  createHistoryEntry,
  hashHistoryStream,
  sealHistoryRecord,
  SUPPORTED_HISTORY_ITEM_HASH_VERSIONS,
} from "../core/history/history.js";
import {
  selectHistoryCompactBulkTargets,
  type HistoryCompactBulkCandidate,
  type HistoryCompactBulkSkipReason,
  type HistoryCompactScope,
} from "../core/history/history-compact-bulk.js";
import {
  cloneEmptyReplayDocument,
  replayHashVerificationCandidates,
  replayToItemDocument,
  toReplayDocument,
  verifyHistoryChainWithVersion,
  type ReplayDocument,
} from "../core/history/replay.js";
import { applyHistoryPatch } from "../core/history/projection.js";
import { historyVersionOffset } from "../core/history/version-address.js";
import { lifecycleClassifierFromStatusRegistry } from "../core/governance/metadata-coverage.js";
import { resolveRuntimeStatusRegistry } from "../core/schema/runtime-schema.js";
import { listAllItemMetadataLight } from "../core/store/item-store.js";
import { pathExists } from "../core/fs/fs-utils.js";
import {
  normalizeBulkIdsValue,
  parseBulkIdsText,
  type BulkIdsValue,
} from "../core/io/bulk-ids-input.js";
import { EXIT_CODE } from "../core/shared/constants.js";
import type { GlobalOptions } from "../core/shared/command-types.js";
import { PmCliError } from "../core/shared/errors.js";
import { nowIso } from "../core/shared/time.js";
import { runActiveOnReadHooks } from "../core/extensions/index.js";
import { readLocatedItem } from "../core/store/item-store.js";
import { readSettings } from "../core/store/settings.js";
import type { HistoryEntry } from "../types/index.js";
import { isJudgeableHistoryRecord, recordedPrefixActivity } from "./governance/stale-work.js";
import {
  resolveHistoryWorkspace,
  resolveHistorySubject,
} from "./history/subject.js";
import {
  runHistoryMaintenance,
  type HistoryMaintenanceSnapshot,
  type HistoryMaintenancePlan,
} from "./history/maintenance.js";

/** Documents the history compact command options payload exchanged by command, SDK, and package integrations. */
export interface HistoryCompactCommandOptions {
  /** Value that configures or reports before for this contract. */
  before?: string;
  /** Value that configures or reports dry run for this contract. */
  dryRun?: boolean;
  /** Value that configures or reports author for this contract. */
  author?: string;
  /** Human-readable explanation suitable for logs and agent-facing output. */
  message?: string;
  /** Value that configures or reports force for this contract. */
  force?: boolean;
}

type HistoryCompactBoundaryKind = "default" | "version" | "timestamp";

interface HistoryCompactBoundary {
  kind: HistoryCompactBoundaryKind;
  raw: string | null;
  compactCount: number;
  retainedCount: number;
}

interface HistoryCompactCurrentItem {
  loadedItem: Awaited<ReturnType<typeof readLocatedItem>> | null;
  currentItemRawBeforeLock: string | null;
  matchedChainBefore: boolean | null;
}

/** Documents the history compact result payload exchanged by command, SDK, and package integrations. */
export interface HistoryCompactResult {
  /** Stable identifier used to reference this record across commands and storage. */
  id: string;
  /** Value that configures or reports dry run for this contract. */
  dry_run: boolean;
  /** Value that configures or reports changed for this contract. */
  changed: boolean;
  /** Value that configures or reports compact boundary for this contract. */
  compact_boundary: {
    kind: HistoryCompactBoundaryKind;
    before: string | null;
    entries_compacted: number;
    entries_retained: number;
    first_retained_entry: number | null;
  };
  /** Value that configures or reports history for this contract. */
  history: {
    path: string;
    entries_scanned: number;
    entries_after: number;
    baseline_entry_added: boolean;
    audit_entry_added: boolean;
    verify_ok: boolean;
    verify_errors: string[];
  };
  /** Value that configures or reports item for this contract. */
  item: {
    exists: boolean;
    path: string | null;
    matched_chain_before: boolean | null;
  };
  /** Value that configures or reports warnings for this contract. */
  warnings: string[];
  /** ISO 8601 timestamp recording when generated occurred. */
  generated_at: string;
}

/** Translate a durable version or timestamp boundary into physical compacted and retained counts. */
function parseBeforeBoundary(
  before: string | undefined,
  entries: HistoryEntry[],
): HistoryCompactBoundary {
  if (before === undefined) {
    return {
      kind: "default",
      raw: null,
      compactCount: entries.length,
      retainedCount: 0,
    };
  }

  const raw = before.trim();
  if (raw.length === 0) {
    throw new PmCliError(
      "history-compact --before requires a non-empty value.",
      EXIT_CODE.USAGE,
    );
  }

  if (/^\d+$/.test(raw)) {
    const version = Number.parseInt(raw, 10);
    const offset = historyVersionOffset(entries);
    if (
      !Number.isSafeInteger(version) ||
      version < offset + 1 ||
      version > offset + entries.length + 1
    ) {
      throw new PmCliError(
        `history-compact --before version must be between ${offset + 1} and ${offset + entries.length + 1}.`,
        EXIT_CODE.USAGE,
      );
    }
    const compactCount = version - offset - 1;
    return {
      kind: "version",
      raw,
      compactCount,
      retainedCount: entries.length - compactCount,
    };
  }

  const beforeTs = Date.parse(raw);
  if (!Number.isFinite(beforeTs)) {
    throw new PmCliError(
      `Invalid history-compact --before value "${before}". Use a version number or ISO timestamp.`,
      EXIT_CODE.USAGE,
    );
  }

  let compactCount = 0;
  for (const [index, entry] of entries.entries()) {
    const entryTs = Date.parse(entry.ts);
    if (!Number.isFinite(entryTs)) {
      throw new PmCliError(
        `History for this item contains invalid timestamp at entry ${index + 1}.`,
        EXIT_CODE.GENERIC_FAILURE,
      );
    }
    if (entryTs >= beforeTs) {
      break;
    }
    compactCount += 1;
  }

  return {
    kind: "timestamp",
    raw,
    compactCount,
    retainedCount: entries.length - compactCount,
  };
}

/** Fold the already verified stream once, capturing its compaction checkpoint. */
function replayHistoryAndResolveCheckpoint(
  entries: HistoryEntry[],
  compactCount: number,
): {
  checkpoint: ReplayDocument;
  finalReplay: ReplayDocument;
} {
  let replay = cloneEmptyReplayDocument();
  let checkpoint = cloneEmptyReplayDocument();
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    replay = applyHistoryPatch(replay, entry.patch, index + 1, entry.op);
    if (index + 1 === compactCount) {
      checkpoint = structuredClone(replay);
    }
  }
  return {
    checkpoint,
    finalReplay: replay,
  };
}

/** Snapshot the live item and compare it with the stream's supported historical hash surfaces. */
function describeHistoryCompactCurrentItem(
  loadedItem: HistoryMaintenanceSnapshot["loadedItem"],
  historyEntries: HistoryEntry[],
): HistoryCompactCurrentItem {
  if (!loadedItem) {
    return {
      loadedItem: null,
      currentItemRawBeforeLock: null,
      matchedChainBefore: null,
    };
  }
  const lastEntry = historyEntries[historyEntries.length - 1]!;
  return {
    loadedItem,
    currentItemRawBeforeLock: loadedItem.raw,
    matchedChainBefore: SUPPORTED_HISTORY_ITEM_HASH_VERSIONS.some(
      (version) =>
        (lastEntry.item_hash_version === undefined ||
          lastEntry.item_hash_version === version) &&
        replayHashVerificationCandidates(
          toReplayDocument(loadedItem.document),
          version,
          resolveHistoryHashAlgorithm(lastEntry.hash_algorithm),
        ).includes(lastEntry.after_hash),
    ),
  };
}

/** Describe the applied boundary in the durable compaction audit marker. */
function buildHistoryCompactMessage(
  options: HistoryCompactCommandOptions,
  boundary: HistoryCompactBoundary,
): string {
  if (
    typeof options.message === "string" &&
    options.message.trim().length > 0
  ) {
    return options.message;
  }
  if (boundary.raw === null) {
    return `history-compact compacted full stream (${boundary.compactCount} entr${
      boundary.compactCount === 1 ? "y" : "ies"
    }).`;
  }
  return `history-compact compacted ${boundary.compactCount} entr${
    boundary.compactCount === 1 ? "y" : "ies"
  } before ${boundary.raw}.`;
}

/** Identify the checkpoint boundary retained by the synthetic baseline record. */
function buildHistoryCompactBaselineMessage(
  boundary: HistoryCompactBoundary,
): string {
  if (boundary.raw === null) {
    return `history-compact baseline snapshot after compacting ${boundary.compactCount} entr${
      boundary.compactCount === 1 ? "y" : "ies"
    }.`;
  }
  return `history-compact baseline snapshot before ${boundary.raw}.`;
}

/**
 * Refuse before any write when a record the compaction would prune is not
 * judgeable, for every boundary kind (the timestamp boundary already refuses
 * an unparseable timestamp while it scans): an unparseable timestamp, a
 * malformed record shape, or a prior baseline whose compaction receipt is
 * malformed. Pruning it would launder the damage: the new baseline records
 * only the remaining valid activity, so a stale-claim takeover that fails
 * closed on the damaged record would accept the compacted stream (GH-1336).
 */
function assertPrunedRecordsJudgeable(entries: readonly HistoryEntry[], compactCount: number): void {
  const index = entries.slice(0, compactCount).findIndex((entry) => !isJudgeableHistoryRecord(entry));
  if (index === -1) return;
  const damage = Number.isFinite(Date.parse(entries[index]!.ts))
    ? "a malformed record or compaction receipt"
    : "invalid timestamp";
  throw new PmCliError(`History for this item contains ${damage} at entry ${index + 1}.`, EXIT_CODE.GENERIC_FAILURE);
}

/** Replace the pruned prefix with a durable-addressed checkpoint while retaining original records and hash semantics. */
/**
 * A checkpoint must be a reconstructable state: never a version between an
 * unrecorded change and the bridge that names it (GH-1715), whose replayed
 * state lacks that change.
 */
/**
 * Timestamp guidance around a bridged segment. A cutoff compacts the leading
 * records older than it, so a later cutoff must pass every timestamp through
 * the bridge, however they are ordered. Only a timestamp cutoff reaches this,
 * and its scan already parsed the leading records, so the latest is finite.
 */
function timestampBoundaryGuidance(
  entries: HistoryEntry[],
  segment: { start: number; end: number },
): [string, string, string] {
  const earliest = entries[segment.start]!.ts;
  const times = entries.slice(0, segment.end + 1).map((entry) => Date.parse(entry.ts));
  // A later cutoff would scan a timestamp that does not parse and fail, so only the earlier one is offered.
  if (!times.every(Number.isFinite)) {
    return [
      "that boundary",
      `Choose a --before timestamp at or before "${earliest}".`,
      `Run pm history-compact <id> --before "${earliest}".`,
    ];
  }
  // A fold, not a spread, so a long stream cannot exceed the argument limit.
  const latest = new Date(times.reduce((max, time) => Math.max(max, time), Number.NEGATIVE_INFINITY)).toISOString();
  return [
    "that boundary",
    `Choose a --before timestamp at or before "${earliest}", or after "${latest}".`,
    `Run pm history-compact <id> --before "${earliest}", or with a timestamp after "${latest}".`,
  ];
}

function assertReconstructableCompactBoundary(entries: HistoryEntry[], compactCount: number): void {
  const checkpoint = compactCount - 1;
  const segment = (verifyHistoryChainWithVersion(entries).bridged_segments ?? []).find(
    ({ start, end }) => start <= checkpoint && checkpoint < end,
  );
  if (segment === undefined) return;
  // Report durable versions: physical index i is version offset + i + 1. A
  // legacy checkpoint without a trustworthy offset gets timestamps instead.
  const offset = historyVersionOffset(entries, true);
  const [checkpointName, required, nextStep] =
    offset === null
      ? timestampBoundaryGuidance(entries, segment)
      : [
          `version ${offset + compactCount}`,
          `Choose --before ${offset + segment.start + 1} or lower, or --before ${offset + segment.end + 2} or higher.`,
          `Run pm history-compact <id> --before ${offset + segment.start + 1} or --before ${offset + segment.end + 2}.`,
        ];
  throw new PmCliError(
    `history-compact cannot checkpoint ${checkpointName}: it lies inside a bridged segment whose states cannot be reconstructed.`,
    EXIT_CODE.USAGE,
    { code: "history_compact_boundary_bridged", required, nextSteps: [nextStep] },
  );
}

function buildHistoryCompactEntries(params: {
  historyEntries: HistoryEntry[];
  boundary: HistoryCompactBoundary;
  changed: boolean;
  dryRun: boolean;
  author: string;
  options: HistoryCompactCommandOptions;
}): {
  rewrittenEntries: HistoryEntry[];
  baselineEntryAdded: boolean;
  auditEntryAdded: boolean;
} {
  if (!params.changed) {
    return {
      rewrittenEntries: params.historyEntries,
      baselineEntryAdded: false,
      auditEntryAdded: false,
    };
  }
  assertReconstructableCompactBoundary(params.historyEntries, params.boundary.compactCount);
  const { checkpoint, finalReplay } = replayHistoryAndResolveCheckpoint(
    params.historyEntries,
    params.boundary.compactCount,
  );
  const retained = params.historyEntries.slice(
    params.boundary.compactCount,
  );
  const offset = historyVersionOffset(params.historyEntries, true);
  const checkpointEntry = params.historyEntries[params.boundary.compactCount - 1]!;
  const baselineEntry = createHistoryEntry({
    hashAlgorithm: resolveHistoryHashAlgorithm(checkpointEntry.hash_algorithm),
    nowIso: params.historyEntries[params.boundary.compactCount - 1]!.ts,
    author: params.author,
    op: "history_compact_baseline",
    before: replayToItemDocument(cloneEmptyReplayDocument()),
    after: replayToItemDocument(checkpoint),
    message: buildHistoryCompactBaselineMessage(params.boundary),
    context: {
      history_compaction: {
        contract_version: 1,
        version_offset:
          offset === null
            ? null
            : offset + params.boundary.compactCount - 1,
        checkpoint_timestamp_semantics: "last_compacted_entry",
        // The newest substantive entry among the pruned records (null when none), so a stale-work
        // clock reading this baseline never counts maintenance, even across repeated compactions.
        last_activity_at: recordedPrefixActivity(params.historyEntries.slice(0, params.boundary.compactCount)),
        pruned_entry_count: params.boundary.compactCount,
        pruned_stream_digest: hashHistoryStream(
          params.historyEntries.slice(0, params.boundary.compactCount),
        ),
        retained_proof: "stream_digest_and_checkpoint",
        limitation:
          "individual_pruned_entries_require_pre_compaction_stream",
      },
    },
  });
  // Preserve the checkpoint's epoch and semantic hash variant. Do not introduce
  // an explicit epoch into an unversioned stream: it would pin later legacy reads.
  const rewrittenEntries = [
    sealHistoryRecord({
      ...baselineEntry,
      before_hash: replayHashVerificationCandidates(
        cloneEmptyReplayDocument(),
        checkpointEntry.item_hash_version as 1 | 2 | 3 ?? 1,
        resolveHistoryHashAlgorithm(checkpointEntry.hash_algorithm),
      )[0],
      after_hash: checkpointEntry.after_hash,
      item_hash_version: checkpointEntry.item_hash_version,
      // A checkpoint taken at a version re-anchored across an unrecorded change keeps refusing it.
      ...(checkpointEntry.replay_inexact === true ? { replay_inexact: true as const } : {}),
    }),
    ...retained,
  ];
  if (!params.dryRun) {
    rewrittenEntries.push(
      createHistoryEntry({
        nowIso: nowIso(),
        author: params.author,
        op: "history_compact",
        before: replayToItemDocument(finalReplay),
        after: replayToItemDocument(finalReplay),
        message: buildHistoryCompactMessage(
          params.options,
          params.boundary,
        ),
      }),
    );
  }
  return {
    rewrittenEntries,
    baselineEntryAdded: true,
    auditEntryAdded: !params.dryRun,
  };
}

/** Implements run history compact for the public runtime surface of this module. */
export function runHistoryCompact(
  id: string,
  options: HistoryCompactCommandOptions,
  global: GlobalOptions,
): Promise<HistoryCompactResult> {
  return compactHistory(id, options, global);
}

/** Compact one stream. A sweep spares the ones that an unfinished transaction needs, forced or not. */
async function compactHistory(
  id: string,
  options: HistoryCompactCommandOptions,
  global: GlobalOptions,
  sparesTransactions = false,
): Promise<HistoryCompactResult> {
  const { pmRoot, settings, typeRegistry } = await resolveHistoryWorkspace(
    global.path,
  );
  const subject = await resolveHistorySubject(
    pmRoot,
    id,
    settings,
    typeRegistry.type_to_folder,
  );
  return runHistoryMaintenance({
    pmRoot,
    subject,
    settings,
    typeRegistry,
    operation: "history-compact",
    options,
    sparesTransactions,
    /** Derive the checkpoint plan from the transaction's single input snapshot. */
    transform: (snapshot) =>
      buildHistoryCompactPlan(subject, options, snapshot),
  });
}

/** Plan checkpoint preservation without duplicating snapshot or transaction ownership. */
function buildHistoryCompactPlan(
  subject: Awaited<ReturnType<typeof resolveHistorySubject>>,
  options: HistoryCompactCommandOptions,
  snapshot: HistoryMaintenanceSnapshot,
): HistoryMaintenancePlan<HistoryCompactResult> {
  const historyPath = subject.historyPath;
  const historyEntries = snapshot.entries;
  const chainVerification = snapshot.verification;
  if (!chainVerification.ok) {
    throw new PmCliError(
      `history-compact requires a valid history chain (${chainVerification.errors.join(", ")}). Run pm history-repair ${subject.id} first.`,
      EXIT_CODE.CONFLICT,
    );
  }

  const boundary = parseBeforeBoundary(options.before, historyEntries);
  assertPrunedRecordsJudgeable(historyEntries, boundary.compactCount);
  const changed = boundary.compactCount > 0;
  const dryRun = Boolean(options.dryRun);
  const author = snapshot.author;
  const warnings: string[] = [];
  if (!changed) {
    warnings.push("history_compact_noop_before_boundary");
  }

  const currentItem = describeHistoryCompactCurrentItem(
    snapshot.loadedItem,
    historyEntries,
  );
  if (currentItem.matchedChainBefore === false) {
    warnings.push("history_compact_item_chain_mismatch");
  }

  const { rewrittenEntries, baselineEntryAdded, auditEntryAdded } =
    buildHistoryCompactEntries({
      historyEntries,
      boundary,
      changed,
      dryRun,
      author,
      options,
    });

  const offset = historyVersionOffset(historyEntries, true);
  const firstRetainedEntry =
    boundary.retainedCount > 0 && offset !== null
      ? offset + boundary.compactCount + 1
      : null;
  return {
    changed,
    rewrittenEntries,
    /** Preserve compaction's public receipt using the verified rewrite outcome. */
    report: ({
      verification: rewrittenVerify,
      warnings: writeWarnings,
    }) => ({
      id: subject.id,
      dry_run: dryRun,
      changed,
      compact_boundary: {
        kind: boundary.kind,
        before: boundary.raw,
        entries_compacted: boundary.compactCount,
        entries_retained: boundary.retainedCount,
        first_retained_entry: firstRetainedEntry,
      },
      history: {
        path: historyPath,
        entries_scanned: historyEntries.length,
        entries_after: rewrittenEntries.length,
        baseline_entry_added: baselineEntryAdded,
        audit_entry_added: auditEntryAdded,
        verify_ok: rewrittenVerify.ok,
        verify_errors: rewrittenVerify.errors,
      },
      item: {
        exists: subject.located !== null,
        path: subject.located?.itemPath ?? null,
        matched_chain_before: currentItem.matchedChainBefore,
      },
      warnings: [...new Set([...warnings, ...writeWarnings])].sort(
        (left, right) => left.localeCompare(right),
      ),
      generated_at: nowIso(),
    }),
  };
}

/** Default entry floor below which a stream is treated as already compact. */
export const HISTORY_COMPACT_BULK_DEFAULT_MIN_ENTRIES = 3;

/** Documents the bulk history compact command options payload exchanged by command, SDK, and package integrations. */
export interface HistoryCompactBulkCommandOptions {
  /** Value that configures or reports ids for this contract. */
  ids?: BulkIdsValue;
  /** Value that configures or reports scope for this contract. */
  scope?: HistoryCompactScope;
  /** Value that configures or reports all over for this contract. */
  allOver?: number;
  /** Value that configures or reports min entries for this contract. */
  minEntries?: number;
  /** Value that configures or reports dry run for this contract. */
  dryRun?: boolean;
  /** Value that configures or reports author for this contract. */
  author?: string;
  /** Human-readable explanation suitable for logs and agent-facing output. */
  message?: string;
  /** Value that configures or reports force for this contract. */
  force?: boolean;
}

type NormalizedHistoryCompactBulkCommandOptions =
  HistoryCompactBulkCommandOptions & { ids?: string[] };

/** Reject unsafe numeric selectors and normalize bulk IDs before workspace discovery. */
function normalizeHistoryCompactBulkOptions(
  options: HistoryCompactBulkCommandOptions,
): NormalizedHistoryCompactBulkCommandOptions {
  for (const key of ["allOver", "minEntries"] as const) {
    const value = options[key];
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
      throw new PmCliError(
        `history-compact ${key} must be a non-negative safe integer.`,
        EXIT_CODE.USAGE,
      );
    }
  }
  const normalizedIdsText = normalizeBulkIdsValue(options.ids);
  if (options.ids !== undefined && normalizedIdsText === "") {
    throw new PmCliError(
      "history-compact ids requires at least one valid item ID.",
      EXIT_CODE.USAGE,
      {
        code: "bulk_ids_input_empty",
        required:
          "Provide one or more string or finite numeric IDs; non-finite and unsupported selector values are rejected.",
      },
    );
  }
  return {
    ...options,
    ids:
      normalizedIdsText === undefined
        ? undefined
        : parseBulkIdsText(normalizedIdsText),
  };
}

/** Per-item outcome row in a bulk compaction pass. */
export interface HistoryCompactBulkItemResult extends ItemRevisionConflictRowFields {
  /** Stable identifier used to reference this record across commands and storage. */
  id: string;
  /** Value that configures or reports outcome for this contract. */
  outcome: "compacted" | "skipped" | "errored";
  /** Value that configures or reports entries before for this contract. */
  entries_before: number;
  /** Value that configures or reports entries after for this contract. */
  entries_after: number | null;
  /** Value that configures or reports skip reason for this contract. */
  skip_reason: HistoryCompactBulkSkipReason | null;
  /** The unfinished transactions that keep the stream as it is, for a stream skipped as `unfinished_transaction`. */
  transaction_ids?: string[];
  /** Value that configures or reports changed for this contract. */
  changed: boolean;
  /** Value that configures or reports error for this contract. */
  error: string | null;
}

/** Documents the bulk history compact result payload exchanged by command, SDK, and package integrations. */
export interface HistoryCompactBulkResult {
  /** Value that configures or reports bulk for this contract. */
  bulk: true;
  /** Value that configures or reports dry run for this contract. */
  dry_run: boolean;
  /** Value that configures or reports mode for this contract. */
  mode: "ids" | "scan";
  /** Value that configures or reports scope for this contract. */
  scope: HistoryCompactScope | null;
  /** Value that configures or reports criteria for this contract. */
  criteria: {
    min_entries: number;
    all_over: number | null;
    policy_threshold_applied: boolean;
  };
  /** Value that configures or reports totals for this contract. */
  totals: {
    streams_considered: number;
    selected: number;
    items_compacted: number;
    items_skipped: number;
    items_errored: number;
  };
  /** Value that configures or reports results for this contract. */
  results: HistoryCompactBulkItemResult[];
  /** ISO 8601 timestamp recording when generated occurred. */
  generated_at: string;
}

/** Enforce the `pm history-compact` target contract shared by the CLI and MCP surfaces: exactly one selection mode — a single item `<id>`, an explicit `--ids` list, or a scan selector (`--all-over` / `--closed` / `--all-streams`). */
export function assertHistoryCompactTarget(
  id: string | undefined,
  bulk: { ids?: string[]; allOver?: number; scope?: HistoryCompactScope },
): void {
  const hasIds = bulk.ids !== undefined && bulk.ids.length > 0;
  const hasScan = bulk.allOver !== undefined || bulk.scope !== undefined;
  const selectorCount =
    (id !== undefined ? 1 : 0) + (hasIds ? 1 : 0) + (hasScan ? 1 : 0);
  if (selectorCount === 0) {
    throw new PmCliError(
      "history-compact: provide an item <id>, or a bulk selector (--ids, --all-over <N>, --closed, or --all-streams).",
      EXIT_CODE.USAGE,
    );
  }
  if (id !== undefined && (hasIds || hasScan)) {
    throw new PmCliError(
      "history-compact: <id> and bulk selectors (--ids/--all-over/--closed/--all-streams) are mutually exclusive; pass one item id, or use bulk mode without a positional id.",
      EXIT_CODE.USAGE,
    );
  }
  if (hasIds && hasScan) {
    throw new PmCliError(
      "history-compact: --ids is mutually exclusive with --all-over/--closed/--all-streams; pass an explicit id list or a scan selector, not both.",
      EXIT_CODE.USAGE,
    );
  }
}

/** Count nonempty stream records without decoding payloads during bulk selection. */
function countHistoryStreamEntries(raw: string): number {
  let count = 0;
  for (const line of raw.split(/\r?\n/)) {
    if (line.trim().length > 0) {
      count += 1;
    }
  }
  return count;
}

/** Discover retained streams with lifecycle buckets and entry counts, collecting per-stream read failures for bulk reports. */
async function collectHistoryCompactBulkCandidates(params: {
  pmRoot: string;
  settings: Awaited<ReturnType<typeof readSettings>>;
  typeToFolder: Record<string, string>;
}): Promise<{
  candidates: HistoryCompactBulkCandidate[];
  preselectionErrors: HistoryCompactBulkItemResult[];
}> {
  const statusRegistry = resolveRuntimeStatusRegistry(
    params.settings.schema,
  );
  const classifier = lifecycleClassifierFromStatusRegistry(statusRegistry);
  const items = await listAllItemMetadataLight(
    params.pmRoot,
    params.settings.item_format,
    params.typeToFolder,
    undefined,
    params.settings.schema,
  );
  const bucketById = new Map(
    items.map(
      (item) => [item.id, classifier.classify(item.status)] as const,
    ),
  );
  const historyDir = path.join(params.pmRoot, "history");
  const candidates: HistoryCompactBulkCandidate[] = [];
  const preselectionErrors: HistoryCompactBulkItemResult[] = [];
  if (!(await pathExists(historyDir))) {
    return { candidates, preselectionErrors };
  }
  const historyFiles = (await fs.readdir(historyDir))
    .filter((entry) => entry.endsWith(".jsonl"))
    .sort((left, right) => left.localeCompare(right));
  for (const fileName of historyFiles) {
    const historyPath = path.join(historyDir, fileName);
    const id = fileName.slice(0, -".jsonl".length);
    try {
      const raw = await fs.readFile(historyPath, "utf8");
      await runActiveOnReadHooks({ path: historyPath, scope: "project" });
      candidates.push({
        id,
        entries: countHistoryStreamEntries(raw),
        bucket: bucketById.get(id) ?? null,
      });
    } catch (error) {
      preselectionErrors.push({
        id,
        outcome: "errored",
        entries_before: 0,
        entries_after: null,
        skip_reason: null,
        changed: false,
        /* c8 ignore next -- non-Error throws are normalized in defensive fallback. */
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { candidates, preselectionErrors };
}

/** Apply a selected stream independently while retaining skips and failures in the bulk receipt. */
async function runHistoryCompactBulkRow(params: {
  pmRoot: string;
  row: ReturnType<typeof selectHistoryCompactBulkTargets>[number];
  options: HistoryCompactBulkCommandOptions;
  dryRun: boolean;
  global: GlobalOptions;
}): Promise<{
  result: HistoryCompactBulkItemResult;
  selected: boolean;
  compacted: boolean;
  errored: boolean;
}> {
  const skipped = (why: Pick<HistoryCompactBulkItemResult, "skip_reason" | "transaction_ids">) => ({
    selected: false,
    compacted: false,
    errored: false,
    result: {
      id: params.row.id,
      outcome: "skipped" as const,
      entries_before: params.row.entries,
      entries_after: null,
      ...why,
      changed: false,
      error: null,
    },
  });
  if (!params.row.selected) return skipped({ skip_reason: params.row.skip_reason });
  try {
    const result = await compactHistory(
      params.row.id,
      {
        dryRun: params.dryRun,
        author: params.options.author,
        message: params.options.message,
        force: params.options.force,
      },
      params.global,
      true,
    );
    return {
      selected: true,
      compacted: true,
      errored: false,
      result: {
        id: params.row.id,
        outcome: "compacted",
        entries_before: params.row.entries,
        entries_after: result.history.entries_after,
        skip_reason: null,
        changed: result.changed,
        error: null,
      },
    };
  } catch (error) {
    // Refused also under the item lock, so a transaction that starts during the sweep keeps its history. Whoever settles
    // it can name the item on its own.
    if (error instanceof PmCliError && error.code === "history_transaction_unfinished") {
      return skipped({ skip_reason: "unfinished_transaction", transaction_ids: error.context.transaction_ids as string[] });
    }
    return {
      selected: true,
      compacted: false,
      errored: true,
      result: {
        id: params.row.id,
        outcome: "errored",
        entries_before: params.row.entries,
        entries_after: null,
        skip_reason: null,
        changed: false,
        /* c8 ignore next -- non-Error throws are normalized in defensive fallback. */
        error: error instanceof Error ? error.message : String(error),
        ...(await itemRevisionConflictRowFields(error, params.pmRoot)),
      },
    };
  }
}

/**
 * Bulk history compaction: compact every history stream matching the requested
 * selection (explicit `--ids`, a `--scope` lifecycle filter, and/or an
 * `--all-over <N>` entry threshold) in one audited pass. Each selected stream is
 * compacted with the same single-item logic ({@link runHistoryCompact}); one
 * failing stream never aborts the rest, and the caller decides the exit code
 * from `totals.items_errored`.
 *
 * When `history.compact_policy` is enabled and no explicit `--all-over` is
 * given, the policy's `max_entries` is used as the scan threshold so the
 * configured policy drives the sweep.
 */
export async function runHistoryCompactBulk(
  options: HistoryCompactBulkCommandOptions,
  global: GlobalOptions,
): Promise<HistoryCompactBulkResult> {
  const normalizedOptions = normalizeHistoryCompactBulkOptions(options);
  const { pmRoot, settings, typeRegistry } = await resolveHistoryWorkspace(
    global.path,
  );
  const { candidates, preselectionErrors } =
    await collectHistoryCompactBulkCandidates({
      pmRoot,
      settings,
      typeToFolder: typeRegistry.type_to_folder,
    });

  const mode: "ids" | "scan" =
    normalizedOptions.ids !== undefined && normalizedOptions.ids.length > 0
      ? "ids"
      : "scan";
  const minEntries =
    options.minEntries ?? HISTORY_COMPACT_BULK_DEFAULT_MIN_ENTRIES;
  const policy = settings.history.compact_policy;
  const policyThresholdApplied =
    mode === "scan" && options.allOver === undefined && policy.enabled;
  const allOver =
    options.allOver ??
    (policyThresholdApplied ? policy.max_entries : undefined);

  const selection = selectHistoryCompactBulkTargets(candidates, {
    ids: normalizedOptions.ids,
    scope: options.scope,
    minEntries,
    allOver,
  });

  const dryRun = Boolean(options.dryRun);
  const results: HistoryCompactBulkItemResult[] = [...preselectionErrors];
  const totals = {
    streams_considered: candidates.length + preselectionErrors.length,
    selected: 0,
    items_compacted: 0,
    items_skipped: 0,
    items_errored: preselectionErrors.length,
  };
  for (const row of selection) {
    const outcome = await runHistoryCompactBulkRow({
      pmRoot,
      row,
      options: normalizedOptions,
      dryRun,
      global,
    });
    results.push(outcome.result);
    if (!outcome.selected) {
      totals.items_skipped += 1;
      continue;
    }
    totals.selected += 1;
    if (outcome.compacted) {
      totals.items_compacted += 1;
    }
    if (outcome.errored) {
      totals.items_errored += 1;
    }
  }

  return {
    bulk: true,
    dry_run: dryRun,
    mode,
    scope: options.scope ?? null,
    criteria: {
      min_entries: minEntries,
      all_over: allOver ?? null,
      policy_threshold_applied: policyThresholdApplied,
    },
    totals,
    results,
    generated_at: nowIso(),
  };
}
