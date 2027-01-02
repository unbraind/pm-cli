/**
 * @module core/history/history-stream-policy
 *
 * Implements append-only history and replay behavior for History Stream Policy.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { hasActiveOnWriteHooks, runActiveOnWriteHooks } from "../extensions/index.js";
import { ensureDir, pathExists } from "../fs/fs-utils.js";
import { EXIT_CODE } from "../shared/constants.js";
import { PmCliError } from "../shared/errors.js";
import { mayWriteCaches } from "../store/cache-write-scope.js";
import { getHistoryPath } from "../store/paths.js";
import { isTrackerProtected } from "../store/tracker-protection.js";
import type { PmSettings } from "../../types/index.js";

/** Inputs for applying the history stream policy to one item before a mutation writes its history. */
export interface HistoryStreamPolicyParams {
  /** Whether the command only previews: a missing stream is then reported instead of created. */
  isPreview?: boolean;
  /** Tracker storage root that owns the item and its history stream. */
  pmRoot: string;
  /** Resolved settings that carry the history stream policy. */
  settings: PmSettings;
  /** Item whose history stream the policy inspects. */
  itemId: string;
  /** Command name reported in policy warnings and auto-created stream notices. */
  commandLabel: string;
}

/** Inputs for applying the history stream policy to several items in one mutation. */
export interface HistoryStreamPolicyManyParams {
  /** Whether the command only previews: a missing stream is then reported instead of created. */
  isPreview?: boolean;
  /** Tracker storage root that owns the items and their history streams. */
  pmRoot: string;
  /** Resolved settings that carry the history stream policy. */
  settings: PmSettings;
  /** Items whose history streams the policy inspects. */
  itemIds: string[];
  /** Command name reported in policy warnings and auto-created stream notices. */
  commandLabel: string;
}

/** Documents the history stream policy result payload exchanged by command, SDK, and package integrations. */
export interface HistoryStreamPolicyResult {
  /** Value that configures or reports auto created ids for this contract. */
  auto_created_ids: string[];
  /** Value that configures or reports warnings for this contract. */
  warnings: string[];
}

const EXISTENCE_PROBE_CONCURRENCY = 64;

function toSortedUniqueItemIds(itemIds: string[]): string[] {
  return [...new Set(itemIds.filter((value) => value.trim().length > 0))].sort(
    (left, right) => left.localeCompare(right),
  );
}

function strictMissingStreamError(
  itemId: string,
  commandLabel: string,
): PmCliError {
  return new PmCliError(
    `Missing history stream for ${itemId}. ${commandLabel} requires history streams when settings.history.missing_stream is strict_error.`,
    EXIT_CODE.NOT_FOUND,
  );
}

async function createStream(
  historyPath: string,
  commandLabel: string,
): Promise<string[]> {
  await ensureDir(path.dirname(historyPath));
  const handle = await fs.open(historyPath, "a");
  await handle.close();
  return runActiveOnWriteHooks({
    path: historyPath,
    scope: "project",
    op: `${commandLabel}:history:auto_create`,
  });
}

/**
 * Ids whose history stream is absent, probed in bounded parallel chunks and
 * kept in input order. An id whose path cannot be resolved stays a candidate,
 * so its error is raised at its own turn in the ordered loop. With
 * `stopAtFirstMissing` (strict_error refuses the first missing stream) probing
 * ends after the first chunk that holds a candidate; any id not probed is
 * rechecked in order by the caller.
 */
async function probeMissingStreams(pmRoot: string, ids: readonly string[], stopAtFirstMissing: boolean): Promise<string[]> {
  const missing: string[] = [];
  for (let start = 0; start < ids.length; start += EXISTENCE_PROBE_CONCURRENCY) {
    const chunk = ids.slice(start, start + EXISTENCE_PROBE_CONCURRENCY);
    const present = await Promise.all(
      chunk.map((itemId) => {
        let historyPath: string;
        try {
          historyPath = getHistoryPath(pmRoot, itemId);
        } catch {
          return false;
        }
        return pathExists(historyPath);
      }),
    );
    chunk.forEach((itemId, index) => {
      if (!present[index]) missing.push(itemId);
    });
    if (stopAtFirstMissing && missing.length > 0) break;
  }
  return missing;
}

/**
 * Whether enforcing the policy over these items would act: some item's stream
 * is missing, or its id names no stream file. Enforcement then creates or
 * refuses that stream, and whether it can is decided only when it runs (a
 * filesystem may reject a name it would create). With every stream present it
 * does nothing. It only reads, so a run that skipped the policy can tell
 * whether a run that enforces it depends on anything but reads.
 */
export async function historyStreamPolicyActs(params: { pmRoot: string; itemIds: string[] }): Promise<boolean> {
  return (await probeMissingStreams(params.pmRoot, toSortedUniqueItemIds(params.itemIds), true)).length > 0;
}

/** Implements enforce history stream policy for item for the public runtime surface of this module. */
export async function enforceHistoryStreamPolicyForItem(
  params: HistoryStreamPolicyParams,
): Promise<HistoryStreamPolicyResult> {
  return enforceHistoryStreamPolicyForItems({
    pmRoot: params.pmRoot,
    settings: params.settings,
    itemIds: [params.itemId],
    commandLabel: params.commandLabel,
    isPreview: params.isPreview,
  });
}

/** Implements enforce history stream policy for items for the public runtime surface of this module. */
export async function enforceHistoryStreamPolicyForItems(
  params: HistoryStreamPolicyManyParams,
): Promise<HistoryStreamPolicyResult> {
  const ids = toSortedUniqueItemIds(params.itemIds);
  const autoCreated: string[] = [];
  const warnings: string[] = [];

  // A write hook may create or remove a later stream, so with write hooks
  // every id is probed in order right before its turn. Without them the
  // probes are independent reads (a whole-tracker read checks thousands of
  // streams), so they run in bounded parallel chunks; refusal and creation
  // stay in sorted id order either way.
  const sequential = hasActiveOnWriteHooks();
  const strict = params.settings.history.missing_stream === "strict_error";
  const candidates = sequential ? ids : await probeMissingStreams(params.pmRoot, ids, strict);
  // Once anything is missing, every id is verified in sorted order, so a
  // stream removed after the bulk probe (or one strict mode never reached)
  // still gets the missing-stream policy at its own turn. With nothing
  // missing there is nothing to verify, keeping the fast path.
  for (const itemId of candidates.length === 0 ? [] : ids) {
    const historyPath = getHistoryPath(params.pmRoot, itemId);
    // Another writer may have created the stream since the bulk probe; only
    // an actual creation is reported.
    if (await pathExists(historyPath)) {
      continue;
    }
    if (strict) {
      throw strictMissingStreamError(itemId, params.commandLabel);
    }
    // An older pm that reads a pinned project reports the gap and leaves it (pm-cqbh53), as does a read that writes nothing (pm-gh1971).
    if (params.isPreview === true || isTrackerProtected(params.pmRoot) || !mayWriteCaches()) {
      warnings.push(`history_stream_missing:${itemId}`);
      continue;
    }
    warnings.push(...(await createStream(historyPath, params.commandLabel)));
    warnings.push(`history_stream_auto_created:${itemId}`);
    autoCreated.push(itemId);
  }

  return {
    auto_created_ids: autoCreated,
    warnings,
  };
}
