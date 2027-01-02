/**
 * @module sdk/history/verify-items
 *
 * Answers for many items at once whether their histories are intact and match
 * the stored items, with the receipts a strict check of pm keeps (GH-1970).
 */
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { getActiveExtensionRegistrations } from "../../core/extensions/index.js";
import { collectRegisteredItemFieldNames } from "../../core/extensions/item-fields.js";
import { decodeUtf8File, isFileMissingError } from "../../core/fs/fs-utils.js";
import { proveItemHistory } from "../../core/history/drift-scan.js";
import { readBetweenWrites } from "../../core/history/read-between-writes.js";
import { readHistoryEntries } from "../../core/history/read.js";
import { HistoryVerificationReceipts } from "../../core/history/verification-receipts.js";
import { normalizeItemId } from "../../core/item/id.js";
import { parseItemDocument, withResolvedItemSchema, type ItemDocumentFormatOptions } from "../../core/item/item-format.js";
import { PmCliError } from "../../core/shared/errors.js";
import { toErrorMessage } from "../../core/shared/primitives.js";
import { runWithoutCacheWrites } from "../../core/store/cache-write-scope.js";
import { digestItemFile, listSharedDocumentCandidates } from "../../core/store/item-metadata-cache.js";
import { listStorageIdCandidates, locateExactItem, locateItem, type LocatedItem } from "../../core/store/item-store.js";
import { getItemFormatFromPath, isSingleFileItemId, listItemPlaces } from "../../core/store/paths.js";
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
  | "history_item_mismatch"
  /** Other writers held the item for as long as the workspace waits for a lock, so no undisturbed state of it was seen. */
  | "item_busy";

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

/** How a listing says which item files and which folders it left out. */
const LEFT_OUT_FILE = "item_list_item_read_failed:";
const LEFT_OUT_FOLDER = "item_list_directory_read_failed:";

/** What these warnings name behind a prefix. */
const placesIn = (warnings: readonly string[], prefix: string): string[] => warnings.filter((warning) => warning.startsWith(prefix)).map((warning) => warning.slice(prefix.length));

/** A folder whose items nobody can know. */
const closedFolder = (folder: string): ItemHistoryFinding => ({ id: null, path: folder, code: "item_folder_unreadable", errors: [`The items in ${folder} are unknown, because the folder cannot be read.`] });

/**
 * Look at one history in full and say what is wrong with it, or undefined when nothing is. This decides for every
 * history the receipts do not prove, so the verdict is always the one of {@link verifyHistoryEntries}.
 */
async function examineItemHistory(id: string, historyPath: string, document: ItemDocument): Promise<ItemHistoryFinding | undefined> {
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

/** One item to verify: its file, and the document the index holds for these bytes of it. */
interface SelectedItem {
  /** The id it was asked for; absent for an item of a listing, which goes by the id its file holds. */
  requestedId?: string;
  file: string;
  format: ItemFormat;
  indexed?: { contentHash: string | undefined; document: ItemDocument };
}

/** Everything the checks of all items share. */
interface VerificationRun {
  pmRoot: string;
  scope: VerificationScope;
  itemSchema: ItemDocumentFormatOptions;
  receipts: HistoryVerificationReceipts;
  waitMs: number;
}

/** The path of a file below the tracker root, with forward slashes. */
const trackerPath = (run: VerificationRun, file: string): string => path.relative(run.pmRoot, file).split(path.sep).join("/");

/** Decode an item file as the read of one item does. */
async function decodeItemFile(file: string, format: ItemFormat, run: VerificationRun, bytes?: Buffer): Promise<ItemDocument> {
  return parseItemDocument(decodeUtf8File(bytes ?? (await fs.readFile(file))), { ...run.itemSchema, format, requireSupportedFormat: true });
}

/** Read an item file as it is now. The index answers for the bytes it read before, and a file that was edited in place is decoded again. */
async function readSelectedItem({ file, format, indexed }: SelectedItem, run: VerificationRun): Promise<ItemDocument> {
  const bytes = await fs.readFile(file);
  return indexed?.contentHash !== undefined && indexed.contentHash === digestItemFile(bytes) ? indexed.document : decodeItemFile(file, format, run, bytes);
}

/**
 * The stored item at this moment, decoded from its file, also when a writer gave it another type and with it another
 * folder. Undefined for one that is gone.
 */
async function readCurrentItem(id: string, { file, format }: SelectedItem, run: VerificationRun): Promise<ItemDocument | undefined> {
  try {
    return await decodeItemFile(file, format, run);
  } catch (error: unknown) {
    if (!isFileMissingError(error)) throw error;
  }
  const located = await locateExactItem(run.pmRoot, id, run.scope.preferredFormat, run.scope.typeToFolder);
  return located === null ? undefined : decodeItemFile(located.itemPath, located.item_format, run);
}

const missingItem = (id: string): ItemHistoryFinding => ({ id, path: `history/${id}.jsonl`, code: "item_missing", errors: [`No item has the id ${id}.`] });

/**
 * Settle one history the receipts do not prove. The item was read before its history, so a writer can stand between
 * the two; both are read again, next to each other and without a writer. An item of a listing that is gone by now has
 * nothing left to compare.
 */
async function settleItemHistory(id: string, historyPath: string, item: SelectedItem, run: VerificationRun): Promise<ItemVerdict> {
  const settle = async (): Promise<ItemVerdict> => {
    let current: ItemDocument | undefined;
    try {
      current = await readCurrentItem(id, item, run);
    } catch (error: unknown) {
      return uncompared({ id, path: trackerPath(run, item.file), code: "item_unreadable", errors: [toErrorMessage(error)] });
    }
    if (current === undefined) return uncompared(item.requestedId === undefined ? undefined : missingItem(id));
    const finding = await examineItemHistory(id, historyPath, current);
    // What was compared here was replayed in full, unless there was nothing to replay.
    return { finding, isCompared: true, isReplayed: finding === undefined || finding.code === "history_chain_invalid" || finding.code === "history_item_mismatch" };
  };
  // One item that stays busy says nothing about the others.
  return readBetweenWrites({ pmRoot: run.pmRoot, lockId: id, files: [historyPath, item.file, ...listItemPlaces(run.pmRoot, id, run.scope.typeToFolder)], waitMs: run.waitMs }, settle)
    .catch((error: unknown) => uncompared(describeUnsettled(id, trackerPath(run, item.file), error)));
}

/**
 * Look again at a file the listing could not read, of an item it has from another one. That item is checked with the
 * others, so all there is to say is whether this file is there and still cannot be read.
 */
async function examineCopy({ file, format }: SelectedItem, run: VerificationRun): Promise<ItemHistoryFinding | undefined> {
  const id = path.parse(file).name;
  const look = async (): Promise<ItemHistoryFinding | undefined> => {
    try {
      await decodeItemFile(file, format, run);
    } catch (error: unknown) {
      if (!isFileMissingError(error)) return { id, path: trackerPath(run, file), code: "item_unreadable", errors: [toErrorMessage(error)] };
    }
    return undefined;
  };
  if ((await look()) === undefined) return undefined;
  // A writer that restores the item may be about to remove this file.
  return readBetweenWrites({ pmRoot: run.pmRoot, lockId: id, files: [path.join(run.pmRoot, "history", `${id}.jsonl`), file], waitMs: run.waitMs }, look)
    .catch((error: unknown) => describeUnsettled(id, trackerPath(run, file), error));
}

/** What became of one item. */
interface ItemVerdict {
  finding?: ItemHistoryFinding;
  /** Whether the item was there and could be held against its history. */
  isCompared: boolean;
  /** Whether any part of its history had to be replayed. */
  isReplayed: boolean;
}

/** The verdict about an item whose history was not looked at. */
const uncompared = (finding: ItemHistoryFinding | undefined): ItemVerdict => ({ finding, isCompared: false, isReplayed: false });

/** Verify one item. */
async function verifySelectedItem(item: SelectedItem, run: VerificationRun): Promise<ItemVerdict> {
  let stored: ItemDocument;
  try {
    stored = await readSelectedItem(item, run);
  } catch {
    // Gone or damaged since it was found: its file name is the id a lookup would find it by.
    const id = item.requestedId ?? path.parse(item.file).name;
    return settleItemHistory(id, path.join(run.pmRoot, "history", `${id}.jsonl`), item, run);
  }
  const id = item.requestedId ?? stored.metadata.id;
  // An id that is no file name can lead anywhere.
  if (!isSingleFileItemId(id)) return { finding: { id, path: "history", code: "history_unreadable", errors: [`The item id ${JSON.stringify(id)} names no history.`] }, isCompared: true, isReplayed: false };
  const historyPath = path.join(run.pmRoot, "history", `${id}.jsonl`);
  const proof = await proveItemHistory(historyPath, stored, run.receipts);
  if (proof.isProven) return { isCompared: true, isReplayed: proof.isReplayed };
  const settled = await settleItemHistory(id, historyPath, item, run);
  return { ...settled, isReplayed: proof.isReplayed || settled.isReplayed };
}

/** Say why an item stayed out of reach, by what the last look at it ended with. */
function describeUnsettled(id: string, place: string, error: unknown): ItemHistoryFinding {
  const isBusy = error instanceof PmCliError && error.code === "lock_conflict";
  return { id, path: place, code: isBusy ? "item_busy" : "item_unreadable", errors: [toErrorMessage(error)] };
}

/** The folders of items that are there and cannot be entered. */
async function findClosedFolders(run: VerificationRun): Promise<string[]> {
  const folders = [...new Set(Object.values(run.scope.typeToFolder))];
  const isClosed = await Promise.all(folders.map((folder) => fs.access(path.join(run.pmRoot, folder), constants.X_OK).then(() => false, (error: unknown) => !isFileMissingError(error))));
  return folders.filter((_, index) => isClosed[index]);
}

/** The id a lookup found more than one file for, or the other one when it failed for another reason. */
function ambiguousIdOf(error: unknown, otherwise: string): string {
  const id = (error as Partial<PmCliError>).context?.item_id;
  return typeof id === "string" ? id : otherwise;
}

/**
 * Look a requested item up. A writer that gives an item another type stores it in the new folder before it leaves the
 * old one, so an item that is found twice or not at all is looked up again without a writer. An imported item goes by
 * its id as it is, without the prefix of the workspace, and so do its lock and its history. While nobody knows which one
 * it is, the second look is free of writers of every id the lookup tries.
 */
async function findRequestedItem(requested: string, run: VerificationRun): Promise<LocatedItem | ItemHistoryFinding> {
  const { idPrefix, preferredFormat, typeToFolder } = run.scope;
  const lookUp = (): Promise<LocatedItem | null> => locateItem(run.pmRoot, requested, idPrefix, preferredFormat, typeToFolder);
  let id = normalizeItemId(requested, idPrefix);
  let ids = listStorageIdCandidates(requested, idPrefix).filter(isSingleFileItemId);
  let failure: unknown;
  const found = await lookUp().catch((error: unknown) => {
    failure = error;
    id = ambiguousIdOf(error, id);
    ids = [id].filter(isSingleFileItemId);
    return null;
  });
  if (found !== null) return found;
  // No lock and no history goes by an id that is no file name, so there is nothing to wait for.
  if (ids.length === 0) return failure === undefined ? missingItem(id) : describeUnsettled(id, `history/${id}.jsonl`, failure);
  const files = ids.flatMap((candidate) => [path.join(run.pmRoot, "history", `${candidate}.jsonl`), ...listItemPlaces(run.pmRoot, candidate, typeToFolder)]);
  try {
    return (await readBetweenWrites({ pmRoot: run.pmRoot, lockId: ids, files, waitMs: run.waitMs }, lookUp)) ?? missingItem(id);
  } catch (error: unknown) {
    id = ambiguousIdOf(error, id);
    return describeUnsettled(id, `history/${id}.jsonl`, error);
  }
}

/** What to verify, and what is known to be wrong before. */
interface Selection {
  selected: SelectedItem[];
  /** Files the listing could not read, of items it has from other ones. */
  copies: SelectedItem[];
  findings: ItemHistoryFinding[];
}

/** Find the requested items as every lookup of an item does, and report each id that names none. */
async function selectRequestedItems(ids: readonly string[], run: VerificationRun): Promise<Selection> {
  const selected = new Map<string, SelectedItem>();
  const findings = new Map<string, ItemHistoryFinding>();
  for (const requested of new Set(ids)) {
    const found = await findRequestedItem(requested, run);
    // Two spellings can stand for one id, and an item that is busy under one of them is not missing.
    if ("code" in found) findings.set(found.id!, found.code === "item_missing" ? (findings.get(found.id!) ?? found) : found);
    else selected.set(found.id, { requestedId: found.id, file: found.itemPath, format: found.item_format });
  }
  // An item nobody finds may be in a folder nobody can enter.
  const closed = [...findings.values()].some(({ code }) => code === "item_missing") ? await findClosedFolders(run) : [];
  return { selected: [...selected.values()], copies: [], findings: [...findings.values(), ...closed.map(closedFolder)] };
}

/**
 * Every item a listing returns, and a finding for each folder it had to leave out. A file it could not read is looked
 * at again with the others: a writer may have moved it meanwhile, and then the listing can have it from its new place.
 */
async function selectAllItems(run: VerificationRun, warnings: string[]): Promise<Selection> {
  const { preferredFormat, typeToFolder, schema } = run.scope;
  const listed = await listSharedDocumentCandidates(run.pmRoot, preferredFormat, typeToFolder, warnings, schema, { includeBody: true, includeCollections: true });
  const ids = new Set(listed.map(({ metadata }) => metadata.id));
  const leftOut = placesIn(warnings, LEFT_OUT_FILE).map((file): SelectedItem => ({ file: path.join(run.pmRoot, file), format: getItemFormatFromPath(file)! }));
  const isCopy = ({ file }: SelectedItem): boolean => ids.has(path.parse(file).name);
  return {
    selected: [
      ...listed.map(({ metadata, body, item_path: file, item_format: format, content_hash: contentHash }) => ({ file, format, indexed: { contentHash, document: { metadata, body: body! } } })),
      ...leftOut.filter((item) => !isCopy(item)),
    ],
    copies: leftOut.filter(isCopy),
    findings: placesIn(warnings, LEFT_OUT_FOLDER).map(closedFolder),
  };
}

async function verifySelectedHistories(pmRoot: string, options: VerifyItemHistoriesOptions): Promise<ItemHistoriesReport> {
  await assertInitializedTracker(pmRoot);
  const warnings: string[] = [];
  const { locks } = await readSettings(pmRoot);
  const scope = await resolveTrackerReadScope(pmRoot, { idPrefix: undefined, preferredFormat: undefined, typeToFolder: options.typeToFolder, schema: options.schema }, warnings);
  const run: VerificationRun = {
    pmRoot,
    scope,
    itemSchema: withResolvedItemSchema({ schema: scope.schema, extensionFieldNames: collectRegisteredItemFieldNames(getActiveExtensionRegistrations()) }),
    receipts: new HistoryVerificationReceipts(pmRoot),
    waitMs: locks.wait_ms,
  };
  const { selected, copies, findings } = options.ids === undefined ? await selectAllItems(run, warnings) : await selectRequestedItems(options.ids, run);
  let checked = 0;
  let replayed = 0;
  for (const item of selected) {
    const { finding, isCompared, isReplayed } = await verifySelectedItem(item, run);
    if (isCompared) checked += 1;
    if (isReplayed) replayed += 1;
    if (finding !== undefined) findings.push(finding);
  }
  // A writer can put a readable file beside a damaged one before it removes that. Its item was waited for by now.
  for (const copy of copies) {
    const finding = await examineCopy(copy, run);
    if (finding !== undefined) findings.push(finding);
  }
  await run.receipts.store();
  return { ok: findings.length === 0, checked, replayed, findings };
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
