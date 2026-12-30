/**
 * @module sdk/lifecycle/close
 *
 * Implements the pm close command surface and its agent-facing runtime behavior.
 */
import { assertInitializedTracker } from "../environment/tracker-preflight.js";
import { enrichItemRevisionConflict, isItemRevisionConflict, itemRevisionConflictRowFields, type ItemRevisionConflictRowFields } from "./item-revision.js";
import { toErrorMessage } from "../runtime-primitives.js";
import {
  toItemRecord,
  isTerminalStatus,
  resolveItemTypeRegistry,
  resolveRuntimeFieldRegistry,
  resolveRuntimeStatusRegistry,
  type RuntimeStatusRegistry,
  EXIT_CODE,
  type GlobalOptions,
  PmCliError,
  buildItemNotFoundError,
  listAllItemMetadataLight,
  locateItem,
  readLocatedItem,
  mutateItem,
  resolvePmRoot,
  readSettings,
  resolveAuthor,
  resolveIsoOrRelative,
  shouldCompletePlanOnClose,
  getActiveExtensionRegistrations,
} from "../runtime-primitives.js";
import { runWithExactItemLookup } from "../../core/store/item-store.js";
import { collectBlockedByIds, indexBlockedByIds, resolveItemBlockers } from "../actionability.js";
import {
  applyTerminalOrderingPolicy,
  requireTerminalReasonWithRecovery,
  type CloseOperationOptions,
  type CloseOperationResult,
  type CloseEvidenceFollowUp,
  type CloseCompletionReceipt,
  type ReleasedClaimReceipt,
  type TerminalTransitionPolicy,
} from "../lifecycle-policy.js";
import type { ItemDeferredField, ItemDocument, ItemMetadata } from "../../types/index.js";
import { settleCompletionTime } from "./completion-time.js";
import { dropEarlierDuplicateMark, duplicateEvidence, isMarkedDuplicate, mayUnsetDuplicateMark, readEarlierDuplicateMark, schemaStoresDuplicateMark } from "./duplicate-mark.js";
import { readFailedTestRuns } from "./recorded-test-failures.js";
import { linkedTestsHaveSameIdentity } from "../test/entry.js";
import { isCloseStatus, isDoneStatus } from "../../core/item/status.js";
import { deferrableItemFieldByKey, outstandingDeferredFields } from "../../core/item/deferred-fields.js";
import { announceDependentWrites, type DependentChange } from "../../core/checkpoint/mutation-context.js";
import { WorkspaceTransactionInterruptedError } from "../workspace-transaction.js";
import { hashDocument } from "../../core/history/history.js";
import { resolveClaimPrincipal } from "../../core/shared/author.js";
import { clearClaimOwnership, releasedClaimByOther, releasedClaimWarning, type ClaimOwnership } from "./released-claim.js";
import { nowIso } from "../../core/shared/time.js";
import { isPmCliErrorDetails } from "../../core/shared/error-details.js";
import { unicodeSafePrefix } from "../../core/shared/text-normalization.js";
import type { PmCliErrorDetails, PmCliErrorDetailValue } from "../../core/shared/errors.js";
import { callerIdentityArgs, renderPmCommand, resolvePmCommandScopeArgs } from "../command-line.js";
import { mutateItemWithHistoryContextResolver, storedItemOf, type ItemMutationCallback } from "../../core/store/item-store.js";
import { activeItemRevisionExpectations, itemRevisionConflictGuidance, ownedTransactionCompensation } from "../../core/store/item-mutation-precondition.js";

/** Compatibility options for command-shaped close consumers. */
export interface CloseCommandOptions {
  /** Mutation author. */
  author?: string;
  /** Immutable history message. */
  message?: string;
  /** Closure validation mode. */
  validateClose?: string;
  /** Permit repeat closure. */
  force?: boolean;
  /** Structured resolution evidence. */
  resolution?: string;
  /** Expected outcome evidence. */
  expectedResult?: string;
  /** Actual outcome evidence. */
  actualResult?: string;
  /** Canonical duplicate target. */
  duplicateOf?: string;
  /** Actual completion time. */
  completedAt?: string;
}

/** Compatibility result for command-shaped close consumers. */
export interface CloseResult {
  /** Completion timestamp provenance sealed into this close event. */
  completion?: CloseCompletionReceipt;
  /** Closed item record. */
  item: Record<string, unknown>;
  /** Changed metadata fields. */
  changed_fields: string[];
  /** Evidence-only update guidance when acceptance fields are missing. */
  follow_up?: CloseEvidenceFollowUp;
  /** Validation and lifecycle receipts. */
  warnings: string[];
  /** Present when this close cleared an active claim another principal held (GH-1851). */
  released_claim?: ReleasedClaimReceipt;
}

interface AutoUnblockCandidate {
  id: string;
  blocker_ids: string[];
}

type CloseInlineFieldKey = "resolution" | "expected_result" | "actual_result";

interface CloseMutationContext {
  pmRoot: string;
  commandScope: string[];
  statusRegistry: RuntimeStatusRegistry;
  /** Whether an update asked for this closure, whose refusals must not name options only pm close takes. */
  routed: boolean;
  options: CloseOperationOptions;
  duplicateOf: string | undefined;
  /** The duplicate mark of an earlier closure and its texts, as the lock found them. */
  earlierMark: Readonly<Record<string, unknown>>;
  /** Metadata keys a closing update stores a value for, also one the item already has. */
  suppliedKeys: ReadonlySet<string> | undefined;
  /** Linked tests the item had before the closing request. */
  foundTests: ItemMetadata["tests"];
  /** Whether the workspace stores the runs of linked tests on their items. */
  recordsTestRuns: boolean;
  validateCloseMode: ValidateCloseMode;
  activeChildIds: string[];
  closeReason: string | undefined;
  closedAt: string;
  completedAt: string;
  lifecyclePolicy: TerminalTransitionPolicy;
  /** The closing caller's claim principal, judged by the same rule as pm claim. */
  claimPrincipal: string;
  /** The ownership the lock found, before an update that closes the item could change it (GH-1851). */
  foundOwnership: ClaimOwnership;
  /** Receives the claim this close clears from another principal. */
  onReleasedClaim: (receipt: ReleasedClaimReceipt) => void;
}

type ValidateCloseMode = "off" | "warn" | "strict";

const CLOSE_VALIDATION_FIELDS: Array<{
  key: keyof Pick<
    ItemMetadata,
    "resolution" | "expected_result" | "actual_result"
  >;
  label: string;
}> = [
  { key: "resolution", label: "resolution (--resolution)" },
  {
    key: "expected_result",
    label: "expected_result (--expected-result)",
  },
  { key: "actual_result", label: "actual_result (--actual-result)" },
];

function parseValidateCloseMode(
  raw: string | undefined,
): ValidateCloseMode | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized.length === 0 || normalized === "warn") {
    return "warn";
  }
  if (
    normalized === "off" ||
    normalized === "none" ||
    normalized === "disabled"
  ) {
    return "off";
  }
  if (normalized === "strict") {
    return "strict";
  }
  throw new PmCliError(
    `Invalid --validate-close mode "${raw}" (expected "off", "warn", or "strict")`,
    EXIT_CODE.USAGE,
  );
}

function findMissingCloseValidationFields(
  itemMetadata: ItemMetadata,
): (typeof CLOSE_VALIDATION_FIELDS)[number][] {
  const missing: (typeof CLOSE_VALIDATION_FIELDS)[number][] = [];
  for (const field of CLOSE_VALIDATION_FIELDS) {
    const rawValue = itemMetadata[field.key];
    if (typeof rawValue !== "string" || rawValue.trim().length === 0) {
      missing.push(field);
    }
  }
  return missing;
}

/**
 * Build an argv-safe update that appends acceptance evidence without repeating
 * a terminal transition. Given the revision the decision observed, the update
 * carries it as `--expect-hash`, so it is refused with item_revision_conflict
 * when another writer changed the item first, instead of replacing evidence
 * that writer added (GH-1850).
 */
function closeEvidenceRecovery(metadata: ItemMetadata, commandScope: readonly string[], options: CloseCommandOptions = {}, observedRevision?: string): { missing: string[]; suggested_retry: string; suggested_retry_args: string[] } | undefined {
  const missing = findMissingCloseValidationFields(metadata);
  if (missing.length === 0) return undefined;
  const values = { resolution: options.resolution, expected_result: options.expectedResult, actual_result: options.actualResult };
  const missingFlags = missing.map((field) => `--${field.key.replaceAll("_", "-")}`);
  const guard = observedRevision === undefined ? [] : ["--expect-hash", observedRevision];
  // A value that begins with a dash is bound inline: given apart, `--` would end option parsing and drop the guard.
  const evidence = (flag: string, value: string): string[] => (value.startsWith("-") ? [`${flag}=${value}`] : [flag, value]);
  const args = [...commandScope, "update", metadata.id, ...missing.flatMap((field, index) => evidence(missingFlags[index]!, values[field.key]?.trim() || "<value>")), ...guard];
  return { missing: missingFlags, suggested_retry: renderPmCommand(args), suggested_retry_args: args };
}

async function duplicateChainReferencesClosingItem(
  loadItemById: (id: string) => Promise<ItemMetadata | null>,
  initialDuplicateOf: unknown,
  closingId: string,
): Promise<boolean> {
  const visited = new Set<string>();
  let current = initialDuplicateOf;
  while (typeof current === "string" && current.trim().length > 0) {
    const currentId = current.trim();
    if (currentId === closingId) {
      return true;
    }
    if (visited.has(currentId)) {
      return false;
    }
    visited.add(currentId);
    current = (await loadItemById(currentId))?.duplicate_of;
  }
  return false;
}

function shouldApplyDuplicateFallback(value: unknown): boolean {
  return typeof value !== "string" || value.trim().length === 0;
}

async function assertDuplicateTargetExists(
  pmRoot: string,
  settings: Awaited<ReturnType<typeof readSettings>>,
  duplicateOf: string | undefined,
  closingId: string,
  commandScope: readonly string[],
  callerIdentity: readonly string[],
): Promise<string | undefined> {
  const rawTarget = duplicateOf?.trim();
  if (!rawTarget) {
    return undefined;
  }
  /** The way out where the mark on the target is wrong, unless the workspace forbids it. */
  const clearMark = mayUnsetDuplicateMark(resolveRuntimeFieldRegistry(settings.schema).definitions)
    ? [`If ${rawTarget} is no duplicate, remove its mark with ${renderPmCommand([...commandScope, "update", rawTarget, "--unset", "duplicate-of", ...callerIdentity])}, then retry this close.`]
    : [];
  if (rawTarget === closingId) {
    throw new PmCliError(
      "An item cannot be closed as a duplicate of itself.",
      EXIT_CODE.USAGE,
      {
        code: "duplicate_target_self",
        why: "--duplicate-of must identify the canonical item that should remain open or already represent the work.",
      },
    );
  }
  const typeRegistry = resolveItemTypeRegistry(
    settings,
    getActiveExtensionRegistrations(),
  );
  const itemCache = new Map<string, ItemMetadata | null>();
  const loadItemById = async (id: string): Promise<ItemMetadata | null> => {
    if (itemCache.has(id)) {
      return itemCache.get(id) ?? null;
    }
    const located = await locateItem(
      pmRoot,
      id,
      settings.id_prefix,
      settings.item_format,
      typeRegistry.type_to_folder,
    );
    if (!located) {
      itemCache.set(id, null);
      return null;
    }
    const { document } = await readLocatedItem(located, {
      schema: settings.schema,
    });
    itemCache.set(id, document.metadata);
    return document.metadata;
  };
  const target = await loadItemById(rawTarget);
  if (!target) {
    throw new PmCliError(
      `Duplicate target "${rawTarget}" was not found. Create or locate the canonical item first.`,
      EXIT_CODE.USAGE,
      {
        code: "duplicate_target_missing",
        why: "Duplicate closure should point at a real canonical pm item so future dedupe and changelog tooling can trace the relationship.",
        examples: [
          `pm close ${closingId} "Duplicate of ${rawTarget}" --duplicate-of ${rawTarget}`,
        ],
        nextSteps: [
          "Run pm search/list to find the canonical item, then retry with --duplicate-of <id>.",
        ],
      },
    );
  }
  if (
    await duplicateChainReferencesClosingItem(
      loadItemById,
      target.duplicate_of,
      closingId,
    )
  ) {
    throw new PmCliError(
      `Circular duplicate reference detected. Target "${rawTarget}" points back to "${closingId}".`,
      EXIT_CODE.USAGE,
      {
        code: "duplicate_target_circular",
        why: "Circular duplicate relationships create loops for dedupe and status propagation tooling.",
        nextSteps: [
          "Choose the existing canonical item as the --duplicate-of target.",
          ...clearMark,
        ],
      },
    );
  }
  if (
    typeof target.duplicate_of === "string" &&
    target.duplicate_of.trim().length > 0
  ) {
    throw new PmCliError(
      `Duplicate target "${rawTarget}" is already marked as a duplicate of "${target.duplicate_of.trim()}".`,
      EXIT_CODE.USAGE,
      {
        code: "duplicate_target_is_duplicate",
        why: "Duplicate closure should point directly at the canonical item, not another duplicate.",
        examples: [
          `pm close ${closingId} "Duplicate of ${target.duplicate_of.trim()}" --duplicate-of ${target.duplicate_of.trim()}`,
        ],
        nextSteps: [
          "Use the canonical item referenced by duplicate_of as the --duplicate-of target.",
          ...clearMark,
        ],
      },
    );
  }
  return target.id;
}

function findActiveChildIds(
  items: ItemMetadata[],
  parentId: string,
  statusRegistry: RuntimeStatusRegistry,
): string[] {
  return items
    .filter(
      (item) =>
        item.parent === parentId &&
        !isTerminalStatus(item.status, statusRegistry),
    )
    .map((item) => item.id)
    .sort((left, right) => left.localeCompare(right));
}

function findAutoUnblockCandidates(
  items: ItemMetadata[],
  closedId: string,
  statusRegistry: RuntimeStatusRegistry,
): AutoUnblockCandidate[] {
  const itemsById = new Map(
    items.map((item) => [item.id.trim().toLowerCase(), item]),
  );
  const blockerIdsByItem = indexBlockedByIds(items);
  const normalizedClosedId = closedId.trim().toLowerCase();
  const blockedStatuses = statusRegistry.blocked_statuses;
  return items
    .filter((item) => blockedStatuses.has(item.status))
    .map((item) => ({
      item,
      blockerIds: blockerIdsByItem.get(item.id.trim().toLowerCase())!,
    }))
    .filter(({ blockerIds }) => blockerIds.includes(normalizedClosedId))
    .filter(({ blockerIds }) =>
      blockerIds.every((blockerId) => {
        if (blockerId === normalizedClosedId) {
          return true;
        }
        const blocker = itemsById.get(blockerId);
        return (
          blocker !== undefined &&
          isTerminalStatus(blocker.status, statusRegistry)
        );
      }),
    )
    .map(({ item, blockerIds }) => ({ id: item.id, blocker_ids: blockerIds }))
    .sort((left, right) => left.id.localeCompare(right.id));
}

/** How the history and the note of a dependent name the closure that unblocked it. */
export const autoUnblockMessage = (closedId: string): string => `Auto-unblocked after blocker ${closedId} closed`;

async function autoUnblockResolvedDependents(
  pmRoot: string,
  settings: Awaited<ReturnType<typeof readSettings>>,
  candidates: ReturnType<typeof findAutoUnblockCandidates>,
  /** The id the closure was planned for, and the one the stored item records, which can differ. */
  closedIds: readonly [string, string],
  author: string,
  statusRegistry: RuntimeStatusRegistry,
  typeToFolder: Record<string, string>,
  commandScope: readonly string[],
  releasedClaim: ReleasedClaimReceipt | undefined,
): Promise<string[]> {
  const [closedId] = closedIds;
  const unblocking = (id: string, resolved: readonly string[], blockers = resolved): DependentChange => ({ id, status: statusRegistry.open_status, note: `${autoUnblockMessage(closedId)}; all blockers resolved (${resolved.join(", ")}).`, blockers });
  const dependents = await announceDependentWrites(pmRoot, closedIds, candidates.map((candidate) => unblocking(candidate.id, candidate.blocker_ids)));
  /** The blockers of the dependent as locked and their state now, whichever side names the link, by the rule every read surface uses. */
  const currentBlockers = async (metadata: ItemMetadata): Promise<ReturnType<typeof resolveItemBlockers>> => {
    const current = await listAllItemMetadataLight(pmRoot, settings.item_format, typeToFolder, undefined, settings.schema);
    // The locked item speaks for itself: a caller can have changed the in-process copy the tracker read returns.
    const itemsById = new Map([...current, metadata].map((item) => [item.id.trim().toLowerCase(), item]));
    return resolveItemBlockers(metadata, itemsById, statusRegistry);
  };
  const warnings: string[] = [];
  const unblockedIds: string[] = [];
  // Dependents the fan-out could not unblock; only another close would have retried them. Revision
  // conflicts can be retried with a fresh revision, every other failure needs its cause fixed first.
  const conflictIds: string[] = [];
  const failed: Array<{ id: string; reason: string }> = [];
  let conflict: PmCliError | undefined;
  for (const candidate of candidates) {
    let blockerIds = candidate.blocker_ids;
    let skipped: string | undefined;
    try {
      const unblocked = await dependents.write(candidate.id, () => mutateItem({
        pmRoot,
        settings,
        id: candidate.id,
        op: "update",
        author,
        message: autoUnblockMessage(closedId),
        skipNoop: true,
        async mutate(document) {
          // Another writer can have changed the dependent or its blockers since the candidates were read, so the locked item and a fresh read decide (pm-knqs5f).
          const blockers = await currentBlockers(document.metadata);
          const unresolved = blockers.filter((blocker) => !blocker.resolved).map((blocker) => blocker.id);
          const lockedIds = blockers.map((blocker) => blocker.id);
          const resolvedIds = [...new Set([...candidate.blocker_ids, ...lockedIds])];
          const change = unblocking(candidate.id, resolvedIds, lockedIds);
          if (!statusRegistry.blocked_statuses.has(document.metadata.status)) skipped = `status=${document.metadata.status}`;
          else if (unresolved.length > 0) skipped = `unresolved_blockers=${unresolved.join(",")}`;
          else skipped = await dependents.confirm(change, document);
          if (skipped !== undefined) return { changedFields: [] };
          blockerIds = resolvedIds;
          /* c8 ignore start -- normal auto-unblock candidates carry dependency metadata; fallback preserves hand-edited scalar-only blockers. */
          const dependencies = document.metadata.dependencies ?? [];
          /* c8 ignore stop */
          const remainingDependencies = dependencies.filter((dependency) => {
            const dependencyId = dependency.id.trim().toLowerCase();
            return (
              dependency.kind !== "blocked_by" ||
              !blockerIds.includes(dependencyId)
            );
          });
          const previousStatus = document.metadata.status;
          document.metadata.status = change.status;
          delete document.metadata.blocked_by;
          delete document.metadata.blocked_reason;
          document.metadata.unblock_note = change.note;
          if (remainingDependencies.length > 0) {
            document.metadata.dependencies = remainingDependencies;
          } else {
            delete document.metadata.dependencies;
          }
          const changedFields = [
            "status",
            "blocked_by",
            "blocked_reason",
            "unblock_note",
          ];
          if (settleCompletionTime(document.metadata, previousStatus, statusRegistry, nowIso())) changedFields.push("completed_at");
          if (remainingDependencies.length !== dependencies.length) {
            changedFields.push("dependencies");
          }
          return {
            changedFields,
          };
        },
      }));
      if (skipped !== undefined) {
        warnings.push(`auto_unblock_skipped:${unblocked.item.id}:${skipped}`);
        continue;
      }
      warnings.push(
        `auto_unblocked:${unblocked.item.id}:resolved_blockers=${blockerIds.join(",")}`,
      );
      unblockedIds.push(unblocked.item.id);
      /* c8 ignore start -- defensive fan-out failure path; normal lock/claim state is auditable and still unblocks. The revision specs exercise the kept conflict through the typed refusal below. */
    } catch (error) {
      // The transaction finishes the rest when it runs again.
      if (error instanceof WorkspaceTransactionInterruptedError) throw error;
      const reason =
        error instanceof Error
          ? error.message.replace(/\s+/g, " ").trim()
          : "unknown";
      // A guarded dependent the caller declared a revision for refuses typed after the fan-out (pm-gh1576).
      if (isItemRevisionConflict(error)) {
        conflict ??= error;
        conflictIds.push(candidate.id);
      } else {
        failed.push({ id: candidate.id, reason });
      }
      warnings.push(`auto_unblock_failed:${candidate.id}:${reason}`);
    }
    /* c8 ignore stop */
  }
  if (conflict !== undefined) {
    // Attach the dependent's change evidence first, so the pending list joins it instead of displacing it.
    const enriched = await enrichItemRevisionConflict(conflict, pmRoot) as PmCliError;
    // Discovery spans every blocked-role status, the same set the fan-out drew its candidates from.
    const blockedStatuses = [...statusRegistry.blocked_statuses].sort().join(",");
    throw postCloseDependentConflict(enriched, { closedId, unblockedIds, conflictIds, failed, openStatus: statusRegistry.open_status, blockedStatuses, commandScope, releasedClaim });
  }
  return warnings;
}

/** Dependents a post-close refusal names, so its diagnostics stay inside the error-details byte ceiling. */
const POST_CLOSE_REPORT_LIMIT = 10;

/** Recovery commands a post-close refusal lists, discovery step included. */
const POST_CLOSE_STEP_LIMIT = 20;

/** Lists trimmed, in order, until the merged post-close details fit the error-details ceiling; each keeps its floor. */
const POST_CLOSE_DETAIL_TRIMS = [
  { list: "auto_unblock_failed", omitted: "auto_unblock_failed_omitted", floor: 0 },
  { list: "changes_since", omitted: "changes_since_omitted", floor: 0 },
  { list: "pending_unblock", omitted: "pending_unblock_omitted", floor: 1 },
] as const;

/**
 * Trim the merged post-close details until the error host renders them whole:
 * other failures first, then the revision change evidence, then pending ids
 * (one always stays). Each dropped entry is counted in its list's omitted
 * field, so a reader knows the list is partial.
 *
 * The lists are cut to fit beside the claim's omission marker, whatever the
 * claim, so what they keep never depends on it: a claim too large to fit is
 * the part dropped, not a dependent to unblock (Codex reviews on PR #1862).
 */
function fitPostCloseDetails(details: Record<string, PmCliErrorDetailValue>): PmCliErrorDetails {
  const claim = details.released_claim;
  delete details.released_claim;
  details.released_claim_omitted = "byte_limit";
  trimPostCloseLists(details);
  delete details.released_claim_omitted;
  if (claim !== undefined) {
    details.released_claim = claim;
    if (!fitsDetailCeiling(details)) {
      delete details.released_claim;
      details.released_claim_omitted = "byte_limit";
    }
  }
  return details;
}

/** Whether details fit the error's byte ceiling, without narrowing the caller's record. */
function fitsDetailCeiling(details: Record<string, PmCliErrorDetailValue>): boolean {
  return isPmCliErrorDetails(details);
}

/** Drop the last entries of each bounded list until the details fit, counting what each list omits. */
function trimPostCloseLists(details: Record<string, PmCliErrorDetailValue>): void {
  for (const trim of POST_CLOSE_DETAIL_TRIMS) {
    const list = details[trim.list];
    if (!Array.isArray(list)) continue;
    while (list.length > trim.floor && !isPmCliErrorDetails(details)) {
      list.pop();
      Reflect.set(details, trim.omitted, Number(details[trim.omitted]) + 1);
    }
  }
}

/** Name at most the report limit of ids, then count the rest. */
function boundedIdList(ids: readonly string[]): string {
  const omitted = ids.length - POST_CLOSE_REPORT_LIMIT;
  return `${ids.slice(0, POST_CLOSE_REPORT_LIMIT).join(", ")}${omitted > 0 ? `, and ${omitted} more` : ""}`;
}

/**
 * The refusal for a guarded dependent whose auto-unblock refused after the close
 * committed. The dependent's own guidance says to retry with --expect-hash, but
 * a repeated close is refused as terminal, so the remedy names only what
 * remains: unblocking each dependent whose revision conflicted, in the caller's
 * tracker scope and with the configured open status the automatic unblock would
 * have written, and fixing the cause of every other failed unblock first.
 */
/** `reason` of a revision refusal close rewrote into its post-close auto-unblock report. */
const POST_CLOSE_AUTO_UNBLOCK_REFUSED_REASON = "post_close_auto_unblock_refused";

function postCloseDependentConflict(conflict: PmCliError, fanOut: {
  closedId: string;
  unblockedIds: readonly string[];
  conflictIds: readonly string[];
  failed: ReadonlyArray<{ id: string; reason: string }>;
  openStatus: string;
  blockedStatuses: string;
  commandScope: readonly string[];
  /** The claim the committed close released, which the refusal reports since the close's own result is lost (GH-1851). */
  releasedClaim: ReleasedClaimReceipt | undefined;
}): PmCliError {
  const { closedId, conflictIds, failed, commandScope } = fanOut;
  const dependent = String(conflict.context.item_id);
  const unblock = (id: string) => renderPmCommand([...commandScope, "update", id, "--status", fanOut.openStatus, "--unset", "blocked_by", "--unset", "blocked_reason", "--expect-hash", `${id}=<item_hash>`]);
  // Reasons are bounded too: the whole details object is dropped if it outgrows the ceiling.
  const reported = failed.slice(0, POST_CLOSE_REPORT_LIMIT).map((entry) => ({ id: entry.id, reason: unicodeSafePrefix(entry.reason, 160) }));
  const otherFailures = failed.length === 0
    ? ""
    : ` Auto-unblocking also failed for ${boundedIdList(failed.map((entry) => entry.id))}; details.auto_unblock_failed gives the reasons it kept (auto_unblock_failed_omitted counts the rest; their get step shows the item). Fix that cause before unblocking it.`;
  // The fan-out warnings are dropped with the refusal, so ids past the report limit are found by listing instead.
  const discovery = renderPmCommand([...commandScope, "list", "--status", fanOut.blockedStatuses, "--fields", "id,title,blocked_by,dependencies", "--limit", "200"]);
  const allSteps = [
    ...conflictIds.slice(0, POST_CLOSE_REPORT_LIMIT).flatMap((id) => [renderPmCommand([...commandScope, "get", id, "--json"]), unblock(id)]),
    ...reported.map((entry) => renderPmCommand([...commandScope, "get", entry.id, "--json"])),
  ];
  // Partial when ids were omitted or when the step cap cuts a dependent's step: either way, list them instead.
  const truncated = conflictIds.length > POST_CLOSE_REPORT_LIMIT || failed.length > POST_CLOSE_REPORT_LIMIT || allSteps.length > POST_CLOSE_STEP_LIMIT;
  const steps = allSteps.slice(0, truncated ? POST_CLOSE_STEP_LIMIT - 1 : POST_CLOSE_STEP_LIMIT);
  return new PmCliError(`${closedId} was closed, but auto-unblocking ${dependent} was refused. ${conflict.message}`, conflict.exitCode, {
    ...conflict.context,
    // This report's commands are scoped already; hosts must not re-render it as a plain revision refusal.
    reason: POST_CLOSE_AUTO_UNBLOCK_REFUSED_REASON,
    examples: itemRevisionConflictGuidance(dependent, false, { scopeArgs: commandScope }).examples,
    required: `The close of ${closedId} is complete; do not retry it. Only unblocking ${conflictIds.length === 1 ? dependent : `the guarded dependents it refused (${boundedIdList(conflictIds)})`} remains: re-read each one (pm get <id> --json reports item_hash), check that every blocker it declares is resolved, then unblock it with ${unblock(dependent)}${conflictIds.length === 1 ? "" : " for each id"}.${otherFailures}${truncated ? ` This refusal does not list a step for every dependent left blocked; list them with ${discovery}, and while it reports has_more, continue with --after <next_cursor>.` : ""}`,
    nextSteps: truncated ? [...steps, discovery] : steps,
    details: fitPostCloseDetails({
      ...structuredClone(conflict.context.details),
      pending_unblock: conflictIds.slice(0, POST_CLOSE_REPORT_LIMIT),
      pending_unblock_omitted: Math.max(0, conflictIds.length - POST_CLOSE_REPORT_LIMIT),
      auto_unblock_failed: reported,
      auto_unblock_failed_omitted: Math.max(0, failed.length - POST_CLOSE_REPORT_LIMIT),
      ...(fanOut.releasedClaim === undefined ? {} : { released_claim: { ...fanOut.releasedClaim } }),
    }),
    // Every committed write before the refusal: the close and each dependent already unblocked.
    side_effects: [{ path: `history/${closedId}.jsonl`, op: "close" }, ...fanOut.unblockedIds.map((id) => ({ path: `history/${id}.jsonl`, op: "update" }))],
  });
}

/** A guarded dependent whose auto-unblock refused after a bulk row's close committed. */
export type DependentRevisionConflict = ItemRevisionConflictRowFields & { item_id: string; error: string };

/**
 * Bulk-row fields for a row whose close committed before a guarded dependent's
 * auto-unblock refused (the refusal discloses the close in `side_effects`), or
 * undefined for any other failure (pm-gh1576).
 */
export async function committedCloseDependentConflict(
  error: unknown,
  id: string,
  pmRoot: string,
): Promise<{ warnings: string[]; dependent_revision_conflict: DependentRevisionConflict; released_claim?: ReleasedClaimReceipt } | undefined> {
  if (!isItemRevisionConflict(error) || !error.context.side_effects?.some((effect) => `${effect.op}:${effect.path}` === `close:history/${id}.jsonl`)) return undefined;
  const dependent = String(error.context.item_id);
  const unblocked = error.context.side_effects!.filter((effect) => effect.op === "update").map((effect) => effect.path.slice("history/".length, -".jsonl".length));
  // The committed close may also have released another principal's claim; its refusal records it, and the row keeps it.
  const released = Object(error.context.details).released_claim as ReleasedClaimReceipt | undefined;
  return {
    warnings: [
      ...(released === undefined ? [] : [releasedClaimWarning(id, released)]),
      ...unblocked.map((unblockedId) => `auto_unblocked:${unblockedId}`),
      `auto_unblock_refused:${dependent}:item_revision_conflict`,
    ],
    ...(released === undefined ? {} : { released_claim: released }),
    dependent_revision_conflict: { item_id: dependent, error: toErrorMessage(error), ...(await itemRevisionConflictRowFields(error, pmRoot)) },
  };
}


function applyInlineCloseFields(
  metadata: ItemMetadata,
  options: CloseCommandOptions,
): CloseInlineFieldKey[] {
  const changedFields: CloseInlineFieldKey[] = [];
  const inlineCloseFields: Array<{
    option: string | undefined;
    key: CloseInlineFieldKey;
  }> = [
    { option: options.resolution, key: "resolution" },
    { option: options.expectedResult, key: "expected_result" },
    { option: options.actualResult, key: "actual_result" },
  ];
  for (const { option, key } of inlineCloseFields) {
    if (typeof option !== "string") {
      continue;
    }
    const trimmed = option.trim();
    if (trimmed.length === 0) {
      continue;
    }
    metadata[key] = trimmed;
    changedFields.push(key);
  }
  return changedFields;
}

function applyDuplicateCloseMetadata(
  metadata: ItemMetadata,
  duplicateOf: string | undefined,
): CloseInlineFieldKey[] {
  if (duplicateOf === undefined) {
    return [];
  }
  metadata.duplicate_of = duplicateOf;
  const duplicateFallbackFields: CloseInlineFieldKey[] = [];
  for (const { key, value } of duplicateEvidence(duplicateOf)) {
    if (shouldApplyDuplicateFallback(metadata[key])) {
      metadata[key] = value;
      duplicateFallbackFields.push(key);
    }
  }
  return duplicateFallbackFields;
}

/**
 * Options the refused close supplied, rendered as attached `--flag=value`
 * tokens so a value that starts with a hyphen stays a value. The refused write
 * persisted none of them, so the retry must carry them again.
 */
function suppliedCloseOptionTokens(options: CloseOperationOptions, missingFlags: ReadonlySet<string>): string[] {
  const valued: Array<[string, string | undefined]> = [
    ["--duplicate-of", options.duplicateOf],
    ["--resolution", options.resolution],
    ["--expected-result", options.expectedResult],
    ["--actual-result", options.actualResult],
    ["--validate-close", options.validateClose],
    ["--completed-at", options.completedAt],
    ["--message", options.message],
    ["--author", options.author],
  ];
  const tokens = valued.flatMap(([flag, value]) => (missingFlags.has(flag) || value === undefined || value.trim().length === 0 ? [] : [`${flag}=${value}`]));
  return options.force === true ? [...tokens, "--force"] : tokens;
}

/** What repeating a refused close on the command line depends on. */
type CloseRetryContext = Pick<CloseMutationContext, "pmRoot" | "commandScope" | "options">;

/**
 * The refused close as command-line tokens, with the given reason and without
 * the omitted flags, or the cause why no command can repeat it.
 */
function repeatClose(id: string, reason: readonly string[], context: CloseRetryContext, omit: ReadonlySet<string>): string[] | string {
  // An SDK-only lifecycle override (requireCloseReason, orderingEdges) has no CLI spelling, so a CLI close
  // would perform a different transition: retry the SDK call itself, with the evidence supplied.
  const overrides = Object.entries(context.options.lifecyclePolicy ?? {}).filter(([, value]) => value !== undefined).map(([key]) => key);
  if (overrides.length > 0) return `its lifecyclePolicy override (${overrides.join(", ")}) has no CLI spelling`;
  // An explicitly blank author is attributed differently from an omitted one, and pm close refuses an empty --author.
  if (context.options.author?.trim() === "") return "its explicitly blank author has no CLI spelling (pm close refuses an empty --author)";
  // An SDK or MCP guard never reaches argv, so the retry carries every revision the active scopes expect
  // on this tracker, including guards on dependents the close would auto-unblock.
  const guards = activeItemRevisionExpectations(context.pmRoot);
  if (guards === undefined) return "its revision guards cannot be replayed as typed (nested revision guards expect different revisions of one item, or a write in the same operation advanced a guarded revision)";
  return [...context.commandScope, "close", id, ...reason, ...suppliedCloseOptionTokens(context.options, omit), ...guards.map((guard) => `--expect-hash=${guard}`)];
}

/**
 * Refuse a strict close that lacks close evidence (pm-gh1676). pm close accepts
 * every missing field itself, so the retry is the same close with the missing
 * flags added: one write, one history entry. It carries every option the
 * refused close supplied, and the reason as `--reason=<text>` so a reason that
 * looks like a flag is not parsed as one. The CLI re-renders the retry from
 * the caller's exact argv; a separate pm update stays only as a secondary route.
 * A close with an SDK-only lifecycle override gets no CLI retry, since none can
 * reproduce that override; it is told to retry the SDK call with the evidence.
 */
function closeValidationMissingFieldsError(
  metadata: ItemMetadata,
  missingFields: ReadonlyArray<(typeof CLOSE_VALIDATION_FIELDS)[number]>,
  context: CloseRetryContext & Pick<CloseMutationContext, "closeReason">,
): PmCliError {
  const missingLabels = missingFields.map((field) => field.label);
  const missingFlags = missingFields.map((field) => `--${field.key.replaceAll("_", "-")}`);
  const placeholders = missingFlags.flatMap((flag) => [flag, "<value>"]);
  const updateTokens = [...context.commandScope, "update", metadata.id, ...placeholders];
  const message = `Cannot close item ${metadata.id}: missing ${missingLabels.join(", ")}. Populate fields or use --validate-close warn.`;
  const warnStep = "Use --validate-close warn only when governance permits an evidenced exception.";
  const reason = context.closeReason === undefined ? [] : [`--reason=${context.closeReason}`];
  const retry = repeatClose(metadata.id, reason, context, new Set(missingFlags));
  if (typeof retry === "string") {
    return new PmCliError(message, EXIT_CODE.USAGE, {
      code: "close_validation_missing_fields",
      required: `Pass ${missingFields.map((field) => field.key).join(", ")} on the same SDK close; ${retry}, so no CLI retry reproduces it.`,
      recovery: { missing: missingFlags, next_best_command: renderPmCommand(updateTokens) },
      nextSteps: ["Retry the same SDK close with the missing evidence supplied, inside the same lifecycle policy and revision guards.", warnStep],
    });
  }
  const closeTokens = [...retry, ...placeholders];
  return new PmCliError(message, EXIT_CODE.USAGE, {
    code: "close_validation_missing_fields",
    // Truthful whether or not a host keeps the retry: the CLI withdraws it for commands (close-task)
    // that cannot accept the evidence flags.
    required: `Supply ${missingFlags.join(", ")}: pm close accepts them and records them in the same write as the closure.`,
    recovery: {
      missing: missingFlags,
      suggested_retry: renderPmCommand(closeTokens),
      suggested_retry_args: closeTokens,
      next_best_command: renderPmCommand(updateTokens),
    },
    nextSteps: [
      "Run recovery.suggested_retry when it is present: the same close with the missing flags added, so one write records the evidence and the closure.",
      "Without it, record the evidence with recovery.next_best_command, then repeat the original close.",
      warnStep,
    ],
  });
}

/**
 * Refuse a strict close while a deferred strict-required field still has no
 * value (GH-1713): the deferral let the item be created, never finished. The
 * recovery supplies each deferred field through pm update, which resolves the
 * deferral on the same write, and then repeats the close.
 */
function closeValidationDeferredFieldsError(
  metadata: ItemMetadata,
  deferred: readonly ItemDeferredField[],
  commandScope: readonly string[],
  options: Pick<CloseCommandOptions, "author" | "force">,
): PmCliError {
  const flags = deferred.map((entry) => deferrableItemFieldByKey(entry.field)!.flag);
  const updateTokens = [...commandScope, "update", metadata.id, ...callerIdentityArgs(options), ...flags.flatMap((flag) => [flag, "<value>"])];
  return new PmCliError(
    `Cannot close item ${metadata.id}: deferred fields still have no value (${deferred.map((entry) => entry.field).join(", ")}). Supply them or use --validate-close warn.`,
    EXIT_CODE.USAGE,
    {
      code: "close_validation_deferred_fields",
      required: `Supply ${flags.join(", ")}: each was deferred at create (${deferred.map((entry) => `${entry.field}: ${entry.reason}`).join("; ")}).`,
      recovery: { missing: flags, next_best_command: renderPmCommand(updateTokens) },
      nextSteps: [
        "Record the now-known values with recovery.next_best_command; the update resolves each deferral, then repeat the close.",
        "Use --validate-close warn only when governance permits closing with deferred values still unknown.",
      ],
    },
  );
}

/** Refuse (strict) or warn about deferred fields that still have no value when an item closes. */
function collectDeferredFieldCloseWarnings(
  metadata: ItemMetadata,
  validateCloseMode: Exclude<ValidateCloseMode, "off">,
  context: Pick<CloseMutationContext, "commandScope" | "options">,
): string[] {
  const deferred = outstandingDeferredFields(metadata);
  if (deferred.length === 0) return [];
  if (validateCloseMode === "strict") throw closeValidationDeferredFieldsError(metadata, deferred, context.commandScope, context.options);
  return [`close_validation_deferred_fields:${metadata.id}:${deferred.map((entry) => entry.field).join(",")}`];
}

/**
 * Refuse a strict close over children that are still open
 * (pm-strict-children-refusal): name them, and what can be done about them. Each
 * child has its own holder, revision and evidence, which this refusal does not
 * know, so it prints the command that shows them and none that changes them.
 */
function closeValidationActiveChildrenError(metadata: ItemMetadata, activeChildIds: readonly string[], context: Parameters<typeof collectFailedTestWarnings>[2]): PmCliError {
  const { id } = metadata;
  const list = renderPmCommand([...context.commandScope, "list", "--parent", id, "--fields", "id,title,status,assignee"]);
  // No single command stores the other edits of an update and closes over open children.
  const retry = context.routed ? undefined : repeatClose(id, ["<why the children may stay open>"], context, new Set(["--validate-close"]));
  let anyway = "store the other fields with an update of their own, then close with pm close, --validate-close warn and the reason why.";
  // The warning close passes over every other finding too, so it is no way out while a linked test failed.
  if (collectFailedTestWarnings(metadata, "warn", context).length > 0) anyway = "settle the linked tests first: they failed when they last ran, and --validate-close warn would pass over that as well.";
  else if (typeof retry === "string") anyway = `repeat the same SDK close with validateClose "warn" and the reason why; ${retry}.`;
  else if (retry !== undefined) anyway = `close with the reason why: ${renderPmCommand([...retry, "--validate-close", "warn"])}`;
  return new PmCliError(`Cannot close item ${id}: active child items remain open (${activeChildIds.join(", ")}).`, EXIT_CODE.USAGE, {
    code: "close_validation_active_children",
    required: `Close, cancel or move the open children of ${id}, then repeat the same ${context.routed ? "update" : "close"}.`,
    why: "The item would say that its work is done while a part of it is still open.",
    recovery: { next_best_command: list },
    nextSteps: [
      `See the open children and who holds them with ${list}`,
      "Close each finished one with its own evidence (pm close), cancel one that is no longer needed, or give one that belongs elsewhere another parent (pm update --parent).",
      `Where they may stay open, ${anyway}`,
    ],
  });
}

/**
 * Refuse (strict) or report the linked tests that failed when they last ran
 * (GH-1915). Runs count only while the workspace records them, because
 * otherwise no passing run could take the place of a stored failure, and not
 * for a duplicate, whose work another item tracks. A test the closing request
 * itself links is not judged: the item has no run of it yet that a new one
 * could replace before the request succeeds.
 */
function collectFailedTestWarnings(
  metadata: ItemMetadata,
  validateCloseMode: Exclude<ValidateCloseMode, "off">,
  context: CloseRetryContext & Pick<CloseMutationContext, "foundTests" | "recordsTestRuns" | "routed">,
): string[] {
  if (!context.recordsTestRuns || isMarkedDuplicate(metadata)) return [];
  const tests = metadata.tests?.filter((test) => context.foundTests?.some((found) => linkedTestsHaveSameIdentity(found, test)));
  const failures = readFailedTestRuns({ tests, test_runs: metadata.test_runs }).join(", ");
  if (failures === "") return [];
  const { id } = metadata;
  const rerun = renderPmCommand([...context.commandScope, "test", id, "--run", ...callerIdentityArgs(context.options)]);
  if (validateCloseMode === "warn") return [`close_linked_test_failed:${id}:${failures}:${rerun}`];
  // The recorded run is a change of the item, so a guard on the revision before it refuses the repeated write.
  const isGuarded = activeItemRevisionExpectations(context.pmRoot)?.length !== 0;
  const required = `Record a passing run of all linked tests with ${rerun}, then repeat the same ${context.routed ? "update" : "close"}${isGuarded ? " with the item_hash that pm get reports after the run" : ""}.`;
  const retry = repeatClose(id, ["<why the failed run does not count>"], context, new Set(["--validate-close", ...(context.routed ? ["--message"] : [])]));
  const exception = typeof retry === "string"
    ? `Where the failure does not count, repeat the same SDK close with validateClose "warn" and the reason why; ${retry}.`
    : `Where the failure does not count, ${context.routed ? "only pm close takes the reason why. It stores the closure and none of the other fields of this update" : "close with the reason why"}: ${renderPmCommand([...retry, "--validate-close", "warn"])}`;
  throw new PmCliError(`Cannot close item ${id}: its linked tests failed when they last ran (${failures}).`, EXIT_CODE.USAGE, {
    code: "close_linked_test_failed",
    required,
    why: "The item would say that its work is done while its own record says that a test failed.",
    recovery: { next_best_command: rerun },
    nextSteps: [required, exception],
  });
}

function collectCloseValidationWarnings(
  metadata: ItemMetadata,
  validateCloseMode: ValidateCloseMode,
  activeChildIds: string[],
  context: Pick<CloseMutationContext, "pmRoot" | "commandScope" | "closeReason" | "options" | "routed" | "recordsTestRuns" | "foundTests">,
): string[] {
  const warnings: string[] = [];
  if (validateCloseMode !== "off") {
    warnings.push(...collectDeferredFieldCloseWarnings(metadata, validateCloseMode, context));
    const missingFields = findMissingCloseValidationFields(metadata);
    if (missingFields.length > 0) {
      const missingLabels = missingFields.map((field) => field.label);
      if (validateCloseMode === "strict") {
        throw closeValidationMissingFieldsError(metadata, missingFields, context);
      }
      warnings.push(
        `close_validation_missing_fields:${metadata.id}:${missingLabels.join(",")}`,
      );
    }
    if (activeChildIds.length > 0) {
      if (validateCloseMode === "strict") {
        throw closeValidationActiveChildrenError(metadata, activeChildIds, context);
      }
      warnings.push(
        `close_validation_active_children:${metadata.id}:${activeChildIds.join(",")}`,
      );
    }
    warnings.push(...collectFailedTestWarnings(metadata, validateCloseMode, context));
    return warnings;
  }
  if (activeChildIds.length > 0) {
    warnings.push(
      `closed_with_active_children:${metadata.id}:${activeChildIds.join(",")}`,
    );
  }
  return warnings;
}

function applyCloseReason(
  metadata: ItemMetadata,
  closeReason: string | undefined,
): string[] {
  if (closeReason !== undefined) {
    metadata.close_reason = closeReason;
    return ["close_reason"];
  }
  return [];
}

/** Refuse to close an item that already holds the close status, unless the caller forces a repeat closure. */
function assertNotClosedYet(document: ItemDocument, plan: ClosePlan, hasOtherEdits: boolean): void {
  const { metadata } = document;
  if (plan.options.force || !isCloseStatus(metadata.status, plan.statusRegistry)) return;
  const forceStep = "Use --force only for an intentional repeat closure.";
  if (!plan.routed) {
    throw new PmCliError(
      `Item ${metadata.id} is already terminal; use pm update to append acceptance evidence, or --force only for an intentional repeat closure.`,
      EXIT_CODE.CONFLICT,
      { code: "terminal_state_conflict", recovery: closeEvidenceRecovery(metadata, plan.commandScope, plan.options, hashDocument(storedItemOf(document))) },
    );
  }
  // No command is offered: only the caller's own update carries every edit that was not written.
  const required = hasOtherEdits
    ? "Repeat the same update without the close status and reason to store its other edits. No changes were made."
    : "The item is closed already and keeps its closure. Repeat the update without the close status to correct the stored close reason or completion time. No changes were made.";
  throw new PmCliError(`Item ${metadata.id} is already terminal, so this update cannot close it.`, EXIT_CODE.CONFLICT, { code: "terminal_state_conflict", required, nextSteps: [required, forceStep] });
}

/**
 * Drop what another terminal status, such as canceled, recorded about its own
 * end, so that a reason or time of the cancellation never stands as evidence of
 * the closure (GH-1904). What a schema field of the closing update supplies is
 * evidence of the closure, also when the cancellation recorded the same.
 * Resolution and result texts stay: the caller sees them and can replace them.
 */
function dropOtherTerminalClosure(metadata: ItemMetadata, statusRegistry: RuntimeStatusRegistry, supplied: ReadonlySet<string> | undefined): string[] {
  if (!endedAnotherWay(metadata, statusRegistry)) return [];
  // Work that was done before it was closed keeps the time it was done (GH-1931).
  const kept = isDoneStatus(metadata.status, statusRegistry) ? "completed_at" : undefined;
  const dropped = CLOSURE_EVIDENCE.filter((key) => key !== kept && metadata[key] !== undefined && supplied?.has(key) !== true);
  for (const key of dropped) delete metadata[key];
  return dropped;
}

/** The fields that say why and when an item ended. */
const CLOSURE_EVIDENCE = ["close_reason", "completed_at"] as const;

/** True for an item in a terminal status other than the close status. */
function endedAnotherWay({ status }: ItemMetadata, statusRegistry: RuntimeStatusRegistry): boolean {
  return isTerminalStatus(status, statusRegistry) && !isCloseStatus(status, statusRegistry);
}

/**
 * Refuse a strict closure over children open when it is written: one can be
 * reopened while the closure waits for the lock. Any other closure only
 * mentions the children its plan found.
 */
async function activeChildrenAtWrite(plan: ClosePlan, metadata: ItemMetadata): Promise<string[]> {
  if (plan.validateCloseMode !== "strict") return plan.activeChildIds;
  const items = await listAllItemMetadataLight(plan.pmRoot, plan.settings.item_format, plan.typeToFolder, undefined, plan.settings.schema);
  return findActiveChildIds(items.map((item) => (item.id === metadata.id ? { ...metadata, parent: metadata.parent?.trim() } : item)), plan.id, plan.statusRegistry);
}

/** Enforce closure policies before applying acceptance fields and the atomic lifecycle transition. */
function mutateCloseMetadata(
  metadata: ItemMetadata,
  context: CloseMutationContext,
): { changedFields: string[]; warnings?: string[] } {
  dropEarlierDuplicateMark(metadata, context.earlierMark, context.suppliedKeys);
  const inlineChangedFields = applyInlineCloseFields(metadata, context.options);
  const duplicateFallbackFields = applyDuplicateCloseMetadata(
    metadata,
    context.duplicateOf,
  );
  const mutationWarnings = collectCloseValidationWarnings(
    metadata,
    context.validateCloseMode,
    context.activeChildIds,
    context,
  );
  metadata.status = context.statusRegistry.close_status;
  metadata.closed_at = context.closedAt;
  const shouldWriteCompletedAt =
    context.options.completedAt !== undefined ||
    metadata.completed_at === undefined;
  if (shouldWriteCompletedAt) {
    metadata.completed_at = context.completedAt;
  }
  const changedFields = [
    "status",
    "closed_at",
    ...(shouldWriteCompletedAt ? ["completed_at"] : []),
    ...applyCloseReason(metadata, context.closeReason),
    ...inlineChangedFields,
    ...Object.keys(context.earlierMark).filter((key) => context.earlierMark[key] !== (metadata as unknown as Record<string, unknown>)[key]),
  ];
  if (shouldCompletePlanOnClose(metadata)) {
    metadata.plan_mode = "completed";
    changedFields.push("plan_mode");
  }
  if (context.duplicateOf !== undefined) {
    changedFields.push("duplicate_of");
    for (const key of duplicateFallbackFields) {
      /* v8 ignore start -- duplicate fallback keys are already pre-deduped by applyDuplicateCloseMetadata in covered close paths */
      if (!changedFields.includes(key)) {
        changedFields.push(key);
      }
      /* v8 ignore stop */
    }
  }
  const releasedClaim = releasedClaimByOther(context.foundOwnership, context.claimPrincipal);
  if (releasedClaim !== undefined) {
    context.onReleasedClaim(releasedClaim);
    mutationWarnings.push(releasedClaimWarning(metadata.id, releasedClaim));
  }
  changedFields.push(...clearClaimOwnership(metadata));
  const blockerCleanup = applyTerminalOrderingPolicy(
    metadata,
    context.lifecyclePolicy,
  );
  changedFields.push(...blockerCleanup.changedFields);
  mutationWarnings.push(...blockerCleanup.warnings);
  return {
    changedFields,
    ...(mutationWarnings.length > 0 ? { warnings: mutationWarnings } : {}),
  };
}

/** The completion time a closure stores: the one it was given, or the time of the closure. */
function resolveCompletedAt(completedAt: string | undefined, closedAt: string): string {
  return completedAt === undefined ? closedAt : resolveIsoOrRelative(completedAt, new Date(closedAt), "completed-at");
}

/**
 * Word a refused closure for the update that asked for it: its advice, a close
 * option update does not take, gives way to repeating the update, the one
 * command that carries every edit that was not written (pm-tjj008).
 */
function asRoutedRefusal(error: unknown): unknown {
  const { message, exitCode, context } = error as PmCliError;
  const code = context?.code;
  if (code !== "close_validation_missing_fields" && code !== "close_validation_deferred_fields") return error;
  const missing = context.recovery!.missing!;
  const required = `No changes were made. Repeat the same update so that it stores a value for ${missing.join(", ")}, and drop any unset or schema field input that clears one.`;
  return new PmCliError(`${message.slice(0, message.indexOf(". "))}. ${required}`, exitCode, { code, required, recovery: { missing }, nextSteps: [required] });
}

/** A closure judged as far as the stored tracker allows, ready for its locked write. */
export interface ClosePlan {
  /** Tracker root that owns the item. */
  readonly pmRoot: string;
  /** Global arguments a suggested command repeats to reach the same tracker. */
  readonly commandScope: string[];
  /** Settings the closure was judged under. */
  readonly settings: Awaited<ReturnType<typeof readSettings>>;
  /** Statuses of the workspace. */
  readonly statusRegistry: RuntimeStatusRegistry;
  /** Storage folder of each item type. */
  readonly typeToFolder: Record<string, string>;
  /** Storage id of the item to close. */
  readonly id: string;
  /** The options the caller gave the closure. */
  readonly options: CloseOperationOptions;
  /** Whether an update asked for this closure. */
  readonly routed: boolean;
  /** Judges the closure from the status and type of the item it closes; throws where the workspace forbids it, else returns its warnings. */
  readonly admitTransition?: ((item: Pick<ItemMetadata, "status" | "type">) => string[]) | undefined;
  /** Item this one duplicates, when the closure says so. */
  readonly duplicateOf: string | undefined;
  /** Terminal transition policy in effect. */
  readonly lifecyclePolicy: TerminalTransitionPolicy;
  /** Reason the closure stores. */
  readonly closeReason: string | undefined;
  /** How strictly missing evidence is judged. */
  readonly validateCloseMode: ValidateCloseMode;
  /** Every item of the tracker, read before the lock. */
  readonly trackerItems: ItemMetadata[];
  /** Open children of the item. */
  readonly activeChildIds: string[];
}

/** The field edits of an update that also closes its item. */
export interface ClosingEdits {
  /** Applies the edits to the locked document. */
  mutate: ItemMutationCallback;
  /** Extension fields the update may store. */
  extensionFieldNames: readonly string[];
  /** Metadata keys the update's schema fields and evidence options store a value for, also one the item already has. */
  suppliedKeys: ReadonlySet<string>;
}

/** What the locked write of a closure stored. */
export interface WrittenClose {
  /** The stored item, its changed fields and the warnings of the write. */
  result: Awaited<ReturnType<typeof mutateItemWithHistoryContextResolver>>;
  /** Where the completion time came from. */
  completion: CloseCompletionReceipt;
  /** Claim of another principal the closure cleared. */
  releasedClaim: ReleasedClaimReceipt | undefined;
  /** Warnings about the transition from the status the lock found. */
  transitionWarnings: string[];
}

/** Public contract for test only close command, shared by SDK and presentation-layer consumers. */
export const _testOnlyCloseCommand = {
  blockedByIds: collectBlockedByIds,
  fitPostCloseDetails,
};

/** Close one item through the SDK-owned lifecycle transaction and policy. */
export async function closeItem(
  id: string,
  closeReasonText: string | undefined,
  options: CloseOperationOptions,
  global: GlobalOptions,
): Promise<CloseOperationResult> {
  const plan = await planClose(id, closeReasonText, options, global);
  return finishClose(plan, await writeClose(plan));
}

/** Resolve and judge a closure before its lock is taken: the item, the reason and duplicate target, and its children. */
export async function planClose(
  id: string,
  closeReasonText: string | undefined,
  options: CloseOperationOptions,
  global: GlobalOptions,
  routed = false,
): Promise<ClosePlan> {
  const pmRoot = resolvePmRoot(process.cwd(), global.path);
  const commandScope = resolvePmCommandScopeArgs(global);
  await assertInitializedTracker(pmRoot);

  const settings = await readSettings(pmRoot);
  const statusRegistry = resolveRuntimeStatusRegistry(settings.schema);
  // GH-250: verify the target item EXISTS before the governance close-reason
  // gate fires. Otherwise closing a typo'd id with no reason reports
  // "Close reason text is required" and hides the real cause (bad id) until a
  // reason is supplied. Existence is the more fundamental precondition, so it
  // is validated first regardless of whether a reason was provided.
  const typeToFolder = resolveItemTypeRegistry(
    settings,
    getActiveExtensionRegistrations(),
  ).type_to_folder;
  const located = await locateItem(
    pmRoot,
    id,
    settings.id_prefix,
    settings.item_format,
    typeToFolder,
  );
  if (!located) {
    throw await buildItemNotFoundError(
      pmRoot,
      id,
      settings.id_prefix,
      typeToFolder,
    );
  }
  // GH-204: resolve the duplicate target BEFORE reason validation so
  // `pm close <id> --duplicate-of <canonical>` succeeds under
  // governance.require_close_reason without a manual reason — when no
  // positional/--reason text is provided the reason defaults to
  // "Duplicate of <id>" (mirroring the auto-filled closure metadata).
  // Explicit reason text still wins.
  const duplicateOf = await assertDuplicateTargetExists(
    pmRoot,
    settings,
    options.duplicateOf,
    located.id,
    commandScope,
    callerIdentityArgs(options),
  );
  // pm-7x8d / pm-9hry / GH-204: when no explicit positional/--reason text is given, derive
  // the close reason from the next-best closure signal instead of hard-blocking
  // under governance.require_close_reason. Precedence: explicit reason text >
  // --duplicate-of ("Duplicate of <id>") > --resolution summary > --message.
  // Resolution still writes metadata.resolution below; message still writes the
  // history entry through mutateItem. Reusing either as the close reason just lets
  // a single agent-authored close command succeed when it already supplied a
  // closure summary through another structured option.
  const lifecyclePolicy: TerminalTransitionPolicy = {
    requireCloseReason:
      options.lifecyclePolicy?.requireCloseReason ??
      settings.governance.require_close_reason,
    orderingEdges: options.lifecyclePolicy?.orderingEdges ?? "preserve",
  };
  const closeReason = requireTerminalReasonWithRecovery(
    {
      explicit: closeReasonText,
      duplicateOf,
      resolution: options.resolution,
      message: options.message,
    },
    lifecyclePolicy.requireCloseReason,
    { operation: routed ? "update" : "close", status: statusRegistry.close_status },
  ).closeReason;
  const validateCloseMode =
    parseValidateCloseMode(options.validateClose) ??
    settings.governance.close_validation_default;
  // C3 (pm-fu5d): scan for active children even under minimal governance so
  // closing a parent is never silently orphaning — off mode emits an
  // informational note instead of the warn/strict validation warning.
  const trackerItems = await listAllItemMetadataLight(
    pmRoot,
    settings.item_format,
    typeToFolder,
    undefined,
    settings.schema,
  );
  const activeChildIds = findActiveChildIds(
    trackerItems,
    located.id,
    statusRegistry,
  );
  return {
    pmRoot, commandScope, settings, statusRegistry, typeToFolder, id: located.id, options, routed, duplicateOf,
    lifecyclePolicy, closeReason, validateCloseMode, trackerItems, activeChildIds,
  };
}

/**
 * Resolve the actor of a closure's writes. The identity of a detected agent
 * lives only in the async context that resolved it, so every step that writes
 * resolves it itself instead of taking a name from the plan.
 */
function enterClosingAuthor(plan: ClosePlan): string {
  return resolveAuthor(plan.options.author, plan.settings.author_default);
}

/** What the receipt says about the completion time a closure stores. */
function describeCompletion(plan: ClosePlan, completedAt: string): CloseCompletionReceipt {
  if (plan.options.completedAt !== undefined) return { timestamp: completedAt, source: "asserted" };
  return {
    timestamp: completedAt,
    source: "close_time",
    hint: `completed_at defaults to the close time. If work finished earlier, correct it with ${renderPmCommand([...plan.commandScope, "update", plan.id, "--completed-at", "<ISO>"])}.`,
  };
}

/**
 * Close the item in one locked write. The edits of an update that also closes
 * the item are part of that write, so whatever refuses it (ownership, a
 * workflow policy, a guard, the document or a history limit) leaves the item
 * and its history as they were (pm-9u18ud).
 */
export async function writeClose(plan: ClosePlan, edits?: ClosingEdits): Promise<WrittenClose> {
  const { pmRoot, commandScope, settings, statusRegistry, options, routed } = plan;
  const author = enterClosingAuthor(plan);
  const closedAt = nowIso();
  const completedAt = resolveCompletedAt(options.completedAt, closedAt);
  // A retried mutate callback starts again from the locked read, so only its last decision is reported.
  let completion!: CloseCompletionReceipt;
  let releasedClaim: ReleasedClaimReceipt | undefined;
  let foundOwnership: ClaimOwnership;
  let earlierMark: Readonly<Record<string, unknown>> = {};
  let foundTests: ItemMetadata["tests"];
  let transitionWarnings: string[] = [];
  /** Judge the item as the lock found it, before its first edit. */
  const meetLockedItem = (document: ItemDocument): void => {
    releasedClaim = undefined;
    foundOwnership = { assignee: document.metadata.assignee, claim_principal: document.metadata.claim_principal };
    assertNotClosedYet(document, plan, edits !== undefined);
    // Only a workspace whose own field stores the mark has active items that hold one on purpose.
    const isOfEarlierClosure = isTerminalStatus(document.metadata.status, statusRegistry) || !schemaStoresDuplicateMark(settings.schema);
    earlierMark = isOfEarlierClosure ? readEarlierDuplicateMark(document.metadata) : {};
    foundTests = document.metadata.tests;
  };
  // The plan holds a storage id, which a second lookup could take for a spelling of another item.
  const result = await runWithExactItemLookup(pmRoot, plan.id, () => mutateItemWithHistoryContextResolver({
    pmRoot,
    settings,
    typeToFolder: plan.typeToFolder,
    id: plan.id,
    op: "close",
    author,
    message: options.message,
    force: options.force,
    extensionFieldNames: edits?.extensionFieldNames,
    resolveHistoryContext: () => ({ completion: { timestamp: completion.timestamp, source: completion.source } }),
    // The field edits are an update of the item as it was; the closure starts from what they leave.
    precededBy: edits && {
      op: "update",
      mutate: (document, location) => {
        meetLockedItem(document);
        return edits.mutate(document, location);
      },
    },
    async mutate(document) {
      if (edits === undefined) meetLockedItem(document);
      const { metadata } = document;
      // The status is the one the lock found, which another writer can have changed, and the type is the one the edits store.
      transitionWarnings = plan.admitTransition?.(metadata) ?? [];
      const activeChildIds = await activeChildrenAtWrite(plan, metadata);
      const dropped = dropOtherTerminalClosure(metadata, statusRegistry, edits?.suppliedKeys);
      completion = options.completedAt === undefined && metadata.completed_at !== undefined
        ? { timestamp: metadata.completed_at, source: "existing" }
        : describeCompletion(plan, completedAt);
      let closed: ReturnType<typeof mutateCloseMetadata>;
      try {
        closed = mutateCloseMetadata(metadata, {
          pmRoot,
          commandScope,
          statusRegistry,
          routed,
          options,
          duplicateOf: plan.duplicateOf,
          earlierMark,
          suppliedKeys: edits?.suppliedKeys,
          foundTests,
          recordsTestRuns: settings.testing.record_results_to_items === true,
          validateCloseMode: plan.validateCloseMode,
          activeChildIds,
          closeReason: plan.closeReason,
          closedAt,
          completedAt,
          lifecyclePolicy: plan.lifecyclePolicy,
          claimPrincipal: resolveClaimPrincipal(author),
          foundOwnership,
          onReleasedClaim: (receipt) => {
            releasedClaim = receipt;
          },
        });
      } catch (error: unknown) {
        throw routed ? asRoutedRefusal(error) : error;
      }
      return {
        changedFields: [...new Set([...closed.changedFields, ...dropped])],
        warnings: closed.warnings,
      };
    },
  }));
  return { result, completion, releasedClaim, transitionWarnings };
}

/** What a tracker holds now, as far as unblocking dependents depends on it. */
async function readDependentScope(pmRoot: string) {
  const settings = await readSettings(pmRoot);
  const typeToFolder = resolveItemTypeRegistry(settings, getActiveExtensionRegistrations()).type_to_folder;
  const items = await listAllItemMetadataLight(pmRoot, settings.item_format, typeToFolder, undefined, settings.schema);
  return { settings, typeToFolder, items, statusRegistry: resolveRuntimeStatusRegistry(settings.schema) };
}

/** The dependents that a closed item resolves but still blocks, as after a stop between its closure and the unblocking. */
export async function listWaitingDependents(pmRoot: string, closedId: string): Promise<string[]> {
  const { items, statusRegistry } = await readDependentScope(pmRoot);
  return findAutoUnblockCandidates(items, closedId, statusRegistry).map(({ id }) => id);
}

/** Unblock those of the given dependents that a stored closure left waiting, and return the warnings its close would have reported. */
export async function unblockWaitingDependents(pmRoot: string, closedId: string, dependentIds: readonly string[], author: string): Promise<string[]> {
  const { settings, items, typeToFolder, statusRegistry } = await readDependentScope(pmRoot);
  const candidates = findAutoUnblockCandidates(items, closedId, statusRegistry).filter(({ id }) => dependentIds.includes(id));
  return autoUnblockResolvedDependents(pmRoot, settings, candidates, [closedId, closedId], resolveAuthor(author, settings.author_default), statusRegistry, typeToFolder, resolvePmCommandScopeArgs({ path: pmRoot }), undefined);
}

/** Unblock what the committed closure resolves and build its result. */
export async function finishClose(plan: ClosePlan, { result, completion, releasedClaim }: WrittenClose): Promise<CloseOperationResult> {
  const { pmRoot, commandScope, settings } = plan;
  const author = enterClosingAuthor(plan);
  const evidence = plan.validateCloseMode === "warn" ? closeEvidenceRecovery(result.item, commandScope) : undefined;
  return {
    item: toItemRecord(result.item),
    changed_fields: result.changedFields,
    ...(evidence ? { follow_up: {
      kind: "complete_close_evidence" as const,
      missing: evidence.missing,
      suggested_command: evidence.suggested_retry,
      suggested_command_args: evidence.suggested_retry_args,
    } } : {}),
    ...(releasedClaim === undefined ? {} : { released_claim: releasedClaim }),
    warnings: [
      ...result.warnings,
      // A journal-proven rollback close retires only the step's own item: it completes no work, so it must not rewrite
      // the items that item blocks, which may belong to other writers, including an occupant a strict batch refused.
      ...(ownedTransactionCompensation(pmRoot, [plan.id], "close") !== undefined ? [] : await autoUnblockResolvedDependents(
        pmRoot,
        settings,
        // The dependents are the ones the stored item names, also where its closing update changed its links.
        findAutoUnblockCandidates(plan.trackerItems.map((item) => (item.id === result.item.id ? result.item : item)), plan.id, plan.statusRegistry),
        [plan.id, result.item.id],
        author,
        plan.statusRegistry,
        plan.typeToFolder,
        commandScope,
        releasedClaim,
      )),
    ],
    completion,
  };
}

/** Compatibility command-shaped wrapper over the SDK-owned close operation. */
export function runClose(
  id: string,
  closeReasonText: string | undefined,
  options: CloseCommandOptions,
  global: GlobalOptions,
): Promise<CloseResult> {
  return closeItem(id, closeReasonText, options, global);
}
