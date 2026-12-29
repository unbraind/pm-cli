/**
 * @module core/store/item-format-migration
 *
 * Reads and writes tracker storage with format-aware helpers for Item Format Migration.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { getExtensionRegistrationsOf, runActiveOnWriteHooks } from "../extensions/index.js";
import { collectRegisteredItemFieldNames } from "../extensions/item-fields.js";
import {
  decodeUtf8File,
  readFileIfExists,
  removeFileIfExists,
  writeFileAtomic,
} from "../fs/fs-utils.js";
import {
  assertNoItemFileKey,
  normalizeBody,
  parseItemDocument,
  serializeItemDocument,
  withItemText,
} from "../item/item-format.js";
import { ITEM_FILE_KEYS } from "../schema/runtime-schema.js";
import { getItemFormatFromPath, getItemPath } from "./paths.js";
import { isConfigurationOnlySettingsRead } from "./settings.js";
import { resolveTrackerReadScope } from "./tracker-read-scope.js";
import type {
  ItemDocument,
  ItemFormat,
  ItemMetadata,
  ItemType,
  RuntimeSchemaSettings,
} from "../../types/index.js";

interface ItemPathVariants {
  json_markdown?: string;
  toon?: string;
}

/** Documents the item format migration result payload exchanged by command, SDK, and package integrations. */
export interface ItemFormatMigrationResult {
  /** Value that configures or reports target format for this contract. */
  target_format: ItemFormat;
  /** Value that configures or reports scanned for this contract. */
  scanned: number;
  /** Value that configures or reports migrated for this contract. */
  migrated: string[];
  /** Value that configures or reports removed for this contract. */
  removed: string[];
  /** Value that configures or reports warnings for this contract. */
  warnings: string[];
}

function alternateItemFormat(_targetFormat: ItemFormat): ItemFormat {
  return "json_markdown";
}

function normalizeRelativePath(pmRoot: string, absolutePath: string): string {
  return path.relative(pmRoot, absolutePath).replaceAll("\\", "/");
}

function errorSummary(error: unknown): string {
  return String(error)
    .replaceAll(/[^a-zA-Z0-9._-]+/g, "_")
    .slice(0, 120);
}

/** Validate a legacy alternate before deleting it when a preferred current file supplied the migrated content. */
async function assertLegacyAlternateSafeToRemove(
  sourcePath: string,
  current: ItemDocument,
  alternatePath: string,
  context: { schema: RuntimeSchemaSettings; extensionFieldNames: readonly string[] },
): Promise<void> {
  if (sourcePath === alternatePath) return;
  const document = parseItemDocument(decodeUtf8File(await fs.readFile(alternatePath)), {
    format: "json_markdown",
    requireSupportedFormat: true,
    ...context,
  });
  const { body: field, ...metadata } = document.metadata as ItemMetadata & { body?: unknown };
  // A field that repeats the text of either file goes with the leftover one, like that file's own text.
  const isRepeated = typeof field === "string" && ["", document.body, current.body].includes(normalizeBody(field));
  assertNoItemFileKey(isRepeated ? metadata as ItemMetadata : document.metadata);
}

/**
 * The contents a migration stores for an item. It writes no history, so it changes no item: the serializer refuses one
 * whose text would move first, which waits for its next write. A current file of that kind keeps its bytes, so that the
 * leftover beside it can go.
 */
function migratedContents(
  source: { raw: string; format: ItemFormat; document: ItemDocument },
  targetFormat: ItemFormat,
  context: { schema: RuntimeSchemaSettings; extensionFieldNames: readonly string[] },
): string {
  const isKept = source.format === targetFormat && ITEM_FILE_KEYS.some((name) => Object.hasOwn(source.document.metadata, name));
  if (isKept) return source.raw;
  const contents = serializeItemDocument(source.document, { format: targetFormat, ...context });
  // Refuses contents that no read accepts under this schema, so the item stays readable in its older file.
  parseItemDocument(contents, { format: targetFormat, ...context });
  return contents;
}

/** Whether a migration would judge items without the schema files. Nothing tells then whether a converted item still holds what its older file did. */
function lacksSchemaFiles(pmRoot: string, given: RuntimeSchemaSettings | undefined): boolean {
  return given === undefined && isConfigurationOnlySettingsRead(pmRoot);
}

/**
 * Rewrite every item file that is stored in another format and report what changed. An omitted folder map or schema is
 * the one of the tracker's settings, so items of custom types are migrated as well. While settings reads are limited to
 * the settings file, an omitted schema is incomplete, and no file is rewritten.
 */
export async function migrateItemFilesToFormat(
  pmRoot: string,
  targetFormat: ItemFormat,
  op = "item_format:migrate",
  typeToFolder?: Record<string, string>,
  schema?: RuntimeSchemaSettings,
): Promise<ItemFormatMigrationResult> {
  if (targetFormat !== "toon") {
    throw new Error(
      "Only toon item-format migration targets are supported. Markdown item files are legacy read-only input.",
    );
  }
  // The working directory can change while the migration runs.
  const root = path.resolve(pmRoot);
  const migratedIds = new Set<string>();
  const removedPaths = new Set<string>();
  const warnings: string[] = [];
  if (lacksSchemaFiles(root, schema)) {
    return { target_format: targetFormat, scanned: 0, migrated: [], removed: [], warnings: ["item_format_migration_skipped:configuration_only_settings"] };
  }
  const scope = await resolveTrackerReadScope(root, { typeToFolder, schema }, warnings);
  const context = { schema: scope.schema, extensionFieldNames: collectRegisteredItemFieldNames(getExtensionRegistrationsOf(root)) };
  let scanned = 0;
  const alternateFormat = alternateItemFormat(targetFormat);
  const typeEntries = Object.entries(scope.typeToFolder) as Array<[ItemType, string]>;

  for (const [itemType, folder] of typeEntries) {
    const directoryPath = path.join(root, folder);
    let files: string[] = [];
    try {
      files = await fs.readdir(directoryPath);
    } catch {
      continue;
    }

    const variantsById = new Map<string, ItemPathVariants>();
    for (const file of files) {
      const absolutePath = path.join(directoryPath, file);
      const itemFormat = getItemFormatFromPath(absolutePath);
      if (!itemFormat) {
        continue;
      }
      const extension = path.extname(file);
      const itemId = file.slice(0, file.length - extension.length).trim();
      if (itemId.length === 0) {
        continue;
      }
      const entry = variantsById.get(itemId) ?? {};
      entry[itemFormat] = absolutePath;
      variantsById.set(itemId, entry);
    }

    const itemIds = [...variantsById.keys()].sort((left, right) =>
      left.localeCompare(right),
    );
    for (const itemId of itemIds) {
      const variants = variantsById.get(itemId) as ItemPathVariants;
      scanned += 1;
      // Items already present only in the target format need no migration: there
      // is no legacy alternate-format file to convert or remove. Skip the
      // read/parse/serialize/compare round-trip for them. This is the dominant
      // cost of the pre-mutation format sync, which runs on every mutation and
      // would otherwise re-parse the entire corpus (O(items)) each time.
      const alternatePath = variants[alternateFormat];
      if (!alternatePath) {
        continue;
      }
      const sourcePath = variants[targetFormat] ?? alternatePath;
      const sourceFormat =
        sourcePath === variants[targetFormat] ? targetFormat : alternateFormat;
      let examinedPath = sourcePath;
      try {
        // Replacement characters in the new file would be all that is left once the old one is removed.
        const sourceRaw = decodeUtf8File(await fs.readFile(sourcePath));
        const document = parseItemDocument(sourceRaw, {
          format: sourceFormat,
          requireSupportedFormat: true,
          ...context,
          onWarning: (warning) =>
            warnings.push(
              `item_format_migration_parse_warning:${itemId}:${warning}`,
            ),
        });
        examinedPath = alternatePath;
        await assertLegacyAlternateSafeToRemove(sourcePath, withItemText(document), alternatePath, context);
        examinedPath = sourcePath;
        const targetPath = getItemPath(
          root,
          itemType,
          itemId,
          targetFormat,
          scope.typeToFolder,
        );
        const serializedTarget = migratedContents({ raw: sourceRaw, format: sourceFormat, document }, targetFormat, context);
        const existingTargetRaw = await readFileIfExists(targetPath);
        if (existingTargetRaw !== serializedTarget) {
          await writeFileAtomic(targetPath, serializedTarget);
          warnings.push(
            ...(await runActiveOnWriteHooks({
              path: targetPath,
              scope: "project",
              op,
            })),
          );
          migratedIds.add(itemId);
        }

        // The legacy alternate (.md) was enumerated from disk above and is always
        // a distinct path from the .toon target, so once the parse succeeds we
        // remove it unconditionally. removeFileIfExists tolerates a concurrently
        // removed file, so no pre-check is needed.
        await removeFileIfExists(alternatePath);
        removedPaths.add(normalizeRelativePath(root, alternatePath));
        warnings.push(
          ...(await runActiveOnWriteHooks({
            path: alternatePath,
            scope: "project",
            op: `${op}:remove`,
          })),
        );
        migratedIds.add(itemId);
      } catch (error) {
        warnings.push(
          `item_format_migration_skipped:${normalizeRelativePath(root, examinedPath)}:${errorSummary(error)}`,
        );
      }
    }
  }

  return {
    target_format: targetFormat,
    scanned,
    migrated: [...migratedIds].sort((left, right) => left.localeCompare(right)),
    removed: [...removedPaths].sort((left, right) => left.localeCompare(right)),
    warnings,
  };
}
