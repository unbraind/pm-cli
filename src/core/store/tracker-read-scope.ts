/**
 * @module core/store/tracker-read-scope
 *
 * Resolves what a reader has to know about a tracker to reach every item it
 * holds, for callers that name only the tracker (GH-1905).
 */
import path from "node:path";
import { getExtensionRegistrationsOf } from "../extensions/index.js";
import { resolveItemTypeRegistry } from "../item/type-registry.js";
import type { ItemFormat, RuntimeSchemaSettings } from "../../types/index.js";
import { isConfigurationOnlySettingsRead, readSettingsWithMetadata } from "./settings.js";

/** The settings of a tracker that decide which item files a read finds and how it parses them. */
export interface TrackerReadScope {
  /** Prefix of generated item ids, which an id given without it is completed with. */
  idPrefix: string;
  /** Item format the tracker writes. */
  preferredFormat: ItemFormat;
  /** Folder of every item type: built-in, declared by the schema or registered by an active extension. */
  typeToFolder: Record<string, string>;
  /** Fields, statuses and types the workspace declares. A read limited to the settings file lacks what the schema files declare, so it judges no field. */
  schema: RuntimeSchemaSettings;
}

/**
 * Complete the members a caller left undefined from the settings of the
 * tracker, so that a short call reads what every other surface reads, under the
 * same cache context. Given members are kept, and only the missing ones are
 * read, so a given folder map never depends on the types the settings declare.
 * Types of active extensions count where the extensions were activated for this
 * tracker, unless the caller runs without extensions. Warnings about the settings are appended, because a tracker whose
 * settings cannot be read falls back to the built-in types.
 */
export async function resolveTrackerReadScope<Key extends keyof TrackerReadScope>(
  pmRoot: string,
  given: { [Member in Key]: TrackerReadScope[Member] | undefined },
  warnings: string[] = [],
  isIsolated = false,
): Promise<Pick<TrackerReadScope, Key>> {
  const omitted = (Object.keys(given) as Key[]).filter((key) => given[key] === undefined);
  if (omitted.length === 0) return given as Pick<TrackerReadScope, Key>;
  // Resolved once, because the cached settings of a relative path belong to the working directory they were read in.
  const root = path.resolve(pmRoot);
  // Asked before the read, because its host can end the limit while the read runs.
  const isLimited = isConfigurationOnlySettingsRead(root);
  const { settings, warnings: found } = await readSettingsWithMetadata(root);
  warnings.push(...found.filter((warning) => !warnings.includes(warning)));
  const stored: { [Member in keyof TrackerReadScope]: () => TrackerReadScope[Member] } = {
    idPrefix: () => settings.id_prefix,
    preferredFormat: () => settings.item_format,
    typeToFolder: () => resolveItemTypeRegistry(settings, isIsolated ? null : getExtensionRegistrationsOf(root)).type_to_folder,
    // The schema files can declare a field otherwise, so a limited read refuses no field and leaves every value as its file has it.
    schema: () => isLimited ? { ...settings.schema, fields: [], unknown_field_policy: "allow" } : settings.schema,
  };
  return { ...given, ...Object.fromEntries(omitted.map((key) => [key, stored[key]()])) } as Pick<TrackerReadScope, Key>;
}
