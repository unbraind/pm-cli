/**
 * @module core/store/item-source-scan
 *
 * Judges every item source file under a proposed schema against today's,
 * without the listing caches, so a schema that is only proposed can be judged
 * before it is stored.
 */
import { isUtf8 } from "node:buffer";
import fs from "node:fs/promises";
import path from "node:path";
import { getActiveExtensionRegistrations } from "../extensions/index.js";
import { collectRegisteredItemFieldNames } from "../extensions/item-fields.js";
import { isFileMissingError } from "../fs/fs-utils.js";
import { parseItemDocument } from "../item/item-format.js";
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
  return (text, file) => {
    try {
      parseItemDocument(text, {
        format: getItemFormatFromPath(file) as ItemFormat,
        requireSupportedFormat: true,
        schema,
        extensionFieldNames,
      });
      return undefined;
    } catch (error: unknown) {
      return refusalReason(error);
    }
  };
}

/**
 * Read every item source file of the given type folders once and judge the
 * same bytes under the proposed schema and, where it refuses them, under
 * today's, as the read of one item parses them: the bytes must be UTF-8 and
 * the format version one this runtime supports. A file counts as stranded only
 * when today's schema reads the bytes the proposed schema refuses; a file that
 * could not be read, or that today's schema refuses too, was never shown to be
 * read today (Codex review rounds 24 and 25 on PR #1848). The files are read
 * from disk: no listing cache is consulted and nothing is persisted, so a
 * schema that is only proposed publishes nothing an ordinary read could be
 * served afterwards.
 */
export async function compareItemSourceFiles(
  pmRoot: string,
  typeToFolder: Record<string, string>,
  current: RuntimeSchemaSettings,
  proposed: RuntimeSchemaSettings,
): Promise<ItemSourceComparison> {
  const extensionFieldNames = collectRegisteredItemFieldNames(
    getActiveExtensionRegistrations(),
  );
  const readsToday = itemReader(current, extensionFieldNames);
  const readsProposed = itemReader(proposed, extensionFieldNames);
  const result: ItemSourceComparison = { unreadable_folders: [], unchecked_files: [], stranded: [] };
  for (const folder of [...new Set(Object.values(typeToFolder))].sort()) {
    let files: string[];
    try {
      files = await fs.readdir(path.join(pmRoot, folder));
    } catch (error: unknown) {
      // A type without items has no folder. Any other failure hides items.
      if (!isFileMissingError(error)) result.unreadable_folders.push(folder);
      continue;
    }
    const itemFiles = files
      .filter((file) =>
        ITEM_FILE_EXTENSIONS.some((ext) => file.toLowerCase().endsWith(ext)),
      )
      .sort();
    for (const file of itemFiles) {
      const source = `${folder}/${file}`;
      const text = await readSourceText(path.join(pmRoot, folder, file));
      const reason = text === undefined ? undefined : readsProposed(text, file);
      if (text === undefined || (reason !== undefined && readsToday(text, file) !== undefined)) {
        result.unchecked_files.push(source);
      } else if (reason !== undefined) {
        result.stranded.push({ path: source, reason });
      }
    }
  }
  return result;
}

/** The file's text, or undefined when it cannot be read or is not UTF-8, so the reader refuses it under any schema. */
async function readSourceText(file: string): Promise<string | undefined> {
  try {
    const bytes = await fs.readFile(file);
    return isUtf8(bytes) ? bytes.toString("utf8") : undefined;
  } catch {
    return undefined;
  }
}
