/**
 * @module core/history/workspace-documents
 *
 * Settles a governed workspace document that was changed outside pm: takes the
 * document on disk into the history, or writes a recorded one back (GH-1944).
 */
import fs from "node:fs/promises";
import path from "node:path";
import jsonPatch from "fast-json-patch";
import { writeFileAtomic } from "../fs/fs-utils.js";
import { acquireLock } from "../lock/lock.js";
import { stableStringify } from "../shared/serialization.js";
import { nowIso } from "../shared/time.js";
import type { HistoryEntry, ItemDocument } from "../../types.js";
import { appendHistoryEntry, createHistoryEntry } from "./history.js";
import { replayVerifiedPrefix } from "./projection.js";
import { replayToItemDocument } from "./replay.js";
import { getWorkspaceHistoryPath, readVerifiedWorkspaceState, resolveGovernedDocumentPath, WORKSPACE_HISTORY_LOCK, workspaceDocument, workspaceDocuments, type VerifiedWorkspaceState } from "./workspace-history.js";

/** One governed document that differs from the state it is compared with. */
export interface WorkspaceDocumentChange {
  /** Path of the document below the tracker root. */
  document_path: string;
  /** JSON Pointers of the values that differ, without the values themselves; the empty one is the whole document. */
  changed_paths: string[];
}

/** What a step on the governed documents did or, as a preview, would do. */
export interface WorkspaceDocumentsReceipt {
  /** Documents the step takes into the history or writes back. */
  documents: WorkspaceDocumentChange[];
  /** Recorded documents that no longer exist on disk. */
  missing: string[];
  /** Documents the step does not take over because they cannot be used as they are. */
  unusable: string[];
}

/** Whether pm can work with a document of this value and size. */
export type DocumentCheck = (documentPath: string, value: unknown, byteLength: number) => Promise<boolean>;

/** Who changes the governed documents, and how long to wait for other writers. */
export interface WorkspaceDocumentsOptions {
  /** Tracker root containing the workspace history stream. */
  pmRoot: string;
  /** Attributable mutation actor. */
  author: string;
  /** Human-readable reason kept in the history. */
  message?: string;
  /** Lock time-to-live in seconds. */
  lockTtlSeconds: number;
  /** Maximum lock wait in milliseconds. */
  lockWaitMs: number;
  /** Whether the caller takes over a lock that somebody left behind. */
  force: boolean;
  /** Whether the tracker lets only an explicit override take a stale lock of its schema. */
  forceRequiredForStaleLock: boolean;
}

/** Name the values that differ between two states of a document. */
function documentChange(documentPath: string, before: unknown, after: unknown): WorkspaceDocumentChange {
  const paths = jsonPatch.compare({ document: before }, { document: after }).map((operation) => operation.path.slice("/document".length));
  return { document_path: documentPath, changed_paths: [...new Set(paths)].sort() };
}

/**
 * The locks of the commands that read a governed document and write it back, in
 * the order they take them: pm schema and pm profile hold theirs around both, and
 * the write itself takes the one of the stream.
 */
const SCHEMA_LOCKS = ["schema-types", "schema-statuses", "schema-fields"];

/** Run one step on the verified stream while no other writer of a governed document can act. */
async function withWorkspaceState<Result>(options: WorkspaceDocumentsOptions, step: (state: VerifiedWorkspaceState) => Promise<Result>): Promise<Result> {
  const releases: Array<() => Promise<void>> = [];
  try {
    const take = async (lock: string, forceRequired: boolean) => releases.push(await acquireLock(options.pmRoot, lock, options.lockTtlSeconds, options.author, options.force, forceRequired, options.lockWaitMs));
    for (const lock of SCHEMA_LOCKS) await take(lock, options.forceRequiredForStaleLock);
    await take(WORKSPACE_HISTORY_LOCK, false);
    return await step(await readVerifiedWorkspaceState(options.pmRoot));
  } finally {
    for (const release of releases.reverse()) await release();
  }
}

/** Compare every recorded document with the one on disk. */
async function compareWithDisk(pmRoot: string, recorded: Record<string, unknown>, isUsable: DocumentCheck) {
  const receipt: WorkspaceDocumentsReceipt = { documents: [], missing: [], unusable: [] };
  const values: Record<string, unknown> = {};
  for (const documentPath of Object.keys(recorded).sort()) {
    try {
      const bytes = await readBytesIfExists(resolveGovernedDocumentPath(pmRoot, `${pmRoot}/${documentPath}`).absolutePath);
      if (bytes === null) {
        receipt.missing.push(documentPath);
        continue;
      }
      // Bytes that are no UTF-8 would enter the history as replacement characters, and a byte order mark stays in the file, where no reader takes it.
      const value = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)) as unknown;
      if (stableStringify(value) === stableStringify(recorded[documentPath])) continue;
      if (!(await isUsable(documentPath, value, bytes.byteLength))) {
        receipt.unusable.push(documentPath);
        continue;
      }
      values[documentPath] = value;
      receipt.documents.push(documentChange(documentPath, recorded[documentPath], value));
    } catch {
      receipt.unusable.push(documentPath);
    }
  }
  return { receipt, values };
}

/**
 * Take the documents on disk into the history as one audited event. The stream
 * is never rewritten: its latest state is the before-state of the event.
 */
export async function adoptWorkspaceDocuments(options: WorkspaceDocumentsOptions & {
  /** Report the difference without recording it. */
  dryRun: boolean;
  /** Whether pm can work with a document; one it cannot use is reported, not taken over. */
  isUsable: DocumentCheck;
}): Promise<WorkspaceDocumentsReceipt> {
  if (options.dryRun) return (await compareWithDisk(options.pmRoot, (await readVerifiedWorkspaceState(options.pmRoot)).documents, options.isUsable)).receipt;
  return withWorkspaceState(options, async ({ document, documents }) => {
    const { receipt, values } = await compareWithDisk(options.pmRoot, documents, options.isUsable);
    if (receipt.documents.length === 0) return receipt;
    await appendHistoryEntry(getWorkspaceHistoryPath(options.pmRoot), createHistoryEntry({
      nowIso: nowIso(),
      author: options.author,
      op: "history_repair",
      before: document,
      after: workspaceDocument({ ...documents, ...values }, document.metadata.created_at!),
      message: options.message ?? `Took over ${receipt.documents.map(({ document_path }) => document_path).join(", ")} as changed outside pm.`,
      context: { reason: "out_of_band_workspace_state_reconciliation", document_paths: receipt.documents.map(({ document_path }) => document_path) },
    }));
    return receipt;
  });
}

/**
 * Write the documents of one recorded version back and record that as a new
 * event. A document the version does not know yet stays as it is. A failed
 * step puts every file back. The version is chosen in the stream read under the
 * lock, so a compaction in between cannot shift it.
 */
export async function restoreWorkspaceDocuments<Target extends { historyIndex: number }>(options: WorkspaceDocumentsOptions & {
  /** Choose the event of the stream whose state is restored. */
  selectTarget: (entries: HistoryEntry[]) => Target;
}): Promise<{ changes: WorkspaceDocumentChange[]; filePaths: string[]; document: ItemDocument; entries: HistoryEntry[]; target: Target }> {
  return withWorkspaceState(options, async ({ entries, document, documents }) => {
    const target = options.selectTarget(entries);
    const recorded = workspaceDocuments(replayToItemDocument(replayVerifiedPrefix(entries, target.historyIndex)));
    const changes: WorkspaceDocumentChange[] = [];
    const written: Array<{ filePath: string; before: Buffer | null }> = [];
    try {
      for (const documentPath of Object.keys(recorded).sort()) {
        const { absolutePath } = resolveGovernedDocumentPath(options.pmRoot, `${options.pmRoot}/${documentPath}`);
        // The bytes, not the text: a failed step puts back exactly what was there.
        const before = await readBytesIfExists(absolutePath);
        const current = parsedOrUndefined(before?.toString("utf8") ?? null);
        const isOnDisk = current !== undefined && stableStringify(current) === stableStringify(recorded[documentPath]);
        if (isOnDisk && stableStringify(documents[documentPath]) === stableStringify(recorded[documentPath])) continue;
        // An edit can have put the version back already; then only the history lacks it.
        changes.push(documentChange(documentPath, isOnDisk ? documents[documentPath] : (current ?? null), recorded[documentPath]));
        if (isOnDisk) continue;
        written.push({ filePath: absolutePath, before });
        await writeFileAtomic(absolutePath, serializeDocument(recorded[documentPath]));
      }
      if (changes.length > 0) {
        await appendHistoryEntry(getWorkspaceHistoryPath(options.pmRoot), createHistoryEntry({
          nowIso: nowIso(),
          author: options.author,
          op: "restore",
          before: document,
          after: workspaceDocument({ ...documents, ...recorded }, document.metadata.created_at!),
          message: options.message,
          context: { reason: "workspace_state_restore", document_paths: changes.map(({ document_path }) => document_path), restored_from_entry_ts: entries[target.historyIndex]!.ts },
        }));
      }
    } catch (error: unknown) {
      throw await putFilesBack(written, error);
    }
    return { changes, filePaths: written.map(({ filePath }) => filePath), document, entries, target };
  });
}

/** Above this size a document is written without indentation, so that a reader with a limit of 1 MiB still takes it. */
const INDENTED_BYTES = 1_000_000;

/** Write a document as pm writes it, or compact when it is very large. */
function serializeDocument(value: unknown): string {
  const indented = `${JSON.stringify(value, null, 2)}\n`;
  return Buffer.byteLength(indented) <= INDENTED_BYTES ? indented : `${JSON.stringify(value)}\n`;
}

/** Put every file back that a failed step has written, and return the error to report: the first one, with the files that could not be put back. */
async function putFilesBack(written: ReadonlyArray<{ filePath: string; before: Buffer | null }>, cause: unknown): Promise<unknown> {
  const failed: string[] = [];
  for (const { filePath, before } of written) {
    await (before === null ? fs.rm(filePath, { force: true }) : writeFileAtomic(filePath, before)).catch(() => failed.push(path.basename(filePath)));
  }
  return failed.length === 0 ? cause : new Error(`${cause instanceof Error ? cause.message : String(cause)}. These documents could not be put back: ${failed.join(", ")}.`, { cause });
}

/** The bytes of a file, or null when there is none. */
async function readBytesIfExists(filePath: string): Promise<Buffer | null> {
  return fs.readFile(filePath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
}

/** The JSON value of a file, or undefined for an absent or malformed one. */
function parsedOrUndefined(raw: string | null): unknown {
  try {
    return raw === null ? undefined : (JSON.parse(raw) as unknown);
  } catch {
    return undefined;
  }
}
