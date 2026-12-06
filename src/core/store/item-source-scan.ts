/**
 * @module core/store/item-source-scan
 *
 * Judges every item source file against a schema without the listing caches,
 * so a schema that is only proposed can be judged before it is stored.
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

/** What a source scan found: the type folders it could not list and the files the reader refuses. */
export interface ItemSourceScanResult {
  /** Type folders that exist and could not be listed, so their items were not judged. */
  unreadable_folders: string[];
  /** Item files the reader refuses under the judged schema. */
  failures: ItemSourceReadFailure[];
}

function refusalReason(error: unknown): string {
  return String((error as { message?: unknown }).message).replace(
    /^Invalid item metadata:\s*/u,
    "",
  );
}

/**
 * Read every item source file of the given type folders and parse it under the
 * schema, as the read of one item parses it: the bytes must be UTF-8 and the
 * format version one this runtime supports. The files are read from disk: no
 * listing cache is consulted and nothing is persisted, so a schema that is only
 * proposed publishes nothing an ordinary read could be served afterwards.
 */
export async function scanItemSourceFiles(
  pmRoot: string,
  typeToFolder: Record<string, string>,
  schema: RuntimeSchemaSettings,
): Promise<ItemSourceScanResult> {
  const extensionFieldNames = collectRegisteredItemFieldNames(
    getActiveExtensionRegistrations(),
  );
  const result: ItemSourceScanResult = { unreadable_folders: [], failures: [] };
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
      try {
        const bytes = await fs.readFile(path.join(pmRoot, folder, file));
        if (!isUtf8(bytes)) throw new Error("the file is not valid UTF-8");
        parseItemDocument(bytes.toString("utf8"), {
          format: getItemFormatFromPath(file) as ItemFormat,
          requireSupportedFormat: true,
          schema,
          extensionFieldNames,
        });
      } catch (error: unknown) {
        result.failures.push({
          path: `${folder}/${file}`,
          reason: refusalReason(error),
        });
      }
    }
  }
  return result;
}
