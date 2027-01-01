/**
 * @module core/store/item-source-scan
 *
 * Judges every item source file under a proposed schema against today's, as the
 * files store their values, so a schema that is only proposed can be judged
 * before it is stored.
 */
import { isUtf8 } from "node:buffer";
import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { getActiveExtensionRegistrations } from "../extensions/index.js";
import { collectRegisteredItemFieldNames } from "../extensions/item-fields.js";
import { isFileMissingError } from "../fs/fs-utils.js";
import { parseItemDocument, withResolvedItemSchema } from "../item/item-format.js";
import { openItemFileCoverage } from "./item-metadata-cache.js";
import { ITEM_FILE_EXTENSIONS, getItemFormatFromPath } from "./paths.js";
import type { ItemFormat, RuntimeSchemaSettings } from "../../types/index.js";

/** One item source file the item reader refuses under the judged schema. */
export interface ItemSourceReadFailure {
  /** The file below the tracker root, as `<folder>/<file>`. */
  path: string;
  /** Why the reader refuses the file. */
  reason: string;
}

/** What judging the stored items under a proposed schema, against today's, found. */
export interface ItemSourceComparison {
  /** Type folders that exist and could not be listed, so their items were not judged. */
  unreadable_folders: string[];
  /**
   * Item files the proposed schema could not be shown to read: the file could
   * not be read, or today's schema already refuses the same bytes.
   */
  unchecked_files: string[];
  /** Item files today's schema reads and the proposed schema refuses, the same bytes judged under both. */
  stranded: ItemSourceReadFailure[];
}

function refusalReason(error: unknown): string {
  return String((error as { message?: unknown }).message).replace(
    /^Invalid item metadata:\s*/u,
    "",
  );
}

/** The reason the item reader refuses a source text under the schema, or undefined when it reads it. */
function itemReader(
  schema: RuntimeSchemaSettings,
  extensionFieldNames: readonly string[],
): (text: string, file: string) => string | undefined {
  const itemSchema = withResolvedItemSchema({ schema, extensionFieldNames, requireSupportedFormat: true });
  return (text, file) => {
    try {
      parseItemDocument(text, { ...itemSchema, format: getItemFormatFromPath(file) as ItemFormat });
      return undefined;
    } catch (error: unknown) {
      return refusalReason(error);
    }
  };
}

/** What a caller knows about the difference between both schemas, so that files it cannot concern need no reading. */
export interface ItemSourceDifference {
  /** The schema the listings of the tracker use today, under which its index is kept. */
  listedSchema: RuntimeSchemaSettings;
  /** The metadata keys of every field the schemas read differently, none of which the proposed one requires. */
  optionalKeys: readonly string[];
}

/** A key whose letters stand in a file just as they are, unless an escape sequence spells them. */
const PLAIN_KEY = /^[\w-]+$/u;

/**
 * Tell from its bytes which file reads the same under both schemas: the index shows that today's reads them, and they
 * name no key the schemas read differently, not even in an escaped spelling. An optional field says nothing about an
 * item without a value for it. What the index says about the item does not count, because reading an item can drop a
 * value its file holds.
 */
async function findUnaffectedFiles(
  pmRoot: string,
  typeToFolder: Record<string, string>,
  extensionFieldNames: readonly string[],
  difference: ItemSourceDifference | undefined,
): Promise<(source: string, bytes: Buffer) => boolean> {
  // Every object has a value under a name it inherits.
  if (difference === undefined || difference.optionalKeys.some((key) => !PLAIN_KEY.test(key) || key in {})) return () => false;
  const spellings = [...difference.optionalKeys, "\\u"];
  const isCovered = await openItemFileCoverage(pmRoot, { typeToFolder, schema: difference.listedSchema, extensionFieldNames });
  return (source, bytes) => !spellings.some((spelling) => bytes.includes(spelling)) && isCovered(path.normalize(source), bytes);
}

/**
 * Read every item source file of the given type folders once and judge the
 * same bytes under the proposed schema and, where it refuses them, under
 * today's, as the read of one item parses them: the bytes must be UTF-8 and
 * the format version one this runtime supports. A file counts as stranded only
 * when today's schema reads the bytes the proposed schema refuses; a file that
 * could not be read, or that today's schema refuses too, was never shown to be
 * read today (Codex review rounds 24 and 25 on PR #1848). Every value is judged
 * as the file stores it, and nothing is persisted, so a schema that is only
 * proposed publishes nothing an ordinary read could be served afterwards. With
 * a `difference` only the files it can concern are decoded (pm-gh1969).
 */
export async function compareItemSourceFiles(
  pmRoot: string,
  typeToFolder: Record<string, string>,
  current: RuntimeSchemaSettings,
  proposed: RuntimeSchemaSettings,
  difference?: ItemSourceDifference,
): Promise<ItemSourceComparison> {
  const extensionFieldNames = collectRegisteredItemFieldNames(
    getActiveExtensionRegistrations(),
  );
  const readers = { today: itemReader(current, extensionFieldNames), proposed: itemReader(proposed, extensionFieldNames) };
  const isUnaffected = await findUnaffectedFiles(pmRoot, typeToFolder, extensionFieldNames, difference);
  const result: ItemSourceComparison = { unreadable_folders: [], unchecked_files: [], stranded: [] };
  for (const folder of await typeFolders(pmRoot, typeToFolder)) {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(path.join(pmRoot, folder), { withFileTypes: true });
    } catch (error: unknown) {
      // A type without items has no folder. Any other failure hides items.
      if (!isFileMissingError(error)) result.unreadable_folders.push(folder);
      continue;
    }
    // A directory named like an item file is no item, even one that cannot be opened: a nested type folder
    // is judged as its own folder (Codex review rounds 26 and 27 on PR #1848).
    const itemFiles = entries
      .filter((entry) => !entry.isDirectory())
      .map((entry) => entry.name)
      .filter((file) =>
        ITEM_FILE_EXTENSIONS.some((ext) => file.toLowerCase().endsWith(ext)),
      )
      .sort();
    for (const file of itemFiles) {
      const source = `${folder}/${file}`;
      const bytes = await readSourceBytes(path.join(pmRoot, folder, file));
      // A link to a directory is listed as a link: reading it tells.
      if (bytes === DIRECTORY || (bytes !== undefined && isUnaffected(source, bytes))) continue;
      judgeSource(result, readers, source, bytes !== undefined && isUtf8(bytes) ? bytes.toString("utf8") : undefined);
    }
  }
  return result;
}

type SourceReader = (text: string, file: string) => string | undefined;

/**
 * Record one source file in the comparison: unchecked when it could not be
 * read, is not UTF-8, or today's reader refuses it too, stranded when only the proposed
 * reader refuses it.
 */
function judgeSource(
  result: ItemSourceComparison,
  readers: { today: SourceReader; proposed: SourceReader },
  source: string,
  text: string | undefined,
): void {
  const reason = text === undefined ? undefined : readers.proposed(text, source);
  if (text === undefined || (reason !== undefined && readers.today(text, source) !== undefined)) {
    result.unchecked_files.push(source);
  } else if (reason !== undefined) {
    result.stranded.push({ path: source, reason });
  }
}

/**
 * The type folders below the tracker root, each listed once: two spellings of
 * one folder (`tasks/` or `./tasks` beside `tasks`, or a link to it) would
 * judge, and count, its files twice (Codex review rounds 26 and 27 on PR
 * #1848). Each is named by its path from the root, with forward slashes (`.`
 * for the root itself), and the first name in name order speaks for a folder
 * that two names reach.
 */
async function typeFolders(pmRoot: string, typeToFolder: Record<string, string>): Promise<string[]> {
  const named = Object.values(typeToFolder).map(
    (folder) => path.relative(pmRoot, path.resolve(pmRoot, folder)).split(path.sep).join("/") || ".",
  );
  const reached = new Set<string>();
  const folders: string[] = [];
  for (const folder of [...new Set(named)].sort()) {
    const directory = path.join(pmRoot, folder);
    // A folder that cannot be resolved is listed by its name, and the listing reports why it was not read.
    const identity = await fs.realpath(directory).catch(() => directory);
    if (reached.has(identity)) continue;
    reached.add(identity);
    folders.push(folder);
  }
  return folders;
}

/** What {@link readSourceBytes} returns for a directory, which is no item file. */
const DIRECTORY = Symbol("directory");

/** The bytes of a file; undefined when it cannot be read, or {@link DIRECTORY} for a directory. */
async function readSourceBytes(file: string): Promise<Buffer | undefined | typeof DIRECTORY> {
  try {
    return await fs.readFile(file);
  } catch (error: unknown) {
    return (error as { code?: unknown }).code === "EISDIR" ? DIRECTORY : undefined;
  }
}
