/**
 * @module sdk/lifecycle/create-deferrals
 *
 * Create-time parsing for auditable strict-field deferrals (GH-1713). A caller
 * that cannot know a strict-required scalar yet names it with `--defer <field>`
 * (SDK `defer`) and explains why with `--defer-reason` (SDK `deferReason`).
 * The deferred field then satisfies the strict create contract, and the item
 * records the deferral as typed `deferred_fields` metadata. Close validation
 * keeps refusing the item until each deferred field holds a value.
 */
import {
  DEFERRABLE_ITEM_FIELDS,
  normalizeDeferredFields,
  resolveDeferrableItemField,
  type DeferrableItemField,
} from "../../core/item/deferred-fields.js";
import { mutationOptionLabel, type MutationInputAudience } from "../../core/item/literal-mutation-input.js";
import { EXIT_CODE } from "../../core/shared/constants.js";
import type { RuntimeFieldDefinitionResolved } from "../../core/schema/runtime-schema.js";
import { readRuntimeFieldOptionValue, resolveCandidateOptionKeys, shouldRequireFieldOnCreate } from "../../core/schema/runtime-field-values.js";
import { PmCliError } from "../../core/shared/errors.js";
import type { ItemDeferredField } from "../../types/index.js";

/** Deferrals a create request declared, resolved to canonical fields. */
export interface ResolvedCreateDeferrals {
  /** Deferred fields in canonical order, without duplicates. */
  fields: DeferrableItemField[];
  /** Trimmed reason shared by every deferred field, or undefined when nothing is deferred. */
  reason: string | undefined;
  /** Create option keys the deferral satisfies in the strict required-option check. */
  optionKeys: ReadonlySet<string>;
}

/** Comma-separated canonical names of the deferrable fields, for refusal guidance. */
function deferrableFieldList(): string {
  return DEFERRABLE_ITEM_FIELDS.map((entry) => entry.field).join(", ");
}

const NO_DEFERRALS: ResolvedCreateDeferrals = Object.freeze({ fields: [], reason: undefined, optionKeys: new Set<string>() });

/** Split repeated and comma-separated `defer` tokens; native option validation has already typed them as strings. */
function readDeferTokens(raw: readonly string[] | undefined): string[] {
  return (raw ?? []).flatMap((value) => value.split(",")).map((token) => token.trim()).filter((token) => token.length > 0);
}

/**
 * Resolve the `defer` and `deferReason` options. Refuses an unknown field, a
 * deferral without a reason, and a reason without a deferral, so a deferral is
 * never silent and a reason never dangles.
 */
export function resolveCreateDeferrals(
  options: { defer?: readonly string[]; deferReason?: string },
  audience: MutationInputAudience,
): ResolvedCreateDeferrals {
  const deferLabel = mutationOptionLabel(audience, "defer");
  const reasonLabel = mutationOptionLabel(audience, "defer-reason");
  const tokens = readDeferTokens(options.defer);
  const reason = options.deferReason?.trim();
  if (tokens.length === 0) {
    if (reason !== undefined && reason.length > 0) {
      throw new PmCliError(`${reasonLabel} needs ${deferLabel}: name the fields whose values are not known yet.`, EXIT_CODE.USAGE, {
        code: "create_deferral_fields_required",
        required: `Pass ${deferLabel} with ${reasonLabel}, or drop ${reasonLabel}.`,
        nextSteps: [`Deferrable fields: ${deferrableFieldList()}.`],
      });
    }
    return NO_DEFERRALS;
  }
  const fields = new Map<string, DeferrableItemField>();
  for (const token of tokens) {
    const field = resolveDeferrableItemField(token);
    if (field === undefined) {
      throw new PmCliError(`${deferLabel} cannot defer "${token}". Deferrable fields: ${deferrableFieldList()}.`, EXIT_CODE.USAGE, {
        code: "create_deferral_field_unsupported",
        required: `Defer only ${deferrableFieldList()}; supply every other field, or clear a repeatable option with its --clear-* flag.`,
      });
    }
    fields.set(field.field, field);
  }
  if (reason === undefined || reason.length === 0) {
    throw new PmCliError(`${deferLabel} requires ${reasonLabel}: record why the deferred values are not known yet.`, EXIT_CODE.USAGE, {
      code: "create_deferral_reason_required",
      required: `Pass ${reasonLabel} "<why>", for example the system the record was imported from.`,
    });
  }
  const ordered = DEFERRABLE_ITEM_FIELDS.filter((entry) => fields.has(entry.field));
  return { fields: ordered, reason, optionKeys: new Set(ordered.map((entry) => entry.option)) };
}

/**
 * Refuse a deferral of a field the same create also gives a value or clears:
 * either the value is known or it is not, so the request is contradictory.
 */
export function assertNoCreateDeferralConflicts(
  deferrals: ResolvedCreateDeferrals,
  options: Record<string, unknown>,
  unsetKeys: ReadonlySet<string>,
  audience: MutationInputAudience,
  runtimeValues: Readonly<Record<string, unknown>> = {},
): void {
  const conflicts = deferrals.fields.filter((entry) => {
    const value = options[entry.option];
    // Native option validation types these options as strings and folds typed nulls into unsets (GH-1655).
    const supplied = typeof value === "string" && value.trim().length > 0;
    // A schema field whose metadata key is a deferrable field supplies that value too.
    return supplied || runtimeValues[entry.field] !== undefined || unsetKeys.has(entry.field);
  });
  if (conflicts.length === 0) return;
  const deferLabel = mutationOptionLabel(audience, "defer");
  const names = conflicts.map((entry) => entry.field).join(", ");
  throw new PmCliError(`Cannot both defer and set ${names}: ${deferLabel} records a value as not known yet.`, EXIT_CODE.USAGE, {
    code: "create_deferral_conflict",
    required: `Drop ${deferLabel} for ${names}, or drop the value (or unset) you supplied for it.`,
  });
}

/** The stored `deferred_fields` entries for a create, or undefined when nothing is deferred. */
export function buildCreateDeferredFieldEntries(deferrals: ResolvedCreateDeferrals): ItemDeferredField[] | undefined {
  if (deferrals.fields.length === 0) return undefined;
  return normalizeDeferredFields(deferrals.fields.map((entry) => ({ field: entry.field, reason: deferrals.reason! })));
}

/** The deferrable fields a raw defer value names; malformed tokens are skipped, because the strict parse refuses them afterwards. */
function rawDeferredFields(raw: unknown): DeferrableItemField[] {
  const values = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
  return values
    .filter((value): value is string => typeof value === "string")
    .flatMap((value) => value.split(","))
    .map((token) => resolveDeferrableItemField(token))
    .filter((field): field is DeferrableItemField => field !== undefined);
}

/** The stored fields a raw defer value names, such as `deadline` for `--defer due`. */
export function deferredStoredFields(raw: unknown): Set<string> {
  return new Set(rawDeferredFields(raw).map((entry) => entry.field));
}

/**
 * Option keys a deferral removes from a template's defaults: like an explicit
 * unset, a deferral states that the value is not known, so a template value
 * must not fill it in. Malformed tokens are ignored here; the strict parse
 * refuses them afterwards.
 */
export function deferredTemplateOverrideKeys(raw: unknown, runtimeFields: readonly RuntimeFieldDefinitionResolved[] = []): string[] {
  const deferred = rawDeferredFields(raw);
  const fields = new Set<string>(deferred.map((entry) => entry.field));
  // A schema field that writes a deferred metadata key is the same default under another name.
  const runtimeKeys = runtimeFields
    .filter((definition) => definition.commands.includes("create") && fields.has(definition.metadata_key))
    .flatMap((definition) => resolveCandidateOptionKeys(definition));
  return [...deferred.map((entry) => entry.option), ...runtimeKeys];
}

/**
 * Drop the missing-flag entries of create-only schema requirements
 * (`required_on_create`) whose metadata key is deferred: a deferral satisfies
 * the create requirement of the key it records as unknown, as it does a type's.
 * A field `required` on every stored record keeps its requirement, because the
 * item could not be read back without the value.
 */
export function withoutDeferredRuntimeRequirements(
  missingFlags: readonly string[],
  deferrals: ResolvedCreateDeferrals,
  runtimeFields: readonly RuntimeFieldDefinitionResolved[],
  itemTypeName?: string,
  options: Record<string, unknown> = {},
): string[] {
  const deferredFields = new Set<string>(deferrals.fields.map((entry) => entry.field));
  const createFields = runtimeFields.filter((definition) => definition.commands.includes("create"));
  const exempt = (definition: RuntimeFieldDefinitionResolved): boolean =>
    definition.required !== true && deferredFields.has(definition.metadata_key);
  const satisfied = new Set(createFields.filter(exempt).map((definition) => `--${definition.cli_flag}`));
  // A flag another unsatisfied create requirement still needs stays missing, so a shared spelling never hides it.
  const stillRequired = new Set(
    createFields
      .filter((definition) => !exempt(definition) && shouldRequireFieldOnCreate(definition, itemTypeName) && readRuntimeFieldOptionValue(options, definition) === undefined)
      .map((definition) => `--${definition.cli_flag}`),
  );
  return missingFlags.filter((flag) => !satisfied.has(flag) || stillRequired.has(flag));
}

/** How the active runtime schema still constrains options a strict create cleared (GH-1838). */
export interface RuntimeClearConstraints {
  /** Options a create schema field requires in every create mode, so progressive mode does not relax them. */
  requiredInEveryMode: ReadonlySet<string>;
  /** Options a schema field keeps required under a deferral: it is storage-required, or reads the option but stores another key (`withoutDeferredRuntimeRequirements`). */
  undeferrable: ReadonlySet<string>;
}

/** The metadata key a create option stores: the deferrable field's own name, else the option key in snake case. */
export function createOptionMetadataKey(optionKey: string): string {
  return DEFERRABLE_ITEM_FIELDS.find((entry) => entry.option === optionKey)?.field ?? optionKey.replace(/[A-Z]/gu, (letter) => `_${letter.toLowerCase()}`);
}

/**
 * Read which cleared options the runtime schema keeps required: a field that
 * stores the same metadata key, or reads the option itself, and is required
 * on create applies in both
 * modes, and one marked `required` cannot be deferred either. `commands` only
 * controls flag exposure, so a storage-required field counts whichever
 * commands expose it; `required_on_create` binds only create-exposed fields.
 */
export function resolveRuntimeClearConstraints(
  optionKeys: readonly string[],
  runtimeFields: readonly RuntimeFieldDefinitionResolved[],
  itemTypeName: string,
  options: Record<string, unknown> = {},
): RuntimeClearConstraints {
  const requiredInEveryMode = new Set<string>();
  const undeferrable = new Set<string>();
  for (const optionKey of optionKeys) {
    const metadataKey = createOptionMetadataKey(optionKey);
    // Conservative by design: an omitted route is safe, an offered route that then fails is not. A field binds the
    // cleared option when it stores the same metadata key, or reads the option itself (a field keyed `deadline` that
    // stores another key still reads `--deadline`; validate reports the collision), whatever other input it has.
    const holders = runtimeFields.filter(
      (definition) =>
        (definition.metadata_key === metadataKey || resolveCandidateOptionKeys(definition).includes(optionKey)) &&
        (definition.required === true || definition.commands.includes("create")) &&
        shouldRequireFieldOnCreate(definition, itemTypeName),
    );
    if (holders.length > 0) requiredInEveryMode.add(optionKey);
    // A deferral exempts only a field that stores the deferred key and is not storage-required
    // (withoutDeferredRuntimeRequirements), and conflicts with a value another create input supplies for that key.
    const { [optionKey]: _cleared, ...remaining } = options;
    const supplied = runtimeFields.some(
      (definition) => definition.commands.includes("create") && definition.metadata_key === metadataKey && readRuntimeFieldOptionValue(remaining, definition) !== undefined,
    );
    if (supplied || holders.some((definition) => definition.required === true || definition.metadata_key !== metadataKey)) undeferrable.add(optionKey);
  }
  return { requiredInEveryMode, undeferrable };
}
