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
 *   unset the caller never typed.
 *
 * A schema field settles through every option key its value can arrive under
 * (its key, flag and aliases), as create's own field reader reads it.
 *
 * The merge also reports which cleared options the template still contributes,
 * so a strict refusal can name the template as their source, and whether the
 * deferral list in effect is the template's, which a caller's own list replaces.
 */
import { transferMutationStdinTokenPolicy } from "../../core/item/parse.js";
import { resolveCandidateOptionKeys } from "../../core/schema/runtime-field-values.js";
import type { RuntimeFieldRegistry } from "../../core/schema/runtime-schema.js";
import { deferredTemplateOverrideKeys } from "./create-deferrals.js";
import {
  expandUnsetFieldTokens,
  parseCreateUnsetTargets,
  resolveCreateCoreUnsetField,
  resolveRuntimeUnsetFieldDefinition,
  type RuntimeUnsetFieldDefinition,
} from "./shared-unset-fields.js";

/** The create options a template merge reads: the caller's unset and defer lists. */
interface TemplateMergeOptions {
  unset?: string[];
  defer?: string[];
}

/** The merged options, and the cleared option keys the template's own unset contributes. */
export interface CreateTemplateMerge<T> {
  /** The merged create options, carrying the caller's stdin-token policy. */
  options: T;
  /** Option keys the template's own unset list still clears after the caller's overrides. */
  templateClearedOptionKeys: ReadonlySet<string>;
  /** True when the deferral list in effect is the template's: the caller passed none of their own. */
  templateSuppliesDeferList: boolean;
}

/**
 * Every option key that sets the same field as one of the keys: `rank` writes
 * `order`, `addTags` extends `tags`, and a schema field reads its value under
 * its key, flag and aliases alike.
 */
function withWrittenCompanions(keys: readonly string[], registry: RuntimeFieldRegistry | undefined): string[] {
  const createFields = registry?.command_to_fields?.get("create") ?? [];
  return keys.flatMap((key) => {
    const schemaField = createFields.find((definition) => definition.key === key);
    if (schemaField !== undefined) return [key, ...resolveCandidateOptionKeys(schemaField)];
    return key === "order" ? [key, "rank"] : key === "tags" ? [key, "addTags"] : [key];
  });
}

/** Resolve one unset entry exactly as create does: core fields first, then schema fields. */
function resolveCreateUnsetEntry(entry: string, registry: RuntimeFieldRegistry | undefined): RuntimeUnsetFieldDefinition | undefined {
  const trimmed = entry.trim().toLowerCase();
  return resolveCreateCoreUnsetField(trimmed) ?? resolveRuntimeUnsetFieldDefinition(trimmed, "create", registry);
}

/** A template's unset value as one entry per field, or undefined when it is not a string or string list (create's own parse refuses it). */
function templateUnsetEntries(value: unknown, registry: RuntimeFieldRegistry | undefined): string[] | undefined {
  const raw = typeof value === "string" ? [value] : value;
  if (!Array.isArray(raw) || !raw.every((entry) => typeof entry === "string")) return undefined;
  return expandUnsetFieldTokens(raw, (entry) => resolveCreateUnsetEntry(entry, registry) !== undefined);
}

/**
 * Drop the template's own unset entries for fields the caller settled with a
 * value or a deferral. Applies only when the caller passed no unset list of
 * their own, which replaces the template's whole list. Returns the cleared
 * option keys the template still contributes. An entry no field resolves is
 * kept, and an untouched list keeps its exact form, so create's own parse
 * judges it as before.
 */
function overrideTemplateUnsets(merged: Record<string, unknown>, explicitOptions: TemplateMergeOptions, registry: RuntimeFieldRegistry | undefined): Set<string> {
  const entries = explicitOptions.unset === undefined ? templateUnsetEntries(merged.unset, registry) : undefined;
  if (entries === undefined) return new Set();
  const settled = new Set([
    ...Object.entries(explicitOptions).flatMap(([key, value]) => (value === undefined ? [] : [key])),
    ...deferredTemplateOverrideKeys(explicitOptions.defer, registry?.definitions),
  ]);
  const resolved = entries.map((entry) => ({ entry, optionKey: resolveCreateUnsetEntry(entry, registry)?.optionKey }));
  const kept = resolved.filter(({ optionKey }) => optionKey === undefined || !withWrittenCompanions([optionKey], registry).some((key) => settled.has(key)));
  if (kept.length === 0) Reflect.deleteProperty(merged, "unset");
  else if (kept.length < resolved.length) merged.unset = kept.map(({ entry }) => entry);
  return new Set(kept.flatMap(({ optionKey }) => (optionKey === undefined ? [] : [optionKey])));
}

/**
 * Let an explicit unset, including a typed null folded into one (GH-1655), or
 * a deferral override the template's default for that field. Tokens resolve
 * exactly as the unset parser resolves them, so a legacy runtime field named
 * with a comma stays one field. Clearing a field also drops the template's
 * value under every companion key that sets it. A value the caller passed is
 * kept.
 */
function dropTemplateDefaultsForExplicitUnsets(merged: Record<string, unknown>, explicitOptions: TemplateMergeOptions, registry: RuntimeFieldRegistry | undefined): void {
  const keys = withWrittenCompanions([
    ...parseCreateUnsetTargets(explicitOptions.unset, registry).optionKeys,
    ...deferredTemplateOverrideKeys(explicitOptions.defer, registry?.definitions),
  ], registry);
  for (const key of keys) {
    if (Reflect.get(explicitOptions, key) === undefined) Reflect.deleteProperty(merged, key);
  }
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
  const templateClearedOptionKeys = overrideTemplateUnsets(merged, explicitOptions, runtimeFieldRegistry);
  return {
    options: transferMutationStdinTokenPolicy(explicitOptions, merged as T),
    templateClearedOptionKeys,
    templateSuppliesDeferList: explicitOptions.defer === undefined && merged.defer !== undefined,
  };
}
