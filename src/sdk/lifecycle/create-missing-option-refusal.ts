/**
 * @module sdk/lifecycle/create-missing-option-refusal
 *
 * The aggregated `missing_required_option` refusal of `pm create`: every
 * required create option, type option and schema-field flag the invocation did
 * not supply, refused in one envelope with a type-aware example. Under strict
 * create mode its next steps also offer the routes that leave an option absent,
 * but only those the rest of the create admits (see strict-create-routes):
 * progressive mode when it relaxes every missing input, and a reasoned
 * deferral for each deferrable missing field (pm-24v8le), worded like the
 * cleared-value refusal's.
 */
import { commandOptionFlagLabel } from "../../core/item/type-registry.js";
import { mutationOptionLabel, type MutationInputAudience } from "../../core/item/literal-mutation-input.js";
import type { RuntimeFieldDefinitionResolved } from "../../core/schema/runtime-schema.js";
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import { shouldRequireFieldOnCreate } from "../../core/schema/runtime-field-values.js";
import { missingRequiredSchemaFields } from "../../core/item/item-format.js";
import type { RuntimeFieldRegistry } from "../../core/schema/runtime-schema.js";
import { ITEM_METADATA_KEY_ORDER } from "../../core/shared/constants.js";
import { strictCreateDeferralStep, strictCreateProgressiveStep, type StrictCreateRoutes } from "./strict-create-routes.js";

/** Truthful empty-collection alternatives for strict required create fields. */
export const CLEAR_FLAG_BY_REQUIRED_CREATE_FLAG: Readonly<Record<string, string>> = {
  "--comment": "--clear-comments",
  "--dep": "--clear-deps",
  "--doc": "--clear-docs",
  "--event": "--clear-events",
  "--file": "--clear-files",
  "--learning": "--clear-learnings",
  "--note": "--clear-notes",
  "--reminder": "--clear-reminders",
  "--test": "--clear-tests",
  "--type-option": "--clear-type-options",
};

/** The create flag labels of missing option keys, deduplicated and sorted. */
export function missingCreateOptionFlags(optionKeys: readonly string[]): string[] {
  return [...new Set(optionKeys.map((optionKey) => commandOptionFlagLabel("create", optionKey)))].sort((left, right) => left.localeCompare(right));
}

/** What the missing-option refusal reports. */
export interface MissingCreateOptionsInput {
  /** Every missing input as a flag label (create options, `--type-option key=<value>`, schema-field flags), sorted. */
  combinedMissingFlags: string[];
  /** Canonical item type name. */
  type: string;
  /** The type-aware create example for the missing create options and type options. */
  typeExample: string;
  /** Missing schema fields required on create, for their flag syntax. */
  missingRequiredRuntimeFields: readonly RuntimeFieldDefinitionResolved[];
  /** Whether the type accepts `--schedule-preset lightweight`. */
  schedulePresetType: boolean;
  /** Whose vocabulary the deferral and progressive steps speak (GH-1655). */
  audience: MutationInputAudience;
  /** The strict-mode routes the rest of the create admits; undefined outside strict mode. */
  routes: StrictCreateRoutes | undefined;
}

/** The syntax of each missing schema-field flag, by its declared value type. */
function runtimeFieldSyntax(fields: readonly RuntimeFieldDefinitionResolved[]): Array<{ example: string; description: string }> {
  return fields.map((field) => {
    const placeholder =
      field.type === "boolean"
        ? "<true|false>"
        : field.type === "array"
          ? "<json-array>"
          : field.type === "object"
            ? "<json-object>"
            : field.type === "number"
              ? "<number>"
              : field.type === "string_array" || field.repeatable
                ? "<value>"
                : "<string>";
    return {
      example: `--${field.cli_flag} ${placeholder}`,
      description: `--${field.cli_flag} maps to ${field.metadata_key} (${field.type}${field.repeatable ? ", repeatable" : ""})`,
    };
  });
}

/** The strict routes besides a value: a deferral for deferrable fields, then progressive mode (and the lightweight schedule preset that implies it) when it relaxes every missing input. */
function strictRouteSteps(input: MissingCreateOptionsInput, routes: StrictCreateRoutes): string[] {
  const block = routes.templateBlocksRetry;
  if (block !== undefined) {
    const unset = mutationOptionLabel(input.audience, "unset");
    const reason = `clears the author through its ${unset} list, and an enforced workflow policy may require one. The author identifies who runs the command, so no value overrides the template's clear of it`;
    return [`Template "${block.template}" ${reason}, so no retry is offered with this template. Correct the template, or create without it.`];
  }
  return [
    ...(routes.deferFields.length > 0 ? [strictCreateDeferralStep(routes, input.audience, "inventing one")] : []),
    ...(routes.progressiveRelaxes ? [strictCreateProgressiveStep(input.audience)] : []),
    ...(routes.progressiveRelaxes && input.schedulePresetType ? ['For minimal scheduling inputs, try "--schedule-preset lightweight".'] : []),
  ];
}

/**
 * Throw the aggregated `missing_required_option` error for the required create
 * options, type options and schema-field flags one invocation did not supply.
 * A strict-mode invocation also carries a compact recovery envelope. The
 * caller invokes it only when something is missing, after deciding the routes.
 */
export function assertNoMissingRequiredCreateOptions(input: MissingCreateOptionsInput): never {
  const { combinedMissingFlags, type, routes } = input;
  const syntax = runtimeFieldSyntax(input.missingRequiredRuntimeFields);
  const nextValidExample = [input.typeExample, ...syntax.map((field) => field.example)].join(" ");
  const nextSteps = [
    `Run "pm create --help --type ${type}" for type-aware required option guidance.`,
    ...combinedMissingFlags
      .filter((flag) => flag === "--title")
      .map(() => `Title can also be passed as the first positional argument (example: pm create "Your title" --type ${type}).`),
    ...(routes === undefined ? [] : strictRouteSteps(input, routes)),
  ];
  if (syntax.length > 0) {
    nextSteps.push(`Required custom field formats: ${syntax.map((field) => field.description).join("; ")}.`);
  }
  const collectionClearFlags = [
    ...new Set(
      combinedMissingFlags.flatMap((flag) => {
        const clearFlag = CLEAR_FLAG_BY_REQUIRED_CREATE_FLAG[flag.split(" ", 1)[0]!];
        return clearFlag ? [clearFlag] : [];
      }),
    ),
  ];
  if (collectionClearFlags.length > 0) {
    nextSteps.push(`If the truthful value is an empty collection, use ${collectionClearFlags.join(", ")} instead of inventing metadata.`);
  }
  const errorMessage =
    combinedMissingFlags.length === 1
      ? `Missing required option ${combinedMissingFlags[0]} for type "${type}"`
      : `Missing required options ${combinedMissingFlags.join(", ")} for type "${type}"`;
  throw new PmCliError(errorMessage, EXIT_CODE.USAGE, {
    code: "missing_required_option",
    required: `Provide all required create options and type options for type "${type}" in one invocation.`,
    examples: [...collectionClearFlags.map((flag) => `pm create --type ${type} ${flag} ...`), nextValidExample],
    nextSteps,
    recovery:
      routes === undefined
        ? undefined
        : {
            recovery_mode: "compact",
            missing_required_fields: combinedMissingFlags,
            // A retry with a template that clears a policy-required author fails whatever it adds, so no flag is suggested.
            suggested_flags: routes.templateBlocksRetry === undefined ? [...collectionClearFlags, ...combinedMissingFlags, ...(routes.progressiveRelaxes ? ["--create-mode progressive"] : [])] : [],
          },
  });
}

/**
 * Refuse a create whose item its own read would reject: a schema field every stored item of the type must hold has no
 * value. The template may clear the author it stores, so no retry of this create supplies it. Persisting the item would
 * leave it unreadable (pm-u3f7di).
 */
export function assertCreateWritesReadableItem(record: Readonly<Record<string, unknown>>, fieldRegistry: RuntimeFieldRegistry, type: string): void {
  const missing = missingRequiredSchemaFields(record, fieldRegistry.definitions, type);
  if (missing.length > 0) throw unreadableItemRefusal(missing, type, false);
}

/**
 * Refuse, before any strict refusal offers a route, a create no request completes: a schema field every stored item of
 * the type must hold stores a custom field nothing in create writes (no create schema field or extension field stores
 * it). Every value, deferral and progressive retry would leave it empty, which the write check refuses (pm-u3f7di). A
 * built-in field is left to that check, which knows whether this create wrote it. A field only optional create fields
 * store refuses too when this create gives none a value: no strict refusal names it, so its routes would meet that check.
 */
export function assertCreateCanStoreRequiredFields(definitions: readonly RuntimeFieldDefinitionResolved[], type: string, extensionFieldNames: readonly string[], values: Readonly<Record<string, unknown>>): void {
  // A create field storing `type` may change the type the item is stored as, so a requirement of some types only is left to
  // the write check, which judges the stored type; a requirement of every type holds whatever type is stored.
  const typeMayChange = definitions.some((definition) => definition.metadata_key === "type" && definition.commands.includes("create"));
  const builtIn = new Set<string>(ITEM_METADATA_KEY_ORDER);
  const unsupplied = missingRequiredSchemaFields(values, definitions, type).filter(
    (definition) =>
      !(typeMayChange && definition.required_types.length > 0) &&
      !builtIn.has(definition.metadata_key) &&
      !extensionFieldNames.includes(definition.metadata_key),
  );
  const writersOf = (metadataKey: string) => definitions.filter((writer) => writer.metadata_key === metadataKey && writer.commands.includes("create"));
  const unwritable = unsupplied.filter((definition) => writersOf(definition.metadata_key).length === 0);
  if (unwritable.length > 0) throw unreadableItemRefusal(unwritable, type, true);
  // A writer create requires is named by the strict refusal itself, beside the other missing options.
  const optional = unsupplied.filter((definition) => !writersOf(definition.metadata_key).some((writer) => shouldRequireFieldOnCreate(writer, type)));
  if (optional.length > 0) throw unreadableItemRefusal(optional, type, false);
}

function unreadableItemRefusal(missing: readonly RuntimeFieldDefinitionResolved[], type: string, unwritable: boolean): PmCliError {
  const stored = missing.map((definition) => definition.metadata_key).join(", ");
  const fields = missing.map((definition) => definition.key).join(", ");
  const supply = unwritable
    ? `Add "create" to the commands of schema field ${fields}, so create can write ${stored}.`
    : missing.some((definition) => definition.metadata_key === "author")
      ? "State the item's author, and create without a template that clears it."
      : `Give ${stored} a value through a create option that writes it.`;
  return new PmCliError(`Create would write a "${type}" item without ${stored}, which every stored "${type}" item must hold (schema field ${fields})`, EXIT_CODE.USAGE, {
    code: "missing_required_option",
    field: missing[0]!.metadata_key,
    required: `Every stored "${type}" item must hold ${stored}; an item without it cannot be read.`,
    nextSteps: [supply, `Or relax the required flag of schema field ${fields} before creating such items.`],
  });
}
