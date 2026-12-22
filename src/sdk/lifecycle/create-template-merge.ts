/**
 * @module sdk/lifecycle/create-template-merge
 *
 * Merge a selected create template's options under the caller's own. The
 * caller wins field by field, in both directions:
 *
 * - an explicit unset or deferral drops the template's value for that field
 *   (GH-1655, GH-1713);
 * - an explicit value or deferral drops that field from the template's unset
 *   list (pm-t4m959), so the value or deferral a strict refusal of the
 *   template's clear asks for is accepted, instead of being refused as an
 *   unset the caller never typed. A template that also holds its own value for
 *   that field under another name keeps its clear, so create refuses the
 *   conflict instead of storing the template's value over the caller's.
 *
 * A schema field's value settles the template's clear under every option key
 * it can arrive under (its key, flag and aliases), as create's own field
 * reader reads it.
 *
 * The merge also reports which cleared options the template still contributes,
 * so a strict refusal can name the template as their source, and whether the
 * deferral list in effect is the template's, which a caller's own list replaces.
 */
import { transferMutationStdinTokenPolicy } from "../../core/item/parse.js";
import { PmCliError } from "../../core/shared/errors.js";
import { resolveCandidateOptionKeys } from "../../core/schema/runtime-field-values.js";
import type { RuntimeFieldRegistry } from "../../core/schema/runtime-schema.js";
import { isLegacyNoneToken } from "./legacy-none-tokens.js";
import { deferredStoredFields, deferredTemplateOverrideKeys } from "./create-deferrals.js";
import {
  expandUnsetFieldTokens,
  parseCreateUnsetTargets,
  createCoreOptionKeysStoring,
  resolveCreateCoreUnsetField,
  resolveRuntimeUnsetFieldDefinition,
} from "./shared-unset-fields.js";

/** The create options a template merge reads: the caller's unset and defer lists. */
interface TemplateMergeOptions {
  unset?: string[];
  defer?: string[];
}

/** The template clears the caller's own unset list masks (pm-u3f7di). */
export interface MaskedTemplateClears {
  /** The option key of the template's clear of the author, which no value overrides. */
  authorClear?: string;
  /** The restored clears that would meet a value, the template's own or the caller's, each option key to its stored field. */
  conflicts: ReadonlyMap<string, string>;
}

/** The merged options, and the cleared option keys the template's own unset contributes. */
export interface CreateTemplateMerge<T> {
  /** The merged create options, carrying the caller's stdin-token policy. */
  options: T;
  /** Option keys the template's own unset list still clears after the caller's overrides. */
  templateClearedOptionKeys: ReadonlySet<string>;
  /** The stored fields those clears empty, each to the option key clearing it: a clear of `byline` empties `author`. */
  templateClearedStoredFields: ReadonlyMap<string, string>;
  /** Of those, the keys no value given with the template overrides: fields the template also sets through a companion option or a schema field that stores them. */
  templateContestedOptionKeys: ReadonlySet<string>;
  /** The stored field each contested key clears, so a deferral of that field is known to settle it. */
  templateContestedStoredFields: ReadonlyMap<string, string>;
  /** True when the deferral list in effect is the template's: the caller passed none of their own. */
  templateSuppliesDeferList: boolean;
  /** What a retry that drops the caller's own unset list, which replaces the template's, would restore. */
  templateMasked: MaskedTemplateClears;
  /** The template clears the caller's values or deferrals overrode. */
  templateOverriddenClears: readonly TemplateOverriddenClear[];
}

/** A template clear the caller overrode, with the option keys whose values did. */
export interface TemplateOverriddenClear {
  /** The template's unset entry. */
  entry: string;
  /** The option key of the field it clears. */
  optionKey: string;
  /** The stored field it clears. */
  metadataKey: string;
  /** The caller's option keys whose values overrode it; empty when a deferral did. */
  overriddenBy: readonly string[];
}

/**
 * The template clears to restore once type selection has consumed some option keys as custom type options: such a value moves
 * into `type_options` before any schema field reads it, so it writes no field, and a clear only those values overrode still
 * holds (with saved focus, a dropped `unset: ["parent"]` would attach the item to the focused parent). Returns the unset list
 * with those entries back, and their option keys, or undefined when none is restored.
 */
export function restoreTypeOptionOverriddenClears(
  unset: string[] | undefined,
  overridden: readonly TemplateOverriddenClear[],
  consumed: ReadonlySet<string>,
): { unset: string[]; optionKeys: string[]; storedFields: Map<string, string> } | undefined {
  // storedFields maps each stored field a restored clear empties to its option key, as the template provenance keys it.
  const restored = overridden.filter((clear) => clear.overriddenBy.length > 0 && clear.overriddenBy.every((key) => consumed.has(key)));
  if (restored.length === 0) return undefined;
  return {
    unset: [...(unset ?? []), ...restored.map((clear) => clear.entry)],
    optionKeys: restored.map((clear) => clear.optionKey),
    storedFields: new Map(restored.map((clear) => [clear.metadataKey, clear.optionKey])),
  };
}

/** An option the caller set also settles the field another option writes: `rank` writes `order`, `addTags` extends `tags`. */
function withWrittenCompanions(keys: readonly string[]): string[] {
  return keys.flatMap((key) => (key === "order" ? [key, "rank"] : key === "tags" ? [key, "addTags"] : [key]));
}

/** An unset entry resolved as create resolves it, with every option key that sets the field it names. */
interface ResolvedUnsetEntry {
  optionKey: string;
  metadataKey: string;
  settlingKeys: string[];
}

/**
 * Resolve one unset entry exactly as create does: core fields first, then
 * schema fields. A schema field is set under its key, flag and aliases alike,
 * so all of them settle it; a core field is settled by its own option and the
 * option that writes it.
 */
function resolveCreateUnsetEntry(entry: string, registry: RuntimeFieldRegistry | undefined): ResolvedUnsetEntry | undefined {
  const trimmed = entry.trim().toLowerCase();
  const core = resolveCreateCoreUnsetField(trimmed);
  if (core !== undefined) return { optionKey: core.optionKey, metadataKey: core.metadataKey, settlingKeys: withWrittenCompanions([core.optionKey]) };
  const schema = resolveRuntimeUnsetFieldDefinition(trimmed, "create", registry);
  if (schema === undefined) return undefined;
  // The resolver matched one of these create declarations, so the lookup finds the field it named.
  const definition = registry!.command_to_fields!.get("create")!.find((candidate) => candidate.key === schema.optionKey && candidate.metadata_key === schema.metadataKey)!;
  // Only the keys the schema value reader consumes carry the field's value; a raw key such as `due_on` may be a type option's.
  return { optionKey: schema.optionKey, metadataKey: schema.metadataKey, settlingKeys: resolveCandidateOptionKeys(definition) };
}

/** An unset value as one entry per field, or undefined when it is not a string or string list (create's own parse refuses it). */
function unsetEntries(value: unknown, registry: RuntimeFieldRegistry | undefined): string[] | undefined {
  const raw = typeof value === "string" ? [value] : value;
  if (!Array.isArray(raw) || !raw.every((entry) => typeof entry === "string")) return undefined;
  return expandUnsetFieldTokens(raw, (entry) => resolveCreateUnsetEntry(entry, registry) !== undefined);
}

/** The option keys of every create schema field that stores the field an unset entry names: create refuses any of their values beside that unset, in every mode. */
function storingFieldKeys(field: ResolvedUnsetEntry, registry: RuntimeFieldRegistry | undefined): string[] {
  return (registry?.command_to_fields?.get("create") ?? []).filter((definition) => definition.metadata_key === field.metadataKey).flatMap((definition) => resolveCandidateOptionKeys(definition));
}

/**
 * Every option key that writes the stored field an unset entry clears: the field's own names, the built-in option that stores
 * it (`deadline` for a schema field storing `deadline`), and each create schema field storing it. Every unset of one stored
 * field is settled together, so a value is never kept on one side while another unset of the same field discards it.
 */
function fieldWriters(field: ResolvedUnsetEntry, registry: RuntimeFieldRegistry | undefined): string[] {
  // Matched by its exact stored key: `rank` is an unset alias of `order`, but a schema field storing `rank` is another field.
  const core = resolveCreateCoreUnsetField(field.metadataKey);
  return [...field.settlingKeys, ...(core?.metadataKey === field.metadataKey ? withWrittenCompanions([core.optionKey]) : []), ...storingFieldKeys(field, registry)];
}

/**
 * Whether the options hold a value for the field under any of the keys. An empty `addTags` adds nothing, so it writes no
 * tags (pm-u3f7di), unless a schema field storing the field reads that option: the field stores the empty list.
 */
function holdsAny(options: Readonly<Record<string, unknown>>, keys: readonly string[], schemaKeys: readonly string[]): boolean {
  return [...keys, ...schemaKeys].some((key) => {
    const value = Object.hasOwn(options, key) ? options[key] : undefined;
    return value !== undefined && (schemaKeys.includes(key) || !(key === "addTags" && Array.isArray(value) && value.length === 0));
  });
}

/**
 * Drop the template's own unset entries for fields the caller settled with a
 * value or a deferral. Applies only when the caller passed no unset list of
 * their own, which replaces the template's whole list. Returns the cleared
 * option keys the template still contributes. An entry no field resolves is
 * kept, and an untouched list keeps its exact form, so create's own parse
 * judges it as before.
 */
function overrideTemplateUnsets(
  merged: Record<string, unknown>,
  templateOptions: Readonly<Record<string, unknown>>,
  explicitOptions: TemplateMergeOptions,
  registry: RuntimeFieldRegistry | undefined,
): { cleared: Set<string>; clearedStored: Map<string, string>; contested: Map<string, string>; overridden: TemplateOverriddenClear[] } {
  const entries = explicitOptions.unset === undefined ? unsetEntries(merged.unset, registry) : undefined;
  if (entries === undefined) return { cleared: new Set(), clearedStored: new Map(), contested: new Map(), overridden: [] };
  const valued = new Set(Object.entries(explicitOptions).flatMap(([key, value]) => (value === undefined ? [] : [key])));
  // Keys whose merged value is the caller's own, or which the caller's deferral removes from the template's defaults.
  const settled = new Set([...valued, ...deferredTemplateOverrideKeys(explicitOptions.defer, registry?.definitions)]);
  // A deferral settles only clears of the field it defers: a schema field that reads the deferred option but stores another
  // field (`--deadline` stored as `parent`) receives no value from it, so that field's clear stays.
  const deferred = deferredStoredFields(explicitOptions.defer);
  const resolved = entries.map((entry) => ({ entry, field: resolveCreateUnsetEntry(entry, registry) }));
  // A template value that writes the same stored field under another name (another name of the field, or a schema field storing it)
  // could replace the caller's, so such a clear stays and create refuses the conflict.
  const templateRival = (field: ResolvedUnsetEntry): boolean => holdsAny(
    merged,
    fieldWriters(field, registry).filter((key) => !settled.has(key)),
    storingFieldKeys(field, registry).filter((key) => !settled.has(key)),
  );
  // A value the caller gives through any option that writes the field, a schema field storing it included, overrides the clear.
  // The author is the caller's identity, not a template field the request chose: no value, under `author` or a schema field
  // storing it, overrides a template's clear of it, so create keeps refusing that combination.
  const settles = (field: ResolvedUnsetEntry): boolean => deferred.has(field.metadataKey) || fieldWriters(field, registry).some((key) => valued.has(key));
  const kept = resolved.filter(({ field }) => field === undefined || field.metadataKey === "author" || !settles(field) || templateRival(field));
  if (kept.length === 0) Reflect.deleteProperty(merged, "unset");
  else if (kept.length < resolved.length) merged.unset = kept.map(({ entry }) => entry);
  const fields = kept.flatMap(({ field }) => (field === undefined ? [] : [field]));
  // Every entry not kept resolved to a field the caller settled.
  const overridden = resolved.filter((candidate) => !kept.includes(candidate)).map(({ entry, field }) => ({
    entry,
    optionKey: field!.optionKey,
    metadataKey: field!.metadataKey,
    overriddenBy: deferred.has(field!.metadataKey) ? [] : [...new Set(fieldWriters(field!, registry).filter((key) => valued.has(key)))],
  }));
  return {
    overridden,
    cleared: new Set(fields.map((field) => field.optionKey)),
    // Keyed by stored field: two clears may share an option key (`author` the core field, and a schema field keyed `author`).
    clearedStored: new Map(fields.map((field) => [field.metadataKey, field.optionKey])),
    contested: contestedClears(fields, templateOptions, registry),
  };
}

/**
 * The companion options (`addTags`, `rank`) that write the stored field an entry clears, found by that stored field: a schema
 * field storing `tags` is met by `addTags` exactly as `tags` is, so a template's `addTags` contests its clear too (pm-u3f7di).
 */
function writtenCompanionKeys(field: ResolvedUnsetEntry): string[] {
  const core = resolveCreateCoreUnsetField(field.metadataKey);
  return withWrittenCompanions([core?.metadataKey === field.metadataKey ? core.optionKey : field.optionKey]).slice(1);
}

/**
 * The template clears no mode overrides, keyed by option to the stored field each clears. The template's own value under a
 * companion (`addTags`, `rank`) or a schema field storing the cleared field meets that clear whatever the caller adds. A value
 * under the field's own name does not: the caller's value replaces it (and CLI `none` is a clear). A clear of the author is kept
 * against every value (see overrideTemplateUnsets), but an author value beside it is a contradiction create refuses before any
 * strict refusal, so the author's clear is never contested here; a client's default author is attribution and never reaches
 * these options (pm-u3f7di), so without a stated value progressive mode creates the item without an author.
 */
function contestedClears(fields: readonly ResolvedUnsetEntry[], templateOptions: Readonly<Record<string, unknown>>, registry: RuntimeFieldRegistry | undefined): Map<string, string> {
  return new Map(
    fields
      .filter((field) => field.metadataKey !== "author" && holdsAny(templateOptions, writtenCompanionKeys(field), storingFieldKeys(field, registry)))
      .map((field) => [field.optionKey, field.metadataKey]),
  );
}

/**
 * The clears a template's legacy `none` values make: the unset entries the create's normalization wrote for the template's
 * tokens. They are judged by the rule the template's unset list meets, so a token clear is cleared and contested exactly as
 * the same unset entry would be (pm-u3f7di).
 */
export function templateTokenClears(
  tokenEntries: readonly string[],
  templateOptions: Readonly<Record<string, unknown>>,
  registry: RuntimeFieldRegistry | undefined,
): { cleared: ReadonlySet<string>; clearedStored: ReadonlyMap<string, string>; contested: ReadonlyMap<string, string> } {
  const fields = tokenEntries.flatMap((entry) => resolveCreateUnsetEntry(entry, registry) ?? []);
  return {
    cleared: new Set(fields.map((field) => field.optionKey)),
    // Keyed by stored field: two clears may share an option key (`author` the core field, and a schema field keyed `author`).
    clearedStored: new Map(fields.map((field) => [field.metadataKey, field.optionKey])),
    contested: contestedClears(fields, templateOptions, registry),
  };
}

/**
 * Let an explicit unset, including a typed null folded into one (GH-1655), or
 * a deferral override the template's default for that field. Tokens resolve
 * exactly as the unset parser resolves them, so a legacy runtime field named
 * with a comma stays one field. `rank` writes `order` and `addTags` extends
 * `tags`, so clearing either also drops that template companion. A value the
 * caller passed is kept. An unset of a schema field storing a core option's
 * field drops the template's core default too (`byline` storing `author`),
 * which the clear would otherwise meet. A schema field's other option names are not pruned:
 * custom type options read template keys by the same names.
 */
function dropTemplateDefaultsForExplicitUnsets(merged: Record<string, unknown>, explicitOptions: TemplateMergeOptions, registry: RuntimeFieldRegistry | undefined): void {
  const unset = parseCreateUnsetTargets(explicitOptions.unset, registry);
  const keys = withWrittenCompanions([
    ...unset.optionKeys,
    ...createCoreOptionKeysStoring(unset.metadataKeys),
    ...deferredTemplateOverrideKeys(explicitOptions.defer, registry?.definitions),
  ]);
  for (const key of keys) {
    if (Reflect.get(explicitOptions, key) === undefined) Reflect.deleteProperty(merged, key);
  }
}

/** The field each of a request's unset entries clears, resolved as create resolves it; the unset parse has already refused any entry no field resolves. */
export function resolveCreateUnsetFields(unset: unknown, registry: RuntimeFieldRegistry): Array<{ optionKey: string; metadataKey: string }> {
  return (unsetEntries(unset, registry) ?? []).map((entry) => {
    const field = resolveCreateUnsetEntry(entry, registry)!;
    return { optionKey: field.optionKey, metadataKey: field.metadataKey };
  });
}

/** Merge template options under the caller's explicit options, field by field in both directions. */
export function mergeCreateOptionsWithTemplate<T extends TemplateMergeOptions>(
  templateOptions: Readonly<Record<string, unknown>>,
  explicitOptions: T,
  runtimeFieldRegistry?: RuntimeFieldRegistry,
): CreateTemplateMerge<T> {
  const merged: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(templateOptions)) {
    merged[key] = Array.isArray(value) ? [...value] : value;
  }
  for (const [key, value] of Object.entries(explicitOptions)) {
    if (value !== undefined) {
      merged[key] = Array.isArray(value) ? [...value] : value;
    }
  }
  dropTemplateDefaultsForExplicitUnsets(merged, explicitOptions, runtimeFieldRegistry);
  const templateClears = overrideTemplateUnsets(merged, templateOptions, explicitOptions, runtimeFieldRegistry);
  return {
    options: transferMutationStdinTokenPolicy(explicitOptions, merged as T),
    templateClearedOptionKeys: templateClears.cleared,
    templateClearedStoredFields: templateClears.clearedStored,
    templateContestedOptionKeys: new Set(templateClears.contested.keys()),
    templateContestedStoredFields: templateClears.contested,
    templateSuppliesDeferList: explicitOptions.defer === undefined && merged.defer !== undefined,
    templateOverriddenClears: templateClears.overridden,
    templateMasked: maskedTemplateClears(templateOptions, explicitOptions, runtimeFieldRegistry),
  };
}

/**
 * The template's clears as a retry without the caller's own unset list meets them, read from the merge that retry makes. A
 * restored clear beside a value or a deferral of the same stored field is a contradiction create refuses. The template's
 * legacy `rank: none` clears `order` again once the request's own clear of it is gone, whatever `order` value replaces it.
 */
function maskedTemplateClears(templateOptions: Readonly<Record<string, unknown>>, explicitOptions: TemplateMergeOptions, registry: RuntimeFieldRegistry | undefined): MaskedTemplateClears {
  if (explicitOptions.unset === undefined) return { conflicts: new Map() };
  const retry = mergeCreateOptionsWithTemplate(templateOptions, { ...explicitOptions, unset: undefined }, registry).options as Record<string, unknown>;
  const restored = (unsetEntries(retry.unset, registry) ?? []).flatMap((entry) => resolveCreateUnsetEntry(entry, registry) ?? []);
  const author = restored.find((field) => field.metadataKey === "author");
  const deferred: ReadonlySet<string> = deferredStoredFields(retry.defer);
  const rankClear = typeof retry.rank === "string" && isLegacyNoneToken(retry.rank) && parseCreateUnsetTargets(explicitOptions.unset, registry).metadataKeys.has("order");
  return {
    ...(author === undefined ? {} : { authorClear: author.optionKey }),
    conflicts: new Map([
      ...restored.filter((field) => deferred.has(field.metadataKey) || holdsAny(retry, fieldWriters(field, registry), storingFieldKeys(field, registry))).map((field) => [field.optionKey, field.metadataKey] as const),
      ...(rankClear ? [["order", "order"] as const] : []),
    ]),
  };
}

/**
 * Run option-conflict checks, pointing a refusal at the selected template, which may supply either side of the conflict:
 * create refuses every contradiction in its options before the strict contract, so no refusal offers a retry that meets one
 * (pm-u3f7di). Anything but a refusal passes through unchanged.
 */
export function withTemplateConflictHint<T>(templateName: string | undefined, check: () => T): T {
  try {
    return check();
  } catch (error) {
    if (templateName === undefined || !(error instanceof PmCliError)) throw error;
    const hint = `Template "${templateName}" is part of these options: if it supplies either side of this conflict, correct the template, or create without it.`;
    throw new PmCliError(error.message, error.exitCode, { ...error.context, nextSteps: [...(error.context.nextSteps ?? []), hint] });
  }
}
