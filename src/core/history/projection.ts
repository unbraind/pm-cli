/**
 * @module core/history/projection
 *
 * Reconstructs verified point-in-time item states from hash-chained history.
 * Restore, SDK reads, and future VCS-style integrations share this single
 * replay kernel so read and write paths cannot disagree about a version.
 */
import { EXIT_CODE } from "../shared/constants.js";
import { PmCliError } from "../shared/errors.js";
import { historyVersionOffset } from "./version-address.js";
import type { HistoryEntry, HistoryPatchOp } from "../../types/index.js";
import {
  EMPTY_REPLAY_DOCUMENT,
  verifyHistoryChain,
  verifyHistoryChainWithVersion,
  tryApplyReplayPatch,
  type ReplayDocument,
} from "./replay.js";

/** Describes the normalized version or timestamp selected from a history stream. */
export interface ResolvedHistoryTarget {
  /** Target syntax selected by the caller. */
  kind: "version" | "timestamp";
  /** Original normalized target text. */
  raw: string;
  /** Zero-based history entry selected for reconstruction. */
  historyIndex: number;
}

/** Controls caller-specific target diagnostics and future timestamp policy. */
export interface ResolveHistoryTargetOptions {
  /** Command concept named in agent-facing validation errors. */
  errorSubject?: "history" | "restore";
  /** Allow a timestamp after the final entry to select that final entry. */
  allowFutureTimestamp?: boolean;
}

/** Locates the history patch operation that failed to apply during replay. */
export interface PatchFailureContext {
  /** Zero-based index of the failing operation within the entry patch. */
  patchIndex?: number;
  /** JSON Patch operation name, such as add, replace or move. */
  op?: string;
  /** JSON Pointer the operation targets. */
  path?: string;
  /** Source JSON Pointer for move and copy operations. */
  from?: string;
  /** Why the operation could not be applied. */
  reason?: string;
}

/** Find the final history entry recorded at or before a parsed timestamp. */
function findHistoryIndexAtTimestamp(
  history: readonly HistoryEntry[],
  parsedTarget: number,
): number {
  let historyIndex = -1;
  history.forEach((entry, index) => {
    const entryTimestamp = Date.parse(entry.ts);
    if (!Number.isFinite(entryTimestamp)) {
      throw new PmCliError(
        `History for this item contains invalid timestamp at entry ${index + 1}.`,
        EXIT_CODE.GENERIC_FAILURE,
      );
    }
    if (entryTimestamp <= parsedTarget) {
      historyIndex = index;
    }
  });
  return historyIndex;
}

/** Build structured target-range guidance once for every resolver error path. */
function buildHistoryTargetGuidance(history: readonly HistoryEntry[], offset: number | null) {
  const firstTimestamp = history[0]?.ts ?? null;
  const lastTimestamp = history.at(-1)?.ts ?? null;
  const guidance = {
    code: "history_target_out_of_range",
    required: "Choose a target within the available item history.",
    why: "Point-in-time reads and restores can only reconstruct recorded versions.",
    examples: [] as string[],
    nextSteps: [
      "Run pm history <id> to inspect available versions and timestamps.",
    ],
    valid_range: {
      first_version: null as number | null,
      last_version: null as number | null,
      first_timestamp: firstTimestamp,
      last_timestamp: lastTimestamp,
    },
  };
  if (lastTimestamp !== null) {
    guidance.examples = [lastTimestamp];
    if (offset !== null) {
      guidance.examples.unshift(String(offset + 1), String(offset + history.length));
      guidance.valid_range.first_version = offset + 1;
      guidance.valid_range.last_version = offset + history.length;
    }
  }
  return { guidance, lastTimestamp };
}

/** Extract best-effort JSON Patch position details for replay diagnostics. */
export function extractPatchFailureContext(
  patch: HistoryPatchOp[],
  error: unknown,
): PatchFailureContext {
  const failure: PatchFailureContext = {};
  if (error instanceof Error && error.message.trim().length > 0) {
    failure.reason = error.message.trim();
  }
  if (typeof error !== "object" || error === null) {
    return failure;
  }
  const candidate = error as { index?: unknown; operation?: unknown };
  if (
    typeof candidate.index === "number" &&
    Number.isInteger(candidate.index) &&
    candidate.index >= 0
  ) {
    failure.patchIndex = candidate.index;
  }
  if (typeof candidate.operation === "object" && candidate.operation !== null) {
    const operation = candidate.operation as Record<string, unknown>;
    Object.assign(
      failure,
      Object.fromEntries(
        (["op", "path", "from"] as const).flatMap((field) => {
          const value = operation[field];
          return typeof value === "string" ? [[field, value]] : [];
        }),
      ),
    );
  }
  if (failure.patchIndex !== undefined) {
    const fallback = patch[failure.patchIndex];
    if (fallback) {
      failure.op ??= fallback.op;
      failure.path ??= fallback.path;
      failure.from ??= fallback.from;
    }
  }
  return failure;
}

/**
 * Resolve a one-based version or ISO timestamp into a concrete history entry.
 * Errors include structured valid-range metadata for agent and SDK callers.
 */
export function resolveHistoryTarget(
  target: string,
  history: readonly HistoryEntry[],
  options: ResolveHistoryTargetOptions = {},
): ResolvedHistoryTarget {
  const trimmed = target.trim();
  const errorSubject = options.errorSubject ?? "history";
  const errorSubjectTitle = errorSubject === "restore" ? "Restore" : "History";
  const { guidance, lastTimestamp } = buildHistoryTargetGuidance(history, historyVersionOffset(history, true));
  if (!trimmed) {
    throw new PmCliError(
      `Missing ${errorSubject} target. Use a timestamp or version number.`,
      EXIT_CODE.USAGE,
      guidance,
    );
  }
  if (/^\d+$/.test(trimmed)) {
    const offset = historyVersionOffset(history);
    const version = Number(trimmed);
    if (version >= 1 && version <= offset) {
      throw new PmCliError(`History version ${version} was pruned by compaction.`, EXIT_CODE.USAGE, {
        ...guidance,
        code: "history_version_pruned",
      });
    }
    if (
      !Number.isSafeInteger(version) ||
      version < 1 ||
      version > offset + history.length
    ) {
      throw new PmCliError(
        `${errorSubjectTitle} version must be between ${offset + 1} and ${offset + history.length} for this item.`,
        EXIT_CODE.USAGE,
        guidance,
      );
    }
    return { kind: "version", raw: trimmed, historyIndex: version - offset - 1 };
  }
  const parsedTarget = Date.parse(trimmed);
  if (!Number.isFinite(parsedTarget)) {
    throw new PmCliError(
      `Invalid ${errorSubject} target "${target}". Use a positive version number or ISO timestamp.`,
      EXIT_CODE.USAGE,
      guidance,
    );
  }
  const historyIndex = findHistoryIndexAtTimestamp(history, parsedTarget);
  if (
    historyIndex < 0 ||
    (options.allowFutureTimestamp !== true &&
      parsedTarget > Date.parse(lastTimestamp as string))
  ) {
    throw new PmCliError(
      errorSubject === "restore"
        ? `No history entries exist at or before timestamp ${trimmed}.`
        : `No history entry exists at timestamp ${trimmed}.`,
      EXIT_CODE.USAGE,
      guidance,
    );
  }
  return { kind: "timestamp", raw: trimmed, historyIndex };
}

/** Apply one normalized JSON Patch entry and retain actionable failure context. */
export function applyHistoryPatch(
  current: ReplayDocument,
  patch: HistoryPatchOp[],
  entryNumber: number,
  entryOp: string,
): ReplayDocument {
  const applied = tryApplyReplayPatch(current, patch);
  if (applied.ok) {
    return applied.document;
  }
  const failure = extractPatchFailureContext(patch, applied.error);
  const tokens = [
    `history_op=${entryOp}`,
    failure.patchIndex === undefined
      ? null
      : `patch_index=${failure.patchIndex}`,
    failure.op ? `op=${failure.op}` : null,
    failure.path ? `path=${failure.path}` : null,
    failure.from ? `from=${failure.from}` : null,
  ].filter((token): token is string => token !== null);
  throw new PmCliError(
    `Failed to apply history patch at entry ${entryNumber} (${tokens.join(", ")}). ${failure.reason ?? String(applied.error)}`,
    EXIT_CODE.GENERIC_FAILURE,
  );
}

/** Refuse a version whose recorded state lacks an unrecorded change (GH-1715). */
function unreconstructableHistoryVersion(targetIndex: number, liveBridge: boolean): PmCliError {
  return new PmCliError(
    `History entry ${targetIndex + 1} lies between an unrecorded change and the record that repaired it, so its historical state cannot be reconstructed.`,
    EXIT_CODE.USAGE,
    {
      code: "history_version_unreconstructable",
      required: liveBridge
        ? "Choose a version before the bridged break or from its bridge onward."
        : "Choose a version whose record is not marked replay_inexact.",
      nextSteps: [
        liveBridge
          ? "Run pm history <id> --full to find the bridge record and the versions around it."
          : "Run pm history <id> --full and pick a version whose record has no replay_inexact marker.",
      ],
    },
  );
}

/** Replay and hash-verify a history stream through a zero-based target entry. */
export function replayHistoryToTarget(
  history: readonly HistoryEntry[],
  targetIndex: number,
): ReplayDocument {
  const first = history[0];
  if (first && first.op !== "create" && first.op !== "history_compact_baseline") {
    const baseline = tryApplyReplayPatch(EMPTY_REPLAY_DOCUMENT, first.patch);
    if (!baseline.ok || typeof baseline.document.metadata.id !== "string") {
      throw new PmCliError("History starts without a reconstructable item baseline.", EXIT_CODE.GENERIC_FAILURE, {
        code: "history_baseline_unavailable",
        required: "Recover the original create entry or a complete checkpoint from version control.",
        nextSteps: ["Run pm history <id> --full to inspect the missing baseline."],
      });
    }
  }
  return replayVerifiedPrefix(history, targetIndex);
}

/**
 * Replay a stream that needs no baseline of an item: that of the workspace
 * documents may start with an audit event before the first document.
 */
export function replayVerifiedPrefix(history: readonly HistoryEntry[], targetIndex: number): ReplayDocument {
  if (history[targetIndex]?.replay_inexact === true) {
    throw unreconstructableHistoryVersion(targetIndex, false);
  }
  const selected = history.slice(0, targetIndex + 1);
  const verification = verifyHistoryChain([...selected]);
  let document: ReplayDocument = structuredClone(EMPTY_REPLAY_DOCUMENT);
  for (let index = 0; index <= targetIndex; index += 1) {
    const entry = history[index];
    if (!entry) {
      throw new PmCliError(
        `History target entry ${index + 1} does not exist.`,
        EXIT_CODE.USAGE,
      );
    }
    document = applyHistoryPatch(document, entry.patch, index + 1, entry.op);
  }
  if (!verification.ok) {
    // A prefix that ends inside a verified bridged segment fails only because
    // its bridge lies beyond the target: that version lacks the unrecorded change.
    const bridged = verifyHistoryChainWithVersion([...history]);
    if (
      bridged.ok &&
      bridged.bridged_segments?.some(
        (segment) => segment.start <= targetIndex && targetIndex < segment.end,
      )
    ) {
      throw unreconstructableHistoryVersion(targetIndex, true);
    }
    throw new PmCliError(`History cannot be replayed: ${verification.errors.join(", ")}.`, EXIT_CODE.GENERIC_FAILURE, {
      code: "history_replay_invalid",
      verification_errors: verification.errors,
      required: "Inspect the history integrity findings before attempting recovery.",
      nextSteps: ["Run pm history <id> --verify --full."],
    });
  }
  return document;
}

/** Reject a version whose reconstructed state represents a deleted item. */
export function ensureMaterializedHistoryTarget(
  replayDocument: ReplayDocument,
  target: ResolvedHistoryTarget,
): ReplayDocument {
  if (Object.keys(replayDocument.metadata).length > 0) {
    if (typeof replayDocument.metadata.id !== "string" || !Array.isArray(replayDocument.metadata.tags)) {
      throw new PmCliError("History has no complete item baseline for this target.", EXIT_CODE.GENERIC_FAILURE, {
        code: "history_baseline_unavailable",
        required: "Recover the original create entry or a complete checkpoint from version control.",
        nextSteps: ["Run pm history <id> --full to inspect the first recorded state."],
      });
    }
    return replayDocument;
  }
  throw new PmCliError(
    `History target ${target.raw} resolves to a deleted state; choose a version or timestamp where the item exists.`,
    EXIT_CODE.USAGE,
  );
}
