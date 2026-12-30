/**
 * @module core/history/history-rewrite
 *
 * Implements append-only history and replay behavior for History Rewrite.
 */
import fs from "node:fs/promises";
import { readFileIfExists, writeFileAtomic } from "../fs/fs-utils.js";
import type { ItemTypeRegistry } from "../item/type-registry.js";
import { acquireLock } from "../lock/lock.js";
import { EMPTY_CANONICAL_DOCUMENT, EXIT_CODE } from "../shared/constants.js";
import { PmCliError } from "../shared/errors.js";
import { locateItem, readLocatedItem } from "../store/item-store.js";
import { advanceItemMutationPreconditions, assertItemMutationPreconditions, hasActiveItemRevisionScope } from "../store/item-mutation-precondition.js";
import { resolveGovernanceKnobs } from "../store/settings.js";
import type { ItemDocument, PmSettings } from "../../types/index.js";
import { invalidateHistoryDriftCacheForPath } from "./drift-cache.js";
import { WORKSPACE_HISTORY_ID, WORKSPACE_HISTORY_LOCK } from "./workspace-history.js";
import { redactOptionalIdentityCredentials } from "../shared/url-credentials.js";

type LoadedItem = Awaited<ReturnType<typeof readLocatedItem>> & {
  /** Whether the document was reconstructed while preserving unreadable source bytes. */
  recovered?: boolean;
};
type HistoryRawWriter = (filePath: string, content: string | Uint8Array) => Promise<void>;

/** Documents the history rewrite subject payload exchanged by command, SDK, and package integrations. */
export interface HistoryRewriteSubject {
  /** Stable identifier used to reference this record across commands and storage. */
  id: string;
  /** Filesystem path used for history resolution. */
  historyPath: string;
}

/** Documents the history rewrite ownership params payload exchanged by command, SDK, and package integrations. */
export interface HistoryRewriteOwnershipParams {
  /** Value that configures or reports item document for this contract. */
  itemDocument: ItemDocument | null;
  /** Value that configures or reports subject id for this contract. */
  subjectId: string;
  /** Value that configures or reports author for this contract. */
  author: string;
  /** Value that configures or reports force for this contract. */
  force: boolean | undefined;
  /** Value that configures or reports settings for this contract. */
  settings: PmSettings;
}

/** Apply ownership_enforcement governance to a history-rewriting operation. Returns the warning(s) the caller should append (empty when no conflict or strict-throws). Throws PmCliError(CONFLICT) in strict mode when the assignee conflicts and --force is not set. */
export function checkHistoryRewriteOwnership(
  params: HistoryRewriteOwnershipParams,
): string[] {
  // --force overrides ownership before the owner is read, so no owner value can fail the override.
  if (!params.itemDocument || params.force) return [];
  // Compared exactly, echoed only in redacted form (GH-1707).
  const stored = params.itemDocument.metadata?.assignee?.trim();
  if (!stored || stored === params.author) return [];
  const assigned = redactOptionalIdentityCredentials(stored);

  const governance = resolveGovernanceKnobs(params.settings);
  if (governance.ownership_enforcement === "strict") {
    throw new PmCliError(
      `Item ${params.subjectId} is assigned to ${assigned}. Use --force to override.`,
      EXIT_CODE.CONFLICT,
    );
  }
  if (governance.ownership_enforcement === "warn") {
    return [
      `ownership_warning:assignee_conflict:${params.subjectId}:${assigned}`,
    ];
  }
  return [];
}

/** Documents the verify history rewrite drift params payload exchanged by command, SDK, and package integrations. */
export interface VerifyHistoryRewriteDriftParams {
  /** Value that configures or reports pm root for this contract. */
  pmRoot: string;
  /** Value that configures or reports subject for this contract. */
  subject: HistoryRewriteSubject;
  /** Value that configures or reports settings for this contract. */
  settings: PmSettings;
  /** Value that configures or reports type registry for this contract. */
  typeRegistry: ItemTypeRegistry;
  /** Value that configures or reports history raw before lock for this contract. */
  historyRawBeforeLock: string | null;
  /** Value that configures or reports current item raw before lock for this contract. */
  currentItemRawBeforeLock: string | null;
  /** Short operation name used in the conflict message (e.g. "history-redact"). */
  operation: string;
  /** Optional recovery reader retaining exact unreadable item bytes and a verified reconstructed document. */
  readItem?: (located: NonNullable<Awaited<ReturnType<typeof locateItem>>>) => Promise<LoadedItem>;
}

/** Documents the verified history rewrite state payload exchanged by command, SDK, and package integrations. */
export interface VerifiedHistoryRewriteState {
  /** Value that configures or reports history raw under lock for this contract. */
  historyRawUnderLock: string | null;
  /** Value that configures or reports located under lock for this contract. */
  locatedUnderLock: Awaited<ReturnType<typeof locateItem>>;
  /** Value that configures or reports loaded item under lock for this contract. */
  loadedItemUnderLock: LoadedItem | null;
}

/**
 * When a peer changed the subject while this operation waited for its lock and
 * the caller declared an expected revision, refuse with the typed
 * item_revision_conflict (both revisions plus change evidence) instead of the
 * generic drift conflict. A matching revision, or an unreadable item, leaves the
 * drift refusal to the caller.
 */
async function assertDeclaredRevisionOnDrift(params: VerifyHistoryRewriteDriftParams): Promise<void> {
  // Bindings use the embedded id and the subject id is the probe spelling; the assertion matches either.
  if (!hasActiveItemRevisionScope(params.pmRoot)) return;
  const located = await locateItem(params.pmRoot, params.subject.id, params.settings.id_prefix, params.settings.item_format, params.typeRegistry.type_to_folder);
  const document = located === null
    ? (EMPTY_CANONICAL_DOCUMENT as unknown as ItemDocument)
    : (await readLocatedItem(located, { schema: params.settings.schema }).catch(() => null))?.document;
  if (document !== undefined) assertItemMutationPreconditions(params.pmRoot, document, params.subject.id);
}

/** The lock every writer of a stream holds; a change of settings.json appends to its stream under a lock of its own. */
export function historySubjectLock(subjectId: string): string {
  return subjectId === WORKSPACE_HISTORY_ID ? WORKSPACE_HISTORY_LOCK : subjectId;
}

/** Find the item of a stream; that of the governed documents belongs to none, whatever item bears its name. */
export async function locateHistorySubjectItem({ pmRoot, subject, settings, typeRegistry }: Pick<VerifyHistoryRewriteDriftParams, "pmRoot" | "subject" | "settings" | "typeRegistry">) {
  return subject.id === WORKSPACE_HISTORY_ID ? null : locateItem(pmRoot, subject.id, settings.id_prefix, settings.item_format, typeRegistry.type_to_folder);
}

/** Re-read the history stream and the located item document under the acquired lock and compare both with the pre-lock raw snapshots. Throws PmCliError(CONFLICT) if either diverged while waiting for the lock so the caller surfaces an actionable retry. */
export async function verifyHistoryRewriteNoDrift(
  params: VerifyHistoryRewriteDriftParams,
): Promise<VerifiedHistoryRewriteState> {
  const historyRawUnderLock = await readFileIfExists(
    params.subject.historyPath,
  );
  if (historyRawUnderLock !== params.historyRawBeforeLock) {
    await assertDeclaredRevisionOnDrift(params);
    throw new PmCliError(
      `History for ${params.subject.id} changed while waiting for lock; retry ${params.operation}.`,
      EXIT_CODE.CONFLICT,
    );
  }
  const locatedUnderLock = await locateHistorySubjectItem(params);
  const loadedItemUnderLock = locatedUnderLock
    ? params.readItem
      ? await params.readItem(locatedUnderLock)
      : await readLocatedItem(locatedUnderLock, {
          schema: params.settings.schema,
        })
    : null;
  if (
    (loadedItemUnderLock?.raw ?? null) !==
    (params.currentItemRawBeforeLock ?? null)
  ) {
    await assertDeclaredRevisionOnDrift(params);
    throw new PmCliError(
      `Item ${params.subject.id} changed while waiting for lock; retry ${params.operation}.`,
      EXIT_CODE.CONFLICT,
    );
  }
  return { historyRawUnderLock, locatedUnderLock, loadedItemUnderLock };
}

/** Documents the execute history rewrite params payload exchanged by command, SDK, and package integrations. */
export interface ExecuteHistoryRewriteParams {
  /** Value that configures or reports pm root for this contract. */
  pmRoot: string;
  /** Value that configures or reports subject for this contract. */
  subject: HistoryRewriteSubject;
  /** Value that configures or reports settings for this contract. */
  settings: PmSettings;
  /** Value that configures or reports type registry for this contract. */
  typeRegistry: ItemTypeRegistry;
  /** Value that configures or reports history raw before lock for this contract. */
  historyRawBeforeLock: string | null;
  /** Value that configures or reports current item raw before lock for this contract. */
  currentItemRawBeforeLock: string | null;
  /** Short operation name used in conflict guidance (e.g. "history-redact"). */
  operation: string;
  /** Value that configures or reports author for this contract. */
  author: string;
  /** Value that configures or reports force for this contract. */
  force: boolean | undefined;
  /** Value that configures or reports item document for this contract. */
  itemDocument: ItemDocument | null;
  /** Value that configures or reports apply rewrite for this contract. */
  applyRewrite: (verified: VerifiedHistoryRewriteState) => Promise<void>;
  /** Value that configures or reports apply post rewrite for this contract. */
  applyPostRewrite?: (
    verified: VerifiedHistoryRewriteState,
  ) => Promise<string[]>;
}

/** Writes the rewritten history stream and restores the under-lock snapshot on failure. */
export async function writeHistoryRawWithRollback(params: {
  historyPath: string;
  nextHistoryRaw: string;
  historyRawUnderLock: string | Uint8Array | null;
  writeHistoryRaw?: HistoryRawWriter;
}): Promise<void> {
  const writeHistoryRaw = params.writeHistoryRaw ?? writeFileAtomic;
  try {
    await writeHistoryRaw(params.historyPath, params.nextHistoryRaw);
    await invalidateHistoryDriftCacheForPath(params.historyPath);
  } catch (error) {
    try {
      if (params.historyRawUnderLock === null) {
        await fs.rm(params.historyPath, { force: true });
      } else {
        await writeHistoryRaw(params.historyPath, params.historyRawUnderLock);
      }
      await invalidateHistoryDriftCacheForPath(params.historyPath);
    } catch (rollbackError) {
      throw new AggregateError(
        [error, rollbackError],
        `History rewrite failed and rollback also failed: ${String(error)}`,
      );
    }
    throw error;
  }
}

/** Shared lock/verify/ownership orchestration for history-rewrite commands. Callers provide the operation-specific write/rollback logic and optional post-write hook execution while this helper enforces the common governance + lock sequencing contract. */
export async function executeHistoryRewrite(
  params: ExecuteHistoryRewriteParams,
): Promise<string[]> {
  const warnings = [
    ...checkHistoryRewriteOwnership({
      itemDocument: params.itemDocument,
      subjectId: params.subject.id,
      author: params.author,
      force: params.force,
      settings: params.settings,
    }),
  ];
  const releaseLock = await acquireLock(
    params.pmRoot,
    historySubjectLock(params.subject.id),
    params.settings.locks.ttl_seconds,
    params.author,
    Boolean(params.force),
    params.settings.governance.force_required_for_stale_lock,
    params.settings.locks.wait_ms,
  );
  try {
    const verified = await verifyHistoryRewriteNoDrift({
      pmRoot: params.pmRoot,
      subject: params.subject,
      settings: params.settings,
      typeRegistry: params.typeRegistry,
      historyRawBeforeLock: params.historyRawBeforeLock,
      currentItemRawBeforeLock: params.currentItemRawBeforeLock,
      operation: params.operation,
    });
    // pm-gh1576: history maintenance honours a declared revision; a deleted item is judged as its tombstone.
    const tombstone = EMPTY_CANONICAL_DOCUMENT as unknown as ItemDocument;
    assertItemMutationPreconditions(params.pmRoot, verified.loadedItemUnderLock?.document ?? tombstone, params.subject.id);
    await params.applyRewrite(verified);
    // Re-read only for a declared revision: a recovered (unparseable) item stays rewritable without one.
    if (hasActiveItemRevisionScope(params.pmRoot)) {
      // Re-locate: a rewrite may move the item (legacy Markdown to TOON, or a type folder change).
      const relocated = await locateHistorySubjectItem(params);
      const rewritten = relocated === null
        ? tombstone
        : (await readLocatedItem(relocated, { schema: params.settings.schema })).document;
      advanceItemMutationPreconditions(params.pmRoot, rewritten, params.subject.id);
    }
    if (params.applyPostRewrite) {
      warnings.push(...(await params.applyPostRewrite(verified)));
    }
    return warnings;
  } finally {
    await releaseLock();
  }
}
