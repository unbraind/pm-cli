/**
 * @module sdk/item-transaction
 *
 * Provides the bulk item-mutation convenience layer over
 * `commitWorkspaceTransaction`: atomic, resumable create/update/close batches
 * with correct-by-construction inspection and compensation wiring.
 */
import crypto from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { runGet, type GetResult } from "./query/get.js";
import { constants, readFileSync, type Stats } from "node:fs";
import { isFileMissingError, isSameFile, pathExists, readRegularFile, transactionPreviewNonRegularFileError } from "../core/fs/fs-utils.js";
import { isRawHostFilesystemFault } from "../core/fs/host-environment-errors.js";
import { chmod, cp, lstat, mkdir, mkdtemp, open, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { getActiveExtensionHooks, getActiveExtensionRegistrations, runWithPreviewMutationGuards, setActiveExtensionRegistrations } from "../core/extensions/index.js";
import path from "node:path";
import {
  transferMutationStdinTokenPolicy,
} from "../core/item/parse.js";
import { EXIT_CODE, PM_REQUIRED_SUBDIRS, SETTINGS_DEFAULTS, SETTINGS_FILENAME } from "../core/shared/constants.js";
import { resolveItemTypeRegistry } from "../core/item/type-registry.js";
import { listAllItemStorageLight, locateExactItem, locateItem, mutateItem, readLocatedItem, runWithExactItemLookup, storedFileIdentity, type LocatedItem } from "../core/store/item-store.js";
import { assertInitializedTracker } from "../core/store/tracker-preflight.js";
import { runWithItemMutationPrecondition, type OwnedTransactionCompensation } from "../core/store/item-mutation-precondition.js";
import { attributedHistoryContext, withTransactionStepMutation, type DependentChange, type DependentRecorder } from "../core/checkpoint/mutation-context.js";
import { activeCoordinatorStep } from "../core/store/transaction-coordinator-scope.js";
import { hashDocument, hashHistoryStream } from "../core/history/history.js";
import { replayHistoryToTarget } from "../core/history/projection.js";
import { normalizeReplayPatchOps } from "../core/history/replay.js";
import { historyVersionOffset } from "../core/history/version-address.js";
import { indexBlockedByIds } from "../core/item/actionability.js";
import { EXPLICIT_ITEM_ID_PATTERN, normalizeItemId, normalizePrefix, normalizeRawItemId } from "../core/item/id.js";
import { isPlaceholderReferenceToken } from "../core/item/parent-reference-policy.js";
import { isConfigurationOnlySettingsRead, isSettingsReadFallback, readSettings } from "../core/store/settings.js";
import { DEFAULT_RUNTIME_SCHEMA_FILE_PATHS, filePathForSchemaSection, loadRuntimeSchemaFromOptionalFiles, normalizeRuntimeSchemaSettings, resolveRuntimeStatusRegistry, type RuntimeStatusRegistry } from "../core/schema/runtime-schema.js";
import { isCloseStatus } from "../core/item/status.js";
import type { CloseCompletionReceipt, CloseOperationResult, ReleasedClaimReceipt } from "./lifecycle-policy.js";
import { autoUnblockMessage, listWaitingDependents, unblockWaitingDependents, type CloseResult } from "./lifecycle/close.js";
import type { CloseTaskResult, PauseTaskResult } from "./runtime-public-contracts.js";
import type { ReleaseMutationOptions, ReleaseResult } from "./lifecycle/claim.js";
import { validateSettings } from "../core/store/settings-validator.js";
import { getHistoryPath, isSingleFileItemId, registerStagedTracker, resolveWorkspaceRoot } from "../core/store/paths.js";
import { getSessionStatePath } from "../core/session/session-state.js";
import { PmCliError } from "../core/shared/errors.js";
import { renderPmCommand } from "./command-line.js";
import { acquireLock } from "../core/lock/lock.js";
import { bindOptionalToReceiver } from "../core/shared/primitives.js";
import type { HistoryEntry, ItemDocument, ItemMetadata, ItemTypeDefinition, PmSettings } from "../types/index.js";
import { stableUpsertValue, type ItemMutationUpsertCandidate } from "./structured-mutations.js";
import { assertMutationOptionValueTypes } from "./lifecycle/mutation-option-validation.js";
import { readHistoryEntries, verifyHistoryEntries } from "./history-read.js";
import { readHistorySnapshot } from "../core/history/read.js";
import { closesItem, currentIncarnation, describeDependent, isBlockedAsRecorded, isBlockedSince, isBlockedStatus, isRecordedDependent, isReplacedSince, entriesFromRecorded, judgeDependentProgress, returnBlockedFields, waitsByReturn, wasClosed, type Closure, type DependentMark, type DependentProgress, type RecordedDependent } from "./transactions/dependent-record.js";
import { applyItemFinalization, assertValidItemFinalization, isJournalValue } from "./transactions/item-finalization.js";
import { assertPlannedCloseReasons } from "./transactions/planned-close-reasons.js";
import { deriveOutcomeKey, deriveStepId, matchPlanRows, parseItemTransactionPlan, readItemRecoveryData, type ItemTransactionPlan, type ItemTransactionPlanMatch } from "./transactions/item-plan.js";
export type { ItemTransactionPlan, ItemTransactionPlanMatch, ItemTransactionPlanRow, ItemTransactionPlanRowState } from "./transactions/item-plan.js";
import { PM_CONTEXT_INTENTS_FILE } from "./context-intent-runtime.js";
import {
  close,
  create,
  deleteItem,
  get,
  release,
  restore,
  update,
  runInActiveExtensionScope,
  runWithActiveExtensions,
  type PmClientFullMutationOptions,
} from "./runtime.js";
import {
  WorkspaceTransactionInterruptedError,
  commitWorkspaceTransaction,
  abandonWorkspaceTransaction,
  readWorkspaceTransaction,
  workspaceTransactionPlanDigest,
  type WorkspaceTransactionJournal,
  type AbandonWorkspaceTransactionOptions,
  validateWorkspaceTransactionIdentity,
  type CommitWorkspaceTransactionOptions,
  type WorkspaceTransactionJsonValue,
  type WorkspaceTransactionStep,
  type WorkspaceTransactionStepInspection,
} from "./workspace-transaction.js";

/**
 * One atomic item creation inside a bulk mutation batch. The explicit `id`
 * doubles as the idempotency key: an item whose history proves this
 * transaction step created it is recovered, unless it remains closed after
 * compensation. Any other item already at the id is adopted, or refused under
 * `createConflict: "refuse"`. IDs must be stable and transaction-owned.
 */
export interface BulkItemCreateMutation {
  /** Discriminates the creation operation. */
  op: "create";
  /** Explicit stable item id (normalized with the configured id_prefix). */
  id: string;
  /** Creation options forwarded to the public `create` runtime primitive. */
  options: PmClientFullMutationOptions;
  /**
   * Keyed-upsert guard re-checked under the writer lock. The planner resolves
   * upsert matches before the lock, so a create row keeps the key it was
   * planned against; the commit refuses with `upsert_key_conflict` when another
   * writer created an item with the same key value after planning.
   */
  unique?: BulkItemUniqueKey;
}

/** Unique-key guard carried by a create row planned under keyed upsert. */
export interface BulkItemUniqueKey {
  /** Item field (core or declared custom metadata key) the upsert planner matched on. */
  key: string;
  /** The row's own value for that field, compared on canonical content. */
  value: unknown;
}

/** Schema facts a transaction needs, hydrated the same way whether or not the host scoped settings reads to configuration only. */
export interface TransactionSchemaContext {
  /** Runtime schema with statuses, fields, and workflows merged from their files. */
  schema: PmSettings["schema"];
  /** Custom item types declared in the types file, when the settings read skipped hydration. */
  typeDefinitionsFromFile: ItemTypeDefinition[];
}

/**
 * Resolve the runtime schema for planning or guarding a transaction. A preview
 * host may scope settings reads to inline configuration only (no schema
 * hydration, no scaffolding), in which case declared custom fields and types
 * live solely in their schema files; load them through the guarded reader so
 * no symlink, special file, or out-of-root path is ever opened in place.
 */
export async function resolveTransactionSchema(
  pmRoot: string,
  settings: PmSettings,
): Promise<TransactionSchemaContext> {
  if (!isConfigurationOnlySettingsRead(pmRoot)) {
    return { schema: normalizeRuntimeSchemaSettings(settings.schema), typeDefinitionsFromFile: [] };
  }
  const loaded = await loadGuardedRuntimeSchema(pmRoot, settings.schema);
  return { schema: loaded.schema, typeDefinitionsFromFile: loaded.type_definitions_from_file ?? [] };
}

/** Collect every existing item that carries a value for the upsert key, covering core and declared custom keys across custom-type folders. */
export async function listUpsertKeyCandidates(
  pmRoot: string,
  settings: PmSettings,
  schemaContext: TransactionSchemaContext,
  key: string,
): Promise<ItemMutationUpsertCandidate[]> {
  return (await listUpsertKeyHolders(pmRoot, settings, schemaContext, key)).map(({ id, value }) => ({ id, value }));
}

/** An existing item holding an upsert key value: the id its document embeds and the storage id its file holds. */
interface UniqueKeyHolder {
  id: string;
  storageId: string;
}

/** Every stored item holding a value for an upsert key, with the storage id its file holds, across custom-type folders. */
async function listUpsertKeyHolders(
  pmRoot: string,
  settings: PmSettings,
  schemaContext: TransactionSchemaContext,
  key: string,
): Promise<Array<UniqueKeyHolder & { value: unknown }>> {
  const typeRegistry = resolveItemTypeRegistry(
    {
      ...settings,
      item_types: {
        ...settings.item_types,
        definitions: [
          ...(settings.item_types?.definitions ?? []),
          ...schemaContext.typeDefinitionsFromFile,
        ],
      },
    },
    getActiveExtensionRegistrations(),
  );
  const items = await listAllItemStorageLight(pmRoot, settings.item_format, typeRegistry.type_to_folder, schemaContext.schema);
  return items.flatMap(({ metadata, storageId }) => {
    const value = (metadata as unknown as Record<string, unknown>)[key];
    return value == null ? [] : [{ id: metadata.id, storageId, value }];
  });
}

/** Per-transaction index of existing upsert-key values, scanned lazily under the writer lock. */
interface UniqueKeyIndex {
  /** Existing key holders per canonical key value. */
  lookup(key: string): Promise<Map<string, UniqueKeyHolder[]>>;
  /**
   * Advance cached scans from a live item's metadata without another project
   * scan: an item the step created, stored at the id it records, or one it
   * accepted without writing (adopted or recovered), which a peer may have
   * written after a scan and is added only where that scan lacks it.
   */
  recordCreate(item: Readonly<Record<string, unknown>>, storageId?: string): Promise<void>;
  /** Drop cached scans after a step may have changed existing key values. */
  invalidate(): void;
}

/** Lazily scan each key once until a non-create step changes the transaction's current item state. */
function createUniqueKeyIndex(
  pmRoot: string,
): UniqueKeyIndex {
  const scans = new Map<string, Promise<Map<string, UniqueKeyHolder[]>>>();
  const scan = async (key: string): Promise<Map<string, UniqueKeyHolder[]>> => {
    const settings = await readSettings(pmRoot);
    const schemaContext = await resolveTransactionSchema(pmRoot, settings);
    const byValue = new Map<string, UniqueKeyHolder[]>();
    for (const { id, storageId, value } of await listUpsertKeyHolders(pmRoot, settings, schemaContext, key)) {
      const stable = stableUpsertValue(value);
      // Built in place: no caller sees a bucket before the scan returns, so it grows in one pass.
      const bucket = byValue.get(stable);
      if (bucket === undefined) byValue.set(stable, [{ id, storageId }]);
      else bucket.push({ id, storageId });
    }
    return byValue;
  };
  return {
    lookup(key) {
      const pending = scans.get(key) ?? scan(key);
      scans.set(key, pending);
      return pending;
    },
    async recordCreate(item, storageId = String(item.id)) {
      for (const [key, pending] of scans) {
        const value = item[key];
        if (value == null) continue;
        const byValue = await pending;
        const stable = stableUpsertValue(value);
        const holders = byValue.get(stable) ?? [];
        // Holders are compared by the file each was read from, as the key guard compares them.
        if (holders.some((holder) => holder.storageId === storageId)) continue;
        byValue.set(stable, [...holders, { id: String(item.id), storageId }]);
      }
    },
    invalidate() {
      scans.clear();
    },
  };
}

/** Ids of the items that hold a create row's upsert key value, from the batch's scan under the writer lock. */
async function uniqueKeyHolders(index: UniqueKeyIndex, unique: BulkItemUniqueKey): Promise<UniqueKeyHolder[]> {
  return (await index.lookup(unique.key)).get(stableUpsertValue(unique.value)) ?? [];
}

/** Refuse a planned create whose upsert key now collides with an item another writer created after planning. */
function uniqueKeyConflictError(unique: BulkItemUniqueKey, existing: readonly string[]): PmCliError {
  const stable = stableUpsertValue(unique.value);
  return new PmCliError(
    `Upsert key "${unique.key}" value ${JSON.stringify(stable)} now matches existing item ${existing.join(", ")}; the plan was resolved before it existed.`,
    EXIT_CODE.CONFLICT,
    {
      code: "upsert_key_conflict",
      required: "Re-plan the document so the row updates the existing item instead of creating a duplicate.",
      why: "Keyed upsert is resolved before the writer lock, so every remaining create is re-checked under the lock; concurrent imports therefore cannot create two items for one key value.",
      nextSteps: [
        "Re-run pm item mutate with the same document and --upsert-key; the re-plan turns the row into an update of the existing item.",
        "Inspect the existing item first when its content should win over the document row.",
      ],
    },
  );
}

/** Refuse a planned keyed-upsert update whose target no longer carries the key value it was selected by. */
function assertUpsertMatchCurrent(
  document: ItemDocument,
  id: string,
  match: BulkItemUniqueKey,
): void {
  const current = (document.metadata as Record<string, unknown>)[match.key];
  const expected = stableUpsertValue(match.value);
  // An absent key serializes to undefined, which never equals the expected string.
  if (stableUpsertValue(current) === expected) return;
  throw new PmCliError(
    `Item ${id} no longer carries upsert key "${match.key}" value ${JSON.stringify(expected)}; the plan selected it before the key changed.`,
    EXIT_CODE.CONFLICT,
    {
      code: "upsert_match_changed",
      required: "Re-plan the document so the row is resolved against the current key values.",
      why: "Keyed upsert selects its target before the writer lock, so the update re-reads the key under the lock instead of updating a mismatched item blindly.",
      nextSteps: [
        "Re-run pm item mutate with the same document and --upsert-key; the re-plan creates or re-targets the row from the current key values.",
      ],
    },
  );
}

/** Whether a create row's unique-key guard has the shape the commit path relies on. */
function isValidUniqueKey(value: unknown): value is BulkItemUniqueKey {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const candidate = value as { key?: unknown; value?: unknown };
  return typeof candidate.key === "string" && candidate.key.trim().length > 0 && candidate.value !== undefined && candidate.value !== null;
}

/** Shared configuration for every step a bulk mutation batch builds. */
interface BulkMutationStepConfig {
  pmRoot: string;
  author: string;
  transactionId: string;
  createCompensation: "close" | "delete";
  createConflict: "adopt" | "refuse";
  /**
   * The id_prefix the batch resolves create ids under, as its journal records
   * it. Absent only while recovering a journal recorded before the prefix was
   * retained, which resolves under the current prefix.
   */
  idPrefix?: string;
  /**
   * Whether the batch recovers a journal recorded before the prefix was
   * retained. Only such a journal's creates can live under a row's exact
   * spelling instead of its canonical id; the recorded-controls check sets it
   * under the coordinator lock before any step inspects.
   */
  legacyIdentity: { value: boolean };
  uniqueIndex: UniqueKeyIndex;
  /** The history markers of the rows before this one, by which an undo knows what they wrote. */
  earlierRows: () => readonly string[];
  /** Whether a command of the row has started, after which a failure can have left something behind. */
  phase: { isWriting: boolean };
  /** Collect the lifecycle's advisory facts when running a disposable preview. */
  onCreateWarnings?: (id: string, warnings: readonly string[]) => void;
  /**
   * Receives the storage id of the item a row's inspection judged, which for a
   * create row is one that existed already. The outcome names the item's
   * embedded id, which a damaged store can hold apart from its storage id; a
   * staged preview reads the record by this one.
   */
  onTarget?: (storageId: string) => void;
}

/** What the rows of a batch share. */
type BatchStepConfig = Omit<BulkMutationStepConfig, "earlierRows" | "phase">;

/** One atomic item update inside a bulk mutation batch. */
export interface BulkItemUpdateMutation {
  /** Discriminates the update operation. */
  op: "update";
  /** Target item id. */
  id: string;
  /** Update options forwarded to the public `update` runtime primitive. */
  options: PmClientFullMutationOptions;
  /**
   * Keyed-upsert selection re-checked under the target item lock. The planner
   * chose this target by key value before the lock; the commit checks the
   * locked document and refuses with `upsert_match_changed` when the value was changed or
   * removed after planning, so the update never lands on a mismatched item.
   */
  match?: BulkItemUniqueKey;
}

/** One atomic item closure inside a bulk mutation batch. */
export interface BulkItemCloseMutation {
  /** Discriminates the close operation. */
  op: "close";
  /** Target item id. */
  id: string;
  /** Close reason recorded on the item. */
  reason: string;
  /** Close options forwarded to the public `close` runtime primitive. */
  options?: PmClientFullMutationOptions;
}

/** One atomic claim release inside a bulk mutation batch. */
export interface BulkItemReleaseMutation {
  /** Discriminates the claim-release operation. */
  op: "release";
  /** Target item id. */
  id: string;
  /**
   * Release options forwarded to the public `release` runtime primitive. With
   * `pause` the row first returns the item to the open status. That is a write
   * of its own: a batch interrupted between the two runs only the missing
   * release when it resumes, and a rollback undoes both.
   */
  options?: PmClientFullMutationOptions | (PmClientFullMutationOptions & ReleaseMutationOptions);
}

/**
 * One exact front-matter finalization inside a bulk mutation batch (GH-1656).
 * It writes the declared fields as given, including native lifecycle clocks
 * (`closed_at`, `completed_at`, `created_at`) and extension fields an `update`
 * row cannot address. The transaction journals the row, attributes its history
 * event to the step, and compensates it by restoring the captured version, so
 * an importer keeps rollback for its source finalization.
 */
export interface BulkItemFinalizeMutation {
  /** Discriminates the finalization operation. */
  op: "finalize";
  /** Target item id. */
  id: string;
  /**
   * Front-matter fields written exactly, after the store's canonicalization.
   * Values are retained in the journal, so they must be JSON and must not be
   * secrets. `id`, `updated_at`, `pm_format_version` and `type` are refused,
   * and so is `null` (remove a field with `unset`).
   */
  set?: Readonly<Record<string, WorkspaceTransactionJsonValue>>;
  /** Front-matter fields removed from the item. */
  unset?: readonly string[];
  /**
   * Optional guard re-checked under the item lock: the step refuses with
   * `upsert_match_changed` unless the locked item still carries this field
   * value, so a finalization never lands on an item another source now owns.
   */
  match?: BulkItemUniqueKey;
  /** Override the assignee-ownership check, as `force` does for an update. */
  force?: boolean;
}

/** Item mutations expressed through lifecycle commands; the structured document planner emits only these. */
export type BulkItemLifecycleMutation =
  | BulkItemCreateMutation
  | BulkItemUpdateMutation
  | BulkItemCloseMutation
  | BulkItemReleaseMutation;

/** Union of the item mutations a bulk transaction batch can carry. */
export type BulkItemMutation =
  | BulkItemLifecycleMutation
  | BulkItemFinalizeMutation;

/** Options accepted by the bulk item-mutation transaction helper. */
export interface CommitItemMutationsOptions {
  /** Tracker root that owns the journal and workspace-wide writer lock. */
  pmRoot: string;
  /** Stable idempotency key reused to recover an interrupted batch. */
  transactionId: string;
  /** Attributable actor recorded in the journal and forwarded to mutations. */
  author: string;
  /** Ordered mutations retained in the journal, outside history redaction; do not include secrets. Compensations run in reverse order. */
  mutations: readonly BulkItemMutation[];
  /**
   * Compensation strategy for created items: `close` (default) preserves the
   * item and its history with an explanatory close reason, `delete` removes
   * the item document (its history stream is retained by `pm delete`). A retry
   * refuses a still-closed compensated creation until explicitly reopened.
   */
  createCompensation?: "close" | "delete";
  /**
   * What a create row does when its id already holds an item that immutable
   * history does not prove this transaction step created: `adopt` (default)
   * accepts it without writing and reports the outcome as `adopted`, except a
   * closed item whose latest close records this transaction's compensation
   * reason (judged by that recorded reason, not by who closed it; a reopened
   * item is adopted), which it refuses with `transaction_create_compensated`;
   * `refuse`
   * stops the batch with `transaction_create_conflict`, and the refused row
   * writes nothing to the existing item (GH-1827). An occupant found during
   * initial discovery stops it before any step writes; one that appears later
   * (found by the inspection just before its row applies, or by the row's
   * create) stops at its row, and the coordinator then attempts to compensate the rows the
   * attempt already applied (the journal ends `compensated` only once that
   * rollback succeeds). An occupant no earlier row changed keeps its item and
   * history untouched; one an earlier row of the attempt wrote is rolled back
   * with that row.
   */
  createConflict?: "adopt" | "refuse";
  /** Lock lifetime in seconds; size this above the longest expected attempt. */
  lockTtlSeconds?: number;
  /** Maximum time to wait for the workspace writer lock. */
  lockWaitMs?: number;
  /** Optional transition observer used by telemetry and deterministic crash tests. */
  onTransition?: CommitWorkspaceTransactionOptions["onTransition"];
}

/**
 * How a create row's item came to exist: `applied` when this attempt created
 * it, `reapplied` when this attempt restored the step's own creation after its
 * delete compensation, `recovered` when immutable history proves this
 * transaction step created it before this attempt, and `adopted` when an
 * existing item that no history ties to the step was accepted.
 */
export type BulkItemCreateDisposition = "applied" | "reapplied" | "recovered" | "adopted";

/** Journal-safe outcome recorded for one committed bulk item mutation. */
export interface BulkItemMutationOutcome {
  /** Canonical id of the mutated item. */
  id: string;
  /** Operation the batch applied for this item. */
  op: BulkItemMutation["op"];
  /** Create rows only; absent on other operations and in a replay of a batch committed before dispositions existed. A resume re-inspects every row and reports what it found. */
  disposition?: BulkItemCreateDisposition;
  /** Claim of another principal that this update or close row cleared, as `pm close` reports it. */
  released_claim?: ReleasedClaimReceipt;
  /** Completion time a close row stored, and where it came from. */
  completion?: CloseCompletionReceipt;
  /** Closing evidence a close row still misses, with the command that adds it. */
  follow_up?: CloseOperationResult["follow_up"];
  /**
   * Warnings an update, close or release row reported. Like the receipts beside it,
   * absent when there are none, and for a row whose attempt stopped after the
   * write but before the journal recorded it.
   */
  warnings?: string[];
}

/** The receipts of a single-item command that its row's outcome repeats. */
type LifecycleReceipts = Pick<BulkItemMutationOutcome, "released_claim" | "completion" | "follow_up" | "warnings">;

/** Report an update, close or release row with the receipts its command returned. */
function lifecycleOutcome(id: string, op: "update" | "close" | "release", source: object): WorkspaceTransactionJsonValue {
  const { released_claim, completion, follow_up, warnings } = source as LifecycleReceipts;
  const receipts = { released_claim, completion, follow_up, warnings: warnings?.length ? warnings : undefined };
  // A journal stores no undefined member.
  return { id, op, ...Object.fromEntries(Object.entries(receipts).filter(([, value]) => value !== undefined)) } as WorkspaceTransactionJsonValue;
}

/** A create row's options without its own author: the transaction author attributes every step it writes. */
function withoutRowAuthor(options: PmClientFullMutationOptions | undefined): PmClientFullMutationOptions | undefined {
  if (options === undefined || !Object.hasOwn(options, "author")) return options;
  const { author: _rowAuthor, ...rest } = options as PmClientFullMutationOptions & { author?: unknown };
  // The literal-input and stdin-token policies are keyed by the row's own options object; the copy carries them.
  return transferMutationStdinTokenPolicy(options, rest);
}

function mergeTransactionMutationOptions(
  source: PmClientFullMutationOptions | undefined,
  additions: PmClientFullMutationOptions,
): PmClientFullMutationOptions {
  const merged = { ...source, ...additions };
  return source === undefined
    ? merged
    : transferMutationStdinTokenPolicy(source, merged);
}

/** Successful durable result of a bulk item-mutation transaction. */
export interface CommitItemMutationsResult {
  /** Stable transaction identifier. */
  transactionId: string;
  /** Final durable state. */
  status: "committed";
  /** Whether an interrupted journal was resumed. */
  recovered: boolean;
  /** One outcome per mutation, keyed by its outcome key (`<position>-<op>-<target>`), which omits the step id's payload fingerprint. */
  results: Record<string, BulkItemMutationOutcome>;
}

interface LocatedItemSnapshot {
  /** The item's own id, as `get` projects it; outcomes name it. */
  id: string;
  /** The storage id the store's lookup resolved, which keys the item's history and its exact rollback. */
  storageId: string;
  /** Current revision, equal to the newest history entry's after_hash when the two agree. */
  itemHash: string | undefined;
  closedAt: string | undefined;
  status: string;
  updatedAt: string;
  assignee: string | undefined;
  claimPrincipal: string | undefined;
}

/** Read one item's transaction-relevant fields, mapping not-found to undefined. */
async function readItemSnapshot(
  pmRoot: string,
  id: string,
): Promise<LocatedItemSnapshot | undefined> {
  // As `get` does, before any lookup: an uninitialized tracker's leftover files are no items, not even ambiguous ones.
  await assertInitializedTracker(pmRoot);
  // One lookup names the file and the document is read exactly there, so a peer that deletes or restores another
  // spelling in between cannot pair one file's document with another file's id.
  const lookedUpFile = await locateItemFile(pmRoot, id);
  const lookedUp = lookedUpFile?.id;
  // The store's lookup also answers an id that is a file name on some systems only, such as `ref:v1`; a batch target
  // has a history and markers of its name, so such an operand is refused before any read.
  if (lookedUp !== undefined && !isSingleFileItemId(lookedUp)) throw new PmCliError("Invalid item id: expected a single filename.", EXIT_CODE.USAGE);
  try {
    if (lookedUp === undefined) {
      // `get` refuses a missing or malformed id through the same lookup, never probing the operand as a file name.
      await get(id, {}, { pmRoot });
      // `get` found an item a peer stored after the lookup. A row judged absent would skip its applied marker and could
      // re-apply over the peer's edit, so the item is read through a fresh lookup instead; each further pass needs
      // another peer write between two reads.
      return await readItemSnapshot(pmRoot, id);
    }
    const located = await runWithExactItemLookup(pmRoot, lookedUp, () => get(lookedUp, {}, { pmRoot }));
    const item = located.item as {
      id: string;
      closed_at?: string;
      status: string;
      updated_at: string;
      assignee?: string;
      claim_principal?: string;
    };
    return {
      id: item.id,
      storageId: await resolveSnapshotStorageId(pmRoot, lookedUp, String(item.id)),
      itemHash: located.item_hash,
      closedAt: item.closed_at,
      status: item.status,
      updatedAt: item.updated_at,
      assignee: item.assignee,
      claimPrincipal: item.claim_principal,
    };
  } catch (error) {
    if (error instanceof PmCliError && error.exitCode === EXIT_CODE.NOT_FOUND) {
      // A missed lookup that `get` confirms is absence. A located file that vanished before its read is not: the operand
      // may now reach another item (a fallback spelling) whose applied marker a row judged absent would skip, so it is
      // looked up afresh.
      return lookedUp === undefined ? undefined : await readItemSnapshot(pmRoot, id);
    }
    if (lookedUpFile !== undefined && isLostLocatedFile(error, lookedUpFile)) return await readItemSnapshot(pmRoot, id);
    throw error;
  }
}

/**
 * True when opening the file a lookup located failed because that exact file
 * is gone: a peer deleted it, or moved it with a type change, between the
 * store's existence probe and the open. Only that path counts, so any other
 * filesystem error is no lost target; `fs.access` follows links, so each
 * further lookup again needs a peer write.
 */
function isLostLocatedFile(error: unknown, located: Pick<LocatedItem, "itemPath">): boolean {
  return isFileMissingError(error) && path.resolve(String((error as NodeJS.ErrnoException).path)) === path.resolve(located.itemPath);
}

/** Build the durable history-message marker for one bulk mutation phase. */
function bulkHistoryMarker(
  transactionId: string,
  stepId: string,
  phase: "apply" | "compensate",
): string {
  return `bulk-item-transaction ${transactionId} ${stepId} ${phase}`;
}

/**
 * Run a step's write so that its history names the step in its context, and
 * as its message where the row gives none. The marker never reaches the write
 * as an option: a closure without a reason would store it as one (pm-nvzuj9).
 * Extensions start and stop outside, so what they write then is their own. A
 * finalization, which bypasses action dispatch, gets their scope from here.
 */
async function writeAsStep<T>(config: Pick<BulkMutationStepConfig, "pmRoot" | "transactionId" | "phase">, stepId: string, itemId: string, write: () => Promise<T>, dependents?: DependentRecorder): Promise<T> {
  const step = { pmRoot: config.pmRoot, itemId, marker: bulkHistoryMarker(config.transactionId, stepId, "apply"), dependents };
  return runInActiveExtensionScope(config.pmRoot, () => withTransactionStepMutation(step, () => {
    config.phase.isWriting = true;
    return write();
  }));
}

/** The second argument of a step's `apply`, which replaces what its start captured. */
type Recapture = Parameters<WorkspaceTransactionStep["apply"]>[1];

/** Fingerprint a history, so that a later reader can tell whether it still begins with these entries. */
const startOf = (history: readonly HistoryEntry[]) => ({ target_history_hash: hashHistoryStream(history), target_history_length: history.length });

/** The interruption for a read that failed outside the tracker, which can succeed when the same call runs again. */
const interruptedRead = (what: string, cause: unknown): WorkspaceTransactionInterruptedError =>
  Object.assign(new WorkspaceTransactionInterruptedError(`Workspace transaction interrupted: ${what} could not be read (${(cause as Error).message}). Run the same operation again to finish it.`), { cause });

/** The system calls of a read. The removal of a damaged index, which a read can do on the side, is none. */
const READ_CALLS = new Set(["access", "close", "fstat", "lstat", "open", "opendir", "read", "realpath", "scandir", "stat"]);

/** I/O errors of the path itself, which the same call meets again. */
const PATH_ERRORS = new Set(["ENAMETOOLONG", "EINVAL", "ENOTDIR", "EISDIR", "ELOOP"]);

/** Whether what was thrown, which can be anything, says that a file could not be read this time. */
function isFailedRead(error: unknown): error is Error {
  // A row that runs an action of the SDK gets the refusal of a host fault, which names the raw one as its cause.
  const { syscall, code } = Object(error instanceof PmCliError && isRawHostFilesystemFault(error.cause) ? error.cause : error) as NodeJS.ErrnoException;
  return READ_CALLS.has(String(syscall)) && !PATH_ERRORS.has(String(code));
}

/**
 * Run a part of a row. A read that fails before a command of the row starts
 * tells nothing about the batch, and an undo for it can be refused for good
 * where another writer changed an item since, so it interrupts the transaction
 * (pm-6qfx5v). Every other error is an answer and stays a failure.
 */
async function runRowPart<T>(phase: BulkMutationStepConfig["phase"], id: string, part: () => Promise<T>): Promise<T> {
  try {
    return await part();
  } catch (error: unknown) {
    throw !phase.isWriting && isFailedRead(error) ? interruptedRead(`a file that the row for ${id} needs`, error) : error;
  }
}

/** Entries with the paths of the older layout as the current one spells them. */
const inCurrentLayout = (history: readonly HistoryEntry[]): HistoryEntry[] => history.map((entry) => ({ ...entry, patch: normalizeReplayPatchOps(entry.patch) }));

/**
 * The history of a dependent, in the current layout. A damaged one names no step, so the state of the item decides
 * alone. A read that fails can succeed later, so it interrupts the transaction:
 * its closure is stored, and an undo could not take that back over a later change.
 */
async function readDependentHistory(pmRoot: string, id: string): Promise<HistoryEntry[]> {
  const history = await readHistoryEntries(getHistoryPath(pmRoot, id), id).catch((error: unknown) => {
    if (error instanceof PmCliError) return [];
    throw interruptedRead(`the history of ${id}`, error);
  });
  return inCurrentLayout(history);
}

/**
 * Add the dependents that a closing row is about to unblock to its receipt, as
 * they are before, so a rollback can return them (pm-22pvb2). Each is recorded
 * again under its lock where another writer changed it in between. One that
 * somebody blocked since is left alone: judged by the history whose length is
 * recorded, and under the lock by what follows it, so no entry escapes both.
 *
 * @param closedAt - When the item was closed, for a row that stopped before it named any dependent.
 */
function dependentRecorder(config: { pmRoot: string; transactionId: string }, stepId: string, captured: WorkspaceTransactionJsonValue | undefined, recapture: Recapture, closedAt?: string): DependentRecorder {
  const receipt = captured as Record<string, WorkspaceTransactionJsonValue>;
  const records = new Map((readRecordedDependents(config, stepId, receipt.dependents) ?? []).map((record) => [record.target_id, record]));
  /** Those that did not wait for the closed item any more when the receipt named the others. */
  const passedOver = new Set<string>();
  const recordOf = (itemId: string): RecordedDependent | undefined => [...records.values()].find((record) => record.item_id === itemId);
  const store = () => recapture!({ ...receipt, dependents: [...records.values()] as unknown as WorkspaceTransactionJsonValue });
  const readStatuses = async () => resolveRuntimeStatusRegistry((await readSettings(config.pmRoot)).schema);
  const describe = async (id: string, document: ItemDocument, history: HistoryEntry[], change: DependentChange): Promise<RecordedDependent> => {
    // Read now, because the undo opens the closed item first, which can take a link off that the row had added.
    const closed = await readExactItemSnapshot(config.pmRoot, String(receipt.target_id));
    const isLinked = indexBlockedByIds(closed === undefined ? [] : [closed.document.metadata]).has(document.metadata.id.trim().toLowerCase());
    return describeDependent(id, document, history, { ...change, isLinked });
  };
  return {
    async announce(changes) {
      const statuses = await readStatuses();
      for (const change of changes.filter((candidate) => recordOf(candidate.id) === undefined)) {
        const id = await storageIdOf(config.pmRoot, change.id);
        // Read before the item, so that a change in between counts among the later entries.
        const history = await readDependentHistory(config.pmRoot, id);
        const snapshot = await readExactItemSnapshot(config.pmRoot, id);
        if (snapshot === undefined) continue;
        // One that a peer has opened meanwhile waits for nothing, and a later block is that peer's own.
        if (!isBlockedStatus(snapshot.status, statuses) || (closedAt !== undefined && isBlockedSince(history, closedAt, statuses))) passedOver.add(id);
        else records.set(id, await describe(id, snapshot.document, history, change));
      }
      await store();
    },
    async confirm(change, document) {
      // The caller holds the lock of the item it found under this id.
      const id = (await locateStorageId(config.pmRoot, change.id))!;
      const earlier = records.get(id);
      if (earlier === undefined) return passedOver.has(id) ? "blocked_later" : "another_item";
      // Told first by the item, so a history that cannot be read stops nothing for another one.
      if (earlier.created_at !== document.metadata.created_at) return "another_item";
      const history = await readDependentHistory(config.pmRoot, id);
      if (isReplacedSince(earlier, history, dependentMarks(config, stepId))) return "another_item";
      if (isBlockedSince(history, earlier, await readStatuses())) return "blocked_later";
      // The history is counted again as well: maintenance can have shortened it before the journal
      // named the item, and a wrong count would hide the entry of the step.
      const current = await describe(id, document, history, change);
      if (!isDeepStrictEqual(current, earlier)) {
        records.set(id, current);
        await store();
      }
      return undefined;
    },
  };
}

/** The dependents a receipt names, or undefined where its row stopped before it named any. */
function readRecordedDependents(config: { transactionId: string }, stepId: string, recorded: WorkspaceTransactionJsonValue | undefined): RecordedDependent[] | undefined {
  if (recorded === undefined) return undefined;
  if (!Array.isArray(recorded) || !recorded.every((value) => isRecordedDependent(value))) throw invalidReceiptError(config.transactionId, stepId, "dependents");
  return recorded as unknown as RecordedDependent[];
}

/** Tells what an entry of a dependent's history is to a step. */
function dependentMarks({ transactionId }: { transactionId: string }, stepId: string): (entry: HistoryEntry) => DependentMark {
  const [written, returned] = [bulkHistoryMarker(transactionId, stepId, "apply"), bulkHistoryMarker(transactionId, stepId, "compensate")];
  return (entry) => namesStep(entry, written) ? "written" : namesStep(entry, returned) ? "returned" : isTransactionHistoryEntry(entry, transactionId) ? "own" : undefined;
}

/** The closure that a step unblocked its dependents for, as the workspace reads items now. */
async function readClosure(pmRoot: string, closedId: string): Promise<Closure> {
  const { schema, id_prefix: idPrefix } = await readSettings(pmRoot);
  return { id: closedId, note: autoUnblockMessage(closedId), statuses: resolveRuntimeStatusRegistry(schema), idPrefix };
}

/** How far a step got on a dependent whose item holds this metadata now, or nothing where a peer created another item at its id. */
async function dependentProgress(config: { pmRoot: string; transactionId: string }, stepId: string, closedId: string, record: RecordedDependent, metadata: ItemMetadata): Promise<DependentProgress | undefined> {
  if (metadata.created_at !== record.created_at) return undefined;
  const history = await readDependentHistory(config.pmRoot, record.target_id);
  if (isReplacedSince(record, history, dependentMarks(config, stepId))) return undefined;
  return judgeDependentProgress(record, metadata, await readClosure(config.pmRoot, closedId), history, dependentMarks(config, stepId));
}

/**
 * True when the message of an entry is the step marker. A create that clears a
 * collection appends ` | explicit_unset=...` to the message it was given, so
 * the marker is a prefix there; an exact match alone left such a create
 * uncompensatable (pm-chdp87). No other entry extends its marker.
 */
function isStepMarkerMessage({ op, message }: HistoryEntry, marker: string): boolean {
  return message === marker || (op === "create" && message?.startsWith(`${marker} | `) === true);
}

/**
 * Report whether a step's forward mutation is durably applied. Mutable item
 * fields cannot prove transaction ownership, so the apply marker in immutable
 * history is the source of truth; a later compensation marker means the
 * mutation was rolled back and must re-apply.
 */
async function isUpdateMarkerApplied(
  pmRoot: string,
  canonicalId: string,
  transactionId: string,
  stepId: string,
): Promise<boolean> {
  return (await stepProgress(pmRoot, canonicalId, transactionId, stepId)) === "applied";
}

/**
 * How far history shows a step got since it was last rolled back. Releases
 * before pm-9u18ud closed an item in two writes and stored the first, its field
 * edits, with the step in the context and no message; the write that completes
 * a step has one. A row that `releases` the claim after its first write is
 * complete with the entry of the release, which is written also where no claim
 * is left. Whether someone else holds the item by then is judged under its lock
 * (withLastRelease).
 */
async function stepProgress(
  pmRoot: string,
  canonicalId: string,
  transactionId: string,
  stepId: string,
  releases = false,
): Promise<"none" | "partial" | "applied"> {
  const entries = await readHistoryEntries(getHistoryPath(pmRoot, canonicalId), canonicalId);
  const applyMarker = bulkHistoryMarker(transactionId, stepId, "apply");
  const compensateMarker = bulkHistoryMarker(
    transactionId,
    stepId,
    "compensate",
  );
  const undoneAt = entries.map((entry) => namesStep(entry, compensateMarker)).lastIndexOf(true);
  const attempt = entries.slice(undoneAt + 1).filter((entry) => namesStep(entry, applyMarker));
  if (attempt.length === 0) return "none";
  const isComplete = releases
    ? attempt.some(({ op }) => op === "release")
    : attempt.some(({ message }) => message !== undefined);
  return isComplete ? "applied" : "partial";
}

/**
 * Read the item a row acts on. A row that started recorded it, so every later
 * read, its write and its rollback stay on that item, also after another
 * writer deleted it or created one the row's id reaches first (pm-dnmyau).
 * Versions up to 2026.12.26 looked the id up again for the write. Where only
 * the item the id reaches now holds a write of the row, the row acts on that one.
 */
async function readRowTarget(
  config: { pmRoot: string; transactionId: string },
  rowId: string,
  stepId: string,
  captured: WorkspaceTransactionJsonValue | undefined,
): Promise<LocatedItemSnapshot | undefined> {
  const recordedId = readRestoreReceipt(captured, config.transactionId, stepId)?.recordedId;
  if (recordedId === undefined) return readItemSnapshot(config.pmRoot, rowId);
  const holdsWrite = async (snapshot: LocatedItemSnapshot | undefined): Promise<boolean> =>
    snapshot !== undefined && (await stepProgress(config.pmRoot, snapshot.storageId, config.transactionId, stepId)) !== "none";
  const snapshot = await readExactItemSnapshot(config.pmRoot, recordedId);
  if (!(await holdsWrite(snapshot))) {
    const reached = await readItemSnapshot(config.pmRoot, rowId);
    if (await holdsWrite(reached)) return reached;
  }
  return snapshot && { ...snapshot, id: snapshot.document.metadata.id };
}

/**
 * Refuse a started row that left no trace in a history which no longer begins
 * with what the row started from. A forced rewrite, or one of an earlier
 * version, can have dropped the marker, so nothing tells whether the row wrote,
 * and running it again could overwrite a later change (pm-1o19vg).
 */
async function assertStartingHistoryKept(config: { pmRoot: string; transactionId: string }, storageId: string, stepId: string, captured: WorkspaceTransactionJsonValue | undefined): Promise<void> {
  const receipt = readRestoreReceipt(captured, config.transactionId, stepId)?.receipt;
  const { target_history_hash: hash, target_history_length: length } = receipt ?? {};
  if (typeof hash !== "string" || typeof length !== "number" || receipt?.target_id !== storageId) return;
  const history = await readHistoryEntries(getHistoryPath(config.pmRoot, storageId), storageId);
  if (hashHistoryStream(history.slice(0, length)) !== hash) throw partialMutationError(config, storageId, stepId);
}

/** Read the item a row acts on and how far its step got there, and tell a preview which item that is. */
async function inspectRowTarget(
  config: BulkMutationStepConfig,
  mutation: BulkItemMutation,
  stepId: string,
  captured: WorkspaceTransactionJsonValue | undefined,
  releases = false,
): Promise<{ snapshot: LocatedItemSnapshot | undefined; progress: Awaited<ReturnType<typeof stepProgress>> }> {
  const snapshot = await readRowTarget(config, mutation.id, stepId, captured);
  if (snapshot === undefined) return { snapshot, progress: "none" };
  config.onTarget?.(snapshot.storageId);
  const progress = await stepProgress(config.pmRoot, snapshot.storageId, config.transactionId, stepId, releases);
  // A row that closes or releases is judged by what the item is now, and only refused when it would run again.
  if (progress === "none" && (mutation.op === "update" || mutation.op === "finalize")) await assertStartingHistoryKept(config, snapshot.storageId, stepId, captured);
  // The receipt cannot undo a closure on an item it does not name. The version that wrote it there took the row for done.
  const recordedId = readRestoreReceipt(captured, config.transactionId, stepId)?.recordedId;
  const isForeignClosure = releases && progress === "partial" && recordedId !== undefined && recordedId !== snapshot.storageId;
  return { snapshot, progress: isForeignClosure ? "applied" : progress };
}

/**
 * Refuse a row that writes twice for an item whose file records another id: the
 * second command would act on the item that has that id.
 */
function assertRowNamesItsItem(storageId: string, ownId: string): void {
  if (ownId !== storageId) throw new PmCliError(`The item stored as ${storageId} records the id ${ownId}, so a row that also releases its claim would reach ${ownId}. Repair the item or release it in a row of its own.`, EXIT_CODE.CONFLICT);
}

/**
 * Read the history a row starts from under the lock of its item. Maintenance
 * that rewrites a history holds that lock and looks for journals that name the
 * item, so it either finds this one or is done before the row reads (pm-1o19vg).
 */
async function readStartingHistory({ pmRoot, author }: { pmRoot: string; author: string }, mutation: BulkItemMutation, storageId: string): Promise<HistoryEntry[]> {
  const { locks, governance } = await readSettings(pmRoot);
  const { force } = (mutation.op === "finalize" ? mutation : mutation.options ?? {}) as { force?: boolean };
  // Taken as the write of the row takes it, so whatever lets that one through lets this read through.
  const release = await acquireLock(pmRoot, storageId, locks.ttl_seconds, author, Boolean(force), governance.force_required_for_stale_lock, locks.wait_ms, { waitPolicy: "progress" });
  try {
    return await readHistoryEntries(getHistoryPath(pmRoot, storageId), storageId);
  } finally {
    await release();
  }
}

/** Capture the restore target used to compensate a row, which also names the item the row writes. */
async function prepareRestoreCompensation(
  config: { pmRoot: string; author: string; transactionId: string },
  mutation: BulkItemMutation,
  stepId: string,
  captured: WorkspaceTransactionJsonValue | undefined,
): Promise<WorkspaceTransactionJsonValue> {
  const snapshot = await readRowTarget(config, mutation.id, stepId, captured);
  if (snapshot?.updatedAt === undefined) {
    throw new PmCliError(
      `Bulk ${mutation.op} target ${mutation.id} does not exist or has no restorable version`,
      EXIT_CODE.NOT_FOUND,
    );
  }
  await assertStartingHistoryKept(config, snapshot.storageId, stepId, captured);
  // The store keys the item's history by its storage id, and rollback restores exactly that id, even if the row's id
  // later resolves elsewhere or the item's embedded id names another file.
  const history = await readStartingHistory(config, mutation, snapshot.storageId);
  if (history.length === 0) throw new PmCliError(`Bulk ${mutation.op} target ${mutation.id} has no restorable history`, EXIT_CODE.NOT_FOUND);
  return { target_id: snapshot.storageId, target_updated_at: snapshot.updatedAt, target_version: String(historyVersionOffset(history) + history.length), ...startOf(history) };
}

/** Preserve recovery data instead of overwriting changes whose ownership cannot be proved. */
/** A receipt's recorded storage id, if any; a damaged journal's id never reaches a storage path. */
function readReceiptTargetId(value: unknown, transactionId: string, stepId: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !isSingleFileItemId(value)) throw invalidReceiptError(transactionId, stepId);
  return value;
}

/**
 * Refuse a damaged compensation receipt as corrupt journal data: a recorded
 * storage id that names no single item, or one recorded without the restore
 * point and history fingerprint pm always writes beside it.
 */
function invalidReceiptError(transactionId: string, stepId: string, problem: "target_id" | "restore_point" | "dependents" = "target_id"): PmCliError {
  const restorePoint = problem === "restore_point";
  const found = problem === "dependents" ? "names a dependent by no valid item id or without its history fingerprint" : "names no valid item id";
  return new PmCliError(`Workspace transaction ${transactionId} journal is invalid (step ${stepId} compensation receipt ${restorePoint ? "names its target but lacks the restore point or history fingerprint recorded beside it" : found})`, EXIT_CODE.CONFLICT, {
    code: "transaction_journal_invalid",
    required: "A valid durable journal is required before transaction recovery can continue.",
    why: restorePoint
      ? "pm records a target's storage id together with its restore point and the history fingerprint that binds it, so a receipt with the id but without either is damaged. Treating it as an empty rollback would leave the step's write in place, and the timestamp check kept for receipts older than the fingerprint could restore over a peer's later edit."
      : "The receipt's recorded storage id is not a well-formed item id, so it cannot name the item this step changed, and rollback never probes storage paths with it.",
    nextSteps: [
      "Preserve the journal and inspect its integrity or restore a verified backup before retrying.",
      "Do not switch to a new transaction id to bypass an unreadable journal; previously applied work may remain.",
    ],
  });
}

function partialMutationError(config: { transactionId: string }, itemId: string, stepId: string): PmCliError {
  return new PmCliError(`Transaction ${config.transactionId} cannot safely compensate incomplete step ${stepId}; review item ${itemId} history before recovery.`, EXIT_CODE.CONFLICT, {
    code: "transaction_partial_mutation", item_id: itemId,
    required: "Reconcile the item's partial or intervening changes before resuming this transaction.",
    why: "The retained history does not prove exclusive ownership of the item's changes, so the step neither claims nor undoes them instead of overwriting another writer. The transaction status reports where the journal stands.",
    nextSteps: [`Run pm history ${itemId} and inspect this transaction's retained compensation data before explicitly restoring or reconciling the item.`],
  });
}

/** An undo returned a dependent of an item that another writer closed again, and cannot unblock it for that closure now. */
function waitingDependentError(transactionId: string, closedId: string, id: string, reason: string): PmCliError {
  return new PmCliError(`Transaction ${transactionId} made ${id} wait again for ${closedId}, which another writer has closed since, and could not unblock it: ${reason}`, EXIT_CODE.CONFLICT, {
    code: "transaction_partial_mutation", item_id: id,
    required: "Remove the cause, then settle the transaction: commit the same batch again under its id, or abandon it.",
    why: "The item would keep waiting for a closed item, and no later closure would unblock it, so the undo is not finished yet.",
    nextSteps: [`Commit the same batch again, or undo it with the SDK: client.itemTransactions.abandon(${JSON.stringify(transactionId)}, { reason }).`],
  });
}

/** Recognize a sibling step's durable attribution within the same coordinator-owned batch. */
function isTransactionHistoryEntry(entry: HistoryEntry, transactionId: string): boolean {
  const step = entry.context?.item_transaction_step ?? entry.message;
  return typeof step === "string" && step.startsWith(`bulk-item-transaction ${transactionId} `);
}

/** Determine whether a retained prefix proves uncompensated effects owned exclusively by this step. */
function hasOwnedCompensationEffects(
  history: readonly HistoryEntry[],
  proof: { expectedHistory: string; length: WorkspaceTransactionJsonValue | undefined; version: WorkspaceTransactionJsonValue | undefined },
  identity: { transactionId: string; itemId: string; stepId: string },
): boolean {
  const { expectedHistory, length, version } = proof;
  if (hashHistoryStream(history) === expectedHistory) return false;
  if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 1) throw partialMutationError(identity, identity.itemId, identity.stepId);
  if (hashHistoryStream(history.slice(0, length)) !== expectedHistory || version !== String(historyVersionOffset(history) + length)) throw partialMutationError(identity, identity.itemId, identity.stepId);
  const marker = bulkHistoryMarker(identity.transactionId, identity.stepId, "apply");
  const changes = history.slice(length);
  const isOwned = (entry: HistoryEntry) => namesStep(entry, marker);
  const compensationMarker = bulkHistoryMarker(identity.transactionId, identity.stepId, "compensate");
  const latest = changes.filter((entry) => isOwned(entry) || namesStep(entry, compensationMarker)).at(-1);
  if (latest !== undefined && !isOwned(latest)) return false;
  const owned = changes.filter(isOwned);
  if (owned.length === 0) return false;
  // Reverse-order sibling compensation appends history while restoring this
  // step's exact forward state. Those neutral events remain in the audit log.
  const siblingsRestored = history.at(-1)!.after_hash === owned.at(-1)!.after_hash && changes.every((entry) => isTransactionHistoryEntry(entry, identity.transactionId));
  if (owned.length !== changes.length && !siblingsRestored) throw partialMutationError(identity, identity.itemId, identity.stepId);
  return true;
}

/**
 * Read the history a compensation's ownership proof decides on, bound to the
 * exact bytes read. The locked write rechecks those bytes, so a foreign write
 * that lands after the proof, even one that later restores the same document
 * hash, refuses the rollback instead of granting it on stale history.
 */
async function readOwnershipHistory(pmRoot: string, id: string): Promise<{
  history: HistoryEntry[];
  assertOwnedUnderLock: (document: ItemDocument, refusal: () => PmCliError) => void;
}> {
  const historyPath = getHistoryPath(pmRoot, id);
  const snapshot = await readHistorySnapshot(historyPath, id);
  return {
    history: snapshot.entries,
    assertOwnedUnderLock: (document, refusal) => {
      let owned: boolean;
      try {
        // The stream is byte-identical to the proof (never decoded text; a stream absent at proof time has no captured
        // bytes, so the comparison throws). The locked document is also the state the newest entry produced. The
        // canonical verifier compares it in the newest entry's hash algorithm and item-hash epoch.
        owned = readFileSync(historyPath).equals(snapshot.raw_bytes!) && verifyHistoryEntries(snapshot.entries, document).ok;
      } catch (cause: unknown) {
        // An unreadable or vanished stream is the same typed refusal, keeping the filesystem error as its cause.
        throw Object.assign(refusal(), { cause });
      }
      if (!owned) throw refusal();
    },
  };
}

/**
 * Run a proven write that may land on the proven id alone. A store write
 * resolves a vanished exact id, or a deleted one, to the spelling the current
 * prefix gives it, so the write could otherwise reach another item outside the
 * proof's scope. A scoped refusal on that spelling stops such a write under the
 * other item's lock; judging the other item against the proof would not, since
 * every tombstone hashes alike.
 */
async function runWithProvenItemPrecondition<T>(condition: Parameters<typeof runWithItemMutationPrecondition>[0], refusal: () => PmCliError, write: () => Promise<T>): Promise<T> {
  const fallback = normalizeItemId(condition.id, (await readSettings(condition.pmRoot)).id_prefix);
  if (fallback === condition.id) return runWithItemMutationPrecondition(condition, write);
  // A rollback writes its proven item and nothing else (a rollback close does not auto-unblock dependents), so every
  // write in the scope that reaches the fallback spelling is refused.
  return runWithItemMutationPrecondition({ pmRoot: condition.pmRoot, id: fallback, validate: () => { throw refusal(); } }, () => runWithItemMutationPrecondition(condition, write));
}

/**
 * A restore receipt's fields, or undefined when it captured nothing to undo.
 * The recorded storage id is judged first, so a damaged receipt is refused
 * as corrupt journal data, never mistaken for an empty rollback or a legacy
 * receipt: pm writes the storage id only beside a restore point and history
 * fingerprint, so only a receipt without a recorded target may lack either.
 */
function readRestoreReceipt(data: WorkspaceTransactionJsonValue | undefined, transactionId: string, stepId: string): { receipt: Record<string, WorkspaceTransactionJsonValue>; recordedId: string | undefined; target: string } | undefined {
  const receipt = data !== null && typeof data === "object" && !Array.isArray(data) ? data : undefined;
  if (receipt === undefined) return undefined;
  const recordedId = readReceiptTargetId(receipt.target_id, transactionId, stepId);
  if (recordedId !== undefined && (typeof receipt.target_updated_at !== "string" || typeof receipt.target_history_hash !== "string")) {
    throw invalidReceiptError(transactionId, stepId, "restore_point");
  }
  return typeof receipt.target_updated_at === "string" ? { receipt, recordedId, target: receipt.target_updated_at } : undefined;
}

/**
 * Idempotently restore an item to its captured pre-mutation version, and then
 * the dependents that its closure unblocked. A dependent waits again only for
 * an item that is as the row found it, open or closed: blocked first, it would
 * stay so for good where another writer's closure keeps the item closed. One
 * that an earlier row of the batch left returns in any case, because the undo of
 * that row needs what it left (pm-1z9zue).
 */
async function compensateByRestore(
  config: Pick<BulkMutationStepConfig, "pmRoot" | "author" | "transactionId" | "earlierRows">,
  itemId: string,
  stepId: string,
  data: WorkspaceTransactionJsonValue | undefined,
): Promise<void> {
  const read = readRestoreReceipt(data, config.transactionId, stepId);
  if (read === undefined) return;
  const { recordedId, receipt } = read;
  const dependents = readRecordedDependents(config, stepId, receipt.dependents) ?? [];
  await restoreRowItem(config, itemId, stepId, data, read);
  if (recordedId === undefined || dependents.length === 0) return;
  const start = Number(receipt.target_history_length);
  // A damaged history of the item itself refuses the undo, which goes on once it is repaired.
  const readHistory = async () => inCurrentLayout(await readHistoryEntries(getHistoryPath(config.pmRoot, recordedId), recordedId));
  const markOf = dependentMarks(config, stepId);
  const isAsFound = async (): Promise<boolean | undefined> => {
    const blocker = await readExactItemSnapshot(config.pmRoot, recordedId);
    const statuses = resolveRuntimeStatusRegistry((await readSettings(config.pmRoot)).schema);
    if (blocker === undefined || !isCloseStatus(blocker.status, statuses)) return blocker && true;
    const history = await readHistory();
    return wasClosed(history.slice(0, start), statuses) && !history.slice(start).some((entry) => markOf(entry) === undefined && closesItem(entry, statuses));
  };
  // Nobody waited for another item that a peer created at its id after the row had started.
  const history = await readHistory();
  const isReplaced = history.length - currentIncarnation(history).length > start;
  const waitsAgain = !isReplaced && await isAsFound() === true;
  const earlierRows = config.earlierRows();
  const loose: RecordedDependent[] = [];
  for (const dependent of [...dependents].reverse()) {
    const isLeft = await isLeftByRow(config, earlierRows, dependent);
    if (!isLeft) loose.push(dependent);
    if (isLeft || waitsAgain) await returnDependent(config, itemId, stepId, recordedId, dependent);
  }
  // A peer can close the item again meanwhile. Its closure misses a dependent that returns after it, which this one unblocks.
  if (await isAsFound() === false) await unblockReturnedDependents(config, stepId, recordedId, loose.reverse());
}

/**
 * Whether the undo of an earlier row of the batch needs a dependent as the
 * closing row recorded it: that row wrote the recorded state, by the
 * attribution that only the engine gives, and nobody else has changed the item
 * since, which refuses the undo of that row anyway.
 */
async function isLeftByRow({ pmRoot, transactionId }: { pmRoot: string; transactionId: string }, earlierRows: readonly string[], record: RecordedDependent): Promise<boolean> {
  if (earlierRows.length === 0) return false;
  // The history of another item that took its id says nothing, and may not be readable.
  const item = await readExactItemSnapshot(pmRoot, record.target_id);
  if (item?.document.metadata.created_at !== record.created_at) return false;
  const entries = entriesFromRecorded(record, await readDependentHistory(pmRoot, record.target_id));
  return earlierRows.includes(String(entries[0]?.context?.item_transaction_step)) && entries.every((entry) => isAttributedEntry(entry, transactionId));
}

/** Whether the engine attributes an entry to a batch, as a write or as an undo. A peer can choose a message, but not this. */
function isAttributedEntry({ context }: HistoryEntry, transactionId: string): boolean {
  const undo = context?.transaction_compensation as { transaction_id?: unknown } | undefined;
  return undo?.transaction_id === transactionId || String(context?.item_transaction_step).startsWith(`bulk-item-transaction ${transactionId} `);
}

/** Restore the item of a row, unless nothing of the row is left on it. */
async function restoreRowItem(
  config: { pmRoot: string; author: string; transactionId: string },
  itemId: string,
  stepId: string,
  data: WorkspaceTransactionJsonValue | undefined,
  read: NonNullable<ReturnType<typeof readRestoreReceipt>>,
): Promise<void> {
  // A receipt that recorded the storage id restores exactly that item; an older receipt resolves the row id as it did.
  const { receipt, recordedId, target } = read;
  const written = recordedId === undefined ? undefined : await readRowTarget(config, itemId, stepId, data);
  // An earlier version wrote the row on another item, whose state before the write nothing recorded.
  if (written !== undefined && written.storageId !== recordedId) throw partialMutationError(config, written.storageId, stepId);
  const current = recordedId === undefined ? await readItemSnapshot(config.pmRoot, itemId) : await readExactItemSnapshot(config.pmRoot, recordedId);
  if (current === undefined) return;
  const { history, assertOwnedUnderLock } = await readOwnershipHistory(config.pmRoot, current.id);
  const expectedHistory = receipt.target_history_hash;
  // Only a receipt bound to the immutable history prefix proves what the restore undoes (pm-wb6ktl).
  const journalBound = typeof expectedHistory === "string";
  if (typeof expectedHistory === "string") {
    if (!hasOwnedCompensationEffects(history, { expectedHistory, length: receipt.target_history_length, version: receipt.target_version }, { ...config, itemId: current.id, stepId })) return;
  } else {
    if (current.updatedAt === target) return;
    if (!await isUpdateMarkerApplied(config.pmRoot, current.id, config.transactionId, stepId)) throw partialMutationError(config, current.id, stepId);
  }
  const applyRestore = () => restore(
    recordedId ?? itemId,
    typeof receipt.target_version === "string" ? receipt.target_version : target,
    {
      force: true,
      author: config.author,
      message: bulkHistoryMarker(config.transactionId, stepId, "compensate"),
    },
    { pmRoot: config.pmRoot },
  );
  // Ownership is proven, so guards and workflow policies judge this rollback without being able to wedge it (pm-wb6ktl).
  const refuse = () => partialMutationError(config, current.id, stepId);
  const condition = { pmRoot: config.pmRoot, id: current.id, validate: (document: ItemDocument) => assertOwnedUnderLock(document, refuse), compensation: ownedCompensation(config, itemId, stepId, "restore", journalBound) };
  // A recorded storage id is restored exactly: no other item answering to the same operand stands in for it.
  await runWithItemMutationPrecondition(condition, recordedId === undefined ? applyRestore : () => runWithExactItemLookup(config.pmRoot, recordedId, applyRestore));
}

/**
 * Return a dependent to what it was before a step unblocked it, in one locked
 * write that decides on the item as it is then. Only what the step changed, and
 * nobody changed again, returns, so another writer's work stays.
 */
async function returnDependent(config: { pmRoot: string; author: string; transactionId: string }, rowId: string, stepId: string, closedId: string, record: RecordedDependent): Promise<void> {
  const { pmRoot, author, transactionId } = config;
  const id = record.target_id;
  await runInActiveExtensionScope(pmRoot, async () => {
    const settings = await readSettings(pmRoot);
    // Another item that a peer created at the id was never written by the step.
    const isWritten = async (metadata: ItemMetadata): Promise<boolean> => await dependentProgress(config, stepId, closedId, record, metadata) === "written";
    // Judged before the lock too: a peer that holds an item without anything to undo must not stop the rollback.
    const snapshot = await readExactItemSnapshot(pmRoot, id);
    if (snapshot === undefined || !(await isWritten(snapshot.document.metadata))) return;
    const condition = { pmRoot, id, validate: () => {}, compensation: ownedCompensation(config, rowId, stepId, "restore", true, "update") };
    try {
      await runWithItemMutationPrecondition(condition, () => runWithExactItemLookup(pmRoot, id, () => mutateItem({
        pmRoot, settings, id, op: "update", author, message: bulkHistoryMarker(transactionId, stepId, "compensate"), force: true, skipNoop: true,
        mutate: async (document) => (await isWritten(document.metadata)) ? returnBlockedFields(document, record, await readClosure(pmRoot, closedId)) : { changedFields: [] },
      })));
    } catch (error: unknown) {
      // Only where a peer deleted it meanwhile is there nothing left to block.
      if (await readExactItemSnapshot(pmRoot, id) !== undefined) throw error;
    }
  });
}

/**
 * Unblock the dependents that wait because an undo returned them, for an item
 * that a peer closed again. One that cannot be written, or that somebody changes
 * on the way to its lock, stops the undo, which judges it again when it resumes.
 */
async function unblockReturnedDependents(config: { pmRoot: string; author: string; transactionId: string }, stepId: string, closedId: string, dependents: readonly RecordedDependent[]): Promise<void> {
  const { pmRoot, author } = config;
  for (const dependent of dependents) {
    const id = dependent.target_id;
    const snapshot = await readExactItemSnapshot(pmRoot, id);
    if (snapshot === undefined || !isBlockedAsRecorded(snapshot.document.metadata, dependent)) continue;
    if (!waitsByReturn(dependent, await readDependentHistory(pmRoot, id), dependentMarks(config, stepId))) continue;
    const assertUnchanged = (document: ItemDocument): void => {
      if (hashDocument(document) !== snapshot.itemHash) throw new PmCliError("another writer changed the item meanwhile", EXIT_CODE.CONFLICT);
    };
    const warnings = await runInActiveExtensionScope(pmRoot, () => runWithItemMutationPrecondition({ pmRoot, id, validate: assertUnchanged }, () => unblockWaitingDependents(pmRoot, closedId, [dependent.item_id], author)));
    const failure = `auto_unblock_failed:${dependent.item_id}:`;
    const failed = warnings.find((warning) => warning.startsWith(failure));
    if (failed !== undefined) throw waitingDependentError(config.transactionId, closedId, id, failed.slice(failure.length));
  }
}

/** What one SDK-built transaction step may undo: registered only by buildStepForMutation. */
interface CoordinatorOwnedStep {
  transactionId: string;
  stepId: string;
  itemId: string;
  operation: "close" | "delete" | "restore";
}

/** Steps the SDK built for a transaction plan; caller-supplied and test-only steps are never registered. */
const coordinatorOwnedSteps = new WeakMap<object, CoordinatorOwnedStep>();

/**
 * The rollback scope opened once history proves a step's effects are its own.
 * It is granted only while the coordinator compensates a step the SDK built
 * for exactly this transaction, step, item and operation, and only for proof
 * bound to immutable history. A direct helper call, a caller-supplied step, or
 * a legacy receipt identified by a free-form message alone keeps normal guard
 * and policy enforcement (pm-wb6ktl).
 */
function ownedCompensation(
  config: { pmRoot: string; transactionId: string },
  itemId: string,
  stepId: string,
  operation: CoordinatorOwnedStep["operation"],
  historyBound: boolean,
  /** The operation of the write itself, where it is not the one that undoes the step's own item. */
  written: string = operation,
): OwnedTransactionCompensation | undefined {
  const step = historyBound ? activeCoordinatorStep(config.pmRoot, config.transactionId) : undefined;
  const owner = step === undefined ? undefined : coordinatorOwnedSteps.get(step);
  if (owner?.stepId !== stepId || owner.itemId !== itemId || owner.operation !== operation) return undefined;
  return { transaction_id: config.transactionId, step_id: stepId, operations: [written], overrides: [] };
}

/** What immutable history proves about a create row's identity (GH-1827, GH-1829). */
interface CreateHistoryProof {
  /** Canonical identity the row creates. */
  id: string;
  /** The identity's retained history, oldest first; empty when no stream exists. */
  history: HistoryEntry[];
  /** True when the stream's genesis entry is this transaction step's own create. */
  owned: boolean;
}

/**
 * The step an entry names. Its context decides where it has one, since a row's
 * own message can repeat another step's marker; earlier releases and
 * compensations name the step in the message alone.
 */
function namesStep(entry: HistoryEntry, marker: string): boolean {
  const attributed = entry.context?.item_transaction_step;
  return attributed === undefined ? isStepMarkerMessage(entry, marker) : attributed === marker;
}

/** A create target's located fields and the exact document stored under its id. */
interface CreateTargetSnapshot extends LocatedItemSnapshot {
  document: ItemDocument;
}

/**
 * The storage id that keys an item's history, its applied marker and its exact
 * rollback: the id the item was read at, unless the item's own id names that
 * same item file and that same history stream (a case alias on a
 * case-insensitive filesystem), since restore judges a document by its own id.
 * Two names that only share the item file (hard links) keep separate history
 * streams, so the step writes and finds its marker at the name it was read at.
 * A damaged store whose embedded id names another file, or no file, keeps the
 * id the item was read at.
 */
async function resolveSnapshotStorageId(pmRoot: string, storageId: string, ownId: string): Promise<string> {
  if (storageId === ownId || !isSingleFileItemId(ownId)) return storageId;
  return runInActiveExtensionScope(pmRoot, async () => {
    const settings = await readSettings(pmRoot);
    const typeToFolder = resolveItemTypeRegistry(settings, getActiveExtensionRegistrations()).type_to_folder;
    const [stored, own] = await Promise.all([
      locateExactItem(pmRoot, storageId, settings.item_format, typeToFolder),
      locateExactItem(pmRoot, ownId, settings.item_format, typeToFolder),
    ]);
    if (stored === null || own === null) return storageId;
    const [sameItem, sameHistory] = await Promise.all([isSameFile(stored.itemPath, own.itemPath), isSameFile(getHistoryPath(pmRoot, storageId), getHistoryPath(pmRoot, ownId))]);
    return sameItem && sameHistory ? ownId : storageId;
  });
}

/** The storage id the store's lookup resolves a raw id to now, as `get` resolves it; undefined when none answers. */
async function locateStorageId(pmRoot: string, rawId: string): Promise<string | undefined> {
  return (await locateItemFile(pmRoot, rawId))?.id;
}

/** The storage id of an item, or its own id where a peer has deleted it meanwhile. */
async function storageIdOf(pmRoot: string, itemId: string): Promise<string> {
  return (await locateStorageId(pmRoot, itemId)) ?? itemId;
}

/** Locate the file the store's lookup reaches for an operand, with the workspace's extensions active as `get` has them. */
async function locateItemFile(pmRoot: string, rawId: string): Promise<LocatedItem | undefined> {
  return runInActiveExtensionScope(pmRoot, async () => {
    const settings = await readSettings(pmRoot);
    const typeToFolder = resolveItemTypeRegistry(settings, getActiveExtensionRegistrations()).type_to_folder;
    return (await locateItem(pmRoot, rawId, settings.id_prefix, settings.item_format, typeToFolder)) ?? undefined;
  });
}

/**
 * Read the live item stored under exactly this id. Store lookups fall back to
 * other spellings of a missing id, so a probe that lands on another item reads
 * as absent: an unrelated item never stands in for a create's identity.
 */
async function readExactItemSnapshot(pmRoot: string, id: string): Promise<CreateTargetSnapshot | undefined> {
  // Read as `get` does, with the workspace's extensions active, so extension types and fields resolve.
  return runInActiveExtensionScope(pmRoot, async () => {
    // As `get` does: an uninitialized tracker's leftover files are not items, so nothing adopts or rolls them back.
    await assertInitializedTracker(pmRoot);
    const settings = await readSettings(pmRoot);
    const typeToFolder = resolveItemTypeRegistry(settings, getActiveExtensionRegistrations()).type_to_folder;
    const readOnce = async (): Promise<CreateTargetSnapshot | undefined> => {
      const located = await locateExactItem(pmRoot, id, settings.item_format, typeToFolder);
      if (located === null) return undefined;
      let document: ItemDocument;
      try {
        ({ document } = await readLocatedItem(located, { schema: settings.schema }));
      } catch (error: unknown) {
        // A peer's delete or type change moved the located file before its open: the id is looked up afresh, so a
        // recorded item is judged where it now lives instead of failing the step into a rollback.
        if (isLostLocatedFile(error, located)) return readOnce();
        throw error;
      }
      const metadata = document.metadata as ItemDocument["metadata"] & { claim_principal?: string };
      return { id, storageId: id, itemHash: hashDocument(document), closedAt: metadata.closed_at, status: metadata.status, updatedAt: metadata.updated_at, assignee: metadata.assignee, claimPrincipal: metadata.claim_principal, document };
    };
    return readOnce();
  });
}

/**
 * True when an item is the state its history records: the stream verifies as
 * one chain and the item equals its newest state. The canonical verifier
 * judges both, so entries written under another hash algorithm or item-hash
 * epoch still chain and the item is compared in the newest entry's format. A
 * store write that landed without its history event, or a later write that
 * started from such a state, fails it. An item without history has nothing to
 * contradict.
 */
function isRecordedItemState(snapshot: CreateTargetSnapshot, history: readonly HistoryEntry[]): boolean {
  return history.length === 0 || verifyHistoryEntries([...history], snapshot.document).ok;
}

/** True when a stream opens with this step's own create: create opens a stream exclusively, so its genesis names the creator. */
function isOwnGenesis(history: readonly HistoryEntry[], applyMarker: string): boolean {
  const genesis = currentIncarnation(history)[0];
  return genesis?.op === "create" && namesStep(genesis, applyMarker);
}

/**
 * Resolve the identity a create row's explicit id names, as create normalizes
 * it under the batch's recorded prefix. An empty id or a placeholder token,
 * which create refuses before normalizing, names no identity, and neither does
 * an id that names no single storage file: no item or history is read for
 * them, so create reports its own usage refusal. An id the store can hold but
 * create's grammar refuses for a new item, such as an imported dotted id,
 * still names the item stored there.
 */
async function createRowCanonicalId(config: Pick<BulkMutationStepConfig, "pmRoot" | "idPrefix">, id: string): Promise<string | undefined> {
  const trimmed = id.trim();
  // A bare `#` shorthand names nothing once stripped, as the store's lookup reads it.
  if (trimmed.replace(/^#/u, "").length === 0 || isPlaceholderReferenceToken(trimmed)) return undefined;
  const canonical = normalizeItemId(trimmed, config.idPrefix ?? (await readSettings(config.pmRoot)).id_prefix);
  return isSingleFileItemId(canonical) ? canonical : undefined;
}

/**
 * Decide the identity a create row writes and read its ownership proof: the
 * row id normalized under the batch's prefix. A journal recorded before the
 * prefix was retained may have created or adopted an item under a prefix the
 * workspace no longer uses, so it resolves the row as the version that wrote
 * it did (resolveLegacyCreateIdentity).
 */
async function resolveCreateIdentity(config: BulkMutationStepConfig, rawId: string, stepId: string): Promise<CreateHistoryProof & { target: string | undefined; snapshot?: CreateTargetSnapshot }> {
  // As `get` does, before any history read: an uninitialized tracker's leftover streams are no item's history.
  await assertInitializedTracker(config.pmRoot);
  const id = await createRowCanonicalId(config, rawId);
  if (id === undefined) return { ...(await readCreateHistoryProof(config, id, stepId)), target: id };
  const written = rawId.trim().replace(/^#/u, "");
  // Another stream at the exact spelling is read only for a legacy journal, which could have created there, or for a
  // row whose canonical id create refuses (an imported dotted id), which can only adopt or refuse an existing item.
  // The store's lookup order, even where two spellings differ only in case: the trimmed row id as written, then the
  // canonical id, then the normalized spelling. A spelling that names no single storage file is skipped; a stored id
  // create would not accept (dotted, uppercase) is not.
  const candidates = [...new Set([written, id, normalizeRawItemId(rawId)])].filter(isSingleFileItemId);
  if (!config.legacyIdentity.value) return resolveFreshCreateIdentity(config, candidates, id, stepId);
  return resolveLegacyCreateIdentity(config, candidates, id, stepId);
}

/**
 * Resolve a fresh create row to its canonical id. Create writes only an id its
 * grammar accepts, so a row whose canonical id it refuses (an imported dotted
 * id) can only adopt or refuse an existing item. It judges the first of the
 * store's lookup spellings (the row id as written, the canonical id, then the
 * normalized spelling) that holds a live item, the item `get` of the row id
 * reaches, and returns the item it read so the decision judges that read.
 * Only when no spelling holds a live item are their histories read: one that
 * outlived its item refuses as reserved.
 */
async function resolveFreshCreateIdentity(config: BulkMutationStepConfig, targets: readonly string[], canonical: string, stepId: string): Promise<CreateHistoryProof & { target: string; snapshot?: CreateTargetSnapshot }> {
  if (EXPLICIT_ITEM_ID_PATTERN.test(canonical)) return { ...(await readCreateHistoryProof(config, canonical, stepId)), target: canonical };
  for (const target of targets) {
    const snapshot = await readExactItemSnapshot(config.pmRoot, target);
    if (snapshot !== undefined) return { ...(await readCreateHistoryProof(config, target, stepId)), target, snapshot };
  }
  for (const target of targets) {
    const proof = await readCreateHistoryProof(config, target, stepId);
    if (proof.history.length > 0) return { ...proof, target };
  }
  return { id: canonical, history: [], owned: false, target: canonical };
}

/**
 * Resolve a create row of a journal recorded before the prefix was retained
 * the way the pm version that wrote it located items: the row's exact spelling
 * before its canonical id. The stream this step's own create opened wins; else
 * a live item, which that version's inspection recovered or adopted; else the
 * canonical id. Each candidate is read on its own, so an unreadable stream at
 * one blocks nothing when another proves the step's create, and an unreadable
 * candidate that nothing else outranks refuses instead of being skipped.
 */
async function resolveLegacyCreateIdentity(config: BulkMutationStepConfig, candidates: readonly string[], canonical: string, stepId: string): Promise<CreateHistoryProof & { target: string; snapshot?: CreateTargetSnapshot }> {
  const probes: Array<{ target: string; live: boolean; snapshot?: CreateTargetSnapshot; proof?: CreateHistoryProof; error?: unknown }> = [];
  for (const target of candidates) {
    try {
      const snapshot = await readExactItemSnapshot(config.pmRoot, target);
      probes.push({ target, live: snapshot !== undefined, snapshot, proof: await readCreateHistoryProof(config, target, stepId) });
    } catch (error) {
      probes.push({ target, live: false, error });
    }
  }
  // An unreadable candidate refuses only where lookup order reaches it before any live item. This step's own create
  // wrote a create-valid id, so an owned stream read through another spelling is a case alias of it (on a
  // case-insensitive filesystem); rollback and re-apply bind to the spelling create wrote.
  const chosen = probes.find((probe) => probe.proof?.owned && EXPLICIT_ITEM_ID_PATTERN.test(probe.target)) ?? probes.find((probe) => probe.live || probe.proof === undefined) ?? probes.find((probe) => probe.target === canonical)!;
  if (chosen.proof === undefined) throw chosen.error;
  // The item the choice read is the one judged, as for a fresh row: a peer deleting it afterwards must not turn a live
  // item into a reservation its retained history alone would imply.
  return { ...chosen.proof, target: chosen.target, ...(chosen.snapshot === undefined ? {} : { snapshot: chosen.snapshot }) };
}

/**
 * Read a create target for a decision that requires its item to be the state
 * history records. History and item are read one after the other without the
 * item lock, so an ordinary write that lands between the reads makes them
 * disagree; only a second pair that still disagrees is an unrecorded state.
 */
async function readRecordedCreateTarget(config: BulkMutationStepConfig, rawId: string, stepId: string): ReturnType<typeof readCreateTarget> {
  const first = await readCreateTarget(config, rawId, stepId);
  // Only an owned item's disposition depends on its recorded state; another writer's is adopted or refused as it is,
  // unless its history records it as deleted while the store holds it, which no disposition may claim.
  if (first.snapshot === undefined || !isRecordedDeletedWhileLive(first.proof.history) && (!first.proof.owned || isRecordedItemState(first.snapshot, first.proof.history))) return first;
  return readCreateTarget(config, rawId, stepId);
}

/**
 * Read a rollback's target and its ownership history as one pair. They are
 * read one after the other without the item lock, so an ordinary write landing
 * in between makes them disagree; only a second pair that still disagrees is
 * an unrecorded state. The locked validator keeps the accepted read's bytes.
 */
async function readCompensationTarget(config: BulkMutationStepConfig, rawId: string, stepId: string) {
  const read = async () => {
    const { snapshot } = await readCreateTarget(config, rawId, stepId);
    return snapshot === undefined ? undefined : { snapshot, ...(await readOwnershipHistory(config.pmRoot, snapshot.id)) };
  };
  const first = await read();
  if (first === undefined || isRecordedItemState(first.snapshot, first.history)) return first;
  return read();
}

/**
 * Locate the item at the identity a create row writes; an id create would
 * refuse names no item. Where choosing the identity already read its live
 * item, that read is the one judged, so a spelling a peer deletes in between
 * is not reported in place of the live one the choice skipped.
 */
async function readCreateTarget(config: BulkMutationStepConfig, rawId: string, stepId: string): Promise<{ id: string | undefined; proof: CreateHistoryProof; snapshot: CreateTargetSnapshot | undefined }> {
  const { target: id, snapshot, ...proof } = await resolveCreateIdentity(config, rawId, stepId);
  const live = id === undefined ? undefined : snapshot ?? await readExactItemSnapshot(config.pmRoot, id);
  // History read before the item may describe an incarnation a peer replaced in between (a delete, then an import of
  // identical content the earlier history still verifies, or a recorded delete whose file came back). When the item was
  // read here, after the history, its history is read again, so ownership and recorded state speak for the item read.
  // An item the resolver carried was read before its history already.
  const reread = snapshot === undefined && live !== undefined;
  return { id, proof: reread ? await readCreateHistoryProof(config, id, stepId) : proof, snapshot: live };
}

/**
 * Refuse to resume or replay a batch under an id_prefix other than the one its
 * plan recorded. `pmRoot` is the caller's tracker, never a preview's staged
 * copy, so the recovery command changes the tracker the retry runs against.
 */
function idPrefixChangedError(pmRoot: string, transactionId: string, recorded: string, current: string): PmCliError {
  return new PmCliError(`Item transaction ${transactionId} resolved its create ids under id_prefix ${JSON.stringify(recorded)}, but the workspace now uses ${JSON.stringify(current)}.`, EXIT_CODE.CONFLICT, {
    code: "transaction_plan_mismatch",
    details: { transaction_id: transactionId, recorded: { idPrefix: recorded }, current: { idPrefix: current } },
    required: "Resume the transaction under the id_prefix it recorded, or abandon it and commit the batch under a new transaction id.",
    why: "A create row's id names a different item under another prefix, so resuming would create or recover items the recorded plan does not name. Abandoning locates the created items under the recorded prefix.",
    nextSteps: [
      `Run ${renderPmCommand(["--pm-path", pmRoot, "config", "project", "set", "id_prefix", recorded])} and retry the same transaction.`,
      `Or retire it with client.itemTransactions.abandon(${JSON.stringify(transactionId)}, { reason }) before committing under a new transaction id.`,
    ],
  });
}

/**
 * Refuse a create write when the workspace prefix changed after the batch
 * recorded it: create normalizes under the current prefix, so the write would
 * land on an identity the step never inspected.
 */
async function assertBatchIdPrefix(config: BulkMutationStepConfig): Promise<void> {
  const settings = await readSettings(config.pmRoot);
  const current = normalizePrefix(settings.id_prefix);
  // Commit and preview record the prefix before any step applies; only legacy recovery lacks one, and recovery never applies.
  // Only a commit can meet a change here: nothing writes a preview's staged copy, so config.pmRoot is the caller's tracker.
  if (current === normalizePrefix(config.idPrefix)) return;
  // Settings that cannot be read answer with the defaults, whose prefix nobody chose.
  throw isSettingsReadFallback(settings)
    ? interruptedRead("the settings", new Error("they are damaged or not accessible"))
    : idPrefixChangedError(config.pmRoot, config.transactionId, config.idPrefix!, current);
}

/**
 * Read the history that decides who created an identity. A create opens its
 * stream exclusively, so the genesis entry names the writer that created the
 * identity: only a genesis `create` carrying this step's apply marker proves
 * the item is this step's own. Any other stream belongs to another writer.
 */
async function readCreateHistoryProof(config: BulkMutationStepConfig, id: string | undefined, stepId: string): Promise<CreateHistoryProof> {
  if (id === undefined) return { id: "", history: [], owned: false };
  const history = await readHistoryEntries(getHistoryPath(config.pmRoot, id), id);
  return { id, history, owned: isOwnGenesis(history, bulkHistoryMarker(config.transactionId, stepId, "apply")) };
}

/**
 * True when an entry is this step's own compensation delete: its message is
 * the step's compensation marker and it carries the transaction_compensation
 * attribution that only a coordinator-owned compensation writes, so an
 * ordinary delete that repeats the marker text does not qualify.
 */
function isOwnCompensationDelete(entry: HistoryEntry | undefined, config: BulkMutationStepConfig, stepId: string): boolean {
  const attribution = entry?.context?.transaction_compensation as { transaction_id?: unknown; step_id?: unknown } | undefined;
  return entry?.op === "delete" && entry.message === bulkHistoryMarker(config.transactionId, stepId, "compensate") &&
    attribution?.transaction_id === config.transactionId && attribution.step_id === stepId;
}

/**
 * True when every write to an absent identity belongs to this transaction and
 * the newest is this step's own compensation delete: the step created it, and
 * only its own batch touched it before rolling it back (GH-1829).
 */
function isReappliableCompensatedCreate(config: BulkMutationStepConfig, proof: CreateHistoryProof, stepId: string): boolean {
  return proof.owned && isOwnCompensationDelete(proof.history.at(-1), config, stepId) &&
    proof.history.every((entry) => isTransactionHistoryEntry(entry, config.transactionId));
}

/** Refuse a create whose identity holds an item no history ties to this step (GH-1827). */
function createConflictError(config: BulkMutationStepConfig, id: string, stepId: string): PmCliError {
  return new PmCliError(`Create step ${stepId} of transaction ${config.transactionId} found item ${id}, which this step did not create.`, EXIT_CODE.CONFLICT, {
    code: "transaction_create_conflict",
    item_id: id,
    details: { transaction_id: config.transactionId, step_id: stepId },
    required: "Choose a different id for this create, or plan an update of the existing item, then commit the batch under a new transaction id.",
    why: "The batch refuses existing items it did not create (createConflict refuse). The item's history does not open with this transaction step's create, so adopting it would report a create the transaction never performed. This step wrote nothing to the item. The coordinator then attempts to compensate the rows the attempt already applied, and the transaction status reports whether that rollback finished.",
    nextSteps: [`Run pm history ${id} to review the existing item before re-planning the batch.`],
  });
}

/** Refuse a create whose absent identity is reserved by history this step cannot re-apply (GH-1829). */
function createReservedError(config: BulkMutationStepConfig, proof: CreateHistoryProof, stepId: string): PmCliError {
  return new PmCliError(`Create step ${stepId} of transaction ${config.transactionId} cannot create ${proof.id}: its retained history reserves the id.`, EXIT_CODE.CONFLICT, {
    code: "transaction_create_reserved",
    item_id: proof.id,
    details: { transaction_id: config.transactionId, step_id: stepId, disposition: "successor_id_required", created_by_step: proof.owned },
    required: "Create the item under a successor id in a re-planned batch, after retiring this transaction id.",
    why: proof.owned
      ? "This step created the id, but its retained history does not prove that only this step's own rollback deleted it: a write outside this transaction, or a delete without the rollback attribution a coordinator records (as an earlier pm version wrote it), means restoring the step's creation could undo another writer's decision. Tombstones and history are never removed."
      : "Another writer created this id and it was deleted. A deleted id stays reserved by its history, and tombstones are never removed.",
    nextSteps: [
      `Run pm history ${proof.id} to review the retained writes.`,
      `Retire the transaction with client.itemTransactions.supersede(${JSON.stringify(config.transactionId)}, "<new transaction id>", { reason }) and commit the re-planned batch with a successor item id under the new transaction id.`,
    ],
  });
}

/** Refuse a retry while a creation's latest closure belongs to this transaction's compensation. */
function assertCreateNotClosedByCompensation(config: BulkMutationStepConfig, snapshot: LocatedItemSnapshot, history: readonly HistoryEntry[]): void {
  const reason = `Compensated: interrupted bulk transaction ${config.transactionId}`;
  const latestClose = currentIncarnation(history).filter((entry) => entry.op === "close").at(-1);
  // The attribution of the closure decides. Earlier releases recorded none, so there the reason that the closure stored does.
  const { transaction_compensation: rollback, item_transaction_step: forward } = latestClose?.context ?? {};
  const compensated = rollback === undefined && forward === undefined
    ? latestClose?.patch.some((change) => change.path === "/metadata/close_reason" && (change as { value?: unknown }).value === reason)
    : (rollback as { transaction_id?: string } | undefined)?.transaction_id === config.transactionId;
  if (compensated) throw new PmCliError(
    `Created item ${snapshot.id} remains closed by transaction compensation; explicitly reopen or reconcile it before retrying.`,
    EXIT_CODE.CONFLICT,
    {
      code: "transaction_create_compensated",
      item_id: snapshot.id,
      required: "Review the compensated item and explicitly reopen it before retrying the same document.",
      why: "This item's latest closure belongs to transaction compensation. Automatically reopening it could overwrite later lifecycle decisions.",
      nextSteps: [`Run pm item reopen ${snapshot.id} "Retry compensated creation" after reviewing its history, then retry the transaction.`],
    },
  );
}

/**
 * Re-apply this step's own creation after its delete compensation by
 * restoring the version the step's create produced, under the same apply
 * marker. The locked write rechecks the exact history bytes the proof read, so
 * a writer that lands in between refuses the restore (GH-1829).
 */
async function reapplyCompensatedCreate(config: BulkMutationStepConfig, id: string, stepId: string, attempt = { readLength: Number.POSITIVE_INFINITY }): Promise<Record<string, unknown>> {
  const { history, assertOwnedUnderLock } = await readOwnershipHistory(config.pmRoot, id);
  attempt.readLength = history.length;
  const proof: CreateHistoryProof = { id, history, owned: isOwnGenesis(history, bulkHistoryMarker(config.transactionId, stepId, "apply")) };
  const refuse = () => createReservedError(config, proof, stepId);
  // Inspection judged an earlier read; a writer that landed since is refused here and again under the lock.
  if (!isReappliableCompensatedCreate(config, proof, stepId)) throw refuse();
  config.phase.isWriting = true;
  // The restore resolves exactly the proven id, so no item answering to another spelling of it stands in for it.
  const restored = await runWithItemMutationPrecondition({ pmRoot: config.pmRoot, id, validate: (document) => assertOwnedUnderLock(document, refuse) }, () => runWithExactItemLookup(config.pmRoot, id, () => restore(id, String(historyVersionOffset(history) + 1), {
    author: config.author,
    message: bulkHistoryMarker(config.transactionId, stepId, "apply"),
  }, { pmRoot: config.pmRoot })));
  const item = restored.item as unknown as Record<string, unknown>;
  // A re-application writes, so its policy warnings reach a preview's row as a fresh create's do.
  config.onCreateWarnings?.(String(item.id), restored.warnings);
  return item;
}

/**
 * Judge an existing item at a create row's id: this step's own creation is
 * recovered, another writer's is adopted or refused by the batch's
 * createConflict policy, and an item its own history records as deleted is a
 * partial write that no disposition may claim.
 */
function inspectExistingCreateTarget(config: BulkMutationStepConfig, snapshot: CreateTargetSnapshot, proof: CreateHistoryProof, stepId: string): WorkspaceTransactionStepInspection {
  // The store holds an item its history records as deleted (a re-apply or a peer's restore stopped between its item
  // write and its history append), whoever created it; or this step's own item that history does not record, or a
  // later write started from such a state: no disposition may claim it.
  if (isRecordedDeletedWhileLive(proof.history) || proof.owned && !isRecordedItemState(snapshot, proof.history)) throw partialMutationError(config, snapshot.id, stepId);
  // A strict batch refuses another writer's item before judging its closure: reopening it would not make it this step's.
  if (!proof.owned && config.createConflict === "refuse") throw createConflictError(config, snapshot.id, stepId);
  if (snapshot.closedAt !== undefined) assertCreateNotClosedByCompensation(config, snapshot, proof.history);
  // The outcome names the stored item's own id: on a case-insensitive filesystem the probe spelling can differ from it.
  return { state: "applied", result: { id: String(snapshot.document.metadata.id), op: "create", disposition: proof.owned ? "recovered" : "adopted" } };
}

/**
 * A refusal a late occupant may have caused. A peer's item at a create row's
 * id can surface as any store refusal, typed or not: strict duplicate
 * detection, the key guard, a re-apply's ownership check, restore's history
 * drift under its lock, or create's refusal of an imported id it cannot
 * write. So every pm refusal qualifies, and only a fresh read that finds
 * another writer's live item at the row's id decides.
 */
function isLateOccupantCandidate(error: unknown): boolean {
  return error instanceof PmCliError;
}

/**
 * Another writer changed a create row's id after inspection: return the typed
 * refusal inspection would have made. Under `refuse`, another writer's live
 * item at the row's id is the create conflict, whichever check met it first: a
 * similarity refusal (allowing a duplicate could not free the id), the key
 * guard, a re-apply's ownership check, or a reservation an item came back
 * after. A similar item or key holder at another id, and an absent id that
 * history reserves, keep their own refusal. Only state decides: a refusal's
 * code is no proof, since an extension guard may refuse with the same code for
 * its own reason, and such a refusal stays as raised.
 */
async function translateLateCreateRefusal(config: BulkMutationStepConfig, mutation: BulkItemCreateMutation, stepId: string, id: string | undefined, error: unknown): Promise<unknown> {
  const code = error instanceof PmCliError ? error.context?.code : undefined;
  const strict = config.createConflict === "refuse";
  if (strict && isLateOccupantCandidate(error)) {
    // The read only reclassifies the refusal: when it fails, the refusal create raised stays the one reported.
    const target = await readRecordedCreateTarget(config, mutation.id, stepId).catch(() => undefined);
    if (target === undefined) return error;
    // Named as inspection names an occupant it refuses: the item the row's lookup found, which may sit at another
    // spelling. This holds for a reservation too, when a peer brought an item back after create found the id empty.
    if (target.snapshot !== undefined && !target.proof.owned) return Object.assign(createConflictError(config, target.snapshot.id, stepId), { cause: error });
  }
  if (code === "item_identity_reserved") {
    // A reservation needs a history stream at the id that blocks this step: this step's own re-appliable tombstone
    // reserves nothing from it, so a refusal raised beside that tombstone (a guard's own) stays as raised.
    const proof = await readCreateHistoryProof(config, id, stepId).catch(() => undefined);
    if (proof !== undefined && proof.history.length > 0 && !isReappliableCompensatedCreate(config, proof, stepId)) return Object.assign(createReservedError(config, proof, stepId), { cause: error });
  }
  return error;
}

/**
 * Re-apply the step's own compensated create. When the re-apply refuses, a
 * fresh read of the item and its history decides: the step's own item that a
 * peer restored while the re-apply read its history is live and judged as
 * inspection judges it (`recovered`), never reported as a reservation of the
 * id it holds; any other state keeps the re-apply's translated refusal. A
 * failure after this call's own restore landed is no peer's restore: it
 * propagates unchanged, as any create's failure after its write does.
 */
async function reapplyOwnCreate(config: BulkMutationStepConfig, mutation: BulkItemCreateMutation, id: string, stepId: string): Promise<WorkspaceTransactionJsonValue> {
  let reapplied: Record<string, unknown>;
  // Until the re-apply has read the history, no entry can count as written after that read.
  const attempt = { readLength: Number.POSITIVE_INFINITY };
  try {
    reapplied = await reapplyCompensatedCreate(config, id, stepId, attempt);
  } catch (error: unknown) {
    // An unreadable history proves nothing either way: the outcome is unknown, so the re-apply's refusal propagates.
    if (await ownRestoreLandedSince(config, id, stepId, attempt.readLength).catch(() => true)) throw error;
    const recovered = await recoverOwnLiveItem(config, mutation, stepId);
    if (recovered !== undefined) return recovered;
    throw await translateLateCreateRefusal(config, mutation, stepId, id, error);
  }
  await config.uniqueIndex.recordCreate(reapplied);
  return { id: String(reapplied.id), op: "create", disposition: "reapplied" };
}

/**
 * True when a restore carrying this step's apply marker was appended after the
 * re-apply read `readLength` entries: only this call writes that marker under
 * the workspace lock, so its restore landed before the failure.
 */
async function ownRestoreLandedSince(config: BulkMutationStepConfig, id: string, stepId: string, readLength: number): Promise<boolean> {
  const applyMarker = bulkHistoryMarker(config.transactionId, stepId, "apply");
  const history = (await readHistorySnapshot(getHistoryPath(config.pmRoot, id), id)).entries;
  return history.slice(readLength).some((entry) => entry.op === "restore" && namesStep(entry, applyMarker));
}

/**
 * Under `refuse`, another writer's item that apply's own resolution of a
 * create row found is refused as inspection refuses it, before create meets
 * an id it cannot write (an imported dotted id) or the key guard meets it.
 */
function assertNoForeignOccupant(config: BulkMutationStepConfig, resolved: { owned: boolean; snapshot?: CreateTargetSnapshot }, stepId: string): void {
  if (config.createConflict === "refuse" && !resolved.owned && resolved.snapshot !== undefined) throw createConflictError(config, resolved.snapshot.id, stepId);
}

/**
 * Judge a create row's uniqueness key before it writes. When the only key
 * holder is the step's own item that a peer restored after apply read the
 * row, it is judged as inspection judges it and its result returned; a key
 * another item holds keeps its refusal. Under `refuse`, a key conflict that
 * another writer's item at the row's own id raised is the create conflict.
 */
async function assertCreateKeyFree(config: BulkMutationStepConfig, mutation: BulkItemCreateMutation, stepId: string, id: string | undefined): Promise<WorkspaceTransactionJsonValue | undefined> {
  if (mutation.unique === undefined) return undefined;
  const holders = await uniqueKeyHolders(config.uniqueIndex, mutation.unique);
  if (holders.length === 0) return undefined;
  // Holders are compared by the file each was read from: a damaged item whose document embeds the own id is another holder.
  const recovered = await recoverOwnLiveItem(config, mutation, stepId, (ownId) => holders.every((holder) => holder.storageId === ownId));
  if (recovered !== undefined) return recovered;
  throw await translateLateCreateRefusal(config, mutation, stepId, id, uniqueKeyConflictError(mutation.unique, holders.map((holder) => holder.id)));
}

/**
 * After a refusal, read the row's target and its history afresh: the step's
 * own live item (a peer restored it after apply's earlier reads) is judged as
 * inspection judges it, `recovered`, when `accounts` accepts its id as the
 * refusal's whole cause; any other state, or a read that fails, returns
 * undefined so the refusal stands.
 */
async function recoverOwnLiveItem(config: BulkMutationStepConfig, mutation: BulkItemCreateMutation, stepId: string, accounts: (ownId: string) => boolean = () => true): Promise<WorkspaceTransactionJsonValue | undefined> {
  // A read that fails proves no recovery, so the refusal stands; a judgement of a state the read did prove still refuses.
  const fresh = await readRecordedCreateTarget(config, mutation.id, stepId).catch(() => undefined);
  if (fresh === undefined || !fresh.proof.owned || fresh.snapshot === undefined || !accounts(fresh.snapshot.id)) return undefined;
  const recovered = inspectExistingCreateTarget(config, fresh.snapshot, fresh.proof, stepId).result as WorkspaceTransactionJsonValue;
  // The item is live again under this step, so later keyed rows must see it.
  config.uniqueIndex.invalidate();
  return recovered;
}

/** Build the workspace-transaction step for one item creation. */
function buildCreateStep(
  config: BulkMutationStepConfig,
  mutation: BulkItemCreateMutation,
  stepId: string,
): WorkspaceTransactionStep {
  return {
    id: stepId,
    async inspect(): Promise<WorkspaceTransactionStepInspection> {
      // Judge the identity create will write: a raw id can name another item, for example under a changed prefix.
      const { snapshot, proof } = await readRecordedCreateTarget(config, mutation.id, stepId);
      if (snapshot === undefined) {
        // An absent id with history is either this step's own rolled-back creation, which apply re-applies,
        // or reserved: refuse before any step writes instead of failing inside a create that cannot succeed.
        if (proof.history.length > 0 && !isReappliableCompensatedCreate(config, proof, stepId)) throw createReservedError(config, proof, stepId);
        return { state: "pending" };
      }
      const inspection = inspectExistingCreateTarget(config, snapshot, proof, stepId);
      // The coordinator inspects each step just before its apply, so a key scan an earlier row cached may predate this
      // live item (a peer's restore, say), and a later keyed row must still meet it.
      await config.uniqueIndex.recordCreate(snapshot.document.metadata as Readonly<Record<string, unknown>>, snapshot.id);
      config.onTarget?.(snapshot.id);
      return inspection;
    },
    async apply(): Promise<WorkspaceTransactionJsonValue> {
      await assertBatchIdPrefix(config);
      const resolved = await resolveCreateIdentity(config, mutation.id, stepId);
      const { target: id, owned } = resolved;
      // A re-apply acts on what one read of the target and its history shows: a peer that wrote after the first read is
      // judged by that read, never by the ownership the first read proved.
      const current = owned ? await readRecordedCreateTarget(config, mutation.id, stepId) : undefined;
      // A peer that restored the step's own item after inspection left it live in the same incarnation: it is judged as
      // inspection judges a live item, before any uniqueness guard that would find the item itself.
      if (current?.proof.owned === true && current.snapshot !== undefined) {
        const recovered = inspectExistingCreateTarget(config, current.snapshot, current.proof, stepId).result as WorkspaceTransactionJsonValue;
        // The item is live again under this step, so a scan an earlier keyed row cached must see it.
        config.uniqueIndex.invalidate();
        return recovered;
      }
      assertNoForeignOccupant(config, resolved, stepId);
      const keyHolderRecovered = await assertCreateKeyFree(config, mutation, stepId, id);
      if (keyHolderRecovered !== undefined) return keyHolderRecovered;
      // Only this step's own creation that is still absent is restored. Any other writer's item, including one a peer
      // created or imported at the id after inspection, reaches create, which refuses it as a late occupant.
      if (current?.proof.owned === true) return reapplyOwnCreate(config, mutation, current.id!, stepId);
      let created: Awaited<ReturnType<typeof create>>;
      try {
        // The transaction author attributes the create (the client default), so it is not a value that contests a
        // template's clear of author; a row's own author stays replaced by it, as before (pm-u3f7di).
        // Create refuses a row id that names no item, so nothing is stored under such a spelling.
        created = await writeAsStep(config, stepId, id ?? mutation.id, () => create(
          mergeTransactionMutationOptions(withoutRowAuthor(mutation.options), { id: mutation.id }),
          { pmRoot: config.pmRoot, author: config.author },
        ));
      } catch (error: unknown) {
        throw await translateLateCreateRefusal(config, mutation, stepId, id, error);
      }
      const createdItem = created.item as Record<string, unknown>;
      config.onCreateWarnings?.(String(createdItem.id), created.warnings);
      await config.uniqueIndex.recordCreate(createdItem);
      return { id: String(createdItem.id), op: "create", disposition: "applied" };
    },
    async compensate(): Promise<void> {
      await compensateCreatedItem(config, mutation.id, stepId);
    },
  };
}

/**
 * True when an existing item is another writer's and this step never wrote
 * to it: the stream opens with another writer's create, no entry carries this
 * step's apply marker, and the item is exactly the state the stream's newest
 * entry produced. A stream that opens with anything but a create proves no
 * origin (a later write may have opened a stream for a create that stopped
 * before its history append), and a create that stopped between its item
 * write and its history append leaves a document that differs from that
 * state, so neither is mistaken for an untouched item.
 */
function isUntouchedForeignItem(snapshot: CreateTargetSnapshot, history: readonly HistoryEntry[], applyMarker: string): boolean {
  // Another writer's item starts from no item: a create, or an import of a new item. The canonical verifier checks
  // the first entry against the empty document and never bridges it, so an import that rewrote a live document fails.
  // An item another writer created over this step's deleted one carries none of the step's entries.
  const item = currentIncarnation(history);
  const genesis = item[0]?.op;
  return (genesis === "create" || genesis === "import") && !item.some((entry) => namesStep(entry, applyMarker)) && isRecordedItemState(snapshot, history);
}

/** Whether an item's history ends in its deletion: read beside a live item, a write stopped before its history append. */
function isRecordedDeletedWhileLive(history: readonly HistoryEntry[]): boolean {
  // Judged by the latest entry that changed the item, as currentIncarnation judges a tombstone: an audit such as
  // history_redact changes nothing and cannot hide a recorded delete.
  return history.filter((entry) => entry.before_hash !== entry.after_hash).at(-1)?.op === "delete";
}

/** Prove ownership and recheck the locked record before retiring a transaction-created item. */
async function compensateCreatedItem(config: BulkMutationStepConfig, id: string, stepId: string): Promise<void> {
  const target = await readCompensationTarget(config, id, stepId);
  if (target === undefined) return;
  const { snapshot, history, assertOwnedUnderLock } = target;
  // A closed item is already retired only when no write to it landed without its history event.
  if (config.createCompensation === "close" && snapshot.closedAt !== undefined) {
    if (!isRecordedItemState(snapshot, history)) throw partialMutationError(config, snapshot.id, stepId);
    return;
  }
  const applyMarker = bulkHistoryMarker(config.transactionId, stepId, "apply");
  const compensationMarker = bulkHistoryMarker(config.transactionId, stepId, "compensate");
  // Markers count only on the item the id holds now: another writer's replacement of a deleted item is not the step's.
  const latestMarker = currentIncarnation(history).filter(entry => namesStep(entry, applyMarker) || namesStep(entry, compensationMarker)).at(-1);
  if (latestMarker !== undefined && namesStep(latestMarker, compensationMarker)) {
    // Done only when the item is the state history last recorded: an item live after its compensation delete is an interrupted re-apply.
    if (!isRecordedItemState(snapshot, history)) throw partialMutationError(config, snapshot.id, stepId);
    return;
  }
  // A create refused because another writer took the id meanwhile wrote nothing, so it has nothing to undo (GH-1827).
  // A legacy journal recorded no prefix, so its row resolves under today's: an untouched item there does not show the
  // started row wrote nothing, and its rollback refuses as it did before.
  if (latestMarker === undefined && !config.legacyIdentity.value && isUntouchedForeignItem(snapshot, history, applyMarker)) return;
  if (latestMarker === undefined || !history.every(entry => isTransactionHistoryEntry(entry, config.transactionId))) throw partialMutationError(config, snapshot.id, stepId);
  const refusal = () => partialMutationError(config, snapshot.id, stepId);
  await runWithProvenItemPrecondition({ pmRoot: config.pmRoot, id: snapshot.id, validate: document => {
    assertOwnedUnderLock(document, refusal);
  }, compensation: ownedCompensation(config, id, stepId, config.createCompensation === "delete" ? "delete" : "close", true) }, refusal, async () => {
    const options = { force: true, author: config.author, message: compensationMarker };
    // Retire the item that was located and proven, never whatever the raw row id resolves to.
    if (config.createCompensation === "delete") await deleteItem(snapshot.id, options, { pmRoot: config.pmRoot });
    // A rollback close completes no work, so close validation (evidence, deferred fields) must not refuse it (GH-1713).
    else await close(snapshot.id, `Compensated: interrupted bulk transaction ${config.transactionId}`, { ...options, validateClose: "off" }, { pmRoot: config.pmRoot });
  });
}

/** Build the workspace-transaction step for one item update. */
function buildUpdateStep(
  config: BulkMutationStepConfig,
  mutation: BulkItemUpdateMutation,
  stepId: string,
): WorkspaceTransactionStep {
  return {
    id: stepId,
    compensatePending: true,
    async inspect(_recorded, captured): Promise<WorkspaceTransactionStepInspection> {
      const { snapshot, progress } = await inspectRowTarget(config, mutation, stepId, captured);
      if (snapshot === undefined) return { state: "pending" };
      // The row runs as a whole, so the half an earlier release was interrupted in is undone first: no edit repeats,
      // and a rollback returns to the item as it was before the batch.
      if (progress !== "applied") {
        return { state: "pending", partial: progress === "partial" };
      }
      return { state: "applied", result: { id: snapshot.id, op: "update" } };
    },
    async prepareCompensation(captured): Promise<WorkspaceTransactionJsonValue> {
      return prepareRestoreCompensation(config, mutation, stepId, captured);
    },
    async apply(captured, recapture): Promise<WorkspaceTransactionJsonValue> {
      const applyUpdate = () => update(mutation.id, mergeTransactionMutationOptions(mutation.options, { author: config.author }), { pmRoot: config.pmRoot });
      const match = mutation.match;
      let currentMatch = match;
      const storageId = startedTargetId(config, stepId, captured);
      const updated = await runWithItemMutationPrecondition({
            pmRoot: config.pmRoot,
            id: storageId,
            validate: (document) => { if (currentMatch !== undefined) assertUpsertMatchCurrent(document, mutation.id, currentMatch); },
            committed: (document) => {
              if (match !== undefined) currentMatch = { key: match.key, value: structuredClone((document.metadata as Record<string, unknown>)[match.key]) };
            },
          // An update that sets the close status routes to close, which looks its located id up again, so the write
          // stays on the storage id the guard and the receipt name.
          }, () => writeAsStep(config, stepId, storageId, () => writeAtStorageTarget(config.pmRoot, mutation.id, storageId, applyUpdate), dependentRecorder(config, stepId, captured, recapture)));
      const updatedItem = updated.item as Record<string, unknown>;
      config.uniqueIndex.invalidate();
      return lifecycleOutcome(String(updatedItem.id), "update", updated);
    },
    async compensate(data?: WorkspaceTransactionJsonValue): Promise<void> {
      await compensateByRestore(config, mutation.id, stepId, data);
    },
  };
}

/**
 * The storage id a started row writes: the one its receipt names, where its
 * history and its applied marker live, also where a damaged document's embedded
 * id names another file. A row starts only with such a receipt.
 */
function startedTargetId(config: { transactionId: string }, stepId: string, captured: WorkspaceTransactionJsonValue | undefined): string {
  return readRestoreReceipt(captured, config.transactionId, stepId)!.recordedId!;
}

/**
 * Run a lifecycle write against exactly the storage id a row's receipt records,
 * which inspection judges and a rollback restores. Close (and an update that
 * routes to close) locates its operand, then writes under the located id, and
 * that second lookup may normalize the id again (a stored `#Beta` reaches
 * `beta`); the exact scope pins a lookup of the storage id to that file. The
 * write keeps the row's own operand, so every check that reads the operand (a
 * self-parent check, say) sees what the row wrote, and the scope pins that
 * operand too: an item another writer creates meanwhile can answer to it. When
 * the recorded item is gone the command reports it missing as usual.
 */
function writeAtStorageTarget<T>(pmRoot: string, operand: string, storageId: string, write: () => Promise<T>): Promise<T> {
  return runWithExactItemLookup(pmRoot, storageId, write, operand);
}

/**
 * Build the workspace-transaction step for one finalization. It carries the
 * update step's contract: a captured restore target, an apply marker in the
 * event's message and context, and marker-based inspection. The event is
 * appended even when no field changes, so recovery adopts a completed row
 * instead of re-evaluating it against state a later row produced.
 */
function buildFinalizeStep(
  config: BulkMutationStepConfig,
  mutation: BulkItemFinalizeMutation,
  stepId: string,
): WorkspaceTransactionStep {
  const marker = bulkHistoryMarker(config.transactionId, stepId, "apply");
  return {
    id: stepId,
    compensatePending: true,
    async inspect(_recorded, captured): Promise<WorkspaceTransactionStepInspection> {
      const { snapshot, progress } = await inspectRowTarget(config, mutation, stepId, captured);
      if (snapshot === undefined || progress !== "applied") return { state: "pending" };
      return { state: "applied", result: { id: snapshot.id, op: mutation.op } };
    },
    async prepareCompensation(captured): Promise<WorkspaceTransactionJsonValue> {
      return prepareRestoreCompensation(config, mutation, stepId, captured);
    },
    async apply(captured): Promise<WorkspaceTransactionJsonValue> {
      const storageId = startedTargetId(config, stepId, captured);
      const { match } = mutation;
      const write = () => applyItemFinalization({
        pmRoot: config.pmRoot, id: storageId, author: config.author, message: marker, force: mutation.force,
        ...(mutation.set === undefined ? {} : { set: mutation.set }),
        ...(mutation.unset === undefined ? {} : { unset: mutation.unset }),
      });
      const finalized = await writeAsStep(config, stepId, storageId, () => runWithItemMutationPrecondition({
        pmRoot: config.pmRoot,
        id: storageId,
        // A finalization is one locked write, so the guard judges exactly the document it is about to change.
        validate: (document) => { if (match !== undefined) assertUpsertMatchCurrent(document, mutation.id, match); },
      // The write resolves exactly the storage id the row reached, never another item a fallback spelling of it names.
      }, () => writeAtStorageTarget(config.pmRoot, mutation.id, storageId, write)));
      config.uniqueIndex.invalidate();
      // The outcome names the written item's own id, as an update row's does.
      return { id: String(finalized.item.id), op: mutation.op };
    },
    async compensate(data?: WorkspaceTransactionJsonValue): Promise<void> {
      await compensateByRestore(config, mutation.id, stepId, data);
    },
  };
}

/** The claim of an item. A claim without a recorded principal belongs to its assignee, as in the ownership check of every write. */
interface ItemHolder {
  assignee?: string;
  principal?: string;
}

/** Read the claim of an item. */
function holderOf({ assignee, claim_principal: principal }: ItemMetadata): ItemHolder {
  return { assignee, principal: principal ?? assignee };
}

/** Whether someone else holds an item than after the first write of the row, which `left` is undefined before. */
function hasOtherHolder(metadata: ItemMetadata, left: ItemHolder | undefined): boolean {
  const { assignee, principal } = holderOf(metadata);
  return left !== undefined && assignee !== undefined && (assignee !== left.assignee || principal !== left.principal);
}

/**
 * Who holds an item after the first write of a row, as its history records it.
 * The document alone can show the claim of a writer that has not recorded it
 * yet, which the row must not take for its own. The recorded item is not judged
 * by the schema of today, which can lack a field it had.
 */
async function readHolderAfterFirstWrite(config: BulkMutationStepConfig, storageId: string, stepId: string): Promise<ItemHolder> {
  const history = await readHistoryEntries(getHistoryPath(config.pmRoot, storageId), storageId);
  const marker = bulkHistoryMarker(config.transactionId, stepId, "apply");
  const { metadata } = replayHistoryToTarget(history, history.map((entry) => namesStep(entry, marker)).lastIndexOf(true)) as unknown as ItemDocument;
  return holderOf(metadata);
}

/**
 * Judge under the item lock who holds the item of a row that writes twice.
 * `left` is the holder its first write left, when that is stored already. A
 * write of a hook, which can also come after the row, is neither judged nor
 * taken for the row's.
 */
function guardRowHolder(config: BulkMutationStepConfig, stepId: string, id: string, left: ItemHolder | undefined): {
  condition: Parameters<typeof runWithItemMutationPrecondition>[0];
  isTakenOver: () => Promise<boolean>;
} {
  let holder = left;
  let isRefused = false;
  const isOwnWrite = (): boolean => attributedHistoryContext(config.pmRoot, id)?.item_transaction_step === bulkHistoryMarker(config.transactionId, stepId, "apply");
  return {
    condition: {
      pmRoot: config.pmRoot,
      id,
      validate: ({ metadata }) => {
        if (!isOwnWrite()) return;
        // Judged under the lock, because the second command of the row acts on the id that the first one stores.
        if (holder === undefined) assertRowNamesItsItem(id, metadata.id);
        isRefused = hasOtherHolder(metadata, holder);
        if (isRefused) throw new PmCliError(`Item ${id} has another holder by now`, EXIT_CODE.CONFLICT);
      },
      committed: ({ metadata }) => {
        if (isOwnWrite()) holder ??= holderOf(metadata);
      },
    },
    // What was judged under the lock stands. Otherwise the item is read again after an error, because the ownership check
    // of the release can refuse another holder as well.
    isTakenOver: async () => {
      if (isRefused) return true;
      const current = await readExactItemSnapshot(config.pmRoot, id);
      return current !== undefined && hasOtherHolder(current.document.metadata, holder);
    },
  };
}

/** A row that can close its item, once its history shows that it has written. */
interface WrittenRow {
  /** The item's own id, which the outcome names. */
  itemId: string;
  /** The storage id the row wrote. */
  storageId: string;
  /** The dependents that still wait for the row, where it stopped in between. */
  dependentIds: string[];
  /** When the row closed the item, where its receipt names no dependents yet. */
  closedAt?: string;
}

/** Read what a row that can close its item has written and what it still has to unblock, or nothing where it has not written. A finished undo drops the receipt. */
async function findWrittenRow(config: BulkMutationStepConfig, stepId: string, captured: WorkspaceTransactionJsonValue | undefined): Promise<WrittenRow | undefined> {
  const read = readRestoreReceipt(captured, config.transactionId, stepId);
  const start = read?.receipt.target_history_length;
  if (read?.recordedId === undefined || typeof start !== "number") return undefined;
  const history = await readHistoryEntries(getHistoryPath(config.pmRoot, read.recordedId), read.recordedId);
  const marker = bulkHistoryMarker(config.transactionId, stepId, "apply");
  const written = history.map((entry) => namesStep(entry, marker)).lastIndexOf(true);
  // Decided first by what every row reads anyway: a row that has not written has nothing to finish.
  if (written < start) return undefined;
  const snapshot = await readExactItemSnapshot(config.pmRoot, read.recordedId);
  const row = { itemId: snapshot?.document.metadata.id ?? read.recordedId, storageId: read.recordedId, dependentIds: [] };
  // A peer can have deleted the item the row wrote, or created another one at its id.
  if (snapshot === undefined || !currentIncarnation(history).includes(history[written]!)) return row;
  const statuses = resolveRuntimeStatusRegistry((await readSettings(config.pmRoot)).schema);
  const closure = history.slice(start).filter((entry) => namesStep(entry, marker) && closesItem(entry, statuses)).at(-1);
  // Only a row whose own write closed the item unblocks its dependents, and only while the item stays closed.
  if (closure === undefined || !isCloseStatus(snapshot.status, statuses)) return row;
  const waiting = await runInActiveExtensionScope(config.pmRoot, () => listWaitingDependents(config.pmRoot, snapshot.storageId));
  const recorded = readRecordedDependents(config, stepId, read.receipt.dependents);
  if (recorded === undefined) return { ...row, dependentIds: await keepEarlierWaits(config.pmRoot, waiting, closure.ts, statuses), closedAt: closure.ts };
  return { ...row, dependentIds: await keepUnwrittenDependents(config, stepId, snapshot.storageId, waiting, recorded, statuses) };
}

/**
 * Of the items that wait now, those that nobody blocked after the closure. It
 * decides where the receipt names no dependents, because the row stopped before
 * or a version up to 2026.12.27 wrote it, which can have unblocked some.
 */
async function keepEarlierWaits(pmRoot: string, waiting: string[], closedAt: string, statuses: RuntimeStatusRegistry): Promise<string[]> {
  const earlier: string[] = [];
  for (const itemId of waiting) {
    const history = await readDependentHistory(pmRoot, await storageIdOf(pmRoot, itemId));
    if (!isBlockedSince(history, closedAt, statuses)) earlier.push(itemId);
  }
  return earlier;
}

/**
 * Of the dependents that wait now, those the step has still to write. Once the
 * receipt names dependents, only these belong to the step, and one that it
 * wrote waits again because someone blocked it since, which stays. So does one
 * that it has not written and someone blocked after the receipt named it.
 */
async function keepUnwrittenDependents(config: { pmRoot: string; transactionId: string }, stepId: string, closedId: string, waiting: string[], recorded: RecordedDependent[], statuses: RuntimeStatusRegistry): Promise<string[]> {
  const unwritten: string[] = [];
  for (const dependent of recorded.filter(({ item_id: id }) => waiting.includes(id))) {
    const snapshot = await readExactItemSnapshot(config.pmRoot, dependent.target_id);
    if (snapshot === undefined || await dependentProgress(config, stepId, closedId, dependent, snapshot.document.metadata) !== "unwritten") continue;
    if (!isBlockedSince(await readDependentHistory(config.pmRoot, dependent.target_id), dependent, statuses)) unwritten.push(dependent.item_id);
  }
  return unwritten;
}

/** Unblock the dependents that an interrupted closing row left waiting, if any, as a part of its step. */
async function finishDependents(config: BulkMutationStepConfig, stepId: string, { storageId, dependentIds, closedAt }: WrittenRow, captured: WorkspaceTransactionJsonValue | undefined, recapture: Recapture): Promise<string[]> {
  if (dependentIds.length === 0) return [];
  return writeAsStep(config, stepId, storageId, () => unblockWaitingDependents(config.pmRoot, storageId, dependentIds, config.author), dependentRecorder(config, stepId, captured, recapture, closedAt));
}

/**
 * Complete the step of a row that can close its item. Stopped after the
 * closure but before the dependents were unblocked, it is not done yet, and
 * applying it again unblocks them without closing the item once more.
 */
function withDependents(config: BulkMutationStepConfig, mutation: BulkItemCloseMutation | BulkItemUpdateMutation, step: WorkspaceTransactionStep): WorkspaceTransactionStep {
  return {
    ...step,
    async inspect(_recorded, captured): Promise<WorkspaceTransactionStepInspection> {
      const inspection = await step.inspect(undefined, captured);
      if (inspection.state === "applied") {
        const row = await findWrittenRow(config, step.id, captured);
        return row === undefined || row.dependentIds.length === 0 ? inspection : { state: "pending", unfinished: true };
      }
      // A rollback can have stopped after it restored the item, so one that named dependents runs again and returns the rest.
      const named = readRecordedDependents(config, step.id, readRestoreReceipt(captured, config.transactionId, step.id)?.receipt.dependents);
      return named === undefined || named.length === 0 ? inspection : { ...inspection, unfinished: true };
    },
    async apply(captured, recapture): Promise<WorkspaceTransactionJsonValue | undefined> {
      // Read again: a peer can have reopened the item since the inspection, and the row must not write twice.
      const row = await findWrittenRow(config, step.id, captured);
      if (row === undefined) return step.apply(captured, recapture);
      const warnings = await finishDependents(config, step.id, row, captured, recapture);
      config.uniqueIndex.invalidate();
      return lifecycleOutcome(row.itemId, mutation.op, { warnings });
    },
  };
}

/** Run the release of a row whose first write is stored already, whatever other writers added to the item since. */
async function finishRelease(config: BulkMutationStepConfig, mutation: BulkItemCloseMutation | BulkItemReleaseMutation, stepId: string, storageId: string, warnings: readonly string[]): Promise<WorkspaceTransactionJsonValue> {
  const { message, force, handoff } = mutation.options!;
  const released = await writeAsStep(config, stepId, storageId, () => writeAtStorageTarget(config.pmRoot, mutation.id, storageId, () =>
    release(mutation.id, { author: config.author, message: message as string | undefined, force, handoff: handoff as string | undefined, pause: false }, { pmRoot: config.pmRoot })));
  return lifecycleOutcome(String(released.item.id), mutation.op, { warnings: [...warnings, ...(released.warnings ?? [])] });
}

/**
 * Complete the step of a row that writes twice, its release last. Stopped in
 * between, it keeps the restore target its start captured, so a rollback
 * undoes both writes, and applying it again runs only the release. The row
 * releases the claim its first write left. A holder who takes the item after
 * that write keeps it, and the row is done.
 */
function withLastRelease(config: BulkMutationStepConfig, mutation: BulkItemCloseMutation | BulkItemReleaseMutation, step: WorkspaceTransactionStep): WorkspaceTransactionStep {
  const inspect = (captured: WorkspaceTransactionJsonValue | undefined) => inspectRowTarget(config, mutation, step.id, captured, true);
  const done = (snapshot: LocatedItemSnapshot | undefined): WorkspaceTransactionJsonValue => {
    config.uniqueIndex.invalidate();
    return { id: snapshot!.id, op: mutation.op };
  };
  return {
    ...step,
    compensatePending: true,
    async prepareCompensation(captured): Promise<WorkspaceTransactionJsonValue | undefined> {
      const isWritten = captured !== undefined && (await inspect(captured)).progress !== "none";
      return isWritten ? captured : step.prepareCompensation!(captured);
    },
    async apply(captured, recapture): Promise<WorkspaceTransactionJsonValue | undefined> {
      const { snapshot, progress } = await inspect(captured);
      const isWritten = progress !== "none";
      const id = isWritten ? snapshot!.storageId : startedTargetId(config, step.id, captured);
      // Where the item has the status of the first write already, that write can be left out, and the lock never judges the id.
      if (!isWritten && snapshot !== undefined) assertRowNamesItsItem(id, snapshot.id);
      const guard = guardRowHolder(config, step.id, id, isWritten ? await readHolderAfterFirstWrite(config, id, step.id) : undefined);
      try {
        return await runWithItemMutationPrecondition(guard.condition, async () => {
          if (!isWritten) return step.apply(captured, recapture);
          const row = mutation.op === "close" ? await findWrittenRow(config, step.id, captured) : undefined;
          const warnings = row === undefined ? [] : await finishDependents(config, step.id, row, captured, recapture);
          return finishRelease(config, mutation, step.id, id, warnings);
        });
      } catch (error: unknown) {
        // The dependents are not finished, whoever holds the item now.
        if (error instanceof WorkspaceTransactionInterruptedError) throw error;
        const after = await inspect(captured);
        if (after.progress === "applied" || (after.progress === "partial" && await guard.isTakenOver())) return done(after.snapshot);
        throw error;
      }
    },
  };
}

/** Build the workspace-transaction step for one item closure. */
function buildCloseStep(
  config: BulkMutationStepConfig,
  mutation: BulkItemCloseMutation,
  stepId: string,
): WorkspaceTransactionStep {
  const releases = mutation.options?.releaseAssignment === true;
  const step: WorkspaceTransactionStep = {
    id: stepId,
    // An already closed target counts as applied: closing it again would
    // fight legitimate prior closure, and recovery must adopt completed work.
    // Another terminal status, such as canceled, is no closure yet (GH-1904).
    async inspect(_recorded, captured): Promise<WorkspaceTransactionStepInspection> {
      const { snapshot, progress } = await inspectRowTarget(config, mutation, stepId, captured, releases);
      if (snapshot === undefined) return { state: "pending" };
      if (progress === "partial") return { state: "pending" };
      if (progress === "applied") return { state: "applied", result: { id: snapshot.id, op: "close" } };
      const { schema } = await readSettings(config.pmRoot);
      if (!isCloseStatus(snapshot.status, resolveRuntimeStatusRegistry(schema))) {
        return { state: "pending" };
      }
      return { state: "applied", result: { id: snapshot.id, op: "close" } };
    },
    async prepareCompensation(captured): Promise<WorkspaceTransactionJsonValue> {
      return prepareRestoreCompensation(config, mutation, stepId, captured);
    },
    async apply(captured, recapture): Promise<WorkspaceTransactionJsonValue> {
      const storageId = startedTargetId(config, stepId, captured);
      const closed = (await writeAsStep(config, stepId, storageId, () => writeAtStorageTarget(config.pmRoot, mutation.id, storageId, () => close(
        mutation.id,
        mutation.reason,
        mergeTransactionMutationOptions(mutation.options, { author: config.author }),
        { pmRoot: config.pmRoot },
      )), dependentRecorder(config, stepId, captured, recapture))) as CloseResult | (CloseTaskResult & { warnings?: string[] });
      config.uniqueIndex.invalidate();
      // A row that also releases the assignment ran two commands: it reports the closure, with the warnings of both and of the pair.
      const receipts = "close" in closed ? { ...closed.close, warnings: [...closed.close.warnings, ...(closed.release.warnings ?? []), ...(closed.warnings ?? [])] } : closed;
      return lifecycleOutcome(String((receipts.item as Record<string, unknown>).id), "close", receipts);
    },
    async compensate(data?: WorkspaceTransactionJsonValue): Promise<void> {
      await compensateByRestore(config, mutation.id, stepId, data);
    },
  };
  return releases ? withLastRelease(config, mutation, step) : withDependents(config, mutation, step);
}

/** Build the workspace-transaction step for one claim release. */
function buildReleaseStep(
  config: BulkMutationStepConfig,
  mutation: BulkItemReleaseMutation,
  stepId: string,
): WorkspaceTransactionStep {
  const pause = mutation.options?.pause === true;
  const step: WorkspaceTransactionStep = {
    id: stepId,
    // A handoff leaves the item without a claim. When its history was rewritten since, only the check of a rollback
    // tells that from a row that never ran.
    compensatePending: mutation.options?.handoff !== undefined,
    async inspect(_recorded, captured): Promise<WorkspaceTransactionStepInspection> {
      const { snapshot, progress } = await inspectRowTarget(config, mutation, stepId, captured, pause);
      if (snapshot === undefined) return { state: "pending" };
      const held = snapshot.assignee !== undefined || snapshot.claimPrincipal !== undefined;
      if (progress === "partial") return { state: "pending" };
      // A handoff needs a claim, so without one the command refuses the row.
      const done = progress === "applied" || (!held && mutation.options?.handoff === undefined && (!pause || snapshot.status === resolveRuntimeStatusRegistry((await readSettings(config.pmRoot)).schema).open_status));
      return done ? { state: "applied", result: { id: snapshot.id, op: "release" } } : { state: "pending" };
    },
    async prepareCompensation(captured): Promise<WorkspaceTransactionJsonValue> {
      return prepareRestoreCompensation(config, mutation, stepId, captured);
    },
    async apply(captured): Promise<WorkspaceTransactionJsonValue> {
      const storageId = startedTargetId(config, stepId, captured);
      const released = (await writeAsStep(config, stepId, storageId, () => writeAtStorageTarget(config.pmRoot, mutation.id, storageId, () => release(
        mutation.id,
        // A handoff needs a message, so a row without one keeps the marker as its message. No other row passes the marker
        // on: a pause would store it as a close reason where the open status is the close status.
        mergeTransactionMutationOptions(mutation.options, { author: config.author, ...(mutation.options?.handoff === undefined || mutation.options.message !== undefined ? {} : { message: bulkHistoryMarker(config.transactionId, stepId, "apply") }) }),
        { pmRoot: config.pmRoot },
      )))) as ReleaseResult | (PauseTaskResult & { warnings?: string[] });
      config.uniqueIndex.invalidate();
      const receipts = "release" in released ? { item: released.release.item, warnings: [...released.update.warnings, ...(released.release.warnings ?? []), ...(released.warnings ?? [])] } : released;
      return lifecycleOutcome(String(receipts.item.id), "release", { warnings: receipts.warnings });
    },
    async compensate(data?: WorkspaceTransactionJsonValue): Promise<void> {
      await compensateByRestore(config, mutation.id, stepId, data);
    },
  };
  return pause ? withLastRelease(config, mutation, step) : step;
}

/** Convert one validated bulk mutation into its workspace-transaction step. */
function buildStepForMutation(
  config: BatchStepConfig,
  mutations: readonly BulkItemMutation[],
  index: number,
): WorkspaceTransactionStep {
  const mutation = mutations[index]!;
  const stepId = deriveStepId(mutation, index);
  const earlierRows = () => mutations.slice(0, index).map((earlier, position) => bulkHistoryMarker(config.transactionId, deriveStepId(earlier, position), "apply"));
  const phase = { isWriting: false };
  const run = <T>(part: () => Promise<T>): Promise<T> => runRowPart(phase, mutation.id, part);
  const planned = buildPlannedStep({ ...config, earlierRows, phase }, mutation, stepId);
  // A journaled result proves that a row finished and names the item it reached, whatever a later row or another writer
  // made of either since. A create proves itself by the history of its item, which its inspection also registers.
  const isProven = (recorded: WorkspaceTransactionJsonValue | undefined) => mutation.op !== "create" && recorded !== undefined;
  const step: WorkspaceTransactionStep = {
    ...planned,
    inspect: (recorded, captured) => isProven(recorded) ? Promise.resolve({ state: "applied", result: recorded }) : run(() => planned.inspect(undefined, captured)),
    prepareCompensation: planned.prepareCompensation && ((captured) => run(async () => planned.prepareCompensation!(captured))),
    apply: (captured, recapture) => run(() => planned.apply(captured, recapture)),
  };
  // Only steps built here from the plan may claim a rollback exemption while the coordinator compensates them.
  coordinatorOwnedSteps.set(step, {
    transactionId: config.transactionId,
    stepId,
    itemId: mutation.id,
    operation: mutation.op !== "create" ? "restore" : config.createCompensation === "delete" ? "delete" : "close",
  });
  return step;
}

/** Build the workspace-transaction step for one planned mutation. */
function buildPlannedStep(
  config: BulkMutationStepConfig,
  mutation: BulkItemMutation,
  stepId: string,
): WorkspaceTransactionStep {
  switch (mutation.op) {
    case "create":
      return buildCreateStep(config, mutation, stepId);
    case "update":
      return withDependents(config, mutation, buildUpdateStep(config, mutation, stepId));
    case "close":
      return buildCloseStep(config, mutation, stepId);
    case "release":
      return buildReleaseStep(config, mutation, stepId);
    case "finalize":
      return buildFinalizeStep(config, mutation, stepId);
  }
}

/** Reject malformed bulk mutation rows before any journal or lock work. */
function assertValidBulkMutation(
  mutation: BulkItemMutation,
  index: number,
): void {
  if (
    mutation === null ||
    typeof mutation !== "object" ||
    Array.isArray(mutation)
  ) {
    throw new TypeError(`Bulk mutation ${index + 1} must be an object`);
  }
  if (!["create", "update", "close", "release", "finalize"].includes(mutation.op)) {
    throw new TypeError(
      `Bulk mutation ${index + 1} op must be create, update, close, release, or finalize`,
    );
  }
  if (typeof mutation.id !== "string" || mutation.id.trim().length === 0) {
    throw new TypeError(`Bulk mutation ${index + 1} requires a non-empty id`);
  }
  if (
    mutation.op === "close" &&
    (typeof mutation.reason !== "string" || mutation.reason.trim().length === 0)
  ) {
    throw new TypeError(
      `Bulk close mutation ${index + 1} requires a non-empty reason`,
    );
  }
  assertValidBulkKeyGuard(mutation, index);
  if (mutation.op === "finalize") {
    assertValidBulkFinalization(mutation, index);
    return;
  }
  assertMutationOptionValueTypes(mutation.options, mutation.op, index);
}

/** Reject a malformed key guard: `unique` on a create row, `match` on an update or finalize row. */
function assertValidBulkKeyGuard(mutation: BulkItemMutation, index: number): void {
  if (mutation.op === "create" && mutation.unique !== undefined && !isValidUniqueKey(mutation.unique)) {
    throw new TypeError(
      `Bulk create mutation ${index + 1} unique must be an object with a non-empty key and a value`,
    );
  }
  if ((mutation.op === "update" || mutation.op === "finalize") && mutation.match !== undefined && !isValidUniqueKey(mutation.match)) {
    throw new TypeError(
      `Bulk ${mutation.op} mutation ${index + 1} match must be an object with a non-empty key and a value`,
    );
  }
}

/** Fields a finalization row may carry; anything else would be journaled but never read. */
const FINALIZE_ROW_KEYS: readonly string[] = ["op", "id", "set", "unset", "match", "force"];

/** Reject a finalization row whose patch, flags or extra keys the step would not honor. */
function assertValidBulkFinalization(mutation: BulkItemFinalizeMutation, index: number): void {
  const label = `Bulk finalize mutation ${index + 1}`;
  const unknown = Object.keys(mutation).filter((key) => !FINALIZE_ROW_KEYS.includes(key));
  if (unknown.length > 0) throw new TypeError(`${label} has unsupported keys: ${unknown.join(", ")}; a finalization carries only ${FINALIZE_ROW_KEYS.join(", ")}`);
  if (mutation.force !== undefined && typeof mutation.force !== "boolean") throw new TypeError(`${label} force must be a boolean`);
  // The journal replays the guard, so its value must survive serialization unchanged, like every set value.
  // A guard built from getters or a class would lose its key and value when the row is snapshotted, and then pass every item.
  if (mutation.match !== undefined && !isJournalValue(mutation.match)) throw new TypeError(`${label} match must be a plain object with a JSON value`);
  assertValidItemFinalization(mutation, label);
}

/** Validate the complete batch before journal work, including uniqueness guards supplied directly through the SDK. */
function assertValidBulkMutations(mutations: readonly BulkItemMutation[]): void {
  if (mutations.length === 0) throw new TypeError("Bulk item transaction requires at least one mutation");
  const keys = new Map<string, Map<string, number>>();
  for (const [index, mutation] of mutations.entries()) {
    assertValidBulkMutation(mutation, index);
    if (mutation.op !== "create" || mutation.unique === undefined) continue;
    const { key, value } = mutation.unique;
    const values = keys.get(key) ?? new Map<string, number>();
    const stable = stableUpsertValue(value);
    const previous = values.get(stable);
    if (previous !== undefined) {
      throw new PmCliError(
        `Bulk create mutations ${previous + 1} and ${index + 1} share the upsert key value ${JSON.stringify(stable)} for "${key}".`,
        EXIT_CODE.USAGE,
        {
          code: "upsert_key_duplicate",
          required: "Each create must carry a distinct unique key value within one batch.",
          why: "Direct SDK batches must preserve the same uniqueness invariant as planned document rows.",
        },
      );
    }
    values.set(stable, index);
    keys.set(key, values);
  }
}

/** Freeze admitted intent before waiting on storage while retaining the caller's literal-input policy. */
function snapshotBulkMutations(input: readonly BulkItemMutation[]): BulkItemMutation[] {
  const mutations = [...input];
  assertValidBulkMutations(mutations);
  const snapshots = mutations.map(mutation => {
    const snapshot = structuredClone(mutation);
    if (mutation.op !== "finalize" && snapshot.op !== "finalize" && mutation.options !== undefined && snapshot.options !== undefined) transferMutationStdinTokenPolicy(mutation.options, snapshot.options);
    return snapshot;
  });
  // Cloning drops getters and non-enumerable properties, so the rows that execute and are journaled are judged again.
  assertValidBulkMutations(snapshots);
  return snapshots;
}

/** Evidence and explicit limits of a non-writing semantic transaction preview. */
export interface ItemMutationPreviewValidation {
  /** Final canonical staged records for each mutation; committed replays return no staged records. */
  records: ItemMutationStagedRecord[];
  /** True when the coordinator executed staged validation; false for an already committed journal replay. */
  validated: boolean;
  /** Distinguishes newly staged execution from idempotent replay without fresh step validation. */
  state: "staged_snapshot" | "replayed_committed_plan";
  /** Preview leaves current commit state and executable extension effects unvalidated, including host-run pending migrations and every hook except the mutation guards, which judge the staged plan as dry runs. */
  unresolved_commit_constraints: readonly string[];
  /** Advisory create warnings from newly executed stages; replay does not re-evaluate them. */
  warnings: {
    /** Zero-based mutation position, matching the planned document row. */
    index: number;
    /** Canonical item identity produced in the staged tracker. */
    id: string;
    /** Lifecycle operation that produced these warnings. */
    op: "create";
    /** Unmodified lifecycle warning tokens, including duplicate recovery hints. */
    warnings: readonly string[];
  }[];
}

/** Canonical preview record and the values that commit may regenerate. */
export interface ItemMutationStagedRecord {
  /** Zero-based position in the original mutation plan. */
  index: number;
  /** Canonical item id. */
  id: string;
  /** Lifecycle operation producing this snapshot. */
  op: BulkItemMutation["op"];
  /** Whether this staged run executed the mutation or adopted already-applied state. */
  execution: "applied" | "adopted";
  /** Full public get projection, including body, after the complete staged batch. */
  item: GetResult["item"];
  /** JSON pointers to clock fields; conservatively includes retained or caller-supplied timestamps. */
  commit_time_fields: string[];
}

/** Enumerate potentially regenerated clocks without hiding metadata from the canonical record. */
function previewClockFields(value: unknown, pointer = ""): string[] {
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, nested]) => {
    const current = `${pointer}/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`;
    return /^(created_at|updated_at|closed_at|completed_at|timestamp)$/u.test(key)
      ? [current] : previewClockFields(nested, current);
  });
}

/** Attach the resolved batch position while preserving lifecycle error classification. */
async function validateMutationOperation<T>(mutation: BulkItemMutation, index: number, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof PmCliError) {
      const positioned = new PmCliError(error.message, error.exitCode, {
        ...error.context,
        transaction_operation: { index, op: mutation.op, id: mutation.id },
      });
      if (error.cause !== undefined) Object.defineProperty(positioned, "cause", { value: error.cause, configurable: true, writable: true });
      throw positioned;
    }
    throw error;
  }
}

/** Include durable tracker storage and its ancestors, excluding transient caches and locks. */
function includePreviewPath(root: string, file: string, ownedPaths: readonly string[] | undefined, retainedPaths: readonly string[]): boolean {
  const relative = path.relative(root, file);
  const segments = relative.split(path.sep);
  if (segments[0] === "extensions" && segments[2] === "node_modules" && !retainedPaths.some((retained) => relative === retained || relative.startsWith(`${retained}${path.sep}`) || retained.startsWith(`${relative}${path.sep}`))) return false;
  if (["locks", "runtime", "search"].includes(relative.split(path.sep)[0]!)) return retainedPaths.some((retained) => relative === retained || relative.startsWith(`${retained}${path.sep}`) || retained.startsWith(`${relative}${path.sep}`));
  return relative === "" || ownedPaths === undefined || ownedPaths.some((owned) => relative === owned || relative.startsWith(`${owned}${path.sep}`) || owned.startsWith(`${relative}${path.sep}`));
}

/** Reject links and special files before preview can traverse or open their targets. */
async function previewEntryStat(root: string, file: string): Promise<Stats> {
  const entry = await lstat(file);
  if (entry.isSymbolicLink()) {
    // Retain the native diagnostic for persistent dangling links.
    await stat(file);
  } else if (entry.isDirectory() || entry.isFile()) {
    return entry;
  }
  throw transactionPreviewNonRegularFileError(path.relative(root, file));
}

/**
 * Hash regular-file snapshot bytes in bounded streams after checking the opened
 * descriptor. Available O_NOFOLLOW and O_NONBLOCK flags add platform guards;
 * Windows retains entry, descriptor and snapshot checks without these POSIX
 * flags. Trusted, stable entries and ancestors remain required because these
 * checks do not prevent hostile concurrent path redirection before reading.
 */
async function previewFileDigest(root: string, file: string): Promise<Buffer> {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const entry = await handle.stat();
    if (!entry.isFile()) throw transactionPreviewNonRegularFileError(path.relative(root, file));
    const contents = crypto.createHash("sha256");
    // Bound this read to the observed size, even if a concurrent writer appends.
    if (entry.size > 0) {
      for await (const chunk of handle.createReadStream({ highWaterMark: 64 * 1024, end: entry.size - 1, autoClose: false })) contents.update(chunk);
    }
    return contents.digest();
  } finally {
    await handle.close();
  }
}

/** Hash durable paths and bytes so a staged copy cannot validate mixed source state. */
async function previewTrackerFingerprint(root: string, ownedPaths: readonly string[] | undefined, retainedPaths: readonly string[]): Promise<string> {
  const fingerprint = crypto.createHash("sha256");
  /** Visit durable entries in stable order, excluding transient runtime and lock state. */
  async function visit(directory: string): Promise<void> {
    for (const name of (await readdir(directory)).sort()) {
      const file = path.join(directory, name);
      if (!includePreviewPath(root, file, ownedPaths, retainedPaths)) continue;
      if ((await previewEntryStat(root, file)).isDirectory()) {
        await visit(file);
      } else {
        fingerprint.update(JSON.stringify(path.relative(root, file)));
        fingerprint.update(await previewFileDigest(root, file));
      }
    }
  }
  await visit(root);
  return fingerprint.digest("hex");
}

/** Classify inconsistent snapshot state with actionable retry guidance. */
function previewSnapshotChangedError(): PmCliError {
  return new PmCliError("Tracker changed while preparing the transaction preview; retry against stable state.", EXIT_CODE.CONFLICT, { code: "transaction_preview_snapshot_changed" });
}

/** Distinguish vanished entries from persistent dangling links and invalid paths. */
async function isDisappearingPreviewPath(error: unknown): Promise<boolean> {
  if (!isFileMissingError(error)) return false;
  const file = (error as NodeJS.ErrnoException).path;
  if (typeof file !== "string") return false;
  const original = path.resolve(file);
  let candidate = original;
  while (true) {
    try {
      const entry = await lstat(candidate);
      // ENOENT below a regular file on Windows is a persistent invalid path.
      // An existing directory ancestor proves that a descendant disappeared.
      return candidate !== original && entry.isDirectory();
    } catch (lookupError) {
      if (!isFileMissingError(lookupError)) return false;
      const parent = path.dirname(candidate);
      if (parent === candidate) return false;
      candidate = parent;
    }
  }
}

/** Read optional configuration without following interior links, pipes, or special entries. */
async function readPreviewConfiguration(root: string, relative: string): Promise<string | undefined> {
  const file = path.join(root, relative);
  try {
    let current = root;
    for (const component of relative.split(path.sep).slice(0, -1)) {
      current = path.join(current, component);
      await previewEntryStat(root, current);
    }
    if (!(await previewEntryStat(root, file)).isFile()) throw transactionPreviewNonRegularFileError(relative);
    return await readRegularFile(file, transactionPreviewNonRegularFileError(relative));
  } catch (error) {
    if (await isDisappearingPreviewPath(error)) return undefined;
    throw error;
  }
}

/**
 * Copy the configured schema sections into a disposable configuration root
 * through the guarded reader (no symlinks, no special files, nothing outside
 * the tracker) and load them from there, so neither preview nor planning ever
 * opens an unsafe schema path in place.
 */
async function stageGuardedSchemaSections(
  root: string,
  configurationRoot: string,
  schemaSettings: Partial<PmSettings["schema"]> | undefined,
  configuration?: Map<string, string | undefined>,
): Promise<Awaited<ReturnType<typeof loadRuntimeSchemaFromOptionalFiles>>> {
  const schema = normalizeRuntimeSchemaSettings(schemaSettings);
  for (const [section, configuredPath] of Object.entries(schema.files)) {
    const relative = path.relative(root, filePathForSchemaSection(root, configuredPath, DEFAULT_RUNTIME_SCHEMA_FILE_PATHS[section as keyof typeof schema.files]));
    if (relative === "" || !path.resolve(root, relative).startsWith(path.join(root, path.sep))) {
      throw new PmCliError("Transaction preview requires schema files inside the selected tracker root; relocate the configured schema file before retrying.", EXIT_CODE.USAGE, { code: "transaction_preview_external_schema", field: `schema.files.${section}` });
    }
    schema.files[section as keyof typeof schema.files] = relative;
    const contents = await readPreviewConfiguration(root, relative);
    configuration?.set(relative, contents);
    if (contents !== undefined) {
      const target = path.join(configurationRoot, relative);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, contents);
    }
  }
  return loadRuntimeSchemaFromOptionalFiles(configurationRoot, schema);
}

/**
 * Load the runtime schema (statuses, fields, workflows, custom types) with the
 * preview's guards instead of reading the configured files in place. Hosts
 * that scope settings reads to inline configuration (dry-run planning) use
 * this so declared fields stay visible without opening a symlink, FIFO, or
 * out-of-root schema path; such inputs refuse with
 * `transaction_preview_non_regular_file` or `transaction_preview_external_schema`.
 */
export async function loadGuardedRuntimeSchema(
  pmRoot: string,
  schemaSettings: Partial<PmSettings["schema"]> | undefined,
): Promise<Awaited<ReturnType<typeof loadRuntimeSchemaFromOptionalFiles>>> {
  await stat(pmRoot);
  const root = await mkdtemp(path.join(tmpdir(), "pm-schema-plan-"));
  try {
    const resolvedRoot = await realpath(pmRoot);
    return await stageGuardedSchemaSections(resolvedRoot, path.join(root, "configuration"), schemaSettings);
  } catch (error) {
    if (await isDisappearingPreviewPath(error)) throw previewSnapshotChangedError();
    throw error;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** Resolve storage from captured configuration using pure contracts and disposable schema files. */
async function resolvePreviewStorage(root: string, configurationRoot: string, registrations: ReturnType<typeof getActiveExtensionRegistrations>) {
  const configuration = new Map<string, string | undefined>();
  const rawSettings = await readPreviewConfiguration(root, SETTINGS_FILENAME);
  configuration.set(SETTINGS_FILENAME, rawSettings);
  let parsed: unknown;
  try { parsed = JSON.parse(rawSettings ?? "null") as unknown; }
  catch { parsed = null; }
  const validated = validateSettings(parsed);
  const settings = validated.success ? validated.data : undefined;
  const loaded = await stageGuardedSchemaSections(root, configurationRoot, settings?.schema, configuration);
  const schema = loaded.schema;
  const sessionPath = path.relative(root, getSessionStatePath(root));
  configuration.set(sessionPath, await readPreviewConfiguration(root, sessionPath));
  const registry = resolveItemTypeRegistry({ ...SETTINGS_DEFAULTS, item_types: { definitions: [...(settings?.item_types?.definitions ?? []), ...(loaded.type_definitions_from_file ?? [])] } }, registrations);
  const ownedPaths = resolveWorkspaceRoot(root) === root ? [...PM_REQUIRED_SUBDIRS.filter(Boolean), SETTINGS_FILENAME, PM_CONTEXT_INTENTS_FILE, "transactions", ...registry.folders, ...configuration.keys()].map((entry) => path.normalize(entry)) : undefined;
  // Only the disposable copy is rewritten, so absolute in-root schema paths
  // cannot point lifecycle reads or schema scaffolding back at source files.
  const stagedSettings = settings === undefined ? undefined : JSON.stringify({ ...parsed as Record<string, unknown>, schema: { ...settings.schema, files: schema.files } });
  return { configuration, ownedPaths, stagedSettings, registryFolders: registry.folders };
}

/**
 * Let the owner write a copied tracker. The copy takes the modes of its source, and in a read-only checkout the staged
 * write and then the removal of the copy would fail (pm-preview-read-only-tracker).
 */
async function makeCopyWritable(folder: string): Promise<void> {
  await chmod(folder, 0o700);
  await Promise.all((await readdir(folder, { withFileTypes: true })).map((entry) => {
    const file = path.join(folder, entry.name);
    // A mode is set through a link, and one that replaced a file while it was copied leads out of the copy.
    if (entry.isSymbolicLink()) return undefined;
    return entry.isDirectory() ? makeCopyWritable(file) : chmod(file, 0o600);
  }));
}

/** Copy a stable tracker without source writes and normalize concurrent disappearance failures. */
async function stagePreviewTracker(sourceRoot: string, stagedRoot: string, registrations: ReturnType<typeof getActiveExtensionRegistrations>): Promise<void> {
  // Preserve an initially missing root's existing error; disappearance after
  // this check is a concurrent snapshot change.
  await stat(sourceRoot);
  try {
    // An explicitly selected root may itself be a link; its resolved directory
    // establishes the boundary. Entries within it must never be dereferenced.
    const resolvedRoot = await realpath(sourceRoot);
    const storage = await resolvePreviewStorage(resolvedRoot, path.join(path.dirname(stagedRoot), "configuration"), registrations);
    const retainedPaths = [...storage.configuration.keys(), ...storage.registryFolders].map((entry) => path.normalize(entry));
    const sourceFingerprint = await previewTrackerFingerprint(resolvedRoot, storage.ownedPaths, retainedPaths);
    await cp(resolvedRoot, stagedRoot, {
      recursive: true, dereference: false,
      filter: async (source) => {
        if (!includePreviewPath(resolvedRoot, source, storage.ownedPaths, retainedPaths)) return false;
        await previewEntryStat(resolvedRoot, source);
        return true;
      },
    }).finally(async () => {
      if (await pathExists(stagedRoot)) await makeCopyWritable(stagedRoot);
    });
    const [currentFingerprint, stagedFingerprint] = await Promise.all([
      previewTrackerFingerprint(resolvedRoot, storage.ownedPaths, retainedPaths), previewTrackerFingerprint(stagedRoot, storage.ownedPaths, retainedPaths),
    ]);
    if (sourceFingerprint !== currentFingerprint || sourceFingerprint !== stagedFingerprint) {
      throw previewSnapshotChangedError();
    }
    for (const [relative, contents] of storage.configuration) {
      if (await readPreviewConfiguration(stagedRoot, relative) !== contents) throw previewSnapshotChangedError();
    }
    if (storage.stagedSettings !== undefined) await writeFile(path.join(stagedRoot, SETTINGS_FILENAME), storage.stagedSettings);
  } catch (error) {
    if (await isDisappearingPreviewPath(error)) throw previewSnapshotChangedError();
    throw error;
  }
}

/** Validate ordered mutations using apply's coordinator in a disposable tracker, without source writes, journals or extension hooks other than the dry-run mutation guards. */
export async function previewItemMutations(options: Pick<CommitItemMutationsOptions, "pmRoot" | "transactionId" | "author" | "mutations" | "createCompensation" | "createConflict">): Promise<ItemMutationPreviewValidation> {
  const identity = validateWorkspaceTransactionIdentity(options);
  const mutations = snapshotBulkMutations(options.mutations);
  const createCompensation = resolveCreateCompensation(options.createCompensation);
  const createConflict = resolveCreateConflict(options.createConflict);
  const registrations = getActiveExtensionRegistrations();
  // Guards judge the staged plan as dry runs with the commit's actor; every other hook stays suppressed.
  const guards = getActiveExtensionHooks();
  const root = await mkdtemp(path.join(tmpdir(), "pm-transaction-preview-"));
  const stagedRoot = path.join(root, "tracker");
  const releaseStagedTracker = registerStagedTracker(stagedRoot, identity.pmRoot);
  try {
    await stagePreviewTracker(identity.pmRoot, stagedRoot, registrations);
    let validated = false;
    const warnings: ItemMutationPreviewValidation["warnings"] = [];
    const records: ItemMutationStagedRecord[] = [];
    const applied = new Set<number>();
    // The storage id each row targeted: what a create row's inspection judged until it writes its own identity, and
    // what any other row's lookup reached when it applied (or was found applied), before later rows wrote.
    const storageIds = new Map<number, string | undefined>();
    await runWithPreviewMutationGuards(guards, () => runWithActiveExtensions({ path: stagedRoot, noExtensions: true }, async () => {
      setActiveExtensionRegistrations(registrations);
      // The staged copy passed the special-file guards, and reading it runs no source hooks.
      const idPrefix = normalizePrefix((await readSettings(stagedRoot)).id_prefix);
      const legacyIdentity = { value: false };
      const config: BatchStepConfig = { ...identity, pmRoot: stagedRoot, createCompensation, createConflict, idPrefix, legacyIdentity, uniqueIndex: createUniqueKeyIndex(stagedRoot) };
      const steps = mutations.map((mutation, index) => {
        const step = buildStepForMutation({ ...config, onCreateWarnings: (id, messages) => {
          if (messages.length > 0) warnings.push({ index, id, op: "create", warnings: messages });
        }, onTarget: (storageId) => { storageIds.set(index, storageId); } }, mutations, index);
        const staged: WorkspaceTransactionStep = {
          ...step,
          inspect: (recorded, captured) => validateMutationOperation(mutation, index, async () => {
            const inspection = await step.inspect(recorded, captured);
            // A finished row is not inspected again: it names the item it started on, or the item it was found done on.
            if (mutation.op !== "create" && recorded !== undefined) {
              const wasStarted = readRestoreReceipt(captured, identity.transactionId, step.id)?.recordedId !== undefined;
              storageIds.set(index, wasStarted ? (await readRowTarget({ ...identity, pmRoot: stagedRoot }, mutation.id, step.id, captured))?.storageId : await locateStorageId(stagedRoot, (recorded as { id: string }).id));
            }
            return inspection;
          }),
          prepareCompensation: (captured) => validateMutationOperation(mutation, index, async () => step.prepareCompensation?.(captured)),
          apply: (captured, recapture) => validateMutationOperation(mutation, index, async () => {
            const outcome = await step.apply(captured, recapture);
            applied.add(index);
            // A create's write names its own identity, so an id an earlier attempt's inspection judged no longer
            // describes the row.
            if (mutation.op === "create") storageIds.delete(index);
            return outcome;
          }),
        };
        // The staged rollback keeps the ownership the commit's own step would have, so it writes the same attribution.
        coordinatorOwnedSteps.set(staged, coordinatorOwnedSteps.get(step)!);
        return staged;
      });
      const staged = await commitWorkspaceTransaction({ ...identity, pmRoot: stagedRoot, steps, assertRecordedRecoveryData: (recorded, journal) => { legacyIdentity.value = assertRecordedItemControls(identity, recorded, journal, { createCompensation, createConflict, idPrefix }); }, onTransition: ({ transition }) => {
        // As in a commit, a fresh attempt resolves rows under the prefix its journal records.
        if (transition === "prepared") legacyIdentity.value = false;
        if (transition === "committed") validated = true;
      } });
      if (validated) for (const [index, mutation] of mutations.entries()) {
        // Read the identity the staged step reported: a raw row id can name another item.
        const outcome = staged.results[deriveStepId(mutation, index)] as unknown as BulkItemMutationOutcome;
        // Each record is read at exactly the storage id its row targeted; a create row that wrote reports that identity.
        const storageId = storageIds.get(index) ?? outcome.id;
        const item = (await runWithExactItemLookup(stagedRoot, storageId, () => runGet(storageId, { path: stagedRoot }, { full: true }))).item;
        records.push({ index, id: String(item.id), op: mutation.op, execution: applied.has(index) ? "applied" : "adopted", item, commit_time_fields: previewClockFields(item) });
      }
    }));
    return { records, validated, state: validated ? "staged_snapshot" : "replayed_committed_plan", warnings, unresolved_commit_constraints: ["concurrent_tracker_changes", "extension_write_hooks", "derived_extension_dependencies_excluded", "generated_timestamps_and_provenance"] };
  } finally {
    releaseStagedTracker();
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * Refuse resuming, compensating or replaying an item batch under controls
 * other than the ones its journal recorded: the step ids name only the rows,
 * so a retry without `createConflict: "refuse"` would otherwise adopt the
 * existing items a strict batch refuses, and a different `createCompensation`
 * would roll back by another policy. A journal recorded without item recovery
 * data predates the controls; its step ids alone decide, as before.
 */
function assertRecordedItemControls(
  identity: { pmRoot: string; transactionId: string },
  recorded: WorkspaceTransactionJsonValue | undefined,
  journal: { status: WorkspaceTransactionJournal["status"] },
  supplied: { createCompensation: "close" | "delete"; createConflict: "adopt" | "refuse"; idPrefix: string },
): boolean {
  const { transactionId } = identity;
  // Returns whether the journal predates the retained prefix, so its creates may live under the rows' exact spellings.
  if (recorded === undefined) return true;
  const controls = readItemRecoveryData(recorded);
  if (controls?.createConflict === supplied.createConflict && controls.createCompensation === supplied.createCompensation) {
    // A journal recorded before the prefix was retained resolves under the current one, as it always did.
    if (controls.idPrefix === undefined) return true;
    // Every row kind can name its target by an id the prefix rewrites, so only a committed journal, which replays its
    // stored results and resolves no id, outlives a prefix change.
    if (normalizePrefix(controls.idPrefix) === supplied.idPrefix || journal.status === "committed") return false;
    throw idPrefixChangedError(identity.pmRoot, identity.transactionId, controls.idPrefix, supplied.idPrefix);
  }
  const recordedControls = controls === undefined ? null : { createCompensation: controls.createCompensation, createConflict: controls.createConflict };
  // A committed journal cannot be abandoned, so its only way forward is a replay under the recorded controls.
  const committed = journal.status === "committed";
  // Recorded controls this version cannot read (a damaged or hand-edited journal) give the typed plan nothing to show,
  // so the guidance names the journal itself. An unfinished journal's started rows may still own items its later
  // rollback retires, so a replacement waits until the repaired journal is resumed or abandoned.
  const unreadable = recordedControls === null;
  const nextSteps = unreadable
    ? committed
      ? [
        `Keep the journal: read client.itemTransactions.status(${JSON.stringify(transactionId)}).journal.recoveryData (it has no typed plan) and restore a verified copy of the journal before retrying.`,
        "Or commit the plan under a new transaction id.",
      ]
      : [`Keep the journal: read client.itemTransactions.status(${JSON.stringify(transactionId)}).journal.recoveryData (it has no typed plan), restore a verified copy of the journal, and resume it or finish abandoning it before committing the plan under a new transaction id, since the rows it started may still own items.`]
    : [
      `Read client.itemTransactions.status(${JSON.stringify(transactionId)}).plan (or its journal.recoveryData, for a journal without a typed plan) for the recorded createCompensation and createConflict, and pass them again (on the CLI, repeat --create-compensation and --create-conflict with the recorded values).`,
      ...(committed ? [] : [`Or retire it with client.itemTransactions.abandon(${JSON.stringify(transactionId)}, { reason }) before committing the changed plan under a new transaction id.`]),
    ];
  throw new PmCliError(`Item transaction ${transactionId} was recorded with other item controls than this call supplies.`, EXIT_CODE.CONFLICT, {
    code: "transaction_plan_mismatch",
    details: { transaction_id: transactionId, recorded: recordedControls, supplied: { createCompensation: supplied.createCompensation, createConflict: supplied.createConflict } },
    required: committed
      ? "Replay the committed transaction with the controls its journal recorded, or commit a changed plan under a new transaction id."
      : "Resume or replay the transaction with the controls its journal recorded, or abandon it before committing a changed plan under a new transaction id.",
    why: "The controls decide whether creates adopt or refuse existing items and how rollback retires created items, so resuming under other controls would apply a plan the journal never recorded. Nothing was written.",
    nextSteps,
  });
}

/** Validate the create-compensation policy; a caller that names none keeps the historical close. */
function resolveCreateCompensation(value: unknown): "close" | "delete" {
  if (value === undefined) return "close";
  if (value !== "close" && value !== "delete") throw new TypeError("Bulk item transaction createCompensation must be close or delete");
  return value;
}

/** Validate the create-conflict policy; a journal or caller that names none keeps the historical adoption. */
function resolveCreateConflict(value: unknown): "adopt" | "refuse" {
  if (value === undefined) return "adopt";
  if (value !== "adopt" && value !== "refuse") throw new TypeError("Bulk item transaction createConflict must be adopt or refuse");
  return value;
}

/** Judge the close reasons of a batch before its first write. A batch with a journal has begun, so its steps judge the rows. */
async function assertFreshBatchCloseReasons(identity: { pmRoot: string; transactionId: string; author: string }, mutations: readonly BulkItemMutation[], settings: PmSettings): Promise<void> {
  if (!settings.governance.require_close_reason) return;
  const existing = await readWorkspaceTransaction(identity.pmRoot, identity.transactionId);
  if (existing !== undefined && existing.status !== "compensated") return;
  const { schema } = settings;
  await assertPlannedCloseReasons(mutations, { settings, author: identity.author }, {
    locate: async (id) => {
      const located = await locateItemFile(identity.pmRoot, id);
      return located && {
        storageId: located.id,
        file: await storedFileIdentity(located.itemPath),
        readState: async () => (await runInActiveExtensionScope(identity.pmRoot, () => readLocatedItem(located, { schema }))).document.metadata,
      };
    },
  }, validateMutationOperation);
}

/**
 * Commit an ordered batch of item create/update/close mutations atomically
 * (all-or-nothing) in one durable workspace transaction. This is the
 * high-level companion to `commitWorkspaceTransaction`: instead of
 * hand-writing `inspect`/`prepareCompensation`/`apply`/`compensate` for the
 * ubiquitous bulk import/sync case, callers describe the mutations and the
 * helper wires the crash-consistency contract — history-proven ownership
 * inspection for creates (with a `disposition` on each create outcome),
 * version-restore compensation for updates and closes, and close-or-delete
 * compensation for creates. A stable `transactionId` makes interrupted
 * batches resumable across processes and agents.
 */
export async function commitItemMutations(
  options: CommitItemMutationsOptions,
): Promise<CommitItemMutationsResult> {
  return await commitBatch(options);
}

/** Commit a batch. One that may only return what its transaction committed before names the error that refuses to run its steps. */
async function commitBatch(
  options: CommitItemMutationsOptions,
  replayOnly?: () => PmCliError,
): Promise<CommitItemMutationsResult> {
  const identity = validateWorkspaceTransactionIdentity(options);
  const mutations = snapshotBulkMutations(options.mutations);
  const createCompensation = resolveCreateCompensation(options.createCompensation);
  const createConflict = resolveCreateConflict(options.createConflict);
  // The observer and lock controls supplied at entry, before any wait: a caller that reuses its options object cannot
  // swap them mid-batch. The observer stays bound to the caller's object, as the client and the coordinator bind it,
  // so one an options class declares as a method keeps its `this`.
  const { lockTtlSeconds, lockWaitMs, onTransition: observer } = options;
  const onTransition = bindOptionalToReceiver(observer, options);
  // Create ids resolve under one recorded prefix for the whole life of the batch, recovery included.
  const settings = await readSettings(identity.pmRoot);
  const idPrefix = normalizePrefix(settings.id_prefix);
  await assertFreshBatchCloseReasons(identity, mutations, settings);
  const legacyIdentity = { value: false };
  const stepConfig: BatchStepConfig = {
    ...identity,
    createCompensation,
    createConflict,
    idPrefix,
    legacyIdentity,
    uniqueIndex: createUniqueKeyIndex(identity.pmRoot),
  };
  const committed = await commitWorkspaceTransaction({
    ...identity,
    steps: mutations.map((_mutation, index) => {
      const step = buildStepForMutation(stepConfig, mutations, index);
      // Every step is inspected before one writes, and none for a committed journal.
      return replayOnly === undefined ? step : { ...step, inspect: () => Promise.reject(replayOnly()) };
    }),
    // Recovery values remain in interrupted and abandoned journals; history redaction does not rewrite this plan.
    recoveryData: JSON.parse(JSON.stringify({ kind: "item-mutations-v1", mutations, createCompensation, createConflict, idPrefix })) as WorkspaceTransactionJsonValue,
    assertRecordedRecoveryData: (recorded, journal) => { legacyIdentity.value = assertRecordedItemControls(identity, recorded, journal, { createCompensation, createConflict, idPrefix }); },
    ...(lockTtlSeconds === undefined ? {} : { lockTtlSeconds }),
    ...(lockWaitMs === undefined ? {} : { lockWaitMs }),
    // A fresh attempt's journal records this call's prefix, so its steps stop resolving rows as a legacy journal did.
    onTransition: (event) => {
      if (event.transition === "prepared") legacyIdentity.value = false;
      return onTransition?.(event);
    },
  });
  const results: Record<string, BulkItemMutationOutcome> = {};
  for (const [index, mutation] of mutations.entries()) {
    const stepId = deriveStepId(mutation, index);
    const value = committed.results[stepId]!;
    // Journal values round-trip this module's own step outputs, which are
    // always {id, op} objects — the cast restores the concrete outcome shape.
    results[deriveOutcomeKey(mutation, index)] =
      value as unknown as BulkItemMutationOutcome;
  }
  return {
    transactionId: committed.transactionId,
    status: "committed",
    recovered: committed.recovered,
    results,
  };
}

/** Options for completing one item as a single atomic SDK transaction. */
export interface CommitItemCompletionOptions {
  /** Tracker root that owns the item and transaction journal. */
  pmRoot: string;
  /** Stable idempotency key for the composed completion. */
  transactionId: string;
  /** Attributable actor for evidence, closure, and claim release. */
  author: string;
  /** Item being completed. */
  id: string;
  /** Durable close reason. */
  reason: string;
  /** Evidence and linked-resource updates recorded before closure. */
  evidence?: PmClientFullMutationOptions;
  /** Structured closure fields and validation policy. */
  closeOptions?: PmClientFullMutationOptions;
  /** Claim-release controls. A `pause` would reopen the item this completes, so only a completion that is committed already accepts one. */
  releaseOptions?: PmClientFullMutationOptions;
  /** Workspace transaction lock lifetime in seconds. */
  lockTtlSeconds?: number;
  /** Maximum time to wait for the workspace transaction lock. */
  lockWaitMs?: number;
  /** Optional transition observer used by telemetry and crash tests. */
  onTransition?: CommitWorkspaceTransactionOptions["onTransition"];
}

/** Build the ordered mutation sequence used by atomic item completion. */
export function buildItemCompletionMutations(
  options: Pick<
    CommitItemCompletionOptions,
    "id" | "reason" | "evidence" | "closeOptions" | "releaseOptions"
  >,
): BulkItemMutation[] {
  const mutations: BulkItemMutation[] = [];
  if (
    options.evidence !== undefined &&
    Object.keys(options.evidence).length > 0
  ) {
    mutations.push({ op: "update", id: options.id, options: options.evidence });
  }
  mutations.push(
    {
      op: "close",
      id: options.id,
      reason: options.reason,
      ...(options.closeOptions === undefined
        ? {}
        : { options: options.closeOptions }),
    },
    {
      op: "release",
      id: options.id,
      ...(options.releaseOptions === undefined
        ? {}
        : { options: options.releaseOptions }),
    },
  );
  return mutations;
}

/**
 * Record evidence, close an item, and release its claim as one compensating
 * transaction. A failure restores the exact pre-completion item version, so
 * callers never observe the protocol's otherwise possible half-finished
 * states through a committed result.
 */
export async function commitItemCompletion(
  options: CommitItemCompletionOptions,
): Promise<CommitItemMutationsResult> {
  // Bound to the caller's object: the batch receives a new options object, so it could not bind the observer itself.
  const observer = options.onTransition;
  const onTransition = bindOptionalToReceiver(observer, options);
  const batch: CommitItemMutationsOptions = {
    pmRoot: options.pmRoot,
    transactionId: options.transactionId,
    author: options.author,
    mutations: snapshotBulkMutations(buildItemCompletionMutations(options)),
    ...(options.lockTtlSeconds === undefined
      ? {}
      : { lockTtlSeconds: options.lockTtlSeconds }),
    ...(options.lockWaitMs === undefined
      ? {}
      : { lockWaitMs: options.lockWaitMs }),
    ...(onTransition === undefined ? {} : { onTransition }),
  };
  const pauses = (batch.mutations.at(-1) as BulkItemReleaseMutation).options?.pause === true;
  if (!pauses) return await commitBatch(batch);
  const refusal = (): PmCliError => new PmCliError("A completion leaves its item closed, so its release cannot pause it. Omit releaseOptions.pause, or release the item with pause instead of completing it.", EXIT_CODE.USAGE, { code: "invalid_argument_value", field: "releaseOptions.pause" });
  // Up to 2026.12.26 a transaction ignored the pause, so a retry can still name one.
  if ((await readItemTransaction(batch.pmRoot, batch.transactionId))?.journal.status !== "committed") throw refusal();
  // The journal can be cleaned up before the coordinator holds its lock, and the retry must not run as a new batch then.
  return await commitBatch(batch, refusal);
}

/** Public contract for test only item transaction internals, shared with white-box specs. */
export const _testOnlyItemTransaction = {
  buildCreateStep,
  bulkHistoryMarker,
  compensateByRestore,
  deriveStepId,
  isUpdateMarkerApplied,
  readItemSnapshot,
};

/** Durable item-batch receipt with an ordered-plan fingerprint. */
export interface ItemTransactionStatus {
  /** Validated coordinator journal, including original recovery plan when available. */
  journal: WorkspaceTransactionJournal;
  /** SHA-256 identity of the ordered payload-bound steps. */
  planDigest: string;
  /**
   * Typed, versioned view of the retained plan: controls, recorded rows in
   * order and each row's journaled progress (GH-1828). Absent when the
   * journal's recovery data is missing or not an item batch's, or when the
   * retained rows do not reproduce its step ids; a journal recorded before the
   * prefix and conflict policy were retained still has one when its rows
   * reproduce its step ids (its `createConflict` reads as `adopt`, its
   * `idPrefix` as absent).
   */
  plan?: ItemTransactionPlan;
}

/** Pair a journal with its digest and, when the retained rows reproduce it, its typed plan. */
/**
 * The ordered step ids each status was read with, kept apart from the returned
 * journal, which its reader can edit (sorting it for display, say): plan
 * matching judges a status by what its journal recorded.
 */
const recordedStepIds = new WeakMap<ItemTransactionStatus, readonly string[]>();

function itemTransactionStatus(journal: WorkspaceTransactionJournal): ItemTransactionStatus {
  const plan = parseItemTransactionPlan(journal, assertValidBulkMutations);
  const status: ItemTransactionStatus = { journal, planDigest: workspaceTransactionPlanDigest(journal), ...(plan === undefined ? {} : { plan }) };
  recordedStepIds.set(status, [...journal.stepIds]);
  return status;
}

/** Read a retained item-batch journal without touching private storage paths or mutating state. */
export async function readItemTransaction(pmRoot: string, transactionId: string): Promise<ItemTransactionStatus | undefined> {
  const journal = await readWorkspaceTransaction(pmRoot, transactionId);
  return journal === undefined ? undefined : itemTransactionStatus(journal);
}

/**
 * Compare a candidate batch with the plan a transaction retains, ignoring row
 * order (GH-1828). A source that returns the same rows in another order on a
 * retry gets `reordered` with its own rows in the recorded order, ready to
 * commit under the same transaction id; changed, added or removed rows, or a
 * journal without a typed plan, are a `mismatch`, and so is a candidate with
 * no rows. A non-empty candidate is validated like a commit's batch, and
 * nothing is written.
 */
export function matchItemTransactionPlan(status: ItemTransactionStatus | undefined, mutations: readonly BulkItemMutation[]): ItemTransactionPlanMatch {
  const candidate = [...mutations];
  // A status this SDK read is judged by the step ids it was read with; one built elsewhere, by the ids it carries.
  const recorded = status === undefined ? undefined : { ...status, journal: { stepIds: recordedStepIds.get(status) ?? status.journal.stepIds } };
  // A source that returns no rows names no plan row; only a non-empty candidate is validated like a batch.
  if (candidate.length === 0) return matchPlanRows(recorded, [], []);
  return matchPlanRows(recorded, snapshotBulkMutations(candidate), candidate);
}

/** Host-independent recovery parameters for an interrupted item batch. */
export type AbandonItemTransactionOptions = Omit<AbandonWorkspaceTransactionOptions, "resolveSteps">;

/** Reconstruct only a retained item plan; legacy or foreign journals require their original adapter. */
function recoveryItemSteps(options: AbandonItemTransactionOptions, journal: WorkspaceTransactionJournal): WorkspaceTransactionStep[] {
  const recorded = readItemRecoveryData(journal.recoveryData);
  if (recorded === undefined) {
    throw new PmCliError("Transaction has no supported item recovery plan", EXIT_CODE.CONFLICT, { code: "transaction_recovery_plan_missing", required: "Resume with the original plan and its original adapter.", why: "Legacy or foreign journals cannot safely reconstruct item compensation." });
  }
  const mutations = recorded.mutations as BulkItemMutation[];
  assertValidBulkMutations(mutations);
  // Created items are located under the prefix the batch recorded, not whatever the workspace uses now.
  const config: BatchStepConfig = { ...options, createCompensation: recorded.createCompensation, createConflict: recorded.createConflict, ...(recorded.idPrefix === undefined ? {} : { idPrefix: recorded.idPrefix }), legacyIdentity: { value: recorded.idPrefix === undefined }, uniqueIndex: createUniqueKeyIndex(options.pmRoot) };
  return mutations.map((_mutation, index) => buildStepForMutation(config, mutations, index));
}

/** Guardedly compensate an interrupted batch and retire its identity, optionally naming a fresh replacement. */
export async function abandonItemTransaction(options: AbandonItemTransactionOptions): Promise<ItemTransactionStatus> {
  const identity = validateWorkspaceTransactionIdentity(options);
  const journal = await abandonWorkspaceTransaction({ ...options, ...identity, resolveSteps: receipt => recoveryItemSteps({ ...options, ...identity }, receipt) });
  return itemTransactionStatus(journal);
}
