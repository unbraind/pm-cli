/**
 * @module sdk/schema/field-document-option
 *
 * Decides whether an item document may carry a schema field's value into
 * create or update options (pm-ee77pc). The value travels under the option the
 * field reads first, so nothing filled in later (a default, a transaction's
 * generated id) can stand in for it. When that option is pm's own, as `id` is
 * for a field keyed `_id`, the document is refused: the value would otherwise
 * become the new item's identity.
 */
import { resolveCandidateOptionKeys } from "../../core/schema/runtime-field-values.js";
import { runtimeFieldOptionTarget, type RuntimeFieldDefinitionResolved } from "../../core/schema/runtime-schema.js";
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import { canonicalMutationOptionKey, declaredMutationOptionKeys } from "../cli-contracts/mutation-option-keys.js";
import { CORE_ITEM_FIELD_KEYS } from "../lifecycle/core-item-fields.js";

/** The two mutations an item document converts to. */
export type DocumentMutationMode = "create" | "update";

/** Controls the mutation handlers read beside their declared options, none of which a caller may set. */
const INTERNAL_OPTION_KEYS = ["runtimeFieldCommands", "documentAnnotationSnapshot", "ownershipMetadataBypass", "ownershipDependencyBypass"] as const;

/** Every option key pm reads for itself. An update's positional id is no option, but its callers spell it `id` too. */
const OWNED_OPTION_KEYS: Readonly<Record<DocumentMutationMode, ReadonlySet<string>>> = {
  create: new Set([...declaredMutationOptionKeys("create"), ...INTERNAL_OPTION_KEYS]),
  update: new Set([...declaredMutationOptionKeys("update"), ...INTERNAL_OPTION_KEYS, "id"]),
};

/** Whether a built-in option, in any declared spelling, writes exactly this item metadata. `rank` is a second spelling of `order` and writes no `rank`. */
function optionWrites(option: string, metadataKey: string, mode: DocumentMutationMode): boolean {
  if (option === "rank") return metadataKey === "order";
  return CORE_ITEM_FIELD_KEYS.has(metadataKey) && canonicalMutationOptionKey(mode, option) === runtimeFieldOptionTarget({ key: metadataKey } as RuntimeFieldDefinitionResolved);
}

/**
 * The option that carries a document value of this field. Refuses the field when pm owns that option; a field that
 * redefines the very metadata the option writes (`component` storing `component`) shares it by design.
 */
export function requireDocumentFieldOption(definition: RuntimeFieldDefinitionResolved, mode: DocumentMutationMode, option = runtimeFieldOptionTarget(definition)): string {
  if (!OWNED_OPTION_KEYS[mode].has(option) || optionWrites(option, definition.metadata_key, mode)) return option;
  throw new PmCliError(
    `Schema field "${definition.key}" stores ${definition.metadata_key}, but it reads the ${mode} option "${option}" that pm owns, so the document's ${definition.metadata_key} cannot be stored safely. No changes were made.`,
    EXIT_CODE.USAGE,
    {
      code: "schema_field_option_pm_owned",
      field: definition.metadata_key,
      required: `A schema field a document fills needs a key, flag and aliases that name no ${mode} option of pm's own.`,
      nextSteps: [
        "List every field that shares an option with pm: pm validate --check-metadata",
        `Give the field another key and keep its metadata_key ${definition.metadata_key}, then retry the same document.`,
      ],
    },
  );
}

/**
 * Refuse a document whose value for a built-in option would also be read as the value of a schema field. The merged
 * request decides which option each field reads; a value the caller gave explicitly is no document value.
 */
export function assertDocumentOptionsUnshared(
  request: { merged: Readonly<Record<string, unknown>>; document: Readonly<Record<string, unknown>>; explicit: Readonly<Record<string, unknown>> },
  fields: readonly RuntimeFieldDefinitionResolved[],
  mode: DocumentMutationMode,
): void {
  for (const definition of fields.filter((field) => field.commands.includes(mode))) {
    const read = resolveCandidateOptionKeys(definition).find((option) => request.merged[option] !== undefined);
    if (read !== undefined && request.document[read] !== undefined && request.explicit[read] === undefined) requireDocumentFieldOption(definition, mode, read);
  }
}
