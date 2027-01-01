/**
 * @module sdk/lifecycle/restore
 *
 * Implements the SDK-owned restore lifecycle operation shared by every surface.
 */
import { runWithCacheWrites } from "../../core/store/cache-write-scope.js";
import { collectRegisteredItemFieldNames } from "../../core/extensions/item-fields.js";
import { assertInitializedTracker } from "../environment/tracker-preflight.js";
import { withItemText } from "../../core/item/item-format.js";
import { normalizeItemFormatVersion, requiredItemFormatVersion } from "../../core/item/item-format-version.js";
import { assertTrackerItemFormatGuard } from "../environment/project-runtime-pins.js";
import { enforceWorkflowMutation } from "../../core/policy/workflow-policy-store.js";
import jsonPatch from "fast-json-patch";
import fs from "node:fs/promises";
import { readLocatedItemSnapshot } from "../../core/store/item-store.js";
import { assertStoredContentsReadable } from "../../core/store/required-field-guard.js";
import { advanceItemMutationPreconditions, assertItemMutationPreconditions, assertItemRevisionExpectationsOnUnreadable, transactionCompensationHistoryContext } from "../../core/store/item-mutation-precondition.js";
import { EMPTY_CANONICAL_DOCUMENT } from "../../core/shared/constants.js";
import { readHistorySnapshot } from "../../core/history/read.js";
import { verifyHistoryRewriteNoDrift } from "../../core/history/history-rewrite.js";
import { resolveHistorySubject } from "../history/subject.js";
import { historyVersionOffset } from "../../core/history/version-address.js";
import {
  writeFileAtomic,
  appendHistoryEntry,
  createHistoryEntry,
  replayToCanonicalItemDocument,
  replayToItemDocument,
  toReplayDocument,
  enforceHistoryStreamPolicyForItem,
  canonicalDocument,
  serializeItemDocument,
  resolveItemTypeRegistry,
  acquireLockLease,
  EXIT_CODE,
  type GlobalOptions,
  PmCliError,
  nowIso,
  getActiveExtensionRegistrations,
  projectAfterCommandItemSnapshot,
  recordAfterCommandAffectedItem,
  runActiveOnWriteHooks,
  runActiveBeforeMutationHooks,
  locateItem,
  createMutationGuardSdk,
  readLocatedItem,
  getItemPath,
  resolvePmRoot,
  readSettings,
  resolveAuthor,
} from "../runtime-primitives.js";
import {
  applyHistoryPatch,
  ensureMaterializedHistoryTarget as ensureMaterializedRestoreTarget,
  extractPatchFailureContext,
  replayHistoryToTarget as replayToTarget,
  resolveHistoryTarget,
} from "../history-read.js";
import {
  acquireItemMetadataDerivedIndexLock,
  publishItemMetadataDerivedIndex,
  readVerifiedItemMetadataGeneration,
} from "../item-metadata-index.js";
import type {
  HistoryEntry,
  HistoryPatchOp,
  ItemDocument,
  ItemMetadata,
} from "../../types/index.js";
import type { WorkspaceDocumentChange } from "../../core/history/workspace-documents.js";
import { pathExists } from "../../core/fs/fs-utils.js";
import { getWorkspaceHistoryPath, WORKSPACE_HISTORY_ID } from "../../core/history/workspace-history.js";
import { restoreRecordedWorkspaceDocuments } from "../history/workspace-documents.js";
import { redactOptionalIdentityCredentials } from "../../core/shared/url-credentials.js";

interface ResolvedRestoreSubject {
  id: string;
  historyPath: string;
  located: Awaited<ReturnType<typeof locateItem>>;
  historyPolicyWarnings: string[];
}

interface RestoreCurrentState {
  document: ItemDocument;
  originalRaw: string | null;
}

/**
 * Schema a restore reads and writes under: the workspace schema plus the
 * fields active extensions register, so a version holding a registered field
 * restores under `unknown_field_policy: "reject"` as it was written.
 */
function restoreFormat(settings: Awaited<ReturnType<typeof readSettings>>): { schema: Awaited<ReturnType<typeof readSettings>>["schema"]; extensionFieldNames: readonly string[] } {
  return { schema: settings.schema, extensionFieldNames: collectRegisteredItemFieldNames(getActiveExtensionRegistrations()) };
}

/** Read a restore input without discarding unreadable bytes needed for rollback. */
async function readRestoreItem(
  located: NonNullable<ResolvedRestoreSubject["located"]>,
  settings: Awaited<ReturnType<typeof readSettings>>,
  history: HistoryEntry[],
): Promise<{ raw: string; document: ItemDocument; recovered?: boolean }> {
  const snapshot = await readLocatedItemSnapshot(located, restoreFormat(settings));
  return snapshot.error === null
    ? { raw: snapshot.raw, document: snapshot.document }
    : { raw: snapshot.raw, document: replayCurrentDocument(history), recovered: true };
}

/** Documents the restore command options payload exchanged by command, SDK, and package integrations. */
export interface RestoreCommandOptions {
  /** Value that configures or reports author for this contract. */
  author?: string;
  /** Human-readable explanation suitable for logs and agent-facing output. */
  message?: string;
  /** Value that configures or reports force for this contract. */
  force?: boolean;
}

/** Documents the restore result payload exchanged by command, SDK, and package integrations. */
export interface RestoreResult {
  /** Value that configures or reports item for this contract. */
  item: ItemMetadata;
  /** Value that configures or reports restored from for this contract. */
  restored_from: {
    kind: "version" | "timestamp";
    target: string;
    history_index: number;
    version: number | null;
    entry_ts: string;
    entry_op: string;
  };
  /** Value that configures or reports changed fields for this contract. */
  changed_fields: string[];
  /** Present for `_workspace`: the governed documents, such as settings.json, that were written back. */
  workspace_documents?: WorkspaceDocumentChange[];
  /** Value that configures or reports warnings for this contract. */
  warnings: string[];
}

/** Resolve restore targets with the command's established wording and at-or-before timestamp semantics. */
function ensureReplayTarget(target: string, history: readonly HistoryEntry[]) {
  return resolveHistoryTarget(target, history, {
    errorSubject: "restore",
    allowFutureTimestamp: true,
  });
}

function replayCurrentDocument(history: HistoryEntry[]): ItemDocument {
  const currentReplay = replayToTarget(history, history.length - 1);
  if (Object.keys(currentReplay.metadata).length === 0) {
    return {
      metadata: {} as ItemMetadata,
      body: currentReplay.body,
    };
  }
  return canonicalDocument(replayToItemDocument(currentReplay));
}

/** Whether a restore writes recorded workspace documents, which can bring back the very file that makes a folder a tracker. */
function restoresWorkspaceDocuments(pmRoot: string, id: string): Promise<boolean> {
  return id === WORKSPACE_HISTORY_ID ? pathExists(getWorkspaceHistoryPath(pmRoot)) : Promise.resolve(false);
}

/** Resolve live or deleted history and enforce the current item's stream policy before restoring a historical version. */
async function resolveRestoreSubject(
  pmRoot: string,
  id: string,
  settings: Awaited<ReturnType<typeof readSettings>>,
  typeToFolder: Record<string, string>,
): Promise<ResolvedRestoreSubject> {
  const subject = await resolveHistorySubject(pmRoot, id, settings, typeToFolder);
  const historyPolicy = subject.located
    ? await enforceHistoryStreamPolicyForItem({
        pmRoot, settings, itemId: subject.id, commandLabel: "restore",
      })
    : { warnings: [] };
  return { ...subject, historyPolicyWarnings: historyPolicy.warnings };
}

function changedFields(
  beforeDocument: ItemDocument,
  afterDocument: ItemDocument,
): string[] {
  const beforeReplay = toReplayDocument(beforeDocument);
  const afterReplay = toReplayDocument(afterDocument);
  const patch = jsonPatch.compare(
    beforeReplay,
    afterReplay,
  ) as HistoryPatchOp[];
  const fields = new Set<string>();

  for (const op of patch) {
    if (op.path === "/body" || op.path.startsWith("/body/")) {
      fields.add("body");
      continue;
    }
    const segment = op.path
      .replace(/^\/(?:metadata|front_matter)\/?/, "")
      .split("/")[0];
    fields.add(segment.replaceAll("~1", "/").replaceAll("~0", "~"));
  }

  return Array.from(fields).sort((a, b) => a.localeCompare(b));
}

/** Reload item and history under the caller's lock, refusing changes since the recovery snapshot. */
async function loadRestoreStateUnderLock(params: {
  pmRoot: string;
  subject: ResolvedRestoreSubject;
  settings: Awaited<ReturnType<typeof readSettings>>;
  typeRegistry: ReturnType<typeof resolveItemTypeRegistry>;
  historyRawBeforeLock: string | null;
  currentItemRawBeforeLock: string | null;
  history: HistoryEntry[];
}): Promise<{
  loadedItemUnderLock: Awaited<ReturnType<typeof readRestoreItem>> | null;
  existingItemPath: string | null;
}> {
  const verified = await verifyHistoryRewriteNoDrift({
    pmRoot: params.pmRoot,
    subject: params.subject,
    settings: params.settings,
    typeRegistry: params.typeRegistry,
    historyRawBeforeLock: params.historyRawBeforeLock,
    currentItemRawBeforeLock: params.currentItemRawBeforeLock,
    operation: "restore",
    /** Preserve restore-specific item decoding during the locked drift check. */
    readItem: (located) => readRestoreItem(located, params.settings, params.history),
  });
  return {
    loadedItemUnderLock: verified.loadedItemUnderLock,
    existingItemPath: verified.locatedUnderLock?.itemPath ?? null,
  };
}

function resolveRestoreCurrentState(
  loadedItemUnderLock: Awaited<ReturnType<typeof readLocatedItem>> | null,
  history: HistoryEntry[],
): RestoreCurrentState {
  if (loadedItemUnderLock) {
    return {
      document: loadedItemUnderLock.document,
      originalRaw: loadedItemUnderLock.raw,
    };
  }
  return { document: replayCurrentDocument(history), originalRaw: null };
}

function collectRestoreOwnershipWarnings(params: {
  document: ItemDocument;
  author: string;
  force: boolean | undefined;
  enforcement: "strict" | "warn" | "none";
  resolvedId: string;
}): string[] {
  // Compared exactly, echoed only in redacted form (GH-1707).
  const stored = params.document.metadata.assignee?.trim();
  const hasOwnershipConflict =
    stored && stored !== params.author && !params.force;
  const assigned = redactOptionalIdentityCredentials(stored);
  if (!hasOwnershipConflict) {
    return [];
  }
  if (params.enforcement === "strict") {
    throw new PmCliError(
      `Item ${params.resolvedId} is assigned to ${assigned}. Use --force to override.`,
      EXIT_CODE.CONFLICT,
    );
  }
  return params.enforcement === "warn"
    ? [`ownership_warning:assignee_conflict:${params.resolvedId}:${assigned}`]
    : [];
}

/** A restore's history entry carries a context block only when something attributes it. */
function restoreHistoryContext(context: Record<string, unknown>): Record<string, unknown> | undefined {
  return Object.keys(context).length === 0 ? undefined : context;
}

async function restorePreviousItemAfterHistoryFailure(params: {
  existingItemPath: string | null;
  resolvedOriginalRaw: string | null;
  restoredItemPath: string;
}): Promise<void> {
  if (
    params.existingItemPath &&
    params.resolvedOriginalRaw !== null &&
    params.restoredItemPath !== params.existingItemPath
  ) {
    await writeFileAtomic(params.existingItemPath, params.resolvedOriginalRaw);
    await fs.rm(params.restoredItemPath, { force: true });
    return;
  }
  if (params.existingItemPath && params.resolvedOriginalRaw !== null) {
    await writeFileAtomic(params.existingItemPath, params.resolvedOriginalRaw);
    return;
  }
  await fs.rm(params.restoredItemPath, { force: true });
}

async function runRestoreWriteHooks(params: {
  restoredItemPath: string;
  historyPath: string;
  before: ItemDocument;
  after: ItemDocument;
}): Promise<string[]> {
  return [
    ...(await runActiveOnWriteHooks({
      path: params.restoredItemPath,
      scope: "project",
      op: "restore",
      item_id: params.after.metadata.id,
      item_type: params.after.metadata.type,
      before: params.before,
      after: params.after,
      changed_fields: ["restored"],
    })),
    ...(await runActiveOnWriteHooks({
      path: params.historyPath,
      scope: "project",
      op: "restore:history",
      item_id: params.after.metadata.id,
      item_type: params.after.metadata.type,
      before: params.before,
      after: params.after,
      changed_fields: ["restored"],
    })),
  ];
}

/** Implements run restore for the public runtime surface of this module. */
export async function runRestore(
  id: string,
  target: string,
  options: RestoreCommandOptions,
  global: GlobalOptions,
): Promise<RestoreResult> {
  return runWithCacheWrites(() => runRestoreToVersion(id, target, options, global));
}

/** Restore one item, or the governed documents, to a recorded version. */
async function runRestoreToVersion(
  id: string,
  target: string,
  options: RestoreCommandOptions,
  global: GlobalOptions,
): Promise<RestoreResult> {
  const pmRoot = resolvePmRoot(process.cwd(), global.path);
  if (!(await restoresWorkspaceDocuments(pmRoot, id))) await assertInitializedTracker(pmRoot);

  const settings = await readSettings(pmRoot);
  const typeRegistry = resolveItemTypeRegistry(
    settings,
    getActiveExtensionRegistrations(),
  );
  const subject = await resolveRestoreSubject(
    pmRoot,
    id,
    settings,
    typeRegistry.type_to_folder,
  );
  const resolvedId = subject.id;
  if (resolvedId === WORKSPACE_HISTORY_ID) return restoreRecordedWorkspaceDocuments(target, { pmRoot, settings, author: options.author, message: options.message, force: options.force });
  const { raw: historyRawBeforeLock, entries: history } = await readHistorySnapshot(subject.historyPath, resolvedId);
  if (history.length === 0) {
    throw new PmCliError(
      `No history exists for ${resolvedId}; restore is unavailable.`,
      EXIT_CODE.NOT_FOUND,
    );
  }

  const resolvedTarget = ensureReplayTarget(target, history);
  const replayDocument = ensureMaterializedRestoreTarget(
    replayToTarget(history, resolvedTarget.historyIndex),
    resolvedTarget,
  );
  const restoredDocument = withItemText(replayToCanonicalItemDocument(replayDocument, restoreFormat(settings)));

  if (restoredDocument.metadata.id !== resolvedId) {
    throw new PmCliError(
      `Restore target resolved to item ${restoredDocument.metadata.id}, expected ${resolvedId}.`,
      EXIT_CODE.GENERIC_FAILURE,
    );
  }
  const loadedItemBeforeLock = subject.located
    ? await readRestoreItem(subject.located, settings, history)
    : null;
  const currentItemRawBeforeLock = loadedItemBeforeLock?.raw ?? null;

  const author = resolveAuthor(options.author, settings.author_default);
  const lease = await acquireLockLease(
    pmRoot,
    resolvedId,
    settings.locks.ttl_seconds,
    author,
    Boolean(options.force),
    settings.governance.force_required_for_stale_lock,
    settings.locks.wait_ms,
    { waitPolicy: "progress" },
  );
  const releaseLock = lease.release;

  try {
    const { loadedItemUnderLock, existingItemPath } =
      await loadRestoreStateUnderLock({
        pmRoot,
        subject,
        settings,
        typeRegistry,
        historyRawBeforeLock,
        currentItemRawBeforeLock,
        history,
      });
    const itemFormat = "toon";
    const currentState = resolveRestoreCurrentState(
      loadedItemUnderLock,
      history,
    );
    // With no live file (deleted, or a vanished file) the revision readItemRevision reports is the
    // empty tombstone, so judge that, not the reconstructed document restore writes from. An
    // unreadable live file matches no declared revision, so a guard refuses to recover over it.
    if (loadedItemUnderLock?.recovered === true) assertItemRevisionExpectationsOnUnreadable(pmRoot, resolvedId, loadedItemUnderLock.raw);
    assertItemMutationPreconditions(pmRoot, loadedItemUnderLock?.document ?? (EMPTY_CANONICAL_DOCUMENT as unknown as ItemDocument), resolvedId);
    restoredDocument.metadata.pm_format_version = normalizeItemFormatVersion(Math.max(requiredItemFormatVersion(restoredDocument.metadata), requiredItemFormatVersion(currentState.document.metadata)));
    assertTrackerItemFormatGuard(pmRoot, requiredItemFormatVersion(restoredDocument.metadata));
    const ownershipWarnings = collectRestoreOwnershipWarnings({
      document: currentState.document,
      author,
      force: options.force,
      enforcement: settings.governance.ownership_enforcement,
      resolvedId,
    });
    const restoreChangedFields = changedFields(
      currentState.document,
      restoredDocument,
    );
    const workflowPolicy = await enforceWorkflowMutation({
      pmRoot, settings, operation: "restore", author,
      before: currentState.document, after: restoredDocument,
    });
    await runActiveBeforeMutationHooks({
      pm_root: pmRoot,
      operation: "restore",
      before: currentState.document,
      after: restoredDocument,
      changed_fields: restoreChangedFields,
      author,
      sdk: createMutationGuardSdk({
        pmRoot,
        settings,
        typeToFolder: typeRegistry.type_to_folder,
      }),
    });

    const serializedRestore = serializeItemDocument(restoredDocument, {
      format: itemFormat,
      ...restoreFormat(settings),
    });
    /* c8 ignore next -- restored item path typing is exercised in restore integration workflows. */
    const restoredItemPath = getItemPath(
      pmRoot,
      restoredDocument.metadata.type,
      resolvedId,
      itemFormat,
      typeRegistry.type_to_folder,
    );
    assertStoredContentsReadable(resolvedId, restoredItemPath, serializedRestore, { settings, ...restoreFormat(settings), document: restoredDocument });
    // Refuse instead of overwriting a newer write if this lease was taken over.
    const derivedIndexWarnings = await lease.fence(async () => {
      const releaseDerivedIndexLock = await acquireItemMetadataDerivedIndexLock(
        pmRoot,
        author,
      );
      let derivedIndexWarnings: string[];
      try {
        const startedFrom = await readVerifiedItemMetadataGeneration(pmRoot, releaseDerivedIndexLock);
        await writeFileAtomic(restoredItemPath, serializedRestore);
        if (existingItemPath && restoredItemPath !== existingItemPath) {
          await fs.rm(existingItemPath);
        }

        const historyEntry = createHistoryEntry({
          nowIso: nowIso(),
          author,
          op: "restore",
          before: currentState.document,
          after: restoredDocument,
          message: options.message,
          context: restoreHistoryContext({
            ...(workflowPolicy.decisions.length === 0 ? {} : { workflow_policies: workflowPolicy.decisions }),
            ...transactionCompensationHistoryContext(pmRoot, [resolvedId, currentState.document.metadata.id, restoredDocument.metadata.id], "restore"),
          }),
        });
        try {
          await appendHistoryEntry(subject.historyPath, historyEntry);
        } catch (error: unknown) {
          await restorePreviousItemAfterHistoryFailure({
            existingItemPath,
            resolvedOriginalRaw: currentState.originalRaw,
            restoredItemPath,
          });
          throw error;
        }
        derivedIndexWarnings = await publishItemMetadataDerivedIndex({
          pmRoot,
          preferredFormat: settings.item_format,
          typeToFolder: typeRegistry.type_to_folder,
          schema: settings.schema,
          itemPath: restoredItemPath,
          previousItemPath: existingItemPath ?? undefined,
          document: restoredDocument,
        }, startedFrom);
      } finally {
        await releaseDerivedIndexLock();
      }
      return derivedIndexWarnings;
    });
    advanceItemMutationPreconditions(pmRoot, restoredDocument, resolvedId);
    const hookWarnings = await runRestoreWriteHooks({
      restoredItemPath,
      historyPath: subject.historyPath,
      before: currentState.document,
      after: restoredDocument,
    });
    recordAfterCommandAffectedItem({
      id: restoredDocument.metadata.id,
      op: "restore",
      item_type: restoredDocument.metadata.type,
      previous_status: currentState.document.metadata.status,
      status: restoredDocument.metadata.status,
      previous: projectAfterCommandItemSnapshot(
        currentState.document.metadata,
        restoreChangedFields,
      ),
      current: projectAfterCommandItemSnapshot(
        restoredDocument.metadata,
        restoreChangedFields,
      ),
      changed_fields: restoreChangedFields,
    });

    const targetEntry = history[resolvedTarget.historyIndex];
    const offset = historyVersionOffset(history, true);
    return {
      item: restoredDocument.metadata,
      restored_from: {
        kind: resolvedTarget.kind,
        target: resolvedTarget.raw,
        history_index: resolvedTarget.historyIndex + 1,
        version: offset === null ? null : offset + resolvedTarget.historyIndex + 1,
        entry_ts: targetEntry.ts,
        entry_op: targetEntry.op,
      },
      changed_fields: restoreChangedFields,
      warnings: [
        ...workflowPolicy.warnings,
        ...(loadedItemUnderLock?.recovered ? ["restore_unreadable_item_recovered"] : []),
        ...subject.historyPolicyWarnings,
        ...ownershipWarnings,
        ...derivedIndexWarnings,
        ...hookWarnings,
      ],
    };
  } finally {
    await releaseLock();
  }
}

/** Public contract for test only restore command, shared by SDK and presentation-layer consumers. */
export const _testOnlyRestoreCommand = {
  applyHistoryPatch,
  changedFields,
  ensureMaterializedRestoreTarget,
  ensureReplayTarget,
  extractPatchFailureContext,
  replayCurrentDocument,
  replayToTarget,
  resolveRestoreSubject,
};
