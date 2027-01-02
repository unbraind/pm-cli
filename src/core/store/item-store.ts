/**
 * @module core/store/item-store
 *
 * Reads and writes tracker storage with format-aware helpers for Item Store.
 */
import fs from "node:fs/promises";
import { buildDeletedItemError } from "../history/tombstone.js";
import { normalizeHistoryOperationForWrite } from "../history/operation-contract.js";
import type { WorkflowPolicyDecision } from "../policy/workflow-policy.js";
import { enforceWorkflowMutation } from "../policy/workflow-policy-store.js";
import { recordItemMetadataEnumeration } from "./item-metadata-read-work.js";
import { isExactItemLookup, outsideExactItemLookup, pinnedStorageId, runWithExactItemLookup } from "./exact-item-lookup-scope.js";
import { advanceItemMutationPreconditions, assertItemMutationPreconditions, transactionCompensationHistoryContext } from "./item-mutation-precondition.js";
import { attributedHistoryContext, historyMessageOf, withOwnAttribution, type AttributedReader } from "../checkpoint/mutation-context.js";
import { assertStoredContentsReadable, type StoredContentsCandidate } from "./required-field-guard.js";
import path from "node:path";
import { runAsExtensionCallback } from "../extensions/callback-scope.js";
import {
  getActiveExtensionRegistrations,
  hasActiveService,
  projectAfterCommandItemSnapshot,
  recordAfterCommandAffectedItem,
  runActiveOnReadHooks,
  runActiveBeforeMutationHooks,
  runActiveOnWriteHooks,
  runActiveServiceOverride,
  type ExtensionMutationGuardSdk,
} from "../extensions/index.js";
import { collectRegisteredItemFieldNames } from "../extensions/item-fields.js";
import {
  EMPTY_CANONICAL_DOCUMENT,
  EXIT_CODE,
} from "../shared/constants.js";
import { PmCliError } from "../shared/errors.js";
import { levenshteinDistanceWithinLimit } from "../shared/levenshtein.js";
import { appendItemHistoryEntry, createHistoryEntry } from "../history/history.js";
import { historyAppendSeparator } from "../history/append-guard.js";
import { enforceHistoryStreamPolicyForItem } from "../history/history-stream-policy.js";
import {
  canonicalDocument,
  parseItemDocument,
  serializeItemDocument,
  withItemText,
} from "../item/item-format.js";
import { resolveItemTypeRegistry, toDefaultFolder } from "../item/type-registry.js";
import { effectiveItemFormatVersion, requiredItemFormatVersion } from "../item/item-format-version.js";
import { assertTrackerItemFormatGuard } from "../../sdk/environment/project-runtime-pins.js";
import { acquireLockLease, type LockLease } from "../lock/lock.js";
import { runWithCacheWrites } from "./cache-write-scope.js";
import { isFileMissingError, writeFileAtomic } from "../fs/fs-utils.js";
import { isUtf8 } from "node:buffer";
import { normalizeItemId, normalizeRawItemId } from "../item/id.js";
import {
  acquireItemMetadataDerivedIndexLock,
  listAllDocumentCandidatesCached,
  listSharedDocumentCandidates,
  listAllDocumentsCached,
  listAllDocumentsCachedLight,
  publishItemMetadataDerivedIndex,
  readVerifiedItemMetadataGeneration,
  withdrawItemMetadataDerivedIndex,
} from "./item-metadata-cache.js";
import { getHistoryPath, getItemPath, ITEM_FILE_EXTENSIONS } from "./paths.js";
import { resolveGovernanceKnobs } from "./settings.js";
import { assertReadableTrackerRoot } from "./tracker-preflight.js";
import { resolveTrackerReadScope } from "./tracker-read-scope.js";
import { resolveClaimPrincipal } from "../shared/author.js";
import { pruneResolvedDeferredFields } from "../item/deferred-fields.js";
import { nowIso } from "../shared/time.js";
import type {
  ItemDocument,
  ItemFormat,
  ItemMetadata,
  ItemType,
  PmSettings,
  RuntimeSchemaSettings,
} from "../../types/index.js";
import { redactOptionalIdentityCredentials } from "../shared/url-credentials.js";

/** Documents the located item payload exchanged by command, SDK, and package integrations. */
export interface LocatedItem {
  /** Stable identifier used to reference this record across commands and storage. */
  id: string;
  /** Schema type that determines the shape and validation rules for this value. */
  type: ItemType;
  /** Filesystem path used for item resolution. */
  itemPath: string;
  /** Value that configures or reports item format for this contract. */
  item_format: ItemFormat;
}

/** Identity of a stored item's file: the same for each spelling that reaches it, also where the file system ignores case. */
export async function storedFileIdentity(itemPath: string): Promise<string> {
  const { dev, ino } = await fs.stat(itemPath, { bigint: true });
  return `${dev}:${ino}`;
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

function isErrno(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === code
  );
}

function appendWarning(warnings: string[] | undefined, warning: string): void {
  if (!warnings) {
    return;
  }
  if (!warnings.includes(warning)) {
    warnings.push(warning);
  }
}

function resolveActiveExtensionFieldNames(
  explicit: readonly string[] | undefined,
): readonly string[] {
  return (
    explicit ??
    collectRegisteredItemFieldNames(getActiveExtensionRegistrations())
  );
}

function resolveItemFormatSearchOrder(
  preferredFormat?: ItemFormat,
): ItemFormat[] {
  if (preferredFormat === "toon") {
    return ["toon", "json_markdown"];
  }
  if (preferredFormat === "json_markdown") {
    return ["json_markdown", "toon"];
  }
  return ["toon", "json_markdown"];
}

/** The ids an item can be stored under when it is asked for by this one, in the order a lookup tries them. */
export function listStorageIdCandidates(rawId: string, idPrefix: string): string[] {
  const trimmed = rawId.trim();
  const exact = trimmed.startsWith("#") ? trimmed.slice(1) : trimmed;
  return exact.length === 0 ? [] : [...new Set([exact, normalizeItemId(rawId, idPrefix), normalizeRawItemId(rawId)])].filter((candidate) => candidate.length > 0);
}

/**
 * Resolve exact then normalized identifiers across registered type folders.
 * Refuse multiple physical documents for the selected identifier; format
 * preference orders probes but cannot choose between conflicting identities.
 * An omitted prefix or folder map is the one of the tracker's settings, so a
 * call with only the path and the id also finds items of custom types.
 */
export async function locateItem(
  pmRoot: string,
  rawId: string,
  idPrefix?: string,
  preferredFormat?: ItemFormat,
  typeToFolder?: Record<string, string>,
): Promise<LocatedItem | null> {
  const scope = await resolveTrackerReadScope(pmRoot, { idPrefix, typeToFolder });
  const pinned = pinnedStorageId(pmRoot, rawId);
  if (pinned !== undefined) return locateExactItem(pmRoot, pinned, preferredFormat, scope.typeToFolder);
  const candidateIds = listStorageIdCandidates(rawId, scope.idPrefix);
  const entries = Object.entries(scope.typeToFolder) as Array<[ItemType, string]>;
  const searchOrder = resolveItemFormatSearchOrder(preferredFormat);
  for (const candidateId of candidateIds) {
    const match = await locateStorageId(pmRoot, candidateId, entries, searchOrder, scope.typeToFolder);
    if (match) return match;
  }
  return null;
}

export { isExactItemLookup, runWithExactItemLookup };

/**
 * Locate exactly one storage id, without the prefix and spelling fallbacks of
 * `locateItem`: a missing id is null even when another item answers to one of
 * its other spellings.
 */
export async function locateExactItem(
  pmRoot: string,
  id: string,
  preferredFormat: ItemFormat | undefined,
  typeToFolder: Record<string, string>,
): Promise<LocatedItem | null> {
  const entries = Object.entries(typeToFolder) as Array<[ItemType, string]>;
  return locateStorageId(pmRoot, id, entries, resolveItemFormatSearchOrder(preferredFormat), typeToFolder);
}

/** Probe one storage id across type folders and formats, refusing an id stored more than once. */
async function locateStorageId(
  pmRoot: string,
  candidateId: string,
  entries: Array<[ItemType, string]>,
  searchOrder: readonly ItemFormat[],
  typeToFolder: Record<string, string>,
): Promise<LocatedItem | null> {
  const matches = new Map<string, LocatedItem>();
  // An item is one file of its type folder, so an id with a separator names none, and would lead out of the tracker.
  if (/[\\/]/u.test(candidateId)) return null;
  for (const [type] of entries) {
    for (const itemFormat of searchOrder) {
      const itemPath = getItemPath(
        pmRoot,
        type,
        candidateId,
        itemFormat,
        typeToFolder,
      );
      if (await fileExists(itemPath)) {
        matches.set(itemPath, matches.get(itemPath) ?? {
          id: candidateId,
          type,
          itemPath,
          item_format: itemFormat,
        });
      }
    }
  }
  if (matches.size > 1) {
    const paths = [...matches.keys()].map((itemPath) =>
      path.relative(pmRoot, itemPath).split(path.sep).join("/"),
    ).sort();
    throw new PmCliError(
      `Item ${candidateId} has ambiguous identity across ${paths.join(", ")}. Preserve both documents and inspect pm ops validate --check-storage-integrity before resolving the collision.`,
      EXIT_CODE.CONFLICT,
      { code: "item_identity_ambiguous", item_id: candidateId, paths },
    );
  }
  for (const match of matches.values()) return match;
  return null;
}

/** Implements read located item for the public runtime surface of this module. */
export async function readLocatedItem(
  item: LocatedItem,
  options: {
    schema?: RuntimeSchemaSettings;
    extensionFieldNames?: readonly string[];
    warnings?: string[];
  } = {},
): Promise<{ raw: string; document: ItemDocument }> {
  const snapshot = await readLocatedItemSnapshot(item, options);
  if (snapshot.error !== null) throw snapshot.error;
  return { raw: snapshot.raw, document: snapshot.document };
}

/**
 * Read once and retain a recoverable parse failure beside its exact text snapshot.
 * Filesystem and merge-conflict errors still throw; callers must explicitly
 * reconstruct an invalid document before performing any mutation.
 */
export async function readLocatedItemSnapshot(
  item: LocatedItem,
  options: Parameters<typeof readLocatedItem>[1] = {},
): Promise<
  | { raw: string; document: ItemDocument; error: null }
  | { raw: string; document: null; error: PmCliError }
> {
  const bytes = await fs.readFile(item.itemPath);
  if (!isUtf8(bytes)) {
    throw new PmCliError(
      "Item contains invalid UTF-8; preserve a binary backup before recovering it.",
      EXIT_CODE.CONFLICT,
      { code: "item_document_encoding_invalid", item_id: item.id, item_path: item.itemPath, byte_length: bytes.length, empty: false },
    );
  }
  const raw = bytes.toString("utf8");
  await runActiveOnReadHooks({
    path: item.itemPath,
    scope: "project",
  });
  let document: ItemDocument;
  try {
    document = parseItemDocument(raw, {
      format: item.item_format,
      requireSupportedFormat: true,
      schema: options.schema,
      extensionFieldNames: resolveActiveExtensionFieldNames(
        options.extensionFieldNames,
      ),
      onWarning: (warning) => appendWarning(options.warnings, warning),
    });
  } catch (error) {
    if (error instanceof PmCliError && error.code === "item_format_version_unsupported") {
      throw new PmCliError(`Item ${item.id}: ${error.message}`, error.exitCode, {
        ...error.context, item_id: item.id, item_path: item.itemPath,
      });
    }
    if (error instanceof PmCliError && error.code === "item_document_invalid") {
      return {
        raw,
        document: null,
        error: new PmCliError(
          `Cannot read ${item.id} at ${item.itemPath}${bytes.length === 0 ? " (zero-length file)" : ""}: ${error.message}`,
          error.exitCode,
          {
            ...error.context,
            item_id: item.id,
            item_path: item.itemPath,
            byte_length: bytes.length,
            empty: bytes.length === 0,
            nextSteps: [
              `Run pm history ${item.id} --full, then pm restore ${item.id} <version> to recover a recorded state.`,
            ],
          },
        ),
      };
    }
    throw error;
  }
  return { raw, document, error: null };
}

/**
 * List the metadata of every item of a tracker. An omitted format, folder map
 * or schema is the one of the tracker's settings, so a call with only the path
 * returns the items of custom types as well. A given folder map is kept: only
 * the folders it names are read. The result is the caller's own: editing a
 * returned item, or a list or object in it, stores nothing and never changes
 * what a later read returns.
 */
export async function listAllItemMetadata(
  pmRoot: string,
  preferredFormat?: ItemFormat,
  typeToFolder?: Record<string, string>,
  warnings?: string[],
  schema?: RuntimeSchemaSettings,
): Promise<ItemMetadata[]> {
  await assertReadableTrackerRoot(pmRoot);
  const scope = await resolveTrackerReadScope(pmRoot, { preferredFormat, typeToFolder, schema }, warnings);
  const documents = await listAllDocumentsCached(
    pmRoot,
    scope.preferredFormat,
    scope.typeToFolder,
    warnings,
    scope.schema,
  );
  recordItemMetadataEnumeration(documents.length);
  return documents.map((document) => document.metadata);
}

/**
 * Read the metadata of every item without copying it, for a read of pm that
 * goes through all items and returns few of them. The values belong to the
 * cache of the process: such a read edits none, and copies those it returns or
 * gives to an extension.
 */
export async function listSharedItemMetadata(
  pmRoot: string,
  scope: { preferredFormat: ItemFormat | undefined; typeToFolder: Record<string, string>; schema: RuntimeSchemaSettings | undefined },
  warnings: string[] | undefined,
  tiers: { includeBody: boolean; includeCollections: boolean },
): Promise<Array<ItemMetadata & { body?: string }>> {
  await assertReadableTrackerRoot(pmRoot);
  const candidates = await listSharedDocumentCandidates(pmRoot, scope.preferredFormat, scope.typeToFolder, warnings, scope.schema, tiers);
  recordItemMetadataEnumeration(candidates.length);
  return candidates.map(({ metadata, body }) => (tiers.includeBody ? { ...metadata, body: body! } : metadata));
}

/**
 * Light variant of {@link listAllItemMetadata}: returns item-metadata WITHOUT the heavy
 * collection fields (comments/notes/learnings/files/tests/test_runs/docs). Skips the
 * large collections cache so the hot list path stays cheap. Only use for callers that
 * read just the light scalar/small fields — see {@link listAllDocumentsCachedLight}.
 * Omitted arguments default as they do there, and the result is the caller's own as well.
 */
export async function listAllItemMetadataLight(
  pmRoot: string,
  preferredFormat?: ItemFormat,
  typeToFolder?: Record<string, string>,
  warnings?: string[],
  schema?: RuntimeSchemaSettings,
): Promise<ItemMetadata[]> {
  await assertReadableTrackerRoot(pmRoot);
  const scope = await resolveTrackerReadScope(pmRoot, { preferredFormat, typeToFolder, schema }, warnings);
  const documents = await listAllDocumentsCachedLight(
    pmRoot,
    scope.preferredFormat,
    scope.typeToFolder,
    warnings,
    scope.schema,
  );
  recordItemMetadataEnumeration(documents.length);
  return documents.map((document) => document.metadata);
}

/**
 * Light item metadata with the storage id of the file each item was read from
 * (its file name without the extension), for checks that must tell a stored
 * item from the id its document embeds, such as a damaged import whose
 * document names another item.
 */
export async function listAllItemStorageLight(
  pmRoot: string,
  preferredFormat: ItemFormat | undefined,
  typeToFolder: Record<string, string>,
  schema: RuntimeSchemaSettings | undefined,
): Promise<Array<{ metadata: ItemMetadata; storageId: string }>> {
  await assertReadableTrackerRoot(pmRoot);
  const candidates = await listAllDocumentCandidatesCached(pmRoot, preferredFormat, typeToFolder, undefined, schema, { includeBody: false, includeCollections: false });
  recordItemMetadataEnumeration(candidates.length);
  return candidates.map((candidate) => ({ metadata: candidate.metadata, storageId: path.basename(candidate.item_path, path.extname(candidate.item_path)) }));
}

/**
 * List item metadata with bodies, optionally bypassing the derived-index fast path when an integrity workflow must
 * re-read authoritative files. Omitted arguments default as in {@link listAllItemMetadata}, and the result is the
 * caller's own as well.
 */
export async function listAllItemMetadataWithBody(
  pmRoot: string,
  preferredFormat?: ItemFormat,
  typeToFolder?: Record<string, string>,
  warnings?: string[],
  schema?: RuntimeSchemaSettings,
  options: { forceSourceScan?: boolean } = {},
): Promise<Array<ItemMetadata & { body: string }>> {
  await assertReadableTrackerRoot(pmRoot);
  const scope = await resolveTrackerReadScope(pmRoot, { preferredFormat, typeToFolder, schema }, warnings);
  const candidates = await listAllDocumentCandidatesCached(
    pmRoot,
    scope.preferredFormat,
    scope.typeToFolder,
    warnings,
    scope.schema,
    {
      includeBody: true,
      forceSourceScan: options.forceSourceScan,
    },
  );
  recordItemMetadataEnumeration(candidates.length);
  return candidates.map((candidate) => ({
    ...candidate.metadata,
    // includeBody:true guarantees candidate bodies are materialized.
    body: candidate.body!,
  }));
}

/**
 * Build the minimal host-bound read-only SDK exposed to transactional extension
 * guards. `staged` is the item as an earlier operation of the same write left
 * it, which reads return in place of the stored one.
 */
export function createMutationGuardSdk(params: {
  pmRoot: string;
  settings: PmSettings;
  typeToFolder: Record<string, string>;
  staged?: { itemPath: string; document: ItemDocument };
}): ExtensionMutationGuardSdk {
  const { staged } = params;
  return {
    get(id) {
      // A guard reads as a standalone write's guard does: an exact lookup scope pins only the write it was opened
      // for, never the guard's own lookup nor a lookup an onRead hook makes while the guard's read runs.
      return outsideExactItemLookup(async () => {
        const located = await locateItem(
          params.pmRoot,
          id,
          params.settings.id_prefix,
          params.settings.item_format,
          params.typeToFolder,
        );
        if (!located) return null;
        const { document } = staged !== undefined && (await storedFileIdentity(located.itemPath)) === (await storedFileIdentity(staged.itemPath))
          ? structuredClone(staged)
          : await readLocatedItem(located, { schema: params.settings.schema });
        return { item: document.metadata, body: document.body };
      });
    },
    // The listing's onRead hooks resolve their own lookups outside the write's exact scope too.
    list: async () => {
      const items = await outsideExactItemLookup(() => listAllItemMetadata(
        params.pmRoot,
        params.settings.item_format,
        params.typeToFolder,
        undefined,
        params.settings.schema,
      ));
      return staged === undefined ? items : items.map((item) => (item.id === staged.document.metadata.id ? structuredClone(staged.document.metadata) : item));
    },
  };
}

async function listKnownItemIds(
  pmRoot: string,
  typeToFolder: Record<string, string>,
): Promise<string[]> {
  const folders = new Set(Object.values(typeToFolder));
  const allIds: string[] = [];
  await Promise.all(
    [...folders].map(async (folder) => {
      try {
        const entries = await fs.readdir(path.join(pmRoot, folder));
        for (const entry of entries) {
          for (const ext of ITEM_FILE_EXTENSIONS) {
            if (entry.toLowerCase().endsWith(ext)) {
              allIds.push(entry.slice(0, -ext.length));
              break;
            }
          }
        }
      } catch {
        // ignore missing folders
      }
    }),
  );
  return allIds;
}

async function buildDidYouMeanSuggestions(
  pmRoot: string,
  badId: string,
  idPrefix: string,
  typeToFolder: Record<string, string>,
): Promise<string[]> {
  const normalized = normalizeItemId(badId, idPrefix);
  const ids = await listKnownItemIds(pmRoot, typeToFolder);
  if (ids.length === 0) return [];
  const limit = Math.max(3, Math.floor(normalized.length / 2));
  const scored = ids
    .map((id) => ({
      id,
      distance: levenshteinDistanceWithinLimit(id, normalized, limit),
    }))
    .filter(
      (entry): entry is { id: string; distance: number } =>
        entry.distance !== null,
    )
    .sort((left, right) => left.distance - right.distance)
    .slice(0, 3)
    .map((entry) => entry.id);
  return scored;
}

/** Implements build item not found error for the public runtime surface of this module. */
export async function buildItemNotFoundError(
  pmRoot: string,
  badId: string,
  idPrefix: string,
  typeToFolder: Record<string, string>,
): Promise<PmCliError> {
  const deleted = await buildDeletedItemError(pmRoot, badId, idPrefix);
  if (deleted) return deleted;
  const suggestions = await buildDidYouMeanSuggestions(
    pmRoot,
    badId,
    idPrefix,
    typeToFolder,
  );
  const nextSteps: string[] = [
    "Confirm the active --path/PM_PATH scope, then retry with a valid id.",
  ];
  if (suggestions.length > 0) {
    nextSteps.unshift(`Did you mean one of: ${suggestions.join(", ")}?`);
  }
  return new PmCliError(`Item ${badId} not found`, EXIT_CODE.NOT_FOUND, {
    code: "item_not_found",
    id: badId,
    nextSteps,
  });
}

function bypassesAssigneeConflict(
  op: string,
  bypassAssigneeConflict?: boolean,
): boolean {
  return (
    op === "claim" ||
    (bypassAssigneeConflict === true &&
      (op === "comment_add" ||
        op === "comment_edit" ||
        op === "comment_delete" ||
        op === "note_add" ||
        op === "learning_add" ||
        op === "release" ||
        op === "update" ||
        op === "update_ownership_bypass" ||
        // Historical compatibility for streams written before the optional
        // governance package moved its ownership workflow out of core.
        op === "update_audit"))
  );
}

async function prepareLockedItem(params: {
  pmRoot: string;
  settings: PmSettings;
  id: string;
  op: string;
  author: string;
  force?: boolean;
  bypassAssigneeConflict?: boolean;
  callerClaimScope?: CallerClaimScope;
  extensionFieldNames?: readonly string[];
  typeToFolder?: Record<string, string>;
}): Promise<{
  typeToFolder: Record<string, string>;
  located: LocatedItem;
  originalRaw: string;
  document: ItemDocument;
  warnings: string[];
  releaseLock: () => Promise<void>;
  lease: LockLease;
  callerClaimScoped: boolean;
}> {
  const typeToFolder =
    params.typeToFolder ??
    resolveItemTypeRegistry(params.settings, getActiveExtensionRegistrations())
      .type_to_folder;
  const located = await locateItem(
    params.pmRoot,
    params.id,
    params.settings.id_prefix,
    params.settings.item_format,
    typeToFolder,
  );
  if (!located) {
    throw await buildItemNotFoundError(
      params.pmRoot,
      params.id,
      params.settings.id_prefix,
      typeToFolder,
    );
  }

  const lease = await acquireLockLease(
    params.pmRoot,
    located.id,
    params.settings.locks.ttl_seconds,
    params.author,
    Boolean(params.force),
    params.settings.governance.force_required_for_stale_lock,
    params.settings.locks.wait_ms,
    { waitPolicy: "progress" },
  );
  const releaseLock = lease.release;

  try {
    const warnings: string[] = [];
    const { raw: originalRaw, document } = await readLocatedItem(located, {
      schema: params.settings.schema,
      extensionFieldNames: params.extensionFieldNames,
      warnings,
    });

    // Ownership compares the stored holder exactly: two legacy holders that
    // differ only in URL userinfo must stay distinct principals. Refusals and
    // warnings echo it only in redacted form (GH-1707).
    const storedAssignee = document.metadata.assignee?.trim();
    const assigned = redactOptionalIdentityCredentials(storedAssignee);
    const assignedPrincipal =
      document.metadata.claim_principal?.trim() || storedAssignee;
    const callerPrincipal = resolveClaimPrincipal(params.author);
    const governance = resolveGovernanceKnobs(params.settings);
    const heldByAnother = Boolean(assigned) && assignedPrincipal !== callerPrincipal;
    // A mutation scoped to the caller's own ended claim never changes another
    // holder's ownership, so no policy or --force applies to it (GH-1774).
    const callerClaimScoped =
      heldByAnother &&
      params.callerClaimScope !== undefined &&
      (await params.callerClaimScope({ document, storageId: located.id, callerPrincipal }));
    const hasOwnershipConflict =
      heldByAnother &&
      !callerClaimScoped &&
      !params.force &&
      !bypassesAssigneeConflict(params.op, params.bypassAssigneeConflict);
    if (hasOwnershipConflict) {
      if (governance.ownership_enforcement === "strict") {
        throw new PmCliError(
          `Item ${located.id} is assigned to ${assigned}. Use --force to override.`,
          EXIT_CODE.CONFLICT,
        );
      }
      if (governance.ownership_enforcement === "warn") {
        warnings.push(
          `ownership_warning:assignee_conflict:${located.id}:${assigned}`,
        );
      }
    }

    return {
      typeToFolder,
      located,
      originalRaw,
      document,
      warnings,
      releaseLock,
      lease,
      callerClaimScoped,
    };
  } catch (error: unknown) {
    await releaseLock();
    throw error;
  }
}

/** A history entry records no context block when nothing attributes the write. */
export function historyContextOrUndefined(context: Record<string, unknown>): Record<string, unknown> | undefined {
  return Object.keys(context).length === 0 ? undefined : context;
}

/**
 * Commit a locked item write only while the lease still owns its lock
 * generation and the stored item still matches the revision the mutation read.
 * Either mismatch means a newer writer committed (after a TTL takeover, a
 * forced takeover or an unlocked edit), so the stale writer refuses and writes
 * nothing instead of silently overwriting that newer value.
 */
async function commitLockedItemWrite<T>(
  lease: LockLease,
  located: LocatedItem,
  originalRaw: string,
  commit: () => Promise<T>,
): Promise<T> {
  return lease.fence(async () => {
    let currentRaw: string | null;
    try {
      currentRaw = await fs.readFile(located.itemPath, "utf8");
    } catch (error: unknown) {
      if (!isFileMissingError(error)) throw error;
      currentRaw = null;
    }
    if (currentRaw !== originalRaw) {
      throw new PmCliError(
        `Item ${located.id} changed after this mutation read it; refusing to overwrite the newer revision. Nothing was written.`,
        EXIT_CODE.CONFLICT,
        {
          code: "stale_revision",
          item_id: located.id,
          reason: currentRaw === null ? "item_removed" : "item_revision_changed",
          required:
            "Re-read the item and apply the mutation again; the newer stored revision was kept.",
        },
      );
    }
    return commit();
  });
}

function resolveItemStoreWriteOverride(
  serviceWriteOverride: { handled: boolean; result?: unknown },
  targetItemPath: string,
  serializedAfter: string,
): {
  effectiveTargetItemPath: string;
  effectiveSerializedAfter: string;
  skipItemWrite: boolean;
} {
  if (
    !serviceWriteOverride.handled ||
    typeof serviceWriteOverride.result !== "object" ||
    serviceWriteOverride.result === null
  ) {
    return {
      effectiveTargetItemPath: targetItemPath,
      effectiveSerializedAfter: serializedAfter,
      skipItemWrite: false,
    };
  }
  const overrideRecord = serviceWriteOverride.result as {
    target_item_path?: unknown;
    contents?: unknown;
    skip_write?: unknown;
  };
  return {
    effectiveTargetItemPath:
      typeof overrideRecord.target_item_path === "string" &&
      overrideRecord.target_item_path.trim().length > 0
        ? overrideRecord.target_item_path
        : targetItemPath,
    effectiveSerializedAfter:
      typeof overrideRecord.contents === "string"
        ? overrideRecord.contents
        : serializedAfter,
    skipItemWrite: overrideRecord.skip_write === true,
  };
}

/**
 * The revision a later locked write will find after a storage override changed
 * what this commit persisted: transformed contents, a redirected path, or a
 * skipped write or delete (pm-thbdxu). Expected-revision scopes advance to it,
 * not to the pre-override document. A missing item reads as the empty
 * tombstone; a document that cannot be located or parsed yields an unmatchable
 * revision, so the scope's next guarded write refuses instead of guessing.
 */
async function readOverriddenCommitRevision(params: {
  pmRoot: string;
  settings: PmSettings;
  id: string;
  typeToFolder: Record<string, string>;
  extensionFieldNames?: readonly string[];
  /** Document handed to scoped guards when the stored one cannot be read. */
  fallback: ItemDocument;
  /** Embedded id the commit kept; a stored item that embeds another id has changed identity. */
  embeddedId: string;
}): Promise<{ document: ItemDocument; revision?: string }> {
  try {
    const located = await locateItem(params.pmRoot, params.id, params.settings.id_prefix, params.settings.item_format, params.typeToFolder);
    if (!located) return { document: EMPTY_CANONICAL_DOCUMENT as unknown as ItemDocument };
    // Invalid UTF-8 needs no check here: the next locked read refuses it before any expectation is judged.
    const document = parseItemDocument(await fs.readFile(located.itemPath, "utf8"), {
      format: located.item_format,
      requireSupportedFormat: true,
      schema: params.settings.schema,
      extensionFieldNames: resolveActiveExtensionFieldNames(params.extensionFieldNames),
    });
    // An override that rewrote the embedded id moved the item to an identity no scope entry is bound to; fail closed.
    return document.metadata.id === params.embeddedId ? { document } : { document: params.fallback, revision: UNREADABLE_COMMIT_REVISION };
  } catch {
    return { document: params.fallback, revision: UNREADABLE_COMMIT_REVISION };
  }
}

/** Expected revision no item_hash can equal: the committed document could not be read back. */
const UNREADABLE_COMMIT_REVISION = "unreadable-after-storage-override";

/** Run the item_store_delete override and resolve its target path and skip flag. */
async function resolveItemStoreDeleteOverride(payload: {
  op: "delete";
  pm_root: string;
  item_id: string;
  item_path: string;
  history_path: string;
  before: ItemDocument;
}): Promise<{
  effectiveItemPath: string;
  skipDelete: boolean;
  warnings: string[];
}> {
  const override = await runActiveServiceOverride("item_store_delete", payload);
  const record =
    override.handled &&
    typeof override.result === "object" &&
    override.result !== null
      ? (override.result as { item_path?: unknown; skip_delete?: unknown })
      : {};
  return {
    effectiveItemPath:
      typeof record.item_path === "string" && record.item_path.trim().length > 0
        ? record.item_path
        : payload.item_path,
    skipDelete: record.skip_delete === true,
    warnings: override.warnings,
  };
}

async function rollbackMutatedItemWrite(params: {
  skipItemWrite: boolean;
  effectiveTargetItemPath: string;
  originalItemPath: string;
  originalRaw: string;
}): Promise<void> {
  if (params.skipItemWrite) {
    return;
  }
  if (params.effectiveTargetItemPath !== params.originalItemPath) {
    await writeFileAtomic(params.originalItemPath, params.originalRaw);
    await fs.rm(params.effectiveTargetItemPath, { force: true });
    return;
  }
  await writeFileAtomic(params.originalItemPath, params.originalRaw);
}

/** Where a locked mutation acts: the storage identity its lock, item file and history stream use. */
export interface ItemMutationLocation {
  /**
   * Item id taken from the item's storage file name. The lock and the history
   * stream are keyed by it, and it can differ from the embedded
   * `document.metadata.id` (for example in case on a case-sensitive
   * filesystem), so any read of this item's history inside the mutation must use it.
   */
  storageId: string;
  /**
   * True when another principal holds the item and the mutation's
   * `callerClaimScope` scoped it to the caller's own ended claim: the
   * callback must leave the holder's ownership unchanged. A scoped mutation
   * that changes nothing writes nothing.
   */
  callerClaimScoped?: true;
}

/**
 * Decide, under the item lock, whether a mutation by a caller who does not
 * hold the item acts only on the caller's own ended claim. When it resolves
 * true the assignee-conflict policy and `--force` do not apply, and the
 * callback receives `callerClaimScoped`.
 */
export type CallerClaimScope = (input: {
  /** The item as read under the lock. */
  document: ItemDocument;
  /** Storage id that keys the item's lock and history stream. */
  storageId: string;
  /** The caller's claim principal, compared exactly as the ownership guard compares it. */
  callerPrincipal: string;
}) => Promise<boolean>;

/** The locked edit a single-item mutation applies; it receives the document and where the lock acts. */
export type ItemMutationCallback = (
  document: ItemDocument,
  mutation: ItemMutationLocation,
) => ItemMutationOutcome | Promise<ItemMutationOutcome>;

/** What a locked edit did to the document it was given. */
export interface ItemMutationOutcome {
  /** Fields the edit changed. */
  changedFields: string[];
  /** Warnings the mutation reports beside its result. */
  warnings?: string[];
  /** The activity time to store instead of the time of the write, where the edit returns the item to an earlier state. */
  updatedAt?: string;
}

/** An operation a write performs before its own, such as the field update of an item it closes. */
export interface PrecedingItemMutation {
  /** Name policies and guards know the operation by. */
  op: string;
  /** The edit that performs it. */
  mutate: ItemMutationCallback;
}

interface ItemMutationResult {
  item: ItemMetadata;
  body: string;
  changedFields: string[];
  warnings: string[];
}

interface ItemMutationParams {
  pmRoot: string;
  settings: PmSettings;
  id: string;
  op: string;
  author: string;
  message?: string;
  /** Structured immutable context attached to the appended history entry. */
  historyContext?: Record<string, unknown>;
  force?: boolean;
  bypassAssigneeConflict?: boolean;
  /** Scope a non-holder's mutation to its own ended claim; see {@link CallerClaimScope}. */
  callerClaimScope?: CallerClaimScope;
  skipNoop?: boolean;
  extensionFieldNames?: readonly string[];
  typeToFolder?: Record<string, string>;
  /** An operation stored by the same write and history entry; `mutate` receives the document it leaves. */
  precededBy?: PrecedingItemMutation;
  mutate: ItemMutationCallback;
}

type DeferredItemMutationParams = Omit<ItemMutationParams, "historyContext"> & {
  resolveHistoryContext?: () => Record<string, unknown> | undefined;
};

/** Commit a locked item mutation and seal deferred policy and checkpoint context into its immutable event. */
/** A write that gives a deferred field its value resolves that deferral on the same history entry (GH-1713). */
function recordResolvedDeferrals(document: ItemDocument, changedFields: string[]): void {
  if (pruneResolvedDeferredFields(document.metadata)) changedFields.push("deferred_fields");
}

/** The location a locked mutation callback receives, flagged when the caller-claim scope applied. */
function itemMutationLocation(storageId: string, callerClaimScoped: boolean): ItemMutationLocation {
  return callerClaimScoped ? { storageId, callerClaimScoped: true } : { storageId };
}

/** Resolve deferrals the write settles, except on a caller-scoped no-op, which must leave the holder's item untouched. */
function settleDeferralsUnlessScopedNoop(document: ItemDocument, changedFields: string[], callerClaimScoped: boolean): void {
  if (callerClaimScoped && changedFields.length === 0) return;
  recordResolvedDeferrals(document, changedFields);
}

/** An unchanged write is skipped on request, and always for a caller-scoped mutation, which must not touch the holder's item or its activity clock. */
function skipsUnchangedWrite(skipNoop: boolean | undefined, callerClaimScoped: boolean): boolean {
  return skipNoop === true || callerClaimScoped;
}

/** A schema field may store the type. No command finds an item stored in a folder that belongs to no type of the project. */
function assertChangedTypeRegistered(before: string, after: string, typeToFolder: Readonly<Record<string, string>>): void {
  if (after === before || Object.hasOwn(typeToFolder, after) || Object.values(typeToFolder).includes(toDefaultFolder(after))) return;
  const allowed = Object.keys(typeToFolder);
  throw new PmCliError(`Invalid type value "${after}". Allowed: ${allowed.join(", ")}`, EXIT_CODE.USAGE, { code: "invalid_argument_value", field: "type", value: after, allowed });
}

/**
 * Refuse a write before it changes the item when its history ends in a cut-off
 * line. A service that takes the entries can put them elsewhere, so there the
 * append itself looks at the history it writes to, and a refusal undoes the
 * write. It cannot undo what a storage service has done, so with one the usual
 * history is judged first even where the entry may go elsewhere.
 */
async function refuseTornHistory(historyPath: string, recordedId: string, storage: "item_store_write" | "item_store_delete"): Promise<void> {
  if (!hasActiveService("history_append") || hasActiveService(storage)) await historyAppendSeparator(historyPath, recordedId);
}

/**
 * Judge the contents before the history policy creates a missing stream, so a refusal leaves nothing behind. A storage
 * service can still supply a value, so with one active only the commit judges.
 */
function refuseUnreadableBeforeHistory(...finished: Parameters<typeof assertStoredContentsReadable>): ItemDocument | undefined {
  return hasActiveService("item_store_write") ? undefined : assertStoredContentsReadable(...finished);
}

/** Judge what a commit writes: contents pm made in pm's own format, wherever a storage service puts them, any other in the format of its path. */
function refuseUnreadableCommit(id: string, made: { itemPath: string; contents: string }, stored: { itemPath: string; contents: string }, candidate: StoredContentsCandidate): void {
  if (stored.contents === made.contents) assertStoredContentsReadable(id, made.itemPath, made.contents, candidate);
  else assertStoredContentsReadable(id, stored.itemPath, stored.contents, { ...candidate, document: undefined });
}

/** Finish a commit. When a storage service has already stored it, a failure from here on leaves no index that would miss it. */
async function finishCommit<T>(pmRoot: string, storedByService: boolean, finish: () => Promise<T>): Promise<T> {
  try {
    return await finish();
  } catch (error: unknown) {
    if (storedByService) await withdrawItemMetadataDerivedIndex(pmRoot);
    throw error;
  }
}

/** Mark a document that needs a newer item format, and refuse one this release cannot write. */
function raiseItemFormatVersion(pmRoot: string, before: ItemDocument, document: ItemDocument, changedFields: string[]): void {
  const requiredFormat = Math.max(requiredItemFormatVersion(before.metadata), requiredItemFormatVersion(document.metadata));
  assertTrackerItemFormatGuard(pmRoot, requiredFormat);
  if (requiredFormat <= effectiveItemFormatVersion(document.metadata)) return;
  document.metadata.pm_format_version = requiredFormat;
  changedFields.push("pm_format_version");
}

/** What the operations of one write made of the locked item, once policies and guards admitted them. */
interface AdmittedMutation {
  document: ItemDocument;
  /** When the last operation that changed the item was performed. */
  at?: string;
  changedFields: string[];
  warnings: string[];
  policyWarnings: string[];
  policyDecisions: WorkflowPolicyDecision[];
}

/**
 * Read a document between two operations of one write back as if it were stored, so that the next one is judged by and
 * changes what a second write would find. One that no read would accept is refused, although the next one can replace
 * the value.
 */
function readBackStage(id: string, document: ItemDocument, params: Pick<DeferredItemMutationParams, "settings" | "extensionFieldNames">): ItemDocument {
  const { settings } = params;
  const extensionFieldNames = resolveActiveExtensionFieldNames(params.extensionFieldNames);
  const contents = serializeItemDocument(document, { format: "toon", schema: settings.schema, extensionFieldNames });
  return refuseUnreadableBeforeHistory(id, `${id}.toon`, contents, { settings, extensionFieldNames, document }) ?? document;
}

/** The stored item behind each document given to a mutation that the writer converted from an older layout. */
const storedItems = new WeakMap<ItemDocument, ItemDocument>();

/**
 * The item as its file and its history have it, for a document a mutation callback received. It differs from the
 * document while text of an older layout moves with the write, so a callback that checks a revision or the history,
 * or asks whether an edit changes the text, asks this one.
 */
export function storedItemOf(document: ItemDocument): ItemDocument {
  return storedItems.get(document) ?? document;
}

/**
 * Perform the operations of a write one after the other. Each starts from the
 * document the one before it left, in the form a read returns, and policies and
 * guards judge it as that change. A write of two operations is thereby held to
 * the rules of two writes, and the first refusal stores neither (pm-9u18ud).
 */
async function performOperations(
  params: DeferredItemMutationParams,
  locked: { document: ItemDocument; before: ItemDocument; located: LocatedItem; callerClaimScoped: boolean; typeToFolder: Record<string, string> },
): Promise<AdmittedMutation> {
  const { pmRoot, settings, author } = params;
  const { typeToFolder, callerClaimScoped } = locked;
  const form = { schema: settings.schema, extensionFieldNames: params.extensionFieldNames };
  const admitted: AdmittedMutation = { document: locked.before, changedFields: [], warnings: [], policyWarnings: [], policyDecisions: [] };
  let source = withItemText(locked.document);
  // What an older layout holds in a metadata field moves with the first operation that stores a change.
  let unmoved = source === locked.document ? undefined : locked.before;
  for (const operation of params.precededBy === undefined ? [params] : [params.precededBy, params]) {
    const before = admitted.document;
    const document = canonicalDocument(structuredClone(source), form);
    if (unmoved !== undefined) storedItems.set(document, unmoved);
    const { changedFields: edited, warnings, updatedAt } = await operation.mutate(document, itemMutationLocation(locked.located.id, callerClaimScoped));
    settleDeferralsUnlessScopedNoop(document, edited, callerClaimScoped);
    admitted.warnings.push(...(warnings ?? []));
    if (edited.length === 0 && (operation !== params || skipsUnchangedWrite(params.skipNoop, callerClaimScoped))) continue;
    const changedFields = unmoved === undefined || unmoved.body === source.body ? edited : [...new Set(["body", ...edited])];
    unmoved = undefined;
    raiseItemFormatVersion(pmRoot, before, document, changedFields);
    admitted.at = nowIso();
    document.metadata.updated_at = updatedAt ?? admitted.at;
    const after = canonicalDocument(document, form);
    assertChangedTypeRegistered(before.metadata.type, after.metadata.type, typeToFolder);
    const policies = await enforceWorkflowMutation({ pmRoot, settings, operation: operation.op, author, before, after });
    await runActiveBeforeMutationHooks({
      operation: operation.op,
      pm_root: pmRoot,
      before,
      after,
      changed_fields: changedFields,
      author,
      sdk: createMutationGuardSdk({ pmRoot, settings, typeToFolder, ...(before === locked.before ? {} : { staged: { itemPath: locked.located.itemPath, document: before } }) }),
    });
    source = operation === params ? after : readBackStage(locked.located.id, after, params);
    admitted.document = source === after ? after : canonicalDocument(source, form);
    admitted.changedFields = [...new Set([...admitted.changedFields, ...changedFields])];
    admitted.policyWarnings = [...new Set([...admitted.policyWarnings, ...policies.warnings])];
    admitted.policyDecisions.push(...policies.decisions);
  }
  return admitted;
}

function mutateItemWithDeferredHistoryContext(params: DeferredItemMutationParams): Promise<ItemMutationResult> {
  return runWithCacheWrites(() => withOwnAttribution((attributed) => mutateLockedItem(params, attributed)));
}

/** Perform one locked item mutation; `attributed` reads what the bulk operation or transaction step around it says about it. */
async function mutateLockedItem(
  params: DeferredItemMutationParams,
  attributed: AttributedReader,
): Promise<ItemMutationResult> {
  normalizeHistoryOperationForWrite(params.op);
  const prepared = await prepareLockedItem({
    pmRoot: params.pmRoot,
    settings: params.settings,
    id: params.id,
    op: params.op,
    author: params.author,
    force: params.force,
    bypassAssigneeConflict: params.bypassAssigneeConflict,
    callerClaimScope: params.callerClaimScope,
    extensionFieldNames: params.extensionFieldNames,
    typeToFolder: params.typeToFolder,
  });
  const {
    typeToFolder,
    located,
    originalRaw,
    document,
    warnings: parseWarnings,
    releaseLock,
    lease,
    callerClaimScoped,
  } = prepared;

  try {
    // Expectations bind to the locked (filename) identity, even if embedded metadata disagrees.
    attributed(() => assertItemMutationPreconditions(params.pmRoot, document, located.id));
    const beforeDocument = canonicalDocument(document, {
      schema: params.settings.schema,
      extensionFieldNames: params.extensionFieldNames,
    });
    const mutation = await performOperations(params, { document, before: beforeDocument, located, callerClaimScoped, typeToFolder });
    const afterDocument = mutation.document;
    if (afterDocument === beforeDocument) {
      return {
        item: beforeDocument.metadata,
        body: beforeDocument.body,
        changedFields: [],
        warnings: [...parseWarnings, ...mutation.warnings],
      };
    }
    const historyContext = {
      ...params.resolveHistoryContext?.(),
      ...attributed(() => attributedHistoryContext(params.pmRoot, located.id, document.metadata.id)),
    };
    const targetItemFormat: ItemFormat = "toon";
    const serializedAfter = serializeItemDocument(afterDocument, {
      format: targetItemFormat,
      schema: params.settings.schema,
      extensionFieldNames: params.extensionFieldNames,
    });
    const targetItemPath = getItemPath(
      params.pmRoot,
      afterDocument.metadata.type,
      located.id,
      targetItemFormat,
      typeToFolder,
    );
    refuseUnreadableBeforeHistory(located.id, targetItemPath, serializedAfter, { ...params, document: afterDocument });
    const historyPolicy = await enforceHistoryStreamPolicyForItem({
      pmRoot: params.pmRoot,
      settings: params.settings,
      itemId: located.id,
      commandLabel: params.op,
    });
    const historyPath = getHistoryPath(params.pmRoot, located.id);
    await refuseTornHistory(historyPath, document.metadata.id, "item_store_write");
    // Storage overrides are extension code that may persist the payload, so
    // they run inside the fence: a refused commit never reaches them.
    const committed = await commitLockedItemWrite(
      lease,
      located,
      originalRaw,
      async () => {
        const serviceWriteOverride = await runActiveServiceOverride(
          "item_store_write",
          {
            op: params.op,
            pm_root: params.pmRoot,
            item_id: located.id,
            source_item_path: located.itemPath,
            target_item_path: targetItemPath,
            history_path: historyPath,
            item_format: targetItemFormat,
            before: beforeDocument,
            after: afterDocument,
            contents: serializedAfter,
          },
        );
        const {
          effectiveTargetItemPath,
          effectiveSerializedAfter,
          skipItemWrite,
        } = runAsExtensionCallback(() => resolveItemStoreWriteOverride(
          serviceWriteOverride,
          targetItemPath,
          serializedAfter,
        ));
        const overridden = skipItemWrite || effectiveTargetItemPath !== targetItemPath || effectiveSerializedAfter !== serializedAfter;
        return finishCommit(params.pmRoot, overridden, async () => {
          const releaseDerivedIndexLock = await acquireItemMetadataDerivedIndexLock(
            params.pmRoot,
            params.author,
          );
          let derivedIndexWarnings: string[];
          try {
            const startedFrom = await readVerifiedItemMetadataGeneration(params.pmRoot, releaseDerivedIndexLock);
            if (!skipItemWrite) {
              // A service can add or drop a value, so what the store is about to write is judged; one that stores the item itself answers for its own reads.
              refuseUnreadableCommit(located.id, { itemPath: targetItemPath, contents: serializedAfter }, { itemPath: effectiveTargetItemPath, contents: effectiveSerializedAfter }, { ...params, document: afterDocument });
              await writeFileAtomic(
                effectiveTargetItemPath,
                effectiveSerializedAfter,
              );
            }
            if (!skipItemWrite && effectiveTargetItemPath !== located.itemPath) {
              await fs.rm(located.itemPath);
            }
            const entry = createHistoryEntry({
              nowIso: mutation.at!,
              author: params.author,
              op: params.op,
              before: beforeDocument,
              after: afterDocument,
              message: attributed(() => historyMessageOf(params.message, params.pmRoot, located.id, document.metadata.id)),
              context: historyContextOrUndefined({
                ...historyContext,
                ...(mutation.policyDecisions.length === 0 ? {} : { workflow_policies: mutation.policyDecisions }),
                ...transactionCompensationHistoryContext(params.pmRoot, [located.id, document.metadata.id], params.op),
              }),
            });
            try {
              await appendItemHistoryEntry(historyPath, entry, document.metadata.id);
            } catch (error: unknown) {
              await rollbackMutatedItemWrite({
                skipItemWrite,
                effectiveTargetItemPath,
                originalItemPath: located.itemPath,
                originalRaw,
              });
              throw error;
            }
            if (overridden) {
              derivedIndexWarnings = await withdrawItemMetadataDerivedIndex(params.pmRoot);
            } else {
              derivedIndexWarnings = await publishItemMetadataDerivedIndex({
                pmRoot: params.pmRoot,
                preferredFormat: params.settings.item_format,
                typeToFolder,
                schema: params.settings.schema,
                itemPath: effectiveTargetItemPath,
                previousItemPath: located.itemPath,
                document: afterDocument,
              }, startedFrom);
            }
          } finally {
            await releaseDerivedIndexLock();
          }
          // Read back inside the fence, so a lease takeover cannot land between the commit and the revision it advances to.
          return {
            derivedIndexWarnings,
            effectiveTargetItemPath,
            overrideWarnings: serviceWriteOverride.warnings,
            stored: overridden
              ? await readOverriddenCommitRevision({ pmRoot: params.pmRoot, settings: params.settings, id: located.id, typeToFolder, extensionFieldNames: params.extensionFieldNames, fallback: afterDocument, embeddedId: afterDocument.metadata.id })
              : { document: afterDocument },
          };
        });
      },
    );
    const { derivedIndexWarnings, effectiveTargetItemPath, stored } = committed;
    // A write moved out of the tracker leaves a tombstone with no embedded id: carry the written one,
    // as delete does, so an entry bound to that spelling still advances.
    attributed(() => advanceItemMutationPreconditions(params.pmRoot, stored.document, located.id, [afterDocument.metadata.id], stored.revision));
    const hookWarnings = [
      ...(await runActiveOnWriteHooks({
        path: effectiveTargetItemPath,
        scope: "project",
        op: params.op,
        item_id: afterDocument.metadata.id,
        item_type: afterDocument.metadata.type,
        before: beforeDocument,
        after: afterDocument,
        changed_fields: mutation.changedFields,
      })),
      ...(await runActiveOnWriteHooks({
        path: historyPath,
        scope: "project",
        op: `${params.op}:history`,
        item_id: afterDocument.metadata.id,
        item_type: afterDocument.metadata.type,
        before: beforeDocument,
        after: afterDocument,
        changed_fields: mutation.changedFields,
      })),
    ];

    recordAfterCommandAffectedItem({
      id: afterDocument.metadata.id,
      op: params.op,
      item_type: afterDocument.metadata.type,
      previous_status: beforeDocument.metadata.status,
      status: afterDocument.metadata.status,
      previous: projectAfterCommandItemSnapshot(
        beforeDocument.metadata,
        mutation.changedFields,
      ),
      current: projectAfterCommandItemSnapshot(
        afterDocument.metadata,
        mutation.changedFields,
      ),
      changed_fields: mutation.changedFields,
    });

    return {
      item: afterDocument.metadata,
      body: afterDocument.body,
      changedFields: mutation.changedFields,
      warnings: [
        ...parseWarnings,
        ...mutation.warnings,
        ...mutation.policyWarnings,
        ...historyPolicy.warnings,
        ...committed.overrideWarnings,
        ...derivedIndexWarnings,
        ...hookWarnings,
      ],
    };
  } finally {
    await releaseLock();
  }
}

/** Mutate one item while attaching structured context to its immutable history event. */
export async function mutateItemWithHistoryContext(params: {
  pmRoot: string;
  settings: PmSettings;
  id: string;
  op: string;
  author: string;
  message?: string;
  /** Structured immutable context attached to the appended history entry. */
  historyContext?: Record<string, unknown>;
  force?: boolean;
  bypassAssigneeConflict?: boolean;
  callerClaimScope?: CallerClaimScope;
  skipNoop?: boolean;
  extensionFieldNames?: readonly string[];
  typeToFolder?: Record<string, string>;
  mutate: ItemMutationCallback;
}): Promise<{
  item: ItemMetadata;
  body: string;
  changedFields: string[];
  warnings: string[];
}> {
  const { historyContext, ...mutationParams } = params;
  return mutateItemWithDeferredHistoryContext({
    ...mutationParams,
    resolveHistoryContext: () => historyContext,
  });
}

/** Mutate one item while resolving structured history context after its locked mutation. */
export async function mutateItemWithHistoryContextResolver(
  params: Omit<ItemMutationParams, "historyContext"> & {
    resolveHistoryContext: () => Record<string, unknown> | undefined;
  },
): Promise<ItemMutationResult> {
  return mutateItemWithDeferredHistoryContext(params);
}

/** Implements mutate item for the public runtime surface of this module. */
export function mutateItem(params: {
  pmRoot: string;
  settings: PmSettings;
  id: string;
  op: string;
  author: string;
  message?: string;
  force?: boolean;
  bypassAssigneeConflict?: boolean;
  callerClaimScope?: CallerClaimScope;
  skipNoop?: boolean;
  extensionFieldNames?: readonly string[];
  typeToFolder?: Record<string, string>;
  mutate: ItemMutationCallback;
}): Promise<{
  item: ItemMetadata;
  body: string;
  changedFields: string[];
  warnings: string[];
}>;
/** Mutate one item through the compatibility overload while preserving transactional storage and immutable history semantics. */
export async function mutateItem(
  params: Omit<
    Parameters<typeof mutateItemWithHistoryContext>[0],
    "historyContext"
  >,
): Promise<ItemMutationResult> {
  return mutateItemWithDeferredHistoryContext(params);
}

/** Public contract for item store test only, shared by SDK and presentation-layer consumers. */
export const itemStoreTestOnly = {
  appendWarning,
  bypassesAssigneeConflict,
  buildDidYouMeanSuggestions,
  isErrno,
};

/** Which item to delete, and for whom. */
interface DeleteItemParams {
  pmRoot: string;
  settings: PmSettings;
  id: string;
  author: string;
  message?: string;
  force?: boolean;
  dryRun?: boolean;
}

/** What a deletion did, or would do. */
interface DeleteItemResult {
  item: ItemMetadata;
  changedFields: string[];
  warnings: string[];
  targetPath?: string;
}

/** Implements delete item for the public runtime surface of this module. */
export async function deleteItem(params: DeleteItemParams): Promise<DeleteItemResult> {
  return runWithCacheWrites(() => deleteLockedItem(params));
}

/** Delete one item under its lock, or say what that would do. */
async function deleteLockedItem(params: DeleteItemParams): Promise<DeleteItemResult> {
  const prepared = await prepareLockedItem({
    pmRoot: params.pmRoot,
    settings: params.settings,
    id: params.id,
    op: "delete",
    author: params.author,
    force: params.force,
  });
  const {
    located,
    originalRaw,
    document,
    warnings: parseWarnings,
    releaseLock,
    lease,
  } = prepared;

  try {
    assertItemMutationPreconditions(params.pmRoot, document, located.id);
    const extensionFieldNames = resolveActiveExtensionFieldNames(undefined);
    const beforeDocument = canonicalDocument(document, {
      schema: params.settings.schema,
      extensionFieldNames,
    });
    const workflowPolicy = await enforceWorkflowMutation({
      pmRoot: params.pmRoot, settings: params.settings, operation: "delete",
      author: params.author, before: beforeDocument, after: null, dryRun: params.dryRun,
    });
    await runActiveBeforeMutationHooks({
      pm_root: params.pmRoot,
      operation: "delete",
      before: beforeDocument,
      after: null,
      changed_fields: ["deleted"],
      author: params.author,
      dry_run: params.dryRun === true,
      sdk: createMutationGuardSdk({
        pmRoot: params.pmRoot,
        settings: params.settings,
        typeToFolder: prepared.typeToFolder,
      }),
    });
    const historyPolicy = await enforceHistoryStreamPolicyForItem({
      pmRoot: params.pmRoot,
      settings: params.settings,
      itemId: located.id,
      commandLabel: "delete",
      isPreview: params.dryRun === true,
    });
    const deletionTimestamp = nowIso();
    const tombstoneDocument =
      EMPTY_CANONICAL_DOCUMENT as unknown as ItemDocument;
    const historyEntry = createHistoryEntry({
      nowIso: deletionTimestamp,
      author: params.author,
      op: "delete",
      before: beforeDocument,
      after: tombstoneDocument,
      message: params.message,
      context: historyContextOrUndefined({
        ...(workflowPolicy.decisions.length === 0 ? {} : { workflow_policies: workflowPolicy.decisions }),
        ...transactionCompensationHistoryContext(params.pmRoot, [located.id, document.metadata.id], "delete"),
      }),
    });
    const historyPath = getHistoryPath(params.pmRoot, located.id);
    const runDeleteOverride = () =>
      resolveItemStoreDeleteOverride({
        op: "delete",
        pm_root: params.pmRoot,
        item_id: located.id,
        item_path: located.itemPath,
        history_path: historyPath,
        before: beforeDocument,
      });

    if (params.dryRun === true) {
      const preview = await runDeleteOverride();
      return {
        item: beforeDocument.metadata,
        changedFields: ["deleted"],
        targetPath: preview.effectiveItemPath,
        warnings: [
          ...parseWarnings,
          ...workflowPolicy.warnings,
          ...historyPolicy.warnings,
          ...preview.warnings,
        ],
      };
    }

    await refuseTornHistory(historyPath, document.metadata.id, "item_store_delete");
    // The delete override may act on storage, so it runs inside the fence.
    const committed = await commitLockedItemWrite(
      lease,
      located,
      originalRaw,
      async () => {
        const { effectiveItemPath, skipDelete, warnings } =
          await runDeleteOverride();
        return finishCommit(params.pmRoot, skipDelete, async () => {
          const releaseDerivedIndexLock = await acquireItemMetadataDerivedIndexLock(
            params.pmRoot,
            params.author,
          );
          let derivedIndexWarnings: string[];
          try {
            const startedFrom = await readVerifiedItemMetadataGeneration(params.pmRoot, releaseDerivedIndexLock);
            if (!skipDelete) {
              await fs.rm(effectiveItemPath);
            }
            try {
              await appendItemHistoryEntry(historyPath, historyEntry, document.metadata.id);
            } catch (error: unknown) {
              if (!skipDelete) {
                await writeFileAtomic(effectiveItemPath, originalRaw);
              }
              throw error;
            }
            if (skipDelete) {
              derivedIndexWarnings = await withdrawItemMetadataDerivedIndex(params.pmRoot);
            } else {
              derivedIndexWarnings = await publishItemMetadataDerivedIndex({
                pmRoot: params.pmRoot,
                preferredFormat: params.settings.item_format,
                typeToFolder: prepared.typeToFolder,
                schema: params.settings.schema,
                itemPath: effectiveItemPath,
                document: null,
              }, startedFrom);
            }
          } finally {
            await releaseDerivedIndexLock();
          }
          // A delete override that skipped or redirected the removal leaves the stored item it actually kept;
          // read it back inside the fence, like the write path.
          return {
            derivedIndexWarnings,
            effectiveItemPath,
            overrideWarnings: warnings,
            stored: skipDelete || effectiveItemPath !== located.itemPath
              ? await readOverriddenCommitRevision({ pmRoot: params.pmRoot, settings: params.settings, id: located.id, typeToFolder: prepared.typeToFolder, fallback: tombstoneDocument, embeddedId: document.metadata.id })
              : { document: tombstoneDocument },
          };
        });
      },
    );
    const { derivedIndexWarnings, effectiveItemPath, stored } = committed;
    // The item is now absent; a later restore in the same scope must find that tombstone revision.
    // The tombstone has no embedded id: carry the pre-delete one so a case-variant spelling still advances.
    advanceItemMutationPreconditions(params.pmRoot, stored.document, located.id, [document.metadata.id], stored.revision);

    const hookWarnings = [
      ...(await runActiveOnWriteHooks({
        path: effectiveItemPath,
        scope: "project",
        op: "delete",
        item_id: beforeDocument.metadata.id,
        item_type: beforeDocument.metadata.type,
        before: beforeDocument,
        after: tombstoneDocument,
        changed_fields: ["deleted"],
      })),
      ...(await runActiveOnWriteHooks({
        path: historyPath,
        scope: "project",
        op: "delete:history",
        item_id: beforeDocument.metadata.id,
        item_type: beforeDocument.metadata.type,
        before: beforeDocument,
        after: tombstoneDocument,
        changed_fields: ["deleted"],
      })),
    ];

    recordAfterCommandAffectedItem({
      id: beforeDocument.metadata.id,
      op: "delete",
      item_type: beforeDocument.metadata.type,
      previous_status: beforeDocument.metadata.status,
      previous: projectAfterCommandItemSnapshot(
        beforeDocument.metadata,
        Object.keys(beforeDocument.metadata),
      ),
      changed_fields: ["deleted"],
    });

    return {
      item: beforeDocument.metadata,
      changedFields: ["deleted"],
      warnings: [
        ...parseWarnings,
        ...workflowPolicy.warnings,
        ...historyPolicy.warnings,
        ...committed.overrideWarnings,
        ...derivedIndexWarnings,
        ...hookWarnings,
      ],
    };
  } finally {
    await releaseLock();
  }
}
