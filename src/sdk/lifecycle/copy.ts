/**
 * @module sdk/lifecycle/copy
 *
 * Implements the SDK-owned copy lifecycle operation shared by every surface.
 */
import { withItemText } from "../../core/item/item-format.js";
import { isTerminalStatus } from "../../core/item/status.js";
import { schemaStoresDuplicateMark } from "./duplicate-mark.js";
import { clearTerminalEvidence, readReturningState, returnPlanMode } from "./terminal-evidence.js";
import { assertInitializedTracker } from "../environment/tracker-preflight.js";
import {
  removeFileIfExists,
  writeFileAtomic,
  appendHistoryEntry,
  createHistoryEntry,
  generateItemId,
  canonicalDocument,
  serializeItemDocument,
  acquireLockLease,
  getActiveExtensionRegistrations,
  projectAfterCommandItemSnapshot,
  recordAfterCommandAffectedItem,
  runActiveOnWriteHooks,
  runActiveBeforeMutationHooks,
  createMutationGuardSdk,
  collectRegisteredItemFieldNames,
  resolveRuntimeStatusRegistry,
  EXIT_CODE,
  ITEM_METADATA_KEY_ORDER,
  type GlobalOptions,
  nowIso,
  PmCliError,
  resolveItemTypeRegistry,
  buildItemNotFoundError,
  locateItem,
  readLocatedItem,
  getHistoryPath,
  getItemPath,
  resolvePmRoot,
  readSettings,
  resolveAuthor,
} from "../runtime-primitives.js";
import {
  evaluateSimilarityGovernance,
  similarityAdvisoryWarnings,
  type SimilarityAdvisory,
} from "../similarity.js";
import {
  acquireItemMetadataDerivedIndexLock,
  publishItemMetadataDerivedIndex,
  readVerifiedItemMetadataGeneration,
} from "../item-metadata-index.js";
import { enforceWorkflowMutation } from "../../core/policy/workflow-policy-store.js";
import type { ItemDocument, ItemMetadata, PmSettings } from "../../types/index.js";

/** Documents the copy options payload exchanged by command, SDK, and package integrations. */
export interface CopyOptions {
  /** Value that configures or reports title for this contract. */
  title?: string;
  /** Value that configures or reports author for this contract. */
  author?: string;
  /** Human-readable explanation suitable for logs and agent-facing output. */
  message?: string;
  /** Explicitly permit a likely duplicate when strict governance is enabled. */
  allowDuplicate?: boolean;
}

/** Documents the copy result payload exchanged by command, SDK, and package integrations. */
export interface CopyResult {
  /** Value that configures or reports source id for this contract. */
  source_id: string;
  /** Value that configures or reports item for this contract. */
  item: ItemMetadata;
  /** Value that configures or reports changed fields for this contract. */
  changed_fields: string[];
  /** Value that configures or reports warnings for this contract. */
  warnings: string[];
  /** Likely existing items found before the mutation committed. */
  similarity_advisory?: SimilarityAdvisory;
}

function buildChangedFields(
  itemMetadata: ItemMetadata,
  body: string,
): string[] {
  const changed = [
    ...new Set([
      ...ITEM_METADATA_KEY_ORDER.filter(
        (key) => itemMetadata[key] !== undefined,
      ),
      ...Object.keys(itemMetadata).filter(
        (key) => itemMetadata[key] !== undefined,
      ),
      ...(body.length > 0 ? ["body"] : []),
    ]),
  ];
  return changed.sort((left, right) => left.localeCompare(right));
}

function buildCopyMessage(
  sourceId: string,
  message: string | undefined,
): string {
  const suffix = `copied_from=${sourceId}`;
  if (!message) {
    return suffix;
  }
  const trimmed = message.trim();
  return trimmed.length > 0 ? `${trimmed} | ${suffix}` : suffix;
}

/** Make the copy new work: how its source ended is not part of it, what the source held before that is. */
async function dropEndOfSource(copied: ItemMetadata, move: Parameters<typeof readReturningState>[0], schema: PmSettings["schema"]): Promise<void> {
  const returned = await readReturningState(move);
  if (isTerminalStatus(move.from, move.statusRegistry)) clearTerminalEvidence(copied, [], returned);
  // A plan can be final while its item is active, and its copy is a new plan all the same.
  returnPlanMode(copied, [], returned?.planMode);
  if (!schemaStoresDuplicateMark(schema)) delete copied.duplicate_of;
  for (const key of ["closed_at", "completed_at", "close_reason", "test_runs"] as const) delete copied[key];
}

/** Implements run copy for the public runtime surface of this module. */
export async function runCopy(
  sourceId: string,
  options: CopyOptions,
  global: GlobalOptions,
): Promise<CopyResult> {
  const pmRoot = resolvePmRoot(process.cwd(), global.path);
  await assertInitializedTracker(pmRoot);

  const settings = await readSettings(pmRoot);
  const typeRegistry = resolveItemTypeRegistry(
    settings,
    getActiveExtensionRegistrations(),
  );
  const located = await locateItem(
    pmRoot,
    sourceId,
    settings.id_prefix,
    settings.item_format,
    typeRegistry.type_to_folder,
  );
  if (!located) {
    throw await buildItemNotFoundError(
      pmRoot,
      sourceId,
      settings.id_prefix,
      typeRegistry.type_to_folder,
    );
  }
  const sourceLoaded = await readLocatedItem(located, {
    schema: settings.schema,
  });
  const sourceMetadata = sourceLoaded.document.metadata;
  const copiedAt = nowIso();
  const author = resolveAuthor(options.author, settings.author_default);
  const newId = await generateItemId(pmRoot, settings.id_prefix, {
    tokenLength: settings.ids.token_length,
    typeToFolder: typeRegistry.type_to_folder,
    probeExisting: false,
  });
  const statusRegistry = resolveRuntimeStatusRegistry(settings.schema);
  const titleOverride = options.title?.trim();
  if (titleOverride !== undefined && titleOverride.length === 0) {
    throw new PmCliError("Copy --title must not be empty", EXIT_CODE.USAGE);
  }

  const copiedMetadata: ItemMetadata = {
    ...(sourceMetadata as Record<string, unknown>),
    id: newId,
    title: titleOverride ?? sourceMetadata.title,
    status: statusRegistry.open_status,
    created_at: copiedAt,
    updated_at: copiedAt,
  } as ItemMetadata;
  await dropEndOfSource(copiedMetadata, { pmRoot, id: located.id, from: sourceMetadata.status, to: copiedMetadata.status, statusRegistry }, settings.schema);

  const extensionFieldNames = collectRegisteredItemFieldNames(
    getActiveExtensionRegistrations(),
  );
  const copiedDocument = canonicalDocument(
    withItemText({
      metadata: copiedMetadata,
      body: sourceLoaded.document.body,
    }),
    {
      schema: settings.schema,
      extensionFieldNames,
    },
  );
  const similarityAdvisory = await evaluateSimilarityGovernance(
    {
      title: copiedDocument.metadata.title,
      description: copiedDocument.metadata.description,
      body: copiedDocument.body,
      excludeIds: [located.id],
    },
    {
      pmRoot,
      mode:
        settings.governance.duplicate_detection_mode === "strict" &&
        options.allowDuplicate !== true
          ? "off"
          : settings.governance.duplicate_detection_mode,
      threshold: settings.governance.duplicate_detection_threshold,
      limit: settings.governance.duplicate_detection_limit,
      allowDuplicate: options.allowDuplicate,
    },
  );
  const changedFields = buildChangedFields(
    copiedDocument.metadata,
    copiedDocument.body,
  );
  const itemPath = getItemPath(
    pmRoot,
    copiedDocument.metadata.type,
    newId,
    settings.item_format,
    typeRegistry.type_to_folder,
  );
  const historyPath = getHistoryPath(pmRoot, newId);
  const lease = await acquireLockLease(
    pmRoot,
    newId,
    settings.locks.ttl_seconds,
    author,
    false,
    settings.governance.force_required_for_stale_lock,
    settings.locks.wait_ms,
  );
  const beforeDocument: ItemDocument = {
    metadata: {} as ItemMetadata,
    body: "",
  };

  let hookWarnings: string[];
  let derivedIndexWarnings: string[];
  let workflowWarnings: string[];
  try {
    const releaseDerivedIndexLock = await acquireItemMetadataDerivedIndexLock(
      pmRoot,
      author,
      {
        required:
          settings.governance.duplicate_detection_mode === "strict" &&
          options.allowDuplicate !== true,
      },
    );
    try {
      if (
        settings.governance.duplicate_detection_mode === "strict" &&
        options.allowDuplicate !== true
      ) {
        await evaluateSimilarityGovernance(
          {
            title: copiedDocument.metadata.title,
            description: copiedDocument.metadata.description,
            body: copiedDocument.body,
            excludeIds: [located.id],
          },
          {
            pmRoot,
            mode: "strict",
            threshold: settings.governance.duplicate_detection_threshold,
            limit: settings.governance.duplicate_detection_limit,
            allowDuplicate: false,
          },
        );
      }
      const collision = await locateItem(
        pmRoot,
        newId,
        settings.id_prefix,
        settings.item_format,
        typeRegistry.type_to_folder,
      );
      if (collision) {
        throw new PmCliError(
          `Cannot copy to ${newId}: an item with that id already exists at ${collision.itemPath}. Retry the copy to allocate a new id.`,
          EXIT_CODE.CONFLICT,
          {
            code: "item_id_collision",
            why: `Allocated id ${newId} already exists at ${collision.itemPath}.`,
            recovery: {
              suggested_retry: `pm copy ${located.id}`,
            },
          },
        );
      }
      // A copy is a create: workflow policies judge it exactly as they judge create (pm-womkyw).
      const workflowPolicy = await enforceWorkflowMutation({
        pmRoot, settings, operation: "create", author, before: null, after: copiedDocument,
      });
      workflowWarnings = workflowPolicy.warnings;
      // The guards judge it with the copier's actor (GH-1719).
      await runActiveBeforeMutationHooks({
        pm_root: pmRoot,
        operation: "create",
        before: null,
        after: copiedDocument,
        changed_fields: changedFields,
        author,
        sdk: createMutationGuardSdk({ pmRoot, settings, typeToFolder: typeRegistry.type_to_folder }),
      });
      const startedFrom = await readVerifiedItemMetadataGeneration(pmRoot, releaseDerivedIndexLock);
      // Policies and guards may outlast the lock TTL: a lease taken over meanwhile refuses instead of overwriting.
      await lease.fence(async () => {
        await writeFileAtomic(
          itemPath,
          serializeItemDocument(copiedDocument, {
            format: settings.item_format,
            schema: settings.schema,
            extensionFieldNames,
          }),
        );
        try {
          const historyEntry = createHistoryEntry({
            nowIso: copiedAt,
            author,
            op: "create",
            before: beforeDocument,
            after: copiedDocument,
            message: buildCopyMessage(located.id, options.message),
            context: workflowPolicy.decisions.length === 0 ? undefined : { workflow_policies: workflowPolicy.decisions },
          });
          await appendHistoryEntry(historyPath, historyEntry);
        } catch (error: unknown) {
          await removeFileIfExists(itemPath);
          throw error;
        }
      });
      derivedIndexWarnings = await publishItemMetadataDerivedIndex({
        pmRoot,
        preferredFormat: settings.item_format,
        typeToFolder: typeRegistry.type_to_folder,
        schema: settings.schema,
        itemPath,
        document: copiedDocument,
      }, startedFrom);
    } finally {
      await releaseDerivedIndexLock();
    }

    hookWarnings = [
      ...(await runActiveOnWriteHooks({
        path: itemPath,
        scope: "project",
        op: "create",
        item_id: copiedDocument.metadata.id,
        item_type: copiedDocument.metadata.type,
        before: beforeDocument,
        after: copiedDocument,
        changed_fields: changedFields,
      })),
      ...(await runActiveOnWriteHooks({
        path: historyPath,
        scope: "project",
        op: "create:history",
        item_id: copiedDocument.metadata.id,
        item_type: copiedDocument.metadata.type,
        before: beforeDocument,
        after: copiedDocument,
        changed_fields: changedFields,
      })),
    ];
    recordAfterCommandAffectedItem({
      id: copiedDocument.metadata.id,
      op: "create",
      item_type: copiedDocument.metadata.type,
      status: copiedDocument.metadata.status,
      current: projectAfterCommandItemSnapshot(
        copiedDocument.metadata,
        changedFields,
      ),
      changed_fields: changedFields,
    });
  } finally {
    await lease.release();
  }

  return {
    source_id: located.id,
    item: structuredClone(copiedDocument.metadata),
    changed_fields: changedFields,
    warnings: [
      ...similarityAdvisoryWarnings(similarityAdvisory),
      ...workflowWarnings,
      ...derivedIndexWarnings,
      ...hookWarnings,
    ],
    ...(similarityAdvisory === undefined
      ? {}
      : { similarity_advisory: similarityAdvisory }),
  };
}
