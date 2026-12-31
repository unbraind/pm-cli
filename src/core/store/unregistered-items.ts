/**
 * @module core/store/unregistered-items
 *
 * Finds the items a read leaves out because no item type it knows owns their
 * folder: a package that registers the type is not loaded, or was removed.
 * Without this, such a read looks like one of the whole tracker (pm-gh1933).
 */
import type { Dirent } from "node:fs";
import { open, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { decodeUtf8File, isFileAbsentError } from "../fs/fs-utils.js";
import { HISTORY_HASH_ALGORITHMS } from "../history/digest.js";
import { hashDocumentForVersion, SUPPORTED_HISTORY_ITEM_HASH_VERSIONS } from "../history/history.js";
import { WORKSPACE_HISTORY_ID } from "../history/workspace-history.js";
import { parseItemDocument } from "../item/item-format.js";
import { isDeclarableTypeName } from "../schema/item-types-file.js";
import { renderPmCommand } from "../shared/command-line.js";
import { EMPTY_CANONICAL_DOCUMENT } from "../shared/constants.js";
import { ITEM_FILE_EXTENSIONS, WORKSPACE_SNAPSHOT_FOLDER, getItemFormatFromPath, trackerScopeArgs } from "./paths.js";
import type { ItemDocument, ItemFormat, RuntimeSchemaSettings } from "../../types/index.js";

/** Items in one tracker folder that belongs to no known item type. */
export interface UnregisteredItemFolder {
  /** The folder below the tracker root, with forward slashes. */
  folder: string;
  /** How many items the folder holds. */
  item_count: number;
  /** The type its items name, where the first of them that can be read names one. */
  item_type?: string;
  /** The folder that type keeps its items in, when the type is known and only this folder is not its own. */
  registered_folder?: string;
}

/** What the search for items of unknown types found. */
export interface UnregisteredItemScan {
  /** The folders with items of unknown types, in name order. */
  folders: UnregisteredItemFolder[];
  /** Folders that could not be listed while an item was still sought, so they can hold it. */
  unreadable_folders: string[];
  /** The files of the items that were counted, below the tracker root and in the order of their folders. */
  item_files: string[];
}

const HISTORY_FOLDER = "history";
const HISTORY_EXTENSION = ".jsonl";
/** How much of the end of a history is read to find its last record; a longer record takes the whole file. */
const HISTORY_TAIL_BYTES = 65_536;
/** How many histories are open at a time. */
const HISTORY_BATCH = 64;
/** Folders with very many files that are never a type's. */
const SKIPPED_FOLDERS: ReadonlySet<string> = new Set([".git", "node_modules"]);
/** Where workspace snapshots keep copies of item files; a file system that ignores case can have it in another spelling. */
const SNAPSHOT_COPIES = `${WORKSPACE_SNAPSHOT_FOLDER}/objects`;
/** The hashes a history records for an item that is gone. */
const HASHES_OF_NOTHING: ReadonlySet<string> = new Set(HISTORY_HASH_ALGORITHMS.flatMap((algorithm) =>
  SUPPORTED_HISTORY_ITEM_HASH_VERSIONS.map((version) => hashDocumentForVersion(EMPTY_CANONICAL_DOCUMENT as unknown as ItemDocument, version, algorithm))));

/** The item id an item file name stands for, or undefined for any other file. */
function itemIdOf(file: string): string | undefined {
  const extension = ITEM_FILE_EXTENSIONS.find((candidate) => file.toLowerCase().endsWith(candidate));
  return extension === undefined || file.length === extension.length ? undefined : file.slice(0, -extension.length);
}

/** Which item of the histories a file name belongs to, or undefined for none. */
type FileOwner = (file: string) => string | undefined;

/**
 * Tell which item each file belongs to: the one with exactly its spelling, or
 * else one that differs in case only. A file system that ignores case can hold
 * the file and the history of one item in two spellings, and one that does not
 * can hold two items whose ids differ in nothing else.
 */
function fileOwners(ids: readonly string[]): FileOwner {
  const exact = new Set(ids);
  const folded = new Map(ids.map((id) => [id.toLowerCase(), id]));
  return (file) => {
    const id = itemIdOf(file);
    return id === undefined || exact.has(id) ? id : folded.get(id.toLowerCase());
  };
}

/** List a folder, or name why not: it is gone, or it cannot be read. */
async function listFolder(directory: string): Promise<Dirent[] | "absent" | "unreadable"> {
  try {
    return await readdir(directory, { withFileTypes: true });
  } catch (error: unknown) {
    if (!isFileAbsentError(error)) return "unreadable";
    // Some file systems do not tell the kind of an entry. Then each one is looked up, and one that is gone by then fails the listing of a folder that is there.
    return readdir(directory).then(() => "unreadable", () => "absent");
  }
}

/** What a folder holds, or why nobody can say. */
type FolderListing = Awaited<ReturnType<typeof listFolder>>;

/** The files in a listed folder, none for one that is gone, and undefined when it cannot be listed. */
async function filesOf(directory: string, listing: FolderListing): Promise<string[] | undefined> {
  if (listing === "absent") return [];
  // The names alone need no look at each entry.
  if (listing === "unreadable") return readdir(directory).catch(() => undefined);
  return listing.filter((entry) => !entry.isDirectory()).map(({ name }) => name);
}

/**
 * Whether a history ends with its item deleted. Maintenance can record more
 * behind the deletion, such as a redaction, which leaves the item gone. A
 * history whose end cannot be read does not say so.
 */
async function endsWithDeletion(historyPath: string): Promise<boolean> {
  try {
    const handle = await open(historyPath);
    let tail: string;
    try {
      const { size } = await handle.stat();
      const bytes = Buffer.alloc(Math.min(size, HISTORY_TAIL_BYTES));
      await handle.read(bytes, 0, bytes.length, size - bytes.length);
      tail = bytes.toString("utf8").trimEnd();
      if (size > bytes.length && !tail.includes("\n")) tail = (await readFile(historyPath, "utf8")).trimEnd();
    } finally {
      await handle.close();
    }
    const last = JSON.parse(tail.slice(tail.lastIndexOf("\n") + 1)) as { op?: unknown; after_hash?: unknown };
    return last.op === "delete" || HASHES_OF_NOTHING.has(last.after_hash as string);
  } catch {
    return false;
  }
}

/** The items without a file in a known folder: deleted ones, and those the search is for. Only their histories tell which is which. */
interface AbsentItems {
  ids: ReadonlySet<string>;
  ownerOf: FileOwner;
  /** The folders listed to find them, so the search lists none of these again. One that failed is not among them. */
  listings: ReadonlyMap<string, Dirent[]>;
}

/** The items with a file in one of some folders. */
async function itemsHeld(root: string, folders: ReadonlySet<string>, ownerOf: FileOwner): Promise<ReadonlySet<string | undefined>> {
  const names = await Promise.all([...folders].map(async (folder) => {
    const directory = path.join(root, folder);
    return filesOf(directory, await listFolder(directory));
  }));
  return new Set(names.flatMap((files) => files ?? []).map(ownerOf));
}

/** The items the histories name and no known folder holds; undefined when nobody can list the histories. */
async function listAbsentItems(root: string, knownFolders: ReadonlySet<string>): Promise<AbsentItems | undefined> {
  const listings = new Map<string, Dirent[]>();
  const [histories, ...known] = await Promise.all([HISTORY_FOLDER, ...knownFolders].map(async (folder) => {
    const directory = path.join(root, folder);
    const listing = await listFolder(directory);
    if (typeof listing !== "string") listings.set(folder, listing);
    return filesOf(directory, listing);
  }));
  if (histories === undefined) return undefined;
  const ids = histories
    .filter((name) => name.endsWith(HISTORY_EXTENSION))
    .map((name) => name.slice(0, -HISTORY_EXTENSION.length))
    .filter((id) => id !== WORKSPACE_HISTORY_ID);
  const ownerOf = fileOwners(ids);
  const held = new Set(known.flatMap((names) => names ?? []).map(ownerOf));
  return { ids: new Set(ids.filter((id) => !held.has(id))), ownerOf, listings };
}

/** Those of some items whose history does not end with their deletion. With `most`, reading ends once there are as many. */
async function withoutDeleted(root: string, ids: readonly string[], most = Number.POSITIVE_INFINITY): Promise<ReadonlySet<string>> {
  const remaining = new Set<string>();
  for (let start = 0; start < ids.length && remaining.size < most; start += HISTORY_BATCH) {
    await Promise.all(ids.slice(start, start + HISTORY_BATCH).map(async (id) => {
      if (!(await endsWithDeletion(path.join(root, HISTORY_FOLDER, `${id}${HISTORY_EXTENSION}`)))) remaining.add(id);
    }));
  }
  return remaining;
}

/** A folder the search looks into; one behind a link is listed, and nothing below it, so a link upwards ends. */
interface SearchedFolder {
  folder: string;
  linked: boolean;
}

/** The folders below a listed one, those behind a link last. */
function foldersBelow({ folder, linked }: SearchedFolder, entries: readonly Dirent[]): SearchedFolder[] {
  if (linked) return [];
  return entries
    .filter((entry) => (entry.isDirectory() || entry.isSymbolicLink()) && !SKIPPED_FOLDERS.has(entry.name))
    .map((entry) => ({ folder: folder === "" ? entry.name : `${folder}/${entry.name}`, linked: entry.isSymbolicLink() }))
    .filter((below) => below.folder.toLowerCase() !== SNAPSHOT_COPIES);
}

/** List the folders of one level that are not listed yet, and name those that cannot be listed. */
async function listLevel(root: string, level: readonly SearchedFolder[], known: AbsentItems["listings"]): Promise<{ listed: Array<{ at: SearchedFolder; entries: Dirent[] }>; unreadable: string[] }> {
  const results = await Promise.all(level.map(async (at) => ({ at, entries: known.get(at.folder) ?? (await listFolder(path.join(root, at.folder))) })));
  return {
    listed: results.flatMap(({ at, entries }) => (typeof entries === "string" ? [] : [{ at, entries }])),
    unreadable: results.filter(({ entries }) => entries === "unreadable").map(({ at }) => at.folder),
  };
}

/** The absent items among the files of one folder; a folder can be named like an item file and is none. */
function absentItemsIn(folder: string, entries: readonly Dirent[], { ids, ownerOf }: AbsentItems): Array<[id: string, file: string]> {
  return entries.filter((entry) => !entry.isDirectory()).flatMap(({ name }) => {
    const id = ownerOf(name);
    return id !== undefined && ids.has(id) ? [[id, folder === "" ? name : `${folder}/${name}`]] : [];
  });
}

/**
 * Find the files of the absent items, level by level, so a copy further down
 * does not take the place of an item.
 */
async function locateItems(root: string, absent: AbsentItems): Promise<{ files: Map<string, string>; unreadable: string[] }> {
  const files = new Map<string, string>();
  const unreadable: string[] = [];
  let level: SearchedFolder[] = [{ folder: "", linked: false }];
  while (level.length > 0 && files.size < absent.ids.size) {
    const found = await listLevel(root, level, absent.listings);
    unreadable.push(...found.unreadable);
    for (const { at, entries } of found.listed) {
      for (const [id, file] of absentItemsIn(at.folder, entries, absent)) if (!files.has(id)) files.set(id, file);
    }
    level = found.listed
      .flatMap(({ at, entries }) => foldersBelow(at, entries))
      .sort((left, right) => Number(left.linked) - Number(right.linked) || left.folder.localeCompare(right.folder));
  }
  return { files, unreadable };
}

/** The type an item file names, or undefined when it cannot be read as this item. */
async function readItemType(file: string, id: string, schema: RuntimeSchemaSettings | undefined): Promise<string | undefined> {
  try {
    const { metadata } = parseItemDocument(decodeUtf8File(await readFile(file)), { format: getItemFormatFromPath(file) as ItemFormat, schema });
    return metadata.id.toLowerCase() === id.toLowerCase() ? metadata.type : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The rules for the fields of an item whose package is not loaded. Its fields
 * are unknown for the same reason as its type, so they are no defect of the
 * file, also in a tracker that refuses unknown fields.
 */
export function unregisteredItemSchema(schema: RuntimeSchemaSettings | undefined): RuntimeSchemaSettings | undefined {
  return schema === undefined ? undefined : { ...schema, unknown_field_policy: "allow" };
}

/**
 * Count the items in folders that no type of the given map owns. The histories
 * name the items: one whose history does not end with its deletion, that no
 * known folder holds and whose file lies elsewhere in the tracker is left out.
 * So notes, data and copies a package keeps beside the items do not count. The
 * search does not enter `.git`, `node_modules`, the copies in workspace
 * snapshots or the folders below a link.
 * The files are looked for first, and only the history of an item that has one
 * is read, so deleted items cost no more than their names (pm-gh1952). Without
 * any item left out, this lists the folders of the tracker once and opens
 * nothing. Only a folder that cannot be listed takes a look at the histories
 * of the items without a file, to know whether it can hold one of them.
 */
export async function findUnregisteredItems(
  pmRoot: string,
  typeToFolder: Readonly<Record<string, string>>,
  schema?: RuntimeSchemaSettings,
): Promise<UnregisteredItemScan> {
  const root = path.resolve(pmRoot);
  const knownFolders = new Set(Object.values(typeToFolder).map((folder) => path.relative(root, path.resolve(root, folder)).split(path.sep).join("/")));
  const absent = await listAbsentItems(root, knownFolders);
  if (absent === undefined) return { folders: [], unreadable_folders: [HISTORY_FOLDER], item_files: [] };
  const { files, unreadable } = await locateItems(root, absent);
  const leftOut = await withoutDeleted(root, [...files.keys()]);
  // An item can be created during the search, and a known folder can be reached by another name as well.
  const held = leftOut.size > 0 ? await itemsHeld(root, knownFolders, absent.ownerOf) : new Set();
  // Whoever reads the items of a known folder reports that it cannot be listed.
  const closed = unreadable.filter((folder) => !knownFolders.has(folder));
  const sought = closed.length > 0 && (await withoutDeleted(root, [...absent.ids].filter((id) => !files.has(id)), 1)).size > 0;
  // A type is the same whatever the case of its letters, as in the registry.
  const folderOfType = new Map(Object.entries(typeToFolder).map(([type, folder]) => [type.toLowerCase(), folder]));
  const folders = new Map<string, UnregisteredItemFolder>();
  const found = [...files].filter(([id]) => leftOut.has(id) && !held.has(id)).sort(([, left], [, right]) => left.localeCompare(right));
  for (const [id, file] of found) {
    const folder = path.posix.dirname(file);
    const described = folders.get(folder) ?? { folder, item_count: 0 };
    folders.set(folder, described);
    described.item_count += 1;
    if (described.item_type !== undefined) continue;
    const type = await readItemType(path.join(root, file), id, unregisteredItemSchema(schema));
    if (type === undefined) continue;
    described.item_type = type;
    const registered = folderOfType.get(type.toLowerCase());
    if (registered !== undefined) described.registered_folder = registered;
  }
  return {
    folders: [...folders.values()].sort((left, right) => left.folder.localeCompare(right.folder)),
    unreadable_folders: sought ? closed.map((folder) => folder || ".").sort() : [],
    item_files: found.map(([, file]) => file),
  };
}

/** The warnings of a read that leaves out what the search found: a count for each folder, and the folders nobody could look into. */
export function unregisteredItemWarnings(scan: UnregisteredItemScan): string[] {
  return [
    ...scan.folders.map(({ folder, item_count: count }) => `item_list_type_unregistered:${folder}:${count}`),
    ...scan.unreadable_folders.map((folder) => `item_list_directory_read_failed:${folder}`),
  ];
}

/** Stands in a step for the type of items that cannot be read. */
const UNREAD_TYPE = "<Type>";

/** A folder as `--folder` takes it: it drops blanks at the end unless a slash follows them, and refuses the plain dot of the tracker. */
const folderArgument = (folder: string): string => (folder === "." || folder !== folder.trimEnd() ? `${folder}/` : folder);

/** How to get the items of one type into a read without its package: the folder with most of them for the type, and the others moved there. */
function typeSteps(scope: readonly string[], type: string, folders: readonly UnregisteredItemFolder[]): string[] {
  const registered = folders[0]!.registered_folder;
  const target = registered ?? [...folders].sort((left, right) => right.item_count - left.item_count)[0]!.folder;
  const others = folders.map(({ folder }) => folder).filter((folder) => folder !== target);
  if (registered === undefined && !isDeclarableTypeName(type) && type !== UNREAD_TYPE) return [`Only a package can register the type ${type}, because pm schema add-type does not take this name.`];
  return [
    // Declaring a known type again would move the type to this folder and leave out the items of its own.
    ...(registered === undefined
      ? [`Or declare the type without its package: ${renderPmCommand([...scope, "schema", "add-type", type, "--folder", folderArgument(target)])}. Where the tracker refuses unknown fields, declare those of the package as well.`]
      : []),
    ...(others.length > 0 ? [`Move the item files in ${others.join(", ")} to ${target}, the one folder of the type ${type}, or out of the tracker when they are copies.`] : []),
  ];
}

/** How to get the items of these folders into a read: with the package that registers their type, by declaring it, or in the folder of their type. */
export function unregisteredItemSteps(pmRoot: string, folders: readonly UnregisteredItemFolder[]): string[] {
  const scope = trackerScopeArgs(pmRoot);
  const byType = new Map<string, UnregisteredItemFolder[]>();
  for (const folder of folders) {
    const type = (folder.item_type ?? UNREAD_TYPE).toLowerCase();
    byType.set(type, [...(byType.get(type) ?? []), folder]);
  }
  return [
    ...(folders.some(({ registered_folder: registered }) => registered === undefined)
      ? ["Load the package that registers the type: repeat the read without --no-extensions (SDK: without noExtensions), or install the package in this tracker with pm package install."]
      : []),
    ...[...byType.values()].flatMap((group) => typeSteps(scope, group[0]!.item_type ?? UNREAD_TYPE, group)),
  ];
}
