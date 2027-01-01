/**
 * @module sdk/history/verify-items
 *
 * Answers for many items at once whether their histories are intact and match
 * the stored items, with the receipts a strict check of pm keeps (GH-1970).
 */
import path from "node:path";
import { proveItemHistory } from "../../core/history/drift-scan.js";
import { readBetweenWrites } from "../../core/history/read-between-writes.js";
import { readHistoryEntries } from "../../core/history/read.js";
import { HistoryVerificationReceipts } from "../../core/history/verification-receipts.js";
import { normalizeItemId } from "../../core/item/id.js";
import { toErrorMessage } from "../../core/shared/primitives.js";
import { runWithoutCacheWrites } from "../../core/store/cache-write-scope.js";
import { listSharedItemMetadata, locateExactItem, readLocatedItem } from "../../core/store/item-store.js";
import { isSingleFileItemId } from "../../core/store/paths.js";
import { readSettings } from "../../core/store/settings.js";
import { resolveTrackerReadScope, type TrackerReadScope } from "../../core/store/tracker-read-scope.js";
import type { ItemDocument, ItemMetadata, RuntimeSchemaSettings } from "../../types/index.js";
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
  let entries;
  try {
    entries = await readHistoryEntries(historyPath, id);
  } catch (error: unknown) {
    return finding("history_unreadable", [toErrorMessage(error)]);
  }
  const { ok, errors, current_matches_latest: isNewestRecord } = verifyHistoryEntries(entries, document);
  if (entries.length === 0) return finding("history_missing", errors);
  if (ok) return undefined;
  return finding(isNewestRecord === false && errors.length === 1 ? "history_item_mismatch" : "history_chain_invalid", errors);
}

/** What a check of many histories knows about the tracker. */
type VerificationScope = Pick<TrackerReadScope, "idPrefix" | "preferredFormat" | "typeToFolder" | "schema">;

/**
 * The stored item as it is now. An item that is stored under another name is the one the listing read; one whose
 * history ends with its deletion is gone, and has nothing left to compare.
 */
async function readCurrentItem(pmRoot: string, listed: ItemDocument, historyPath: string, scope: VerificationScope): Promise<ItemDocument | undefined> {
  const { id } = listed.metadata;
  const located = await locateExactItem(pmRoot, id, scope.preferredFormat, scope.typeToFolder);
  if (located !== null) return (await readLocatedItem(located, { schema: scope.schema })).document;
  const entries = await readHistoryEntries(historyPath, id).catch(() => []);
  return entries.at(-1)?.op === "delete" ? undefined : listed;
}

/**
 * Settle one history the receipts do not prove. The items were read before their histories, so a writer can stand
 * between the two; the item is read again, next to its history and without a writer.
 */
async function settleItemHistory(pmRoot: string, listed: ItemDocument, historyPath: string, scope: VerificationScope, waitMs: number): Promise<ItemHistoryFinding | undefined> {
  const { id } = listed.metadata;
  return readBetweenWrites(pmRoot, id, waitMs, async () => {
    let current: ItemDocument | undefined;
    try {
      current = await readCurrentItem(pmRoot, listed, historyPath, scope);
    } catch (error: unknown) {
      return { id, path: `history/${id}.jsonl`, code: "item_unreadable", errors: [toErrorMessage(error)] };
    }
    return current && examineItemHistory(historyPath, current);
  });
}

/** The requested items, and a finding for each id that names none. */
function selectItems<Item extends ItemMetadata>(items: readonly Item[], ids: readonly string[], idPrefix: string, leftOut: readonly ItemHistoryFinding[]): { selected: Item[]; findings: ItemHistoryFinding[] } {
  const byId = new Map(items.map((item) => [item.id, item]));
  // A folder nobody can list may hold the item.
  const unknownPlaces = leftOut.filter((entry) => entry.id === null).flatMap((entry) => entry.errors);
  const requested = new Set(ids.map((id) => (byId.has(id) ? id : normalizeItemId(id, idPrefix))));
  const selected: Item[] = [];
  const findings: ItemHistoryFinding[] = [];
  for (const id of requested) {
    const item = byId.get(id);
    if (item !== undefined) selected.push(item);
    else findings.push(leftOut.find((entry) => entry.id === id) ?? { id, path: `history/${id}.jsonl`, code: "item_missing", errors: [`No item has the id ${id}.`, ...unknownPlaces] });
  }
  return { selected, findings };
}

async function verifySelectedHistories(pmRoot: string, options: VerifyItemHistoriesOptions): Promise<ItemHistoriesReport> {
  await assertInitializedTracker(pmRoot);
  const warnings: string[] = [];
  const { locks } = await readSettings(pmRoot);
  const scope = await resolveTrackerReadScope(pmRoot, { idPrefix: undefined, preferredFormat: undefined, typeToFolder: options.typeToFolder, schema: options.schema }, warnings);
  const items = (await listSharedItemMetadata(pmRoot, scope, warnings, { includeBody: true, includeCollections: true })) as Array<ItemMetadata & { body: string }>;
  const leftOut = findLeftOut(warnings);
  const { selected, findings } = options.ids === undefined ? { selected: items, findings: [...leftOut] } : selectItems(items, options.ids, scope.idPrefix, leftOut);
  const receipts = new HistoryVerificationReceipts(pmRoot);
  let replayed = 0;
  for (const { body, ...metadata } of selected) {
    const { id } = metadata;
    const historyPath = path.join(pmRoot, "history", `${id}.jsonl`);
    // An id that is no file name can lead anywhere.
    if (!isSingleFileItemId(id)) {
      findings.push({ id, path: "history", code: "history_unreadable", errors: [`The item id ${JSON.stringify(id)} names no history.`] });
      continue;
    }
    const listed = { metadata: metadata as ItemMetadata, body };
    const proof = await proveItemHistory(historyPath, listed, receipts);
    if (proof.isReplayed) replayed += 1;
    const finding = proof.isProven ? undefined : await settleItemHistory(pmRoot, listed, historyPath, scope, locks.wait_ms);
    if (finding !== undefined) findings.push(finding);
  }
  await receipts.store();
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
