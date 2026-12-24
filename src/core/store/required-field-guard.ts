/**
 * @module core/store/required-field-guard
 *
 * No read accepts an item that lacks a value its schema requires, so a write
 * that would drop one is refused before anything is stored (pm-6gb5ea).
 */
import { MissingSchemaFieldsError, parseItemDocument } from "../item/item-format.js";
import { resolveRuntimeFieldRegistry } from "../schema/runtime-schema.js";
import { EXIT_CODE, ITEM_METADATA_KEY_ORDER } from "../shared/constants.js";
import { PmCliError } from "../shared/errors.js";
import type { PmSettings } from "../../types/index.js";
import { getItemFormatFromPath } from "./paths.js";

/**
 * Read contents about to be stored the way every read will, and refuse them when the value of a schema field is missing
 * that a read needs, because the schema or, for a field storing the title say, every item requires it. Contents that are
 * no item, or that a read refuses for another reason, are not judged.
 */
export function assertRequiredFieldsStored(id: string, itemPath: string, contents: string, settings: PmSettings): void {
  const format = getItemFormatFromPath(itemPath);
  const { definitions } = resolveRuntimeFieldRegistry(settings.schema);
  if (format === null || definitions.length === 0) return;
  try {
    parseItemDocument(contents, { format, schema: settings.schema });
  } catch (error: unknown) {
    const missing = error instanceof MissingSchemaFieldsError ? error.missing
      : definitions.filter(({ metadata_key: key }) => key === (error as PmCliError).context?.field && ITEM_METADATA_KEY_ORDER.includes(key));
    if (missing.length === 0) return;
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
}
