/**
 * @module sdk/history/verify-items
 *
 * Answers for many items at once whether their histories are intact and match
 * the stored items, with the receipts a strict check of pm keeps (GH-1970).
 */
import fs from "node:fs/promises";
import path from "node:path";
import { getActiveExtensionRegistrations } from "../../core/extensions/index.js";
import { collectRegisteredItemFieldNames } from "../../core/extensions/item-fields.js";
import { decodeUtf8File, isFileMissingError } from "../../core/fs/fs-utils.js";
import { proveItemHistory } from "../../core/history/drift-scan.js";
import { readBetweenWrites } from "../../core/history/read-between-writes.js";
import { readHistoryEntries } from "../../core/history/read.js";
import { HistoryVerificationReceipts } from "../../core/history/verification-receipts.js";
import { normalizeItemId, normalizeRawItemId } from "../../core/item/id.js";
import { parseItemDocument, withResolvedItemSchema, type ItemDocumentFormatOptions } from "../../core/item/item-format.js";
import { toErrorMessage } from "../../core/shared/primitives.js";
import { runWithoutCacheWrites } from "../../core/store/cache-write-scope.js";
import { digestItemFile, listSharedDocumentCandidates, type CachedDocumentCandidate } from "../../core/store/item-metadata-cache.js";
import { locateExactItem, readLocatedItem } from "../../core/store/item-store.js";
import { isSingleFileItemId } from "../../core/store/paths.js";
import { readSettings } from "../../core/store/settings.js";
import { resolveTrackerReadScope, type TrackerReadScope } from "../../core/store/tracker-read-scope.js";
import type { ItemDocument, ItemFormat, RuntimeSchemaSettings } from "../../types/index.js";
import { assertInitializedTracker } from "../environment/tracker-preflight.js";
import { verifyHistoryEntries } from "../history-read.js";

/** Why the history of an item is not proven intact. */
export type ItemHistoryFindingCode =
  /** No item has the requested id. */
  | "item_missing"
  /** The item file exists and the reader refuses it, so nothing can be compared with its history. */
  | "item_unreadable"
  /** A folder of items could not be listed, so the items in it are unknown. */
  | "item_folder_unreadable"
  /** The item has no history, or an empty one. */
  | "history_missing"
  /** The history cannot be read or holds something that is no record. */
  | "history_unreadable"
  /** The chain of records does not verify. */
  | "history_chain_invalid"
  /** The chain verifies, and its newest record is another state than the stored item. */
  | "history_item_mismatch";

/** One item, or one folder of items, that did not verify. */
export interface ItemHistoryFinding {
  /** The item; null for a folder. */
  id: string | null;
  /** The file or folder below the tracker root, with forward slashes. */
  path: string;
  /** What is wrong, to branch on. */
  code: ItemHistoryFindingCode;
  /** The errors of {@link verifyHistoryEntries} for this item, or why it could not be asked. */
  errors: string[];
}

/** Which histories to verify, and how the items are read. */
export interface VerifyItemHistoriesOptions {
  /** Only these items; omitted verifies every item a listing returns. */
  ids?: readonly string[];
  /** Schema the items are read under; omitted uses the one of the tracker. */
  schema?: RuntimeSchemaSettings;
  /** Folder of each item type; omitted uses the types of the tracker and of its active extensions. */
  typeToFolder?: Record<string, string>;
  /** `false` keeps the call from storing receipts, or any other cache, for the next one. */
  cacheWrites?: boolean;
}

/** The verdict about many histories. */
export interface ItemHistoriesReport {
  /** Whether every selected item verified. */
  ok: boolean;
  /** Number of items whose history was compared with them. */
  checked: number;
  /** Number of histories of which a part had to be replayed, because no receipt covered all of it. */
  replayed: number;
  /** What did not verify, in the order the items were checked. */
  findings: ItemHistoryFinding[];
}

/** What a listing says about items it left out. */
const LEFT_OUT: ReadonlyArray<readonly [prefix: string, code: ItemHistoryFindingCode]> = [
  ["item_list_item_read_failed:", "item_unreadable"],
  ["item_list_directory_read_failed:", "item_folder_unreadable"],
];

/** The files and folders a listing could not read, as findings. */
function findLeftOut(warnings: readonly string[]): ItemHistoryFinding[] {
  return warnings.flatMap((warning) => LEFT_OUT.filter(([prefix]) => warning.startsWith(prefix)).map(([prefix, code]) => {
    const place = warning.slice(prefix.length);
    return { id: code === "item_unreadable" ? path.posix.parse(place).name : null, path: place, code, errors: [warning] };
  }));
}

/**
 * Look at one history in full and say what is wrong with it, or undefined when nothing is. This decides for every
 * history the receipts do not prove, so the verdict is always the one of {@link verifyHistoryEntries}.
 */
async function examineItemHistory(historyPath: string, document: ItemDocument): Promise<ItemHistoryFinding | undefined> {
  const { id } = document.metadata;
  const finding = (code: ItemHistoryFindingCode, errors: string[]): ItemHistoryFinding => ({ id, path: `history/${id}.jsonl`, code, errors });
  try {
    const entries = await readHistoryEntries(historyPath, id);
    const { ok, errors, current_matches_latest: isNewestRecord } = verifyHistoryEntries(entries, document);
    if (entries.length === 0) return finding("history_missing", errors);
    if (ok) return undefined;
    return finding(isNewestRecord === false && errors.length === 1 ? "history_item_mismatch" : "history_chain_invalid", errors);
  } catch (error: unknown) {
    // A record can be an object and still hold something no replay takes.
    return finding("history_unreadable", [toErrorMessage(error)]);
  }
}

/** What a check of many histories knows about the tracker. */
type VerificationScope = Pick<TrackerReadScope, "idPrefix" | "preferredFormat" | "typeToFolder" | "schema">;

/** One listed item: the document the index holds, the file it stands for, and the digest of the bytes it was read from. */
type ListedItem = CachedDocumentCandidate & { body: string };

/** Everything a check of one history needs beside the item. */
interface VerificationRun {
  pmRoot: string;
  scope: VerificationScope;
  itemSchema: ItemDocumentFormatOptions;
  receipts: HistoryVerificationReceipts;
  waitMs: number;
}

/** Decode the bytes of an item file as the read of one item does. */
function decodeItem(bytes: Buffer, format: ItemFormat, run: VerificationRun): ItemDocument {
  return parseItemDocument(decodeUtf8File(bytes), { ...run.itemSchema, format, requireSupportedFormat: true });
}

/** Read an item file as it is now. The index answers for the bytes it read before, and a file that was edited in place is decoded again. */
async function readStoredItem({ item_path: file, item_format: format, content_hash: known, metadata, body }: ListedItem, run: VerificationRun): Promise<ItemDocument> {
  const bytes = await fs.readFile(file);
  return known !== undefined && known === digestItemFile(bytes) ? { metadata, body } : decodeItem(bytes, format, run);
}

/**
 * The stored item at this moment, decoded from its file, also when a writer gave it another type and with it another
 * folder. Undefined for one that is gone, which has nothing left to compare.
 */
async function readCurrentItem(listed: ListedItem, run: VerificationRun): Promise<ItemDocument | undefined> {
  try {
    return decodeItem(await fs.readFile(listed.item_path), listed.item_format, run);
  } catch (error: unknown) {
    if (!isFileMissingError(error)) throw error;
  }
  const located = await locateExactItem(run.pmRoot, listed.metadata.id, run.scope.preferredFormat, run.scope.typeToFolder);
  return located === null ? undefined : (await readLocatedItem(located, { schema: run.scope.schema })).document;
}

/**
 * Settle one history the receipts do not prove. The item was read before its history, so a writer can stand between
 * the two; both are read again, next to each other and without a writer.
 */
async function settleItemHistory(listed: ListedItem, historyPath: string, run: VerificationRun): Promise<ItemHistoryFinding | undefined> {
  const { id } = listed.metadata;
  return readBetweenWrites({ pmRoot: run.pmRoot, lockId: id, file: historyPath, waitMs: run.waitMs }, async () => {
    let current: ItemDocument | undefined;
    try {
      current = await readCurrentItem(listed, run);
    } catch (error: unknown) {
      return { id, path: path.relative(run.pmRoot, listed.item_path).split(path.sep).join("/"), code: "item_unreadable", errors: [toErrorMessage(error)] };
    }
    return current && examineItemHistory(historyPath, current);
  });
}

/** Verify one item, and say whether any part of its history had to be replayed. */
async function verifyListedItem(listed: ListedItem, run: VerificationRun): Promise<{ finding: ItemHistoryFinding | undefined; isReplayed: boolean }> {
  const { id } = listed.metadata;
  // An id that is no file name can lead anywhere.
  if (!isSingleFileItemId(id)) return { finding: { id, path: "history", code: "history_unreadable", errors: [`The item id ${JSON.stringify(id)} names no history.`] }, isReplayed: false };
  const historyPath = path.join(run.pmRoot, "history", `${id}.jsonl`);
  const stored = await readStoredItem(listed, run).catch(() => undefined);
  const proof = stored === undefined ? { isProven: false, isReplayed: false } : await proveItemHistory(historyPath, stored, run.receipts);
  return { finding: proof.isProven ? undefined : await settleItemHistory(listed, historyPath, run), isReplayed: proof.isReplayed };
}

/** The ids an item can be asked for by, in the order every lookup of an item tries them. */
function candidateIds(requested: string, idPrefix: string): string[] {
  const given = requested.trim();
  return [given.startsWith("#") ? given.slice(1) : given, normalizeItemId(requested, idPrefix), normalizeRawItemId(requested)].filter((id) => id !== "");
}

/** The requested items, and a finding for each id that names none or one that cannot be read. */
function selectItems(items: readonly ListedItem[], ids: readonly string[], idPrefix: string, leftOut: readonly ItemHistoryFinding[]): { selected: ListedItem[]; findings: ItemHistoryFinding[] } {
  const byId = new Map(items.map((item) => [item.metadata.id, item]));
  const unreadable = new Map(leftOut.filter((entry) => entry.id !== null).map((entry) => [entry.id, entry]));
  // A folder nobody can list may hold the item.
  const unknownPlaces = leftOut.filter((entry) => entry.id === null).flatMap((entry) => entry.errors);
  const selected = new Map<string, ListedItem>();
  const findings = new Map<string, ItemHistoryFinding>();
  for (const requested of ids) {
    const candidates = candidateIds(requested, idPrefix);
    const id = candidates.find((candidate) => byId.has(candidate) || unreadable.has(candidate)) ?? normalizeItemId(requested, idPrefix);
    const item = byId.get(id);
    if (item !== undefined) selected.set(id, item);
    else findings.set(id, unreadable.get(id) ?? { id, path: `history/${id}.jsonl`, code: "item_missing", errors: [`No item has the id ${id}.`, ...unknownPlaces] });
  }
  return { selected: [...selected.values()], findings: [...findings.values()] };
}

async function verifySelectedHistories(pmRoot: string, options: VerifyItemHistoriesOptions): Promise<ItemHistoriesReport> {
  await assertInitializedTracker(pmRoot);
  const warnings: string[] = [];
  const { locks } = await readSettings(pmRoot);
  const scope = await resolveTrackerReadScope(pmRoot, { idPrefix: undefined, preferredFormat: undefined, typeToFolder: options.typeToFolder, schema: options.schema }, warnings);
  const items = (await listSharedDocumentCandidates(pmRoot, scope.preferredFormat, scope.typeToFolder, warnings, scope.schema, { includeBody: true, includeCollections: true })) as ListedItem[];
  const leftOut = findLeftOut(warnings);
  const { selected, findings } = options.ids === undefined ? { selected: items, findings: [...leftOut] } : selectItems(items, options.ids, scope.idPrefix, leftOut);
  const run: VerificationRun = {
    pmRoot,
    scope,
    itemSchema: withResolvedItemSchema({ schema: scope.schema, extensionFieldNames: collectRegisteredItemFieldNames(getActiveExtensionRegistrations()) }),
    receipts: new HistoryVerificationReceipts(pmRoot),
    waitMs: locks.wait_ms,
  };
  let replayed = 0;
  for (const listed of selected) {
    const { finding, isReplayed } = await verifyListedItem(listed, run);
    if (isReplayed) replayed += 1;
    if (finding !== undefined) findings.push(finding);
  }
  await run.receipts.store();
  return { ok: findings.length === 0, checked: selected.length, replayed, findings };
}

/**
 * Verify the histories of many items, and that each newest record is the stored
 * item. The verdict for each one is that of {@link verifyHistoryEntries} with
 * the current item. Every byte of every selected history is read; what an
 * earlier check verified is not replayed, so a repeated call costs about as
 * much as a repeated `pm validate --check-history-drift`. An absent history is
 * a finding and is never created, whatever `history.missing_stream` says.
 */
export async function verifyItemHistories(pmRoot: string, options: VerifyItemHistoriesOptions = {}): Promise<ItemHistoriesReport> {
  const root = path.resolve(pmRoot);
  const verify = (): Promise<ItemHistoriesReport> => verifySelectedHistories(root, options);
  return options.cacheWrites === false ? runWithoutCacheWrites(verify) : verify();
}
