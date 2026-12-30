/**
 * @module sdk/history-repair
 *
 * Implements the pm history repair command surface and its agent-facing runtime behavior.
 */
import { itemRevisionConflictRowFields, type ItemRevisionConflictRowFields } from "./lifecycle/item-revision.js";
import {
  salvageHistoryTail,
  type HistorySalvageReceipt,
} from "./history/salvage.js";
import {
  assertAppendOnlyStreamEncoding,
  assertRegularStreamEntry,
  buildAppendOnlyRepairPlan,
  type HistoryRepairBridgeReceipt,
} from "./history/append-only-repair.js";
import {
  buildHistoryReseedPlan,
  type HistoryRepairReseedReceipt,
} from "./history/reseed.js";
import { reanchorOrRefuse } from "./history/reanchor-refusal.js";
import { resolveHistoryHashAlgorithm } from "../core/history/digest.js";
import { realpath } from "node:fs/promises";
import path from "node:path";
import jsonPatch from "fast-json-patch";
import { patchPathToChangedField } from "../core/history/history-diff.js";
import {
  normalizeReplayPatchOps,
  reanchorHistoryEntries,
  replayHashVerificationCandidates,
  resolveHistoryRepairItemHashVersion,
  toReplayDocument,
  verifyHistoryChainWithVersion,
  type ReplayDocument,
  materializeBridgedSegments,
} from "../core/history/replay.js";
import {
  sealHistoryRecord,
  type HistoryItemHashVersion,
} from "../core/history/history.js";
import { classifyHistoryEvent } from "../core/history/event-classification.js";
import { scanHistoryDrift } from "../core/history/drift-scan.js";
import { invalidateHistoryDriftCache } from "../core/history/drift-cache.js";
import { EXIT_CODE } from "../core/shared/constants.js";
import type { GlobalOptions } from "../core/shared/command-types.js";
import { PmCliError } from "../core/shared/errors.js";
import {
  sha256Hex,
  stableStringify,
} from "../core/shared/serialization.js";
import { resolveAuthor } from "../core/shared/author.js";
import { nowIso } from "../core/shared/time.js";
import {
  listAllItemMetadataWithBody,
  readLocatedItem,
} from "../core/store/item-store.js";
import type {
  HistoryEntry,
  HistoryPatchOp,
  ItemMetadata,
} from "../types/index.js";
import {
  resolveHistoryWorkspace,
  resolveHistorySubject,
} from "./history/subject.js";
import {
  runHistoryMaintenance,
  type HistoryMaintenanceSnapshot,
  type HistoryMaintenancePlan,
} from "./history/maintenance.js";
import { isOriginalGitStateRestored } from "./merge/receipt-operation.js";
import {
  assertPortableMergeReceiptReferences,
  inspectMergeReceiptEvidence,
  summarizeMergeReceipt,
  type MergeDecisionReceipt,
} from "./merge/receipts.js";
import {
  encodeItemScalarDecisionValue,
  hashItemScalarDecisionValue,
} from "./merge/three-way.js";
import {
  listInvalidProvenanceHistoryStreamIds,
  normalizeInvalidHistoryProvenance,
  type ProvenanceNormalizationReceipt,
} from "./governance/provenance-health.js";

import { WORKSPACE_HISTORY_ID } from "../core/history/workspace-history.js";
import type { WorkspaceDocumentsReceipt } from "../core/history/workspace-documents.js";
import { assertNoWorkspaceRevisionGuard, repairWorkspaceDocuments } from "./history/workspace-documents.js";

// Receipt types named by HistoryRepairResult, exported so consumers can name them directly.
export type {
  HistoryRepairBridgeReceipt,
  HistoryRepairReseedReceipt,
  HistorySalvageReceipt,
};

/** Documents the history repair command options payload exchanged by command, SDK, and package integrations. */
export interface HistoryRepairCommandOptions {
  /** Remove lines that cannot hold a record (a JSON null, boolean or number) and an invalid trailing suffix after a verified prefix; never re-anchor or reconcile. */
  salvageTail?: boolean;
  /** Bridge chain breaks with one appended record instead of re-anchoring recorded entries, so every earlier line stays byte-identical (GH-1715). */
  appendOnly?: boolean;
  /** Value that configures or reports dry run for this contract. */
  dryRun?: boolean;
  /** Value that configures or reports author for this contract. */
  author?: string;
  /** Human-readable explanation suitable for logs and agent-facing output. */
  message?: string;
  /** Value that configures or reports force for this contract. */
  force?: boolean;
  /** Audit operation label used by specialized SDK workflows such as merge reconciliation. */
  auditOperation?: string;
  /** Structured audit context attached to the synthetic reconciliation event. */
  auditContext?: Record<string, unknown>;
  /** Per-item audit contexts used by bulk specialized reconciliation workflows. */
  auditContextById?: Record<string, Record<string, unknown>>;
  /** Add an audit event even when replay and the current item already match. */
  forceAuditEntry?: boolean;
  /** Remove bounded-domain-invalid provenance observations and record an aggregate privacy-safe audit receipt. */
  normalizeProvenance?: boolean;
  /** Internal receipt evidence revalidated against the exact item snapshot used by this repair. */
  mergeReceiptProof?: {
    gitWorkspaceRoot: string | null;
    receipts: MergeDecisionReceipt[];
  };
  /** Internal per-item receipt proof index used by bounded bulk reconciliation. */
  mergeReceiptProofById?: Record<
    string,
    {
      gitWorkspaceRoot: string | null;
      receipts: MergeDecisionReceipt[];
    }
  >;
  /** Restored-origin evidence checked against the same item snapshot protected by the rewrite transaction. */
  mergeAbandonmentProof?: {
    /** Git workspace containing the tracked item. */
    gitWorkspaceRoot: string;
    /** Authoritative receipt whose original rebase state must match. */
    receipt: MergeDecisionReceipt;
  };
}

/** Documents the history repair result payload exchanged by command, SDK, and package integrations. */
export interface HistoryRepairResult {
  /** Present when invalid trailing bytes were selected for explicit salvage. */
  salvage?: HistorySalvageReceipt;
  /** Present for `_workspace`: the governed documents, such as settings.json, whose state on disk became the latest one of the history. */
  workspace_documents?: WorkspaceDocumentsReceipt;
  /** Present when an append-only repair planned or appended a bridge over chain breaks. */
  bridge?: HistoryRepairBridgeReceipt;
  /** Present when the repair rebuilt a live item's absent or record-less stream from the on-disk item (pm-3os5p6). */
  reseed?: HistoryRepairReseedReceipt;
  /** Stable identifier used to reference this record across commands and storage. */
  id: string;
  /** Value that configures or reports dry run for this contract. */
  dry_run: boolean;
  /** Value that configures or reports changed for this contract. */
  changed: boolean;
  /** Value that configures or reports history for this contract. */
  history: {
    path: string;
    entries_scanned: number;
    chain_drift_before: boolean;
    entries_rehashed: number;
    entries_patch_repaired: number;
    converted_replace_to_add: number;
    skipped_ops: number;
    reconciled_with_item: boolean;
    audit_entry_added: boolean;
    verify_ok: boolean;
    verify_errors: string[];
    item_hash_version_before: number | null;
    item_hash_version_after: number;
    version_disposition: "preserved" | "selected_for_ambiguous_stream";
  };
  /** Value that configures or reports item for this contract. */
  item: {
    exists: boolean;
    path: string | null;
    matched_chain_before: boolean | null;
  };
  /** Privacy-safe receipt for the explicitly requested provenance normalization mode. */
  provenance_normalization: ProvenanceNormalizationReceipt & {
    requested: boolean;
  };
  /** Present when reconciling the chain with the on-disk item discards the replayed effect of earlier history events (GH-603): names the reverted fields and the authors whose mutations the reconciliation overwrites, so cross-author data loss after a lossy merge is loud instead of silent. */
  reconciliation?: HistoryRepairReconciliationReport;
  /** Present when merge reconciliation supplied receipt evidence for this item. */
  merge_receipt_proof?: MergeReceiptProofResult;
  /** Value that configures or reports warnings for this contract. */
  warnings: string[];
  /** ISO 8601 timestamp recording when generated occurred. */
  generated_at: string;
}

/** Fail-closed proof that clone-local driver receipts exactly cover the current reconciliation fields and values. */
export interface MergeReceiptProofResult {
  /** Whether exact receipt identity, path, field, and value-hash evidence proves the snapshot. */
  trusted: boolean;
  /** Stable explanation for the trust decision. */
  reason:
    | "trusted_merge_driver_hash_evidence"
    | "git_workspace_unavailable"
    | "item_path_unavailable"
    | "no_item_receipts"
    | "no_receipt_set_proves_snapshot";
  /** Exact receipt identities accepted as proof; empty when proof is refused. */
  receipt_ids: string[];
}

/** Documents one history event attributed to fields changed by reconciliation. */
export interface HistoryRepairDiscardedEvent {
  /** 1-based index of the event in the (re-anchored) history stream. */
  index: number;
  /** Timestamp of the attributed event. */
  ts: string;
  /** Author whose mutation is being classified. */
  author: string;
  /** Operation label of the discarded event. */
  op: string;
  /** Reconciled fields this event last wrote. */
  fields: string[];
}

/** Documents the repair reconciliation data-loss report exchanged by command, SDK, and package integrations. */
export interface HistoryRepairReconciliationReport {
  /** Total number of fields changed by the reconciliation patch. */
  reconciled_field_count: number;
  /** Every field changed by the reconciliation patch. */
  reconciled_fields: string[];
  /** Number of fields the reconciliation patch reverts relative to the replayed chain. */
  reverted_field_count: number;
  /** Fields whose replayed values the reconciliation overwrites with the on-disk item's values. */
  reverted_fields: string[];
  /** Newest history events that last wrote each reverted field — the mutations being discarded. */
  discarded_events: HistoryRepairDiscardedEvent[];
  /** Distinct authors whose mutations the reconciliation discards. */
  discarded_authors: string[];
  /** Number of changed fields whose replayed value remains present in the on-disk item. */
  preserved_field_count: number;
  /** Changed fields whose replayed value remains present after reconciliation. */
  preserved_fields: string[];
  /** Newest history events whose effects remain preserved by reconciliation. */
  preserved_events: HistoryRepairDiscardedEvent[];
  /** Distinct authors whose reconciled mutations remain preserved. */
  preserved_authors: string[];
  /** How to recover a discarded mutation instead of accepting the revert. */
  recovery_hint: string | null;
}

/** Read body text or metadata from a replay document for field-level receipt verification. */
function replayFieldValue(
  document: ReplayDocument,
  field: string,
): unknown {
  return field === "body"
    ? document.body
    : (document.metadata as unknown as Record<string, unknown>)[field];
}

/** Require native collection identities before treating repeated records as the same retained context. */
function isDiagnosticCollectionRow(field: string, value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  if (field === "comments") return typeof row.created_at === "string" && typeof row.author === "string" && typeof row.text === "string";
  return typeof row.path === "string" || (field === "tests" && typeof row.command === "string");
}

/** Normalize only the known local/union display marker; retain authors, origins, timestamps and unknown fields. */
function diagnosticLinkedRecord(value: Record<string, unknown>): Record<string, unknown> {
  const result = { ...value };
  if (result.source_kind === "merge_union") result.source_kind = "local_mutation";
  if (result.provenance !== null && typeof result.provenance === "object" && !Array.isArray(result.provenance)) {
    const provenance = { ...result.provenance } as Record<string, unknown>;
    if (provenance.source_kind === "merge_union") provenance.source_kind = "local_mutation";
    result.provenance = provenance;
  }
  return result;
}

/** Compare native retained context independently of duplicate replay positions and union display markers. */
function diagnosticCollectionValue(field: string, value: unknown): unknown {
  if (!Array.isArray(value) || !["comments", "docs", "tests"].includes(field)) return value;
  if (!value.every((row) => isDiagnosticCollectionRow(field, row))) return value;
  const rows = value.map((row) => field === "comments" ? row : diagnosticLinkedRecord(row));
  return [...new Map(rows.map((row) => [stableStringify(row), row])).values()];
}

/**
 * Report whether the replayed value survives inside the reconciled value.
 *
 * Arrays use multiset containment so append-only unions and deterministic
 * reordering remain lossless, while removals and scalar replacements stay loud.
 */
function isReplayValuePreserved(
  replayed: unknown,
  reconciled: unknown,
): boolean {
  if (replayed === undefined || Object.is(replayed, reconciled)) {
    return true;
  }
  if (Array.isArray(replayed)) {
    if (!Array.isArray(reconciled)) {
      return false;
    }
    const matched = new Set<number>();
    return replayed.every((expected) => {
      const index = reconciled.findIndex(
        (candidate, candidateIndex) =>
          !matched.has(candidateIndex) &&
          isReplayValuePreserved(expected, candidate),
      );
      if (index < 0) {
        return false;
      }
      matched.add(index);
      return true;
    });
  }
  if (
    replayed === null ||
    reconciled === null ||
    typeof replayed !== "object" ||
    typeof reconciled !== "object" ||
    Array.isArray(reconciled)
  ) {
    return false;
  }
  const reconciledRecord = reconciled as Record<string, unknown>;
  return Object.entries(replayed as Record<string, unknown>).every(
    ([key, value]) =>
      Object.hasOwn(reconciledRecord, key) &&
      isReplayValuePreserved(value, reconciledRecord[key]),
  );
}

/** Attribute reconciled fields to the newest history event that wrote each one. */
function collectReconciliationEvents(
  entries: HistoryEntry[],
  fields: ReadonlySet<string>,
): HistoryRepairDiscardedEvent[] {
  const remaining = new Set(fields);
  const events: HistoryRepairDiscardedEvent[] = [];
  for (
    let index = entries.length - 1;
    index >= 0 && remaining.size > 0;
    index -= 1
  ) {
    const entry = entries[index];
    const entryFields = new Set<string>();
    for (const op of normalizeReplayPatchOps(entry.patch)) {
      entryFields.add(patchPathToChangedField(op.path));
      if (op.from) {
        entryFields.add(patchPathToChangedField(op.from));
      }
    }
    const overlap = [...remaining].filter((field) =>
      entryFields.has(field),
    );
    if (overlap.length === 0) {
      continue;
    }
    for (const field of overlap) {
      remaining.delete(field);
    }
    events.push({
      index: index + 1,
      ts: entry.ts,
      author: entry.author,
      op: entry.op,
      fields: overlap.sort((left, right) => left.localeCompare(right)),
    });
  }
  return events.reverse();
}

/** Compute which chain-vs-item differences preserve replayed context and which genuinely discard it. */
export function analyzeReconciliationDiscard(
  entries: HistoryEntry[],
  finalReplay: ReplayDocument,
  currentItemReplay: ReplayDocument,
): HistoryRepairReconciliationReport | undefined {
  const reconcilePatch = jsonPatch.compare(
    finalReplay,
    currentItemReplay,
  ) as HistoryPatchOp[];
  if (reconcilePatch.length === 0) {
    return undefined;
  }
  const reconciledFields = new Set<string>();
  for (const op of reconcilePatch) {
    reconciledFields.add(patchPathToChangedField(op.path));
  }
  const preservedFields = new Set(
    [...reconciledFields].filter((field) =>
      isReplayValuePreserved(
        diagnosticCollectionValue(field, replayFieldValue(finalReplay, field)),
        diagnosticCollectionValue(field, replayFieldValue(currentItemReplay, field)),
      ),
    ),
  );
  const revertedFields = new Set(
    [...reconciledFields].filter((field) => !preservedFields.has(field)),
  );
  const discardedEvents = collectReconciliationEvents(
    entries,
    revertedFields,
  );
  const preservedEvents = collectReconciliationEvents(
    entries,
    preservedFields,
  );
  const sortedReconciledFields = [...reconciledFields].sort((left, right) =>
    left.localeCompare(right),
  );
  const sortedRevertedFields = [...revertedFields].sort((left, right) =>
    left.localeCompare(right),
  );
  const sortedPreservedFields = [...preservedFields].sort((left, right) =>
    left.localeCompare(right),
  );
  const discardedAuthors = [
    ...new Set(discardedEvents.map((event) => event.author)),
  ].sort((left, right) => left.localeCompare(right));
  const preservedAuthors = [
    ...new Set(preservedEvents.map((event) => event.author)),
  ].sort((left, right) => left.localeCompare(right));
  return {
    reconciled_field_count: reconciledFields.size,
    reconciled_fields: sortedReconciledFields,
    reverted_field_count: revertedFields.size,
    reverted_fields: sortedRevertedFields,
    discarded_events: discardedEvents,
    discarded_authors: discardedAuthors,
    preserved_field_count: preservedFields.size,
    preserved_fields: sortedPreservedFields,
    preserved_events: preservedEvents,
    preserved_authors: preservedAuthors,
    recovery_hint:
      discardedEvents.length > 0
        ? "Reconciliation keeps the on-disk item and overwrites these replayed mutations. To recover one, inspect it with pm history <id> --diff --field <field>, then re-apply the lost value with pm update."
        : null,
  };
}

async function canonicalRealPath(value: string): Promise<string | null> {
  try {
    return await realpath(value);
  } catch {
    return null;
  }
}

/** Accept a receipt only when its canonical item path and complete declared field hashes match the captured item. */
async function verifyReceiptAgainstSnapshot(params: {
  receipt: MergeDecisionReceipt;
  gitWorkspaceRoot: string;
  currentPath: string;
  currentItemReplay: ReplayDocument;
}): Promise<{
  receipt: MergeDecisionReceipt;
  declaredFields: string[];
} | null> {
  const receiptPath = await canonicalRealPath(
    path.resolve(params.gitWorkspaceRoot, params.receipt.item_path),
  );
  if (receiptPath !== params.currentPath) return null;
  const declaredFields = [
    ...new Set([
      ...params.receipt.fields_from_theirs,
      ...params.receipt.union_fields,
      ...params.receipt.decisions.map((decision) => decision.field),
    ]),
  ].sort();
  const hashes = params.receipt.merged_field_hashes;
  if (!hashes || declaredFields.length === 0) return null;
  const hashFields = Object.keys(hashes).sort();
  if (
    declaredFields.length !== hashFields.length ||
    declaredFields.some((field, index) => field !== hashFields[index])
  ) {
    return null;
  }
  const currentMetadata = params.currentItemReplay.metadata as Record<
    string,
    unknown
  >;
  const valuesMatch = declaredFields.every((field) => {
    const value =
      field === "body"
        ? params.currentItemReplay.body
        : currentMetadata[field];
    return [
      hashItemScalarDecisionValue(value),
      sha256Hex(stableStringify(encodeItemScalarDecisionValue(value))),
    ].includes(hashes[field] as string);
  });
  return valuesMatch ? { receipt: params.receipt, declaredFields } : null;
}

async function verifyMergeReceiptProof(params: {
  proof: NonNullable<HistoryRepairCommandOptions["mergeReceiptProof"]>;
  id: string;
  itemPath: string | null;
  currentItemReplay: ReplayDocument | null;
  reconciliation: HistoryRepairReconciliationReport | undefined;
}): Promise<MergeReceiptProofResult> {
  if (params.proof.gitWorkspaceRoot === null) {
    return {
      trusted: false,
      reason: "git_workspace_unavailable",
      receipt_ids: [],
    };
  }
  if (params.itemPath === null || params.currentItemReplay === null) {
    return {
      trusted: false,
      reason: "item_path_unavailable",
      receipt_ids: [],
    };
  }
  const itemReceipts = params.proof.receipts.filter(
    (receipt) => receipt.item_id === params.id,
  );
  if (itemReceipts.length === 0) {
    return { trusted: false, reason: "no_item_receipts", receipt_ids: [] };
  }
  const currentPath = await realpath(params.itemPath);
  const trustedReceipts: Array<{
    receipt: MergeDecisionReceipt;
    declaredFields: string[];
  }> = [];
  for (const receipt of itemReceipts) {
    const trusted = await verifyReceiptAgainstSnapshot({
      receipt,
      gitWorkspaceRoot: params.proof.gitWorkspaceRoot,
      currentPath,
      currentItemReplay: params.currentItemReplay,
    });
    if (trusted) trustedReceipts.push(trusted);
  }
  const trustedFields = new Set(
    trustedReceipts.flatMap(({ declaredFields }) => declaredFields),
  );
  const reconciliationFields = params.reconciliation?.reconciled_fields;
  if (
    trustedReceipts.length > 0 &&
    (reconciliationFields === undefined ||
      (reconciliationFields.length > 0 &&
        reconciliationFields.every((field) => trustedFields.has(field))))
  ) {
    return {
      trusted: true,
      reason: "trusted_merge_driver_hash_evidence",
      receipt_ids: trustedReceipts.map(({ receipt }) => receipt.id),
    };
  }
  return {
    trusted: false,
    reason: "no_receipt_set_proves_snapshot",
    receipt_ids: [],
  };
}

interface HistoryRepairItemReplayContext {
  currentItemReplay: ReplayDocument | null;
  currentItemPath: string | null;
  matchedChainBefore: boolean | null;
  currentItemRawBeforeLock: string | null;
  loadedItem: Awaited<ReturnType<typeof readLocatedItem>> | null;
}

/** Refuse a restored-origin audit when its exact item snapshot or clean history has changed. */
async function assertHistoryRepairAbandonmentProof(
  proof: HistoryRepairCommandOptions["mergeAbandonmentProof"],
  context: HistoryRepairItemReplayContext,
  chainOk: boolean,
  reanchor: { entriesRehashed: number; entriesPatchRepaired: number },
): Promise<void> {
  if (proof === undefined) return;
  const { receipt, gitWorkspaceRoot } = proof;
  const canonicalPath =
    context.currentItemPath === null
      ? null
      : path
          .relative(gitWorkspaceRoot, context.currentItemPath)
          .split(path.sep)
          .join("/");
  if (
    !chainOk ||
    reanchor.entriesRehashed !== 0 ||
    reanchor.entriesPatchRepaired !== 0 ||
    context.matchedChainBefore !== true ||
    context.currentItemRawBeforeLock === null ||
    canonicalPath !== receipt.item_path ||
    receipt.operation === undefined ||
    !(await isOriginalGitStateRestored(
      gitWorkspaceRoot,
      receipt.item_path,
      receipt.operation,
      context.currentItemRawBeforeLock,
    ))
  ) {
    throw new PmCliError(
      "Restored-origin receipt evidence no longer proves the exact clean item snapshot.",
      EXIT_CODE.CONFLICT,
      {
        code: "merge_reconcile_receipt_evidence_untrusted",
        recovery: { suggested_retry: "pm merge reconcile --dry-run" },
      },
    );
  }
}

/** Resolve and verify receipt candidates against loaded item evidence, refusing untrusted preview and apply requests alike. */
async function resolveHistoryRepairMergeEvidence(params: {
  options: HistoryRepairCommandOptions;
  pmRoot: string;
  subjectId: string;
  itemReplayContext: HistoryRepairItemReplayContext;
  reconciliation: HistoryRepairReconciliationReport | undefined;
}): Promise<{
  mergeReceiptProof: MergeReceiptProofResult | undefined;
  effectiveAuditContext: Record<string, unknown> | undefined;
}> {
  const requestedReceiptIds = new Set(
    params.options.mergeReceiptProof?.receipts
      .filter((receipt) => receipt.item_id === params.subjectId)
      .map((receipt) => receipt.id) ?? [],
  );
  const authoritativeReceiptEvidence = params.options.mergeReceiptProof
    ? await inspectMergeReceiptEvidence(
        params.options.mergeReceiptProof.gitWorkspaceRoot ?? process.cwd(),
        {
          includeReconciled: true,
          includeLossless: true,
          pmRoot: params.pmRoot,
        },
      )
    : undefined;
  const subjectMergeReceipts =
    authoritativeReceiptEvidence?.receipts.filter(
      (receipt) =>
        receipt.item_id === params.subjectId &&
        requestedReceiptIds.has(receipt.id),
    ) ?? [];
  assertPortableMergeReceiptReferences(requestedReceiptIds, authoritativeReceiptEvidence, params.options.dryRun === true);
  const mergeReceiptProof = params.options.mergeReceiptProof
    ? await verifyMergeReceiptProof({
        proof: {
          ...params.options.mergeReceiptProof,
          receipts: subjectMergeReceipts,
        },
        id: params.subjectId,
        itemPath: params.itemReplayContext.currentItemPath,
        currentItemReplay: params.itemReplayContext.currentItemReplay,
        reconciliation: params.reconciliation,
      })
    : undefined;
  if (
    mergeReceiptProof &&
    !mergeReceiptProof.trusted &&
    params.options.force !== true
  ) {
    throw new PmCliError(
      `Merge receipt evidence for ${params.subjectId} does not prove the exact item snapshot (${mergeReceiptProof.reason}).`,
      EXIT_CODE.CONFLICT,
      {
        code: "merge_reconcile_receipt_evidence_untrusted",
        required:
          "Use authoritative clone-local or durable receipt evidence whose canonical path, declared fields, and merged-value hashes match the current item, or review the mismatch and rerun with --force.",
        recovery: { suggested_retry: "pm merge reconcile --dry-run" },
      },
    );
  }
  const provenMergeReceipts = mergeReceiptProof?.trusted
    ? subjectMergeReceipts.filter((receipt) =>
        mergeReceiptProof.receipt_ids.includes(receipt.id),
      )
    : [];
  return {
    mergeReceiptProof,
    effectiveAuditContext:
      provenMergeReceipts.length > 0 && params.options.force !== true
        ? {
            ...params.options.auditContext,
            merge: {
              receipts: provenMergeReceipts.map(summarizeMergeReceipt),
            },
          }
        : params.options.auditContext,
  };
}

/** Compare the captured current item with the original stream tail while preserving its under-lock drift baseline. */
function describeHistoryRepairItemReplay(
  subject: Awaited<ReturnType<typeof resolveHistorySubject>>,
  snapshot: HistoryMaintenanceSnapshot,
  itemHashVersion: HistoryItemHashVersion,
): HistoryRepairItemReplayContext {
  const currentItemPath = subject.located?.itemPath ?? null;
  const loadedItem = snapshot.loadedItem;
  const historyEntries = snapshot.entries;
  if (!loadedItem) {
    return {
      currentItemReplay: null,
      currentItemPath,
      matchedChainBefore: null,
      currentItemRawBeforeLock: null,
      loadedItem: null,
    };
  }
  const currentItemReplay = toReplayDocument(loadedItem.document);
  const lastOriginalAfterHash =
    historyEntries[historyEntries.length - 1]!.after_hash;
  return {
    currentItemReplay,
    currentItemPath,
    matchedChainBefore: replayHashVerificationCandidates(
      currentItemReplay,
      itemHashVersion,
      resolveHistoryHashAlgorithm(historyEntries.at(-1)?.hash_algorithm),
    ).includes(lastOriginalAfterHash),
    currentItemRawBeforeLock: loadedItem.raw,
    loadedItem,
  };
}

/** Preserve an explicit audit message or describe the reanchoring, patch repair, and reconciliation that occurred. */
function buildHistoryRepairMessage(params: {
  message: string | undefined;
  entriesRehashed: number;
  entriesPatchRepaired: number;
  reconcileNeeded: boolean;
}): string {
  if (
    typeof params.message === "string" &&
    params.message.trim().length > 0
  ) {
    return params.message;
  }
  /* v8 ignore start -- message suffix/plural variants are deterministic formatting fallbacks around the covered repair outcomes */
  return `history-repair re-anchored ${params.entriesRehashed} entr${
    params.entriesRehashed === 1 ? "y" : "ies"
  }${params.entriesPatchRepaired > 0 ? `, repaired ${params.entriesPatchRepaired} patch(es)` : ""}${
    params.reconcileNeeded ? ", reconciled chain with on-disk item" : ""
  }.`;
  /* v8 ignore stop */
}

/** Append a sealed maintenance event only when repair changed history, preserving the tail algorithm and matching item-hash semantics for optional state reconciliation. */
function buildHistoryRepairEntries(params: {
  reanchorEntries: HistoryEntry[];
  changed: boolean;
  reconcileNeeded: boolean;
  currentItemReplay: ReplayDocument | null;
  finalReplay: ReplayDocument;
  author: string;
  message: string;
  auditOperation: string;
  auditContext?: Record<string, unknown>;
  itemHashVersion: HistoryItemHashVersion;
  explicitItemHashVersion: boolean;
}): { rewrittenEntries: HistoryEntry[]; auditEntryAdded: boolean } {
  const rewrittenEntries: HistoryEntry[] = [...params.reanchorEntries];
  if (!params.changed) {
    return { rewrittenEntries, auditEntryAdded: false };
  }
  const afterReplay =
    params.reconcileNeeded && params.currentItemReplay
      ? params.currentItemReplay
      : params.finalReplay;
  const algorithm = resolveHistoryHashAlgorithm(params.reanchorEntries.at(-1)?.hash_algorithm);
  const beforeHashes = replayHashVerificationCandidates(
    params.finalReplay,
    params.itemHashVersion,
    algorithm,
  );
  const previousAfterHash =
    params.reanchorEntries[params.reanchorEntries.length - 1]!.after_hash;
  const semanticIndex = beforeHashes.indexOf(previousAfterHash);
  const afterHashes = replayHashVerificationCandidates(
    afterReplay,
    params.itemHashVersion,
    algorithm,
  );
  const auditEntry: HistoryEntry = {
    hash_algorithm: algorithm,
    ts: nowIso(),
    author: params.author,
    op: params.auditOperation,
    patch:
      params.reconcileNeeded && params.currentItemReplay
        ? (jsonPatch.compare(
            params.finalReplay,
            params.currentItemReplay,
          ) as HistoryPatchOp[])
        : [],
    before_hash: beforeHashes[semanticIndex]!,
    after_hash: afterHashes[semanticIndex]!,
    message: params.message,
    ...(params.explicitItemHashVersion
      ? { item_hash_version: params.itemHashVersion }
      : {}),
    ...(params.auditContext === undefined
      ? {}
      : { context: params.auditContext }),
  };
  rewrittenEntries.push(
    sealHistoryRecord({
      ...auditEntry,
      event_class: classifyHistoryEvent(auditEntry),
    }),
  );
  return { rewrittenEntries, auditEntryAdded: true };
}

function collectHistoryRepairWarnings(
  changed: boolean,
  skippedOps: number,
  reconciliation: HistoryRepairReconciliationReport | undefined,
): string[] {
  const warnings: string[] = [];
  if (!changed) {
    warnings.push("history_repair_no_changes");
  }
  if (skippedOps > 0) {
    warnings.push(`history_repair_skipped_unresolvable_ops:${skippedOps}`);
  }
  if (reconciliation && reconciliation.discarded_events.length > 0) {
    warnings.push(
      `history_repair_reconcile_discards_events:${reconciliation.discarded_events.length}`,
      `history_repair_discarded_authors:${reconciliation.discarded_authors.join(",")}`,
    );
  }
  return warnings;
}

/**
 * Repair one history stream. For `_workspace` the governed documents on disk,
 * such as settings.json, become its latest state too, as the file of an item does.
 */
export async function runHistoryRepair(
  id: string,
  options: HistoryRepairCommandOptions,
  global: GlobalOptions,
): Promise<HistoryRepairResult> {
  const workspace = await resolveHistoryWorkspace(global.path);
  const { id: subjectId } = await resolveHistorySubject(workspace.pmRoot, id, workspace.settings, workspace.typeRegistry.type_to_folder);
  if (subjectId === WORKSPACE_HISTORY_ID) assertNoWorkspaceRevisionGuard(workspace.pmRoot, "history-repair");
  const result = await repairHistoryStream(id, options, workspace);
  return result.id === WORKSPACE_HISTORY_ID && options.salvageTail !== true && !isEvidenceBoundRepair(options)
    ? repairWorkspaceDocuments(result, { pmRoot: workspace.pmRoot, settings: workspace.settings, author: options.author, message: options.message, force: options.force })
    : result;
}

/** Repair the records of one stream without judging the governed workspace documents. */
async function repairHistoryStream(
  id: string,
  options: HistoryRepairCommandOptions,
  { pmRoot, settings, typeRegistry }: Awaited<ReturnType<typeof resolveHistoryWorkspace>>,
): Promise<HistoryRepairResult> {
  const subject = await resolveHistorySubject(
    pmRoot,
    id,
    settings,
    typeRegistry.type_to_folder,
  );

  if (options.salvageTail === true) {
    if (options.appendOnly === true) {
      throw new PmCliError(
        "Tail salvage cannot be combined with other repair modes.",
        EXIT_CODE.USAGE,
      );
    }
    return salvageHistoryTail({
      pmRoot,
      subject,
      settings,
      typeRegistry,
      options,
      author: resolveAuthor(options.author, settings.author_default),
    });
  }
  if (options.appendOnly === true) {
    assertAppendOnlyRepairOptions(options);
    await assertAppendOnlyStreamEncoding(subject.id, subject.historyPath);
    return runHistoryMaintenance({
      pmRoot,
      subject,
      settings,
      typeRegistry,
      operation: "history-repair",
      options,
      transform: (snapshot) =>
        buildAppendOnlyRepairPlan(subject, options, snapshot, {
          analyzeDiscard: analyzeReconciliationDiscard,
          collectWarnings: collectHistoryRepairWarnings,
        }),
      reseed: (snapshot, stream) =>
        buildHistoryReseedPlan(subject, options, snapshot, stream),
    });
  }
  // The reseed appends in both modes, so a linked stream refuses at planning as the write would.
  const reseed = isEvidenceBoundRepair(options)
    ? undefined
    : async (snapshot: HistoryMaintenanceSnapshot, stream: { absent: boolean }) => {
        await assertRegularStreamEntry(subject.id, subject.historyPath);
        return buildHistoryReseedPlan(subject, options, snapshot, stream);
      };
  return runHistoryMaintenance({
    pmRoot,
    subject,
    settings,
    typeRegistry,
    operation: "history-repair",
    options,
    /** Plan repairs against the same bytes later checked under the write lock. */
    transform: (snapshot) =>
      buildHistoryRepairPlan({ pmRoot, subject, options }, snapshot),
    reseed,
  });
}

/**
 * Merge reconciliation and other audited workflows prove their evidence
 * against recorded history, so a stream with no record keeps refusing them
 * instead of being rebuilt underneath the audit.
 */
function isEvidenceBoundRepair(options: HistoryRepairCommandOptions): boolean {
  return [
    options.auditOperation,
    options.auditContext,
    options.auditContextById,
    options.forceAuditEntry,
    options.mergeReceiptProof,
    options.mergeReceiptProofById,
    options.mergeAbandonmentProof,
  ].some((value) => value !== undefined && value !== false);
}

/** An append-only bridge records its own reconciliation; it cannot carry another mode's audit or rewrite. */
function assertAppendOnlyRepairOptions(options: HistoryRepairCommandOptions): void {
  if (
    [
      options.normalizeProvenance,
      options.auditOperation,
      options.auditContext,
      options.auditContextById,
      options.forceAuditEntry,
      options.mergeReceiptProof,
      options.mergeReceiptProofById,
      options.mergeAbandonmentProof,
    ].some((value) => value !== undefined && value !== false)
  ) {
    throw new PmCliError(
      "An append-only repair cannot be combined with other repair modes.",
      EXIT_CODE.USAGE,
    );
  }
}

/** Preserve explicit audit requests while reusing an identical receipt disposition in verified history. */
function shouldAppendForcedHistoryAudit(
  options: HistoryRepairCommandOptions,
  verifiedHistoryEntries: readonly HistoryEntry[],
  auditContext: HistoryRepairCommandOptions["auditContext"],
): boolean {
  // Receipt persistence can fail after the audited history transaction commits.
  // Only an identical disposition satisfies a retry; unrelated audits do not.
  const alreadyRecorded =
    (options.mergeAbandonmentProof !== undefined ||
      (options.mergeReceiptProof !== undefined && options.force !== true)) &&
    auditContext !== undefined &&
    verifiedHistoryEntries.some(
      (entry) =>
        entry.record_hash_version !== undefined &&
        entry.op === "merge_reconcile" &&
        stableStringify(entry.context) ===
          stableStringify(auditContext),
    );
  return options.forceAuditEntry === true && !alreadyRecorded;
}

/**
 * Normalization reseals the records it changes, which voids a covering
 * bridge's segment digest before re-anchoring can see it. When it changes
 * anything, the bridges' unreconstructable ranges are first written onto the
 * covered records so the rewrite keeps refusing those versions.
 */
function normalizeHistoryProvenancePreservingBridges(entries: HistoryEntry[]) {
  const probe = normalizeInvalidHistoryProvenance(entries);
  return probe.receipt.changed
    ? normalizeInvalidHistoryProvenance(materializeBridgedSegments(entries))
    : probe;
}

/** Reanchor and reconcile as a plan whose receipt proof is repeated under the shared write lock. */
async function buildHistoryRepairPlan(
  params: {
    pmRoot: string;
    subject: Awaited<ReturnType<typeof resolveHistorySubject>>;
    options: HistoryRepairCommandOptions;
  },
  snapshot: HistoryMaintenanceSnapshot,
): Promise<HistoryMaintenancePlan<HistoryRepairResult>> {
  const { pmRoot, subject, options } = params;
  const historyEntries = snapshot.entries;
  const chainBefore = snapshot.verification;
  const chainVersionBefore = verifyHistoryChainWithVersion(historyEntries);
  const provenanceNormalization = options.normalizeProvenance
    ? normalizeHistoryProvenancePreservingBridges(historyEntries)
    : {
        entries: historyEntries,
        receipt: {
          changed: false,
          events_changed: 0,
          observations_removed: 0,
          invalid_values: [],
        },
      };
  const itemHashVersion = resolveHistoryRepairItemHashVersion(
    provenanceNormalization.entries,
  );
  const explicitVersionsBefore = new Set(
    provenanceNormalization.entries
      .map((entry) => entry.item_hash_version)
      .filter((version): version is number => version !== undefined),
  );
  // When normalization changed anything, the bridges' coverage was already
  // materialized on the original records; locating it again after the reseals
  // could only widen it from a digest the rewrite itself invalidated.
  const reanchor = reanchorOrRefuse(subject.id, provenanceNormalization.entries, () =>
    reanchorHistoryEntries(provenanceNormalization.entries, itemHashVersion, {
      callerMarksBridgeCoverage: provenanceNormalization.receipt.changed,
    }),
  );

  const itemReplayContext = describeHistoryRepairItemReplay(
    subject,
    snapshot,
    itemHashVersion,
  );
  await assertHistoryRepairAbandonmentProof(
    options.mergeAbandonmentProof,
    itemReplayContext,
    chainBefore.ok,
    reanchor,
  );

  const finalReplay = reanchor.finalDocument;
  const finalReplayHashes = replayHashVerificationCandidates(
    finalReplay,
    itemHashVersion,
  );
  let reconcileNeeded = false;
  if (itemReplayContext.currentItemReplay !== null) {
    const currentItemReplayHashes = replayHashVerificationCandidates(
      itemReplayContext.currentItemReplay,
      itemHashVersion,
    );
    reconcileNeeded = !finalReplayHashes.some(
      (hash, hashIndex) => hash === currentItemReplayHashes[hashIndex],
    );
  }
  // GH-603: reconciling toward the on-disk item can silently overwrite the
  // replayed effect of other authors' events (classic after a lossy merge).
  // Surface exactly what is being discarded before any write happens.
  const reconciliation =
    reconcileNeeded && itemReplayContext.currentItemReplay
      ? analyzeReconciliationDiscard(
          reanchor.entries,
          finalReplay,
          itemReplayContext.currentItemReplay,
        )
      : undefined;
  const { mergeReceiptProof, effectiveAuditContext } =
    await resolveHistoryRepairMergeEvidence({
      options,
      pmRoot,
      subjectId: subject.id,
      itemReplayContext,
      reconciliation,
    });

  const changed = [
    reanchor.entriesRehashed > 0,
    reanchor.entriesPatchRepaired > 0,
    // A dissolved stray bridge or a replay_inexact marker changes the stream too.
    reanchor.entriesResealed > 0,
    reconcileNeeded,
    shouldAppendForcedHistoryAudit(options, reanchor.entries, effectiveAuditContext),
    provenanceNormalization.receipt.changed,
  ].some(Boolean);
  const author = snapshot.author;
  const dryRun = Boolean(options.dryRun);

  const repairMessage = buildHistoryRepairMessage({
    message: options.message,
    entriesRehashed: reanchor.entriesRehashed,
    entriesPatchRepaired: reanchor.entriesPatchRepaired,
    reconcileNeeded,
  });
  const { rewrittenEntries, auditEntryAdded } = buildHistoryRepairEntries({
    reanchorEntries: reanchor.entries,
    changed,
    reconcileNeeded,
    currentItemReplay: itemReplayContext.currentItemReplay,
    finalReplay,
    author,
    message: repairMessage,
    auditOperation: options.auditOperation ?? "history_repair",
    auditContext: provenanceNormalization.receipt.changed
      ? {
          ...effectiveAuditContext,
          provenance_normalization: provenanceNormalization.receipt,
        }
      : effectiveAuditContext,
    itemHashVersion,
    explicitItemHashVersion: reanchor.explicitItemHashVersion,
  });

  const warnings = collectHistoryRepairWarnings(
    changed,
    reanchor.skippedOps,
    reconciliation,
  );

  return {
    changed,
    rewrittenEntries,
    /** Require abandonment evidence before committing a repair that needs it. */
    beforeWrite: async () =>
      assertHistoryRepairAbandonmentProof(
        options.mergeAbandonmentProof,
        itemReplayContext,
        chainBefore.ok,
        reanchor,
      ),
    /** Preserve repair diagnostics while incorporating verified write warnings. */
    report: ({ verification: historyVerify, warnings: writeWarnings }) => ({
      id: subject.id,
      dry_run: dryRun,
      changed,
      history: {
        path: subject.historyPath,
        entries_scanned: historyEntries.length,
        chain_drift_before: !chainBefore.ok,
        entries_rehashed: reanchor.entriesRehashed,
        entries_patch_repaired: reanchor.entriesPatchRepaired,
        converted_replace_to_add: reanchor.convertedReplaceToAdd,
        skipped_ops: reanchor.skippedOps,
        reconciled_with_item: reconcileNeeded,
        audit_entry_added: auditEntryAdded,
        verify_ok: historyVerify.ok,
        verify_errors: historyVerify.errors,
        item_hash_version_before:
          chainVersionBefore.item_hash_version ?? null,
        item_hash_version_after: itemHashVersion,
        version_disposition:
          explicitVersionsBefore.size > 1
            ? "selected_for_ambiguous_stream"
            : "preserved",
      },
      item: {
        exists: itemReplayContext.currentItemPath !== null,
        path: itemReplayContext.currentItemPath,
        matched_chain_before: itemReplayContext.matchedChainBefore,
      },
      provenance_normalization: {
        requested: options.normalizeProvenance === true,
        ...provenanceNormalization.receipt,
      },
      ...(reconciliation ? { reconciliation } : {}),
      ...(mergeReceiptProof
        ? { merge_receipt_proof: mergeReceiptProof }
        : {}),
      warnings: [...new Set([...warnings, ...writeWarnings])].sort(
        (left, right) => left.localeCompare(right),
      ),
      generated_at: nowIso(),
    }),
  };
}

/** Documents the history repair all stream result payload exchanged by command, SDK, and package integrations. */
export interface HistoryRepairAllStreamResult extends ItemRevisionConflictRowFields {
  /** Stable identifier used to reference this record across commands and storage. */
  id: string;
  /** Value that configures or reports outcome for this contract. */
  outcome: "repaired" | "skipped_clean" | "failed";
  /** Value that configures or reports entries rehashed for this contract. */
  entries_rehashed?: number;
  /** Value that configures or reports entries patch repaired for this contract. */
  entries_patch_repaired?: number;
  /** Value that configures or reports reconciled with item for this contract. */
  reconciled_with_item?: boolean;
  /** Cross-author data-loss detail when reconciliation overwrites replayed mutations. */
  reconciliation?: HistoryRepairReconciliationReport;
  /** Exact receipt proof used to authorize this stream, when supplied. */
  merge_receipt_proof?: MergeReceiptProofResult;
  /** Stream-specific repair warnings retained by the bulk workflow. */
  warnings?: string[];
  /** Value that configures or reports error for this contract. */
  error?: string;
}

/** Documents the history repair all result payload exchanged by command, SDK, and package integrations. */
export interface HistoryRepairAllResult {
  /** Value that configures or reports all for this contract. */
  all: true;
  /** Value that configures or reports dry run for this contract. */
  dry_run: boolean;
  /** Value that configures or reports scanned streams for this contract. */
  scanned_streams: number;
  /** Value that configures or reports drifted streams for this contract. */
  drifted_streams: number;
  /** Streams selected only because invalid provenance required normalization. */
  provenance_invalid_streams: number;
  /** One compact row per drifted or provenance-normalization target. */
  streams: HistoryRepairAllStreamResult[];
  /** Value that configures or reports totals for this contract. */
  totals: { repaired: number; skipped_clean: number; failed: number };
  /** Value that configures or reports warnings for this contract. */
  warnings: string[];
  /** ISO 8601 timestamp recording when generated occurred. */
  generated_at: string;
}

/** Enforce the `pm history-repair` target contract shared by the CLI and MCP surfaces: exactly one of an item `<id>` or `--all` must be provided. */
export function assertHistoryRepairTarget(
  id: string | undefined,
  all: boolean,
): void {
  if (all && id !== undefined) {
    throw new PmCliError(
      "history-repair: <id> and --all are mutually exclusive; pass an item id to repair one stream or --all to repair every drifted stream.",
      EXIT_CODE.USAGE,
    );
  }
  if (!all && id === undefined) {
    throw new PmCliError(
      "history-repair: provide an item <id> or pass --all to repair every drifted stream.",
      EXIT_CODE.USAGE,
    );
  }
}

/** Bulk drift repair: scan every item's history stream with the same drift scan `pm health` uses, then run the audited single-stream repair (ownership check, lock, no-drift verification, audit marker) for each drifted stream. One failing stream never aborts the rest; failures are collected per row and the caller decides the exit code from `totals.failed`. */
export async function runHistoryRepairAll(
  options: HistoryRepairCommandOptions,
  global: GlobalOptions,
): Promise<HistoryRepairAllResult> {
  if (options.salvageTail === true) {
    throw new PmCliError(
      "Tail salvage requires one explicit item ID; --all is not supported.",
      EXIT_CODE.USAGE,
    );
  }
  const workspace = await resolveHistoryWorkspace(global.path);
  const { pmRoot, settings, typeRegistry } = workspace;
  const itemReadWarnings: string[] = [];
  const items = await listAllItemMetadataWithBody(
    pmRoot,
    settings.item_format,
    typeRegistry.type_to_folder,
    itemReadWarnings,
    settings.schema,
    { forceSourceScan: true },
  );
  const drift = await scanHistoryDrift(
    pmRoot,
    items as Array<ItemMetadata & { body: string }>,
  );
  const invalidProvenanceIds = options.normalizeProvenance
    ? await listInvalidProvenanceHistoryStreamIds(pmRoot)
    : [];
  const targetedIds = [
    ...new Set([...drift.driftedItems, ...invalidProvenanceIds]),
  ].sort((left, right) => left.localeCompare(right));

  const streams: HistoryRepairAllStreamResult[] = [];
  // A changed settings.json is taken over only by a repair that names it.
  const repairWarnings: string[] = [drift.workspaceStateMismatches, drift.workspaceStateMissing, drift.workspaceStateUnreadable].some((documents) => documents.length > 0) ? ["history_workspace_documents_need_explicit_repair"] : [];
  const totals = { repaired: 0, skipped_clean: 0, failed: 0 };
  for (const driftedId of targetedIds) {
    try {
      const result = await repairHistoryStream(
        driftedId,
        {
          ...options,
          auditContext: options.auditContextById?.[driftedId],
          auditContextById: undefined,
          mergeReceiptProof:
            options.mergeReceiptProofById?.[driftedId] ??
            options.mergeReceiptProof,
          mergeReceiptProofById: undefined,
        },
        workspace,
      );
      /* c8 ignore next -- mixed repaired/clean outcomes depend on live drift composition. */
      const outcome = result.changed ? "repaired" : "skipped_clean";
      totals[outcome] += 1;
      repairWarnings.push(
        ...result.warnings.map((warning) => `${driftedId}:${warning}`),
      );
      streams.push({
        id: driftedId,
        outcome,
        entries_rehashed: result.history.entries_rehashed,
        entries_patch_repaired: result.history.entries_patch_repaired,
        reconciled_with_item: result.history.reconciled_with_item,
        ...(result.reconciliation
          ? { reconciliation: result.reconciliation }
          : {}),
        ...(result.merge_receipt_proof
          ? { merge_receipt_proof: result.merge_receipt_proof }
          : {}),
        warnings: result.warnings,
      });
    } catch (error) {
      totals.failed += 1;
      streams.push({
        id: driftedId,
        outcome: "failed",
        /* c8 ignore next -- non-Error throws are normalized in defensive fallback. */
        error: error instanceof Error ? error.message : String(error),
        ...(await itemRevisionConflictRowFields(error, pmRoot)),
      });
    }
  }
  if (!options.dryRun) {
    await invalidateHistoryDriftCache(pmRoot);
  }

  return {
    all: true,
    dry_run: Boolean(options.dryRun),
    scanned_streams: items.length,
    drifted_streams: drift.driftedItems.length,
    provenance_invalid_streams: invalidProvenanceIds.length,
    streams,
    totals,
    warnings: [...new Set([...itemReadWarnings, ...repairWarnings])].sort(
      (left, right) => left.localeCompare(right),
    ),
    generated_at: nowIso(),
  };
}
