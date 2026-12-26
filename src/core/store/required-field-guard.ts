/**
 * @module core/store/required-field-guard
 *
 * A write never stores an item its own reader refuses: one that lacks a value
 * its schema requires (pm-6gb5ea), or one that holds a value no read accepts,
 * such as a priority of 5 a schema field stored there (pm-d3eruu).
 */
import { MissingSchemaFieldsError, parseItemDocument } from "../item/item-format.js";
import { reservedItemFileKey, resolveRuntimeFieldRegistry, type RuntimeFieldDefinitionResolved } from "../schema/runtime-schema.js";
import { EXIT_CODE, ITEM_METADATA_KEY_ORDER } from "../shared/constants.js";
import { PmCliError } from "../shared/errors.js";
import type { ItemDocument, PmSettings } from "../../types/index.js";
import { getItemFormatFromPath } from "./paths.js";

/** What a write is about to store, with the document pm made it from unless an extension supplied the contents. */
export interface StoredContentsCandidate {
  /** The settings whose schema a read judges the item by. */
  settings: PmSettings;
  /** Item fields registered extensions add, which a read accepts beside the schema's. */
  extensionFieldNames?: readonly string[];
  /** Absent when a storage service supplied the contents, which only that service may be able to read. */
  document?: ItemDocument;
}

/**
 * Read contents about to be stored the way every read will, and refuse them when no read would accept them. Contents a
 * storage service supplied are judged only for a missing value of a schema field a read needs, because the schema or,
 * for a field storing the title say, every item requires it. Returns what a read makes of them, or undefined where that
 * was not judged.
 */
export function assertStoredContentsReadable(id: string, itemPath: string, contents: string, candidate: StoredContentsCandidate): ItemDocument | undefined {
  const { settings, document, extensionFieldNames } = candidate;
  const format = getItemFormatFromPath(itemPath);
  if (format === null) return undefined;
  try {
    const reserved = document === undefined ? undefined : reservedItemFileKey(document.metadata);
    if (reserved !== undefined) {
      throw new PmCliError(`The item file reserves the name ${reserved}, so the value stored under it would be lost or read back as the item.`, EXIT_CODE.USAGE, { code: "invalid_argument_value", field: reserved });
    }
    return parseItemDocument(contents, { format, schema: settings.schema, extensionFieldNames });
  } catch (error: unknown) {
    const refusal = error as PmCliError;
    const lacks = (key: string): boolean => key === refusal.context?.field && ITEM_METADATA_KEY_ORDER.includes(key) && (document?.metadata as Record<string, unknown> | undefined)?.[key] === undefined;
    const missing = error instanceof MissingSchemaFieldsError ? error.missing : resolveRuntimeFieldRegistry(settings.schema).definitions.filter(({ metadata_key: key }) => lacks(key));
    if (missing.length > 0) refuseMissingValue(id, missing);
    if (document === undefined) return undefined;
    throw new PmCliError(`${id} would hold a value no read accepts, so no changes were made. ${refusal.message}`, EXIT_CODE.USAGE, refusal.context);
  }
}

/** Throw the typed refusal for a write that would leave an item without values its schema requires. */
function refuseMissingValue(id: string, missing: readonly RuntimeFieldDefinitionResolved[]): never {
  const named = missing.map((definition) => definition.key).join(", ");
  const required = `Repeat the request with a value for ${named}, or without the change that removes it.`;
  throw new PmCliError(`${id} needs a value for the schema field ${named}, and this change would leave it without one. No changes were made.`, EXIT_CODE.USAGE, {
    code: "required_schema_field_missing",
    field: missing[0]!.key,
    required,
    recovery: { missing: missing.map((definition) => `--${definition.cli_flag}`) },
    nextSteps: [required, "If items of this type no longer need a field the schema requires, make it optional in the schema first."],
  });
}
