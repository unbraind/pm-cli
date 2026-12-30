/**
 * @module sdk/history/workspace-documents
 *
 * Gives `pm history repair _workspace` and `pm restore _workspace` their meaning
 * for the governed documents, such as settings.json (GH-1944).
 */
import { runActiveOnWriteHooks } from "../../core/extensions/index.js";
import { resolveHistoryTarget } from "../../core/history/projection.js";
import { historyVersionOffset } from "../../core/history/version-address.js";
import { adoptWorkspaceDocuments, restoreWorkspaceDocuments } from "../../core/history/workspace-documents.js";
import { WORKSPACE_HISTORY_ID } from "../../core/history/workspace-history.js";
import { parseWorkflowPolicyDocument } from "../../core/policy/workflow-policy.js";
import { MAX_WORKFLOW_POLICY_BYTES } from "../../core/policy/workflow-policy-store.js";
import { readFieldsFromSchemaFile, readStatusesFromSchemaFile, readTypeDefinitionsFromSchemaFile, readWorkflowFromSchemaFile } from "../../core/schema/runtime-schema.js";
import { hasActiveItemRevisionScope } from "../../core/store/item-mutation-precondition.js";
import { parseImprovementLedgerDocument } from "../improvement-ledger-validation.js";
import { expectHashRequiresMutationError } from "../lifecycle/item-revision.js";
import { resolveAuthor } from "../../core/shared/author.js";
import { validateSettings } from "../../core/store/settings-validator.js";
import { clearSettingsReadCache } from "../../core/store/settings-read-cache.js";
import type { PmSettings } from "../../types/index.js";
import type { HistoryRepairResult } from "../history-repair.js";
import type { RestoreResult } from "../lifecycle/restore.js";

/** Tracker, actor and reason of a step on the governed documents. */
interface WorkspaceDocumentsRequest {
  pmRoot: string;
  settings: PmSettings;
  author?: string;
  message?: string;
  force?: boolean;
}

/** Give the core step its actor and the lock limits of the tracker. */
function stepOptions({ pmRoot, settings, author, message, force }: WorkspaceDocumentsRequest) {
  return {
    pmRoot,
    author: resolveAuthor(author, settings.author_default),
    message: message?.trim() ? message : undefined,
    lockTtlSeconds: settings.locks.ttl_seconds,
    lockWaitMs: settings.locks.wait_ms,
    force: force === true,
    forceRequiredForStaleLock: settings.governance.force_required_for_stale_lock,
  };
}

/** The documents whose reader refuses or replaces a malformed one, with that reader's own check. The others are read leniently, as long as they are an object or a list. */
const DOCUMENT_CHECKS: Readonly<Record<string, (value: unknown) => unknown>> = {
  "settings.json": (value) => {
    if (!validateSettings(value).success) throw new TypeError("pm would work with its default settings instead");
  },
  "schema/policies.json": parseWorkflowPolicyDocument,
  "improvement-ledger.json": (value) => parseImprovementLedgerDocument(JSON.stringify(value)),
  "assurance.json": async (value) => (await import("../governance/assurance.js")).validateAssuranceDocument(value as never),
};

/** The schema files, whose reader ignores one without its list. */
const SCHEMA_READERS: Readonly<Record<string, (value: unknown) => unknown>> = {
  "schema/types.json": readTypeDefinitionsFromSchemaFile,
  "schema/statuses.json": readStatusesFromSchemaFile,
  "schema/fields.json": readFieldsFromSchemaFile,
  "schema/workflows.json": readWorkflowFromSchemaFile,
};

/** Whether the reader of a document accepts the value, and the size it has on disk. */
async function isUsable(documentPath: string, value: unknown, byteLength: number): Promise<boolean> {
  try {
    if (typeof value !== "object" || value === null || (documentPath === "schema/policies.json" && byteLength > MAX_WORKFLOW_POLICY_BYTES)) return false;
    if (Object.hasOwn(SCHEMA_READERS, documentPath)) return SCHEMA_READERS[documentPath]!(value) !== undefined;
    const template = /^templates\/([^/]+)\.json$/u.exec(documentPath)?.[1];
    if (template !== undefined) (await import("../templates.js")).parseStoredTemplateDocument(JSON.stringify(value), template);
    await DOCUMENT_CHECKS[documentPath]?.(value);
    return true;
  } catch {
    return false;
  }
}

/** Refuse a revision guard: these steps write documents, and an item hash describes none of them. */
export function assertNoWorkspaceRevisionGuard(pmRoot: string, action: string): void {
  if (hasActiveItemRevisionScope(pmRoot)) throw expectHashRequiresMutationError(`${action} ${WORKSPACE_HISTORY_ID}`);
}

/** Complete a repair of the workspace stream: the documents changed outside pm become its latest state. */
export async function repairWorkspaceDocuments(result: HistoryRepairResult, request: WorkspaceDocumentsRequest): Promise<HistoryRepairResult> {
  // A preview cannot compare the documents with a chain that only the repair makes readable.
  if (result.dry_run && result.history.chain_drift_before) {
    return { ...result, warnings: [...result.warnings, "history_workspace_documents_unchecked_until_chain_repair"].sort() };
  }
  const receipt = await adoptWorkspaceDocuments({ ...stepOptions(request), dryRun: result.dry_run, isUsable });
  const adopted = receipt.documents.length > 0;
  return {
    ...result,
    changed: result.changed || adopted,
    history: { ...result.history, audit_entry_added: result.history.audit_entry_added || adopted },
    workspace_documents: receipt,
    warnings: [
      ...result.warnings.filter((warning) => !adopted || warning !== "history_repair_no_changes"),
      ...receipt.missing.map((documentPath) => `history_workspace_document_missing:${documentPath}`),
      ...receipt.unusable.map((documentPath) => `history_workspace_document_unusable:${documentPath}`),
    ].sort(),
  };
}

/** Write the governed documents of one recorded version back; no item is involved. */
export async function restoreRecordedWorkspaceDocuments(target: string, request: WorkspaceDocumentsRequest): Promise<RestoreResult> {
  assertNoWorkspaceRevisionGuard(request.pmRoot, "restore");
  const { changes, filePaths, document, entries, target: { kind, raw, historyIndex } } = await restoreWorkspaceDocuments({
    ...stepOptions(request),
    selectTarget: (history) => resolveHistoryTarget(target, history, { errorSubject: "restore", allowFutureTimestamp: true }),
  });
  clearSettingsReadCache(request.pmRoot);
  const warnings: string[] = [];
  for (const path of filePaths) warnings.push(...(await runActiveOnWriteHooks({ path, scope: "project", op: "restore" })));
  const { documents: _documents, ...item } = document.metadata as typeof document.metadata & { documents?: unknown };
  const entry = entries[historyIndex]!;
  const offset = historyVersionOffset(entries, true);
  return {
    item,
    restored_from: { kind, target: raw, history_index: historyIndex + 1, version: offset === null ? null : offset + historyIndex + 1, entry_ts: entry.ts, entry_op: entry.op },
    changed_fields: changes.map(({ document_path }) => document_path),
    workspace_documents: changes,
    warnings,
  };
}
