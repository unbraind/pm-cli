/**
 * @module sdk/history-read
 *
 * Public, mutation-free item time-travel reads backed by the same verified
 * replay kernel used by `pm restore`. Integrators can use this primitive as a
 * building block for provenance browsers, immutable records, and VCS-like
 * systems without acquiring locks or appending history.
 */
import { resolveHistoryHashAlgorithm } from "../core/history/digest.js";
import { assertInitializedTracker } from "./environment/tracker-preflight.js";
import { getActiveExtensionRegistrations } from "../core/extensions/index.js";
import {
  applyHistoryPatch,
  ensureMaterializedHistoryTarget,
  extractPatchFailureContext,
  replayHistoryToTarget,
  resolveHistoryTarget,
  type ResolvedHistoryTarget,
} from "../core/history/projection.js";
import { readHistoryEntries } from "../core/history/read.js";
import { historyVersionOffset } from "../core/history/version-address.js";
import {
  hashDocument,
  hashDocumentVerificationCandidates,
  hashEmptyDocument,
} from "../core/history/history.js";
import {
  replayToCanonicalItemDocument,
  verifyHistoryChainWithVersion,
} from "../core/history/replay.js";
import { resolveItemTypeRegistry } from "../core/item/type-registry.js";
import { EXIT_CODE } from "../core/shared/constants.js";
import { PmCliError } from "../core/shared/errors.js";
import { resolvePmRoot } from "../core/store/paths.js";
import { readSettings } from "../core/store/settings.js";
import type { HistoryEntry, ItemDocument } from "../types/index.js";
import { resolveHistorySubject } from "./history/subject.js";
export {
  findHistoryIdentityDiscontinuities,
  type HistoryIdentityDiscontinuity,
} from "../core/history/identity.js";

/** Workspace resolution controls accepted by {@link getItemAt}. */
export interface GetItemAtOptions {
  /** Explicit tracker root, equivalent to the CLI global `--pm-path`. */
  pmRoot?: string;
  /** Working directory used when discovering the nearest tracker. */
  cwd?: string;
}

/** Verified historical item projection returned by {@link getItemAt}. */
export interface GetItemAtResult {
  /** Reconstructed canonical item document at the selected version. */
  document: ItemDocument;
  /** Always true, preventing consumers from confusing this with current state. */
  reconstructed: true;
  /** Durable one-based version; null when a legacy checkpoint lost its mapping. */
  as_of_version: number | null;
  /** Timestamp of the final included history entry. */
  as_of_timestamp: string;
  /** Normalized target resolution metadata shared with restore. */
  target: ResolvedHistoryTarget;
  /** Total number of entries currently available in the stream. */
  history_length: number;
}

/** Verification projection shared by CLI history reads and SDK consumers. */
export interface HistoryVerificationResult {
  /** Whether the hash chain and optional current document both verify. */
  ok: boolean;
  /** Number of entries verified. */
  entries: number;
  /** Stable verification errors in encounter order. */
  errors: string[];
  /** Hash produced by the newest entry, when one exists. */
  latest_after_hash?: string;
  /** Canonical hash of the supplied current document. */
  current_item_hash?: string;
  /** Whether the supplied document matches the newest history hash. */
  current_matches_latest?: boolean;
  /** Whether every governed workspace singleton matches the latest replayed state. */
  workspace_state_matches_latest?: boolean;
  /** Governed singleton paths whose JSON differs from the replayed value. */
  workspace_state_mismatches?: string[];
  /** Governed singleton paths absent from disk. */
  workspace_state_missing?: string[];
  /** Governed singleton paths unreadable as safe workspace-local JSON. */
  workspace_state_unreadable?: string[];
}

/**
 * Verify a history chain and optionally compare it with a current document.
 *
 * Omitting the current document is useful for workspace-scoped streams, which
 * aggregate multiple configuration files and therefore have no single item
 * document to compare.
 *
 * This replays the whole chain on every call. For the histories of many items
 * use `verifyItemHistories`, which gives the same verdict and replays only what
 * no earlier check verified (GH-1970).
 */
export function verifyHistoryEntries(
  history: HistoryEntry[],
  currentDocument?: ItemDocument,
): HistoryVerificationResult {
  const verification = verifyHistoryChainWithVersion(history);
  const latestAfterHash =
    history.length > 0
      ? history[history.length - 1].after_hash
      : hashEmptyDocument();
  const currentItemHashCandidates =
    currentDocument === undefined ||
    verification.item_hash_version === undefined
      ? undefined
      : hashDocumentVerificationCandidates(
          currentDocument,
          verification.item_hash_version,
          resolveHistoryHashAlgorithm(history.at(-1)?.hash_algorithm),
        );
  const currentItemHash =
    currentDocument === undefined
      ? undefined
      : currentItemHashCandidates === undefined
        ? hashDocument(currentDocument)
        : currentItemHashCandidates[
            Math.max(0, currentItemHashCandidates.indexOf(latestAfterHash))
          ];
  const currentMatchesLatest =
    currentItemHash === undefined
      ? undefined
      : currentItemHash === latestAfterHash;
  const errors = [...verification.errors];
  if (currentMatchesLatest === false) {
    errors.push("verify_failed:current_item_hash_mismatch");
  }
  return {
    ok: errors.length === 0,
    entries: history.length,
    errors,
    latest_after_hash:
      history.length > 0 ? history[history.length - 1].after_hash : undefined,
    current_item_hash: currentItemHash,
    current_matches_latest: currentMatchesLatest,
  };
}

/**
 * Reconstruct one item at a one-based version or ISO timestamp without locks,
 * item writes, history writes, or derived-index mutations.
 */
export async function getItemAt(
  id: string,
  target: string,
  options: GetItemAtOptions = {},
): Promise<GetItemAtResult> {
  const pmRoot = resolvePmRoot(options.cwd ?? process.cwd(), options.pmRoot);
  await assertInitializedTracker(pmRoot);
  const settings = await readSettings(pmRoot);
  const typeRegistry = resolveItemTypeRegistry(
    settings,
    getActiveExtensionRegistrations(),
  );
  const subject = await resolveHistorySubject(
    pmRoot,
    id,
    settings,
    typeRegistry.type_to_folder,
  );
  const history = await readHistoryEntries(subject.historyPath, subject.id);
  if (history.length === 0) {
    throw new PmCliError(
      `No history exists for ${subject.id}; point-in-time reads are unavailable.`,
      EXIT_CODE.NOT_FOUND,
    );
  }
  const resolvedTarget = resolveHistoryTarget(target, history);
  const replay = ensureMaterializedHistoryTarget(
    replayHistoryToTarget(history, resolvedTarget.historyIndex),
    resolvedTarget,
  );
  const document = replayToCanonicalItemDocument(replay, {
    schema: settings.schema,
  });
  if (document.metadata.id !== subject.id) {
    throw new PmCliError(
      `History target resolved to item ${document.metadata.id}, expected ${subject.id}.`,
      EXIT_CODE.GENERIC_FAILURE,
    );
  }
  const targetEntry = history[resolvedTarget.historyIndex];
  const offset = historyVersionOffset(history, true);
  return {
    document,
    reconstructed: true,
    as_of_version:
      offset === null ? null : offset + resolvedTarget.historyIndex + 1,
    as_of_timestamp: targetEntry.ts,
    target: resolvedTarget,
    history_length: history.length,
  };
}

export {
  applyHistoryPatch,
  ensureMaterializedHistoryTarget,
  extractPatchFailureContext,
  readHistoryEntries,
  replayHistoryToTarget,
  resolveHistoryTarget,
};
