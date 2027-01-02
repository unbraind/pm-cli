/**
 * @module sdk/governance/storage-integrity
 *
 * Post-merge storage-integrity check for `pm validate`: fails the workspace
 * when tracker storage is provably corrupted in ways the ordinary read path
 * silently tolerates — unparseable item documents (skipped by the list scan),
 * history streams containing unresolved merge-conflict markers, deleted items
 * silently resurrected by a delete/modify merge, and configuration or schema
 * files whose parse failure would otherwise fall back to defaults behind a
 * green gate. This is the detection half of the tracker merge-semantics
 * contract; the merge drivers in `sdk/merge` are the prevention half.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { INVALID_UTF8_REASON, isFileMissingError, readFileIfExists, decodeUtf8File } from "../../core/fs/fs-utils.js";
import {
  parseItemDocument,
  withResolvedItemSchema,
  type ItemDocumentFormatOptions,
} from "../../core/item/item-format.js";
import { openItemFileCoverage, type ItemFileCoverage } from "../../core/store/item-metadata-cache.js";
import { findFirstMergeConflictMarker } from "../../core/shared/conflict-markers.js";
import { PmCliError } from "../../core/shared/errors.js";
import {
  getSettingsPath,
  ITEM_FILE_EXTENSIONS,
} from "../../core/store/paths.js";
import { findUnregisteredItems, unregisteredItemSchema, type UnregisteredItemFolder } from "../../core/store/unregistered-items.js";
import type { HistoryEntry } from "../../types/index.js";

/** Documents one unreadable item-file finding surfaced by the storage-integrity check. */
export interface UnreadableItemFileRow {
  /** Tracker-relative path of the item file that failed to parse. */
  path: string;
  /** Item id derived from the file name. */
  id: string;
  /** Why the item reader leaves the file out: its encoding, a parse failure, a failed read, or another id inside. */
  reason: string;
}

/** Documents one history-stream finding surfaced by the storage-integrity check. */
export interface HistoryStreamIntegrityRow {
  /** Item id whose history stream is affected. */
  id: string;
  /** Tracker-relative path of the history stream. */
  path: string;
  /** Line number of the first offending content, when line-addressable. */
  line?: number;
  /** Failure detail (conflict marker text or parse failure reason). */
  detail: string;
}

/** Documents one resurrection-candidate finding: a live item whose history says it was deleted. */
export interface ResurrectedItemRow {
  /** Live item id whose newest history operation is a delete. */
  id: string;
  /** Timestamp of the recorded delete operation. */
  deleted_at: string;
  /** Author of the recorded delete operation. */
  deleted_by: string;
}

/** Documents one duplicate-item-id finding: one id claimed by multiple item documents (cross-branch add/add collision or duplicated format variant). */
export interface DuplicateItemIdRow {
  /** Item id claimed by more than one on-disk document. */
  id: string;
  /** Tracker-relative paths of every document claiming the id, sorted for determinism. */
  paths: string[];
}

/** Documents one unparseable configuration/schema file finding. */
export interface UnparseableConfigRow {
  /** Tracker-relative path of the configuration file. */
  path: string;
  /** Failure detail (conflict marker location or JSON parse failure). */
  detail: string;
}

/** Documents the storage-integrity scan result consumed by the validate check builder. */
export interface StorageIntegrityScanResult {
  /** Number of item files present on disk across all type folders. */
  item_files_on_disk: number;
  /** Number of distinct item ids present on disk. */
  item_ids_on_disk: number;
  /**
   * Item files this scan decoded itself. The others were read from the same bytes by a listing with the types, schema and
   * extension fields of this call. So many decoded files right after a listing mean that the two were given other ones.
   */
  item_files_decoded: number;
  /** Number of items the standard read path successfully parsed. */
  parsed_items: number;
  /** Item files whose ids the standard read path could not parse (silently skipped elsewhere). */
  unreadable_item_files: UnreadableItemFileRow[];
  /** Folders that exist and could not be listed, so the items in them are unknown (pm-hz2o6h). */
  unreadable_item_folders: string[];
  /** Folders with items of a type that nothing registers, which every read leaves out (pm-gh1933). */
  unregistered_type_folders: UnregisteredItemFolder[];
  /** Ids claimed by more than one item document (post-merge add/add id collisions across type folders or format variants; GH-600). */
  duplicate_item_ids: DuplicateItemIdRow[];
  /** Number of history streams scanned. */
  history_streams_scanned: number;
  /** History streams containing unresolved merge-conflict markers. */
  history_conflict_marker_streams: HistoryStreamIntegrityRow[];
  /** History streams that cannot be read or contain an entry that is not a JSON object. */
  history_unparseable_streams: HistoryStreamIntegrityRow[];
  /** Live items whose newest history operation is a delete (delete/modify merge resurrection candidates). */
  resurrected_items: ResurrectedItemRow[];
  /** Streams whose final entry is a non-empty history_repair reconciliation patch — the post-repair divergence signal (informational, not a failure). */
  history_repair_reconciliations: number;
  /** Number of configuration/schema files scanned. */
  config_files_scanned: number;
  /** Configuration/schema files that cannot be parsed (silent-defaults fallback risk). */
  unparseable_config_files: UnparseableConfigRow[];
}

/** Runtime schema context used to parse every physical item file exactly as the ordinary read path does. */
export interface StorageIntegrityItemParseOptions {
  /** Active runtime schema, including unknown-field policy and custom field definitions. */
  schema?: ItemDocumentFormatOptions["schema"];
  /** Item fields contributed by active extensions and therefore valid under a rejecting schema. */
  extensionFieldNames?: readonly string[];
}

/** One item file, by its name in the folder of a type. */
interface ItemFileOnDisk {
  relativePath: string;
  id: string;
}

async function listItemFilesOnDisk(
  pmRoot: string,
  typeToFolder: Record<string, string>,
): Promise<{ files: ItemFileOnDisk[]; unreadableFolders: string[] }> {
  const folders = [...new Set(Object.values(typeToFolder))];
  const files: ItemFileOnDisk[] = [];
  const unreadableFolders: string[] = [];
  await Promise.all(
    folders.map(async (folder) => {
      let entries: string[];
      try {
        entries = await fs.readdir(path.join(pmRoot, folder));
      } catch (error: unknown) {
        // A type without items has no folder. Any other failure hides items.
        if (!isFileMissingError(error)) unreadableFolders.push(folder);
        return;
      }
      for (const entry of entries) {
        for (const extension of ITEM_FILE_EXTENSIONS) {
          if (entry.toLowerCase().endsWith(extension)) {
            files.push({
              relativePath: `${folder}/${entry}`,
              id: entry.slice(0, -extension.length),
            });
            break;
          }
        }
      }
    }),
  );
  return {
    files: files.sort((left, right) =>
      left.relativePath.localeCompare(right.relativePath),
    ),
    unreadableFolders,
  };
}

/** Longest reason a finding repeats from the parser. */
const MAX_REASON_LENGTH = 240;

/** Say in one line why the reader refuses a file, without the absolute path of the workspace. */
function describeUnreadableItem(error: unknown): string {
  if (error instanceof Error && error.message === INVALID_UTF8_REASON) return INVALID_UTF8_REASON;
  if (error instanceof PmCliError) {
    const [line] = error.message.split("\n");
    return line!.length > MAX_REASON_LENGTH ? `${line!.slice(0, MAX_REASON_LENGTH)}…` : line!;
  }
  return describeFileReadFailure("the item file", error);
}

/** What a listing returned: the ids of its items, and the files its index read already. */
interface ListedItemFiles {
  ids: ReadonlySet<string>;
  isCovered: ItemFileCoverage;
}

/** How the item files of a scan are decoded, and how many were. */
interface ItemFileDecoder {
  options: ItemDocumentFormatOptions;
  decoded: number;
}

/**
 * Read one item file as the item reader does, and say why a listing leaves it
 * out; undefined when it does not. Without listed ids no listing is asked, and
 * the file only has to hold its own item.
 */
async function findUnreadableReason(
  pmRoot: string,
  file: ItemFileOnDisk,
  listed: ListedItemFiles | undefined,
  decoder: ItemFileDecoder,
): Promise<string | undefined> {
  const absolutePath = path.join(pmRoot, file.relativePath);
  try {
    const bytes = await fs.readFile(absolutePath);
    const isListed = listed?.ids.has(file.id) === true;
    if (isListed && listed.isCovered(path.normalize(file.relativePath), bytes)) return undefined;
    const text = decodeUtf8File(bytes);
    decoder.decoded += 1;
    const document = parseItemDocument(text, {
      ...decoder.options,
      format: absolutePath.toLowerCase().endsWith(".md") ? "json_markdown" : "toon",
      requireSupportedFormat: true,
    });
    if (isListed) return undefined;
    // A file system that ignores case can hold the file in another spelling.
    if (document.metadata.id.toLowerCase() !== file.id.toLowerCase()) return `the file holds the item ${document.metadata.id}`;
    return listed && "the listing left the item out";
  } catch (error: unknown) {
    return describeUnreadableItem(error);
  }
}

/** How many item files are open at a time, so a limit on open files makes none of them unreadable. */
const READ_BATCH = 64;

/** Read each of these files as the item its name gives, and name the ones that cannot be read. */
async function findUnreadableItemFiles(
  pmRoot: string,
  files: readonly ItemFileOnDisk[],
  listed: ListedItemFiles | undefined,
  decoder: ItemFileDecoder,
): Promise<UnreadableItemFileRow[]> {
  const rows: UnreadableItemFileRow[] = [];
  for (let start = 0; start < files.length; start += READ_BATCH) {
    const batch = files.slice(start, start + READ_BATCH);
    const reasons = await Promise.all(batch.map((file) => findUnreadableReason(pmRoot, file, listed, decoder)));
    rows.push(...batch.flatMap(({ relativePath, id }, index) => (reasons[index] === undefined ? [] : [{ path: relativePath, id, reason: reasons[index] }])));
  }
  return rows;
}

interface HistoryStreamScanAccumulator {
  conflictMarkers: HistoryStreamIntegrityRow[];
  unparseable: HistoryStreamIntegrityRow[];
  resurrected: ResurrectedItemRow[];
  repairReconciliations: number;
  scanned: number;
}

function scanHistoryStreamContent(
  accumulator: HistoryStreamAccumulatorInput,
  raw: string,
): void {
  const { id, relativePath, liveItemIds, out } = accumulator;
  const conflictMarker = findFirstMergeConflictMarker(raw);
  if (conflictMarker) {
    out.conflictMarkers.push({
      id,
      path: relativePath,
      line: conflictMarker.line,
      detail: `unresolved merge conflict marker ${conflictMarker.marker}`,
    });
    return;
  }
  const latestEntry = scanHistoryEntries(accumulator, raw);
  if (latestEntry === null) {
    return;
  }
  if (latestEntry.op === "delete" && liveItemIds.has(id)) {
    out.resurrected.push({
      id,
      deleted_at: typeof latestEntry.ts === "string" ? latestEntry.ts : "",
      deleted_by:
        typeof latestEntry.author === "string" ? latestEntry.author : "",
    });
  }
  if (
    latestEntry.op === "history_repair" &&
    Array.isArray(latestEntry.patch) &&
    latestEntry.patch.length > 0
  ) {
    out.repairReconciliations += 1;
  }
}

/** Parse every history line and refuse a second creation before returning the tail. */
function scanHistoryEntries(
  accumulator: HistoryStreamAccumulatorInput,
  raw: string,
): HistoryEntry | null {
  const { id, relativePath, out } = accumulator;
  let latestEntry: HistoryEntry | null = null;
  let createSeen = false;
  const lines = raw
    .split(/\r?\n/)
    .map((line, index) => ({ content: line.trim(), number: index + 1 }))
    .filter((line) => line.content.length > 0);
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line.content) as unknown;
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed)
      ) {
        throw new TypeError("history entry must be an object");
      }
      latestEntry = parsed as HistoryEntry;
    } catch {
      out.unparseable.push({
        id,
        path: relativePath,
        line: line.number,
        detail: "history line is not a valid JSON object",
      });
      return null;
    }
    if (latestEntry.op === "create") {
      if (createSeen) {
        out.unparseable.push({
          id,
          path: relativePath,
          line: line.number,
          detail: "duplicate item identity: more than one create event in one history stream",
        });
        return null;
      }
      createSeen = true;
    }
  }
  return latestEntry;
}

interface HistoryStreamAccumulatorInput {
  id: string;
  relativePath: string;
  liveItemIds: Set<string>;
  out: HistoryStreamScanAccumulator;
}

/** Describe a filesystem read failure without exposing the absolute workspace path. */
function describeFileReadFailure(subject: string, error: unknown): string {
  const code =
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
      ? error.code
      : "UNKNOWN";
  return `${subject} could not be read (error code: ${code})`;
}

async function scanHistoryStreams(
  pmRoot: string,
  liveItemIds: Set<string>,
): Promise<HistoryStreamScanAccumulator> {
  const out: HistoryStreamScanAccumulator = {
    conflictMarkers: [],
    unparseable: [],
    resurrected: [],
    repairReconciliations: 0,
    scanned: 0,
  };
  let entries: string[];
  try {
    entries = await fs.readdir(path.join(pmRoot, "history"));
  } catch {
    return out;
  }
  for (const entry of entries.sort((left, right) =>
    left.localeCompare(right),
  )) {
    if (!entry.endsWith(".jsonl")) {
      continue;
    }
    out.scanned += 1;
    let raw: string;
    try {
      raw = await fs.readFile(path.join(pmRoot, "history", entry), "utf8");
    } catch (error) {
      out.unparseable.push({
        id: entry.slice(0, -".jsonl".length),
        path: `history/${entry}`,
        detail: describeFileReadFailure("history stream", error),
      });
      continue;
    }
    scanHistoryStreamContent(
      {
        id: entry.slice(0, -".jsonl".length),
        relativePath: `history/${entry}`,
        liveItemIds,
        out,
      },
      raw,
    );
  }
  return out;
}

function describeUnparseableJson(raw: string): string | null {
  const conflictMarker = findFirstMergeConflictMarker(raw);
  if (conflictMarker) {
    return `unresolved merge conflict marker ${conflictMarker.marker} at line ${conflictMarker.line}`;
  }
  try {
    JSON.parse(raw);
    return null;
  } catch (error) {
    return `invalid JSON (${String(error)})`;
  }
}

async function scanConfigFiles(pmRoot: string): Promise<{
  scanned: number;
  unparseable: UnparseableConfigRow[];
}> {
  const unparseable: UnparseableConfigRow[] = [];
  let scanned = 0;
  let settingsRaw: string | null = null;
  try {
    settingsRaw = await readFileIfExists(getSettingsPath(pmRoot));
  } catch (error) {
    scanned += 1;
    unparseable.push({
      path: "settings.json",
      detail: describeFileReadFailure("configuration file", error),
    });
  }
  if (settingsRaw !== null) {
    scanned += 1;
    const detail = describeUnparseableJson(settingsRaw);
    if (detail !== null) {
      unparseable.push({ path: "settings.json", detail });
    }
  }
  let schemaEntries: string[];
  try {
    schemaEntries = await fs.readdir(path.join(pmRoot, "schema"));
  } catch {
    return { scanned, unparseable };
  }
  for (const entry of schemaEntries.sort((left, right) =>
    left.localeCompare(right),
  )) {
    if (!entry.endsWith(".json")) {
      continue;
    }
    scanned += 1;
    let raw: string;
    try {
      raw = await fs.readFile(path.join(pmRoot, "schema", entry), "utf8");
    } catch (error) {
      unparseable.push({
        path: `schema/${entry}`,
        detail: describeFileReadFailure("configuration file", error),
      });
      continue;
    }
    const detail = describeUnparseableJson(raw);
    if (detail !== null) {
      unparseable.push({ path: `schema/${entry}`, detail });
    }
  }
  return { scanned, unparseable };
}

/**
 * Scan tracker storage for integrity failures the ordinary read path masks.
 * `parsedItemIds` are the ids the standard cached list scan successfully
 * parsed; any on-disk item file whose id is missing from that set is an
 * unreadable document that `pm get` would hard-error on while list-based
 * commands silently skip it. A file the index read from the same bytes is not
 * decoded again, so a scan beside a listing costs little more than its histories.
 *
 * That holds only for the types, the schema and the extension fields of the
 * listing. With installed packages these are
 * `resolveItemTypeRegistry(settings, getActiveExtensionRegistrations()).type_to_folder`
 * and `collectRegisteredItemFieldNames(getActiveExtensionRegistrations())`. With
 * other ones every file is decoded again, which `item_files_decoded` shows
 * (pm-gh1975), and a schema that rejects unknown fields can find files
 * unreadable that the listing reads.
 */
export async function scanStorageIntegrity(
  pmRoot: string,
  parsedItemIds: ReadonlySet<string>,
  typeToFolder: Record<string, string>,
  itemParseOptions: StorageIntegrityItemParseOptions = {},
): Promise<StorageIntegrityScanResult> {
  const { files: itemFiles, unreadableFolders } = await listItemFilesOnDisk(pmRoot, typeToFolder);
  const unregistered = await findUnregisteredItems(pmRoot, typeToFolder, itemParseOptions.schema);
  const idsOnDisk = new Set(itemFiles.map((file) => file.id));
  const pathsById = new Map<string, string[]>();
  for (const file of itemFiles) {
    const paths = pathsById.get(file.id);
    if (paths === undefined) {
      pathsById.set(file.id, [file.relativePath]);
    } else {
      paths.push(file.relativePath);
    }
  }
  const duplicateItemIds: DuplicateItemIdRow[] = [...pathsById.entries()]
    .filter(([, paths]) => paths.length > 1)
    .map(([id, paths]) => ({
      id,
      paths: [...paths].sort((left, right) => left.localeCompare(right)),
    }))
    .sort((left, right) => left.id.localeCompare(right.id));
  // No listing holds the items of an unregistered type, so each of their files only has to be readable and hold its own item.
  const unregisteredFiles = unregistered.item_files.map((relativePath) => ({ relativePath, id: path.parse(relativePath).name }));
  const { schema, extensionFieldNames = [] } = itemParseOptions;
  const listed: ListedItemFiles = { ids: parsedItemIds, isCovered: await openItemFileCoverage(pmRoot, { typeToFolder, schema, extensionFieldNames }) };
  const registeredDecoder: ItemFileDecoder = { options: withResolvedItemSchema({ schema, extensionFieldNames }), decoded: 0 };
  const unregisteredDecoder: ItemFileDecoder = { options: withResolvedItemSchema({ schema: unregisteredItemSchema(schema) }), decoded: 0 };
  const unreadableItemFiles = [
    ...(await findUnreadableItemFiles(pmRoot, itemFiles, listed, registeredDecoder)),
    ...(await findUnreadableItemFiles(pmRoot, unregisteredFiles, undefined, unregisteredDecoder)),
  ];
  // "Live" for resurrection detection means an item file exists on disk —
  // deleted items keep their history stream but lose the document, so a
  // delete-terminated stream is only suspicious when the document is back.
  const historyScan = await scanHistoryStreams(pmRoot, idsOnDisk);
  const configScan = await scanConfigFiles(pmRoot);
  return {
    item_files_on_disk: itemFiles.length,
    item_ids_on_disk: idsOnDisk.size,
    item_files_decoded: registeredDecoder.decoded + unregisteredDecoder.decoded,
    parsed_items: parsedItemIds.size,
    unreadable_item_files: unreadableItemFiles,
    unreadable_item_folders: [...unreadableFolders, ...unregistered.unreadable_folders].sort(),
    unregistered_type_folders: unregistered.folders,
    duplicate_item_ids: duplicateItemIds,
    history_streams_scanned: historyScan.scanned,
    history_conflict_marker_streams: historyScan.conflictMarkers,
    history_unparseable_streams: historyScan.unparseable,
    resurrected_items: historyScan.resurrected,
    history_repair_reconciliations: historyScan.repairReconciliations,
    config_files_scanned: configScan.scanned,
    unparseable_config_files: configScan.unparseable,
  };
}
