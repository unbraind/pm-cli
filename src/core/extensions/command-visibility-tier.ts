/**
 * @module core/extensions/command-visibility-tier
 *
 * Validates extension command visibility metadata.
 */
import type { CommandDefinition } from "./extension-types.js";
import { assertOptionalStringField } from "./registration-validation.js";
import { EXTENSION_COMMAND_CAPABILITY_FAMILIES } from "./command-metadata-contract.js";

const COMMAND_CAPABILITY_FAMILIES = new Set<string>(
  EXTENSION_COMMAND_CAPABILITY_FAMILIES,
);

function assertCommandCapabilityFamily(family: unknown): void {
  if (
    family !== undefined &&
    !COMMAND_CAPABILITY_FAMILIES.has(String(family))
  ) {
    throw new Error(
      `registerCommand definition.family must be one of: ${EXTENSION_COMMAND_CAPABILITY_FAMILIES.join(", ")}`,
    );
  }
}

/** Validate the `read_only` declaration of a registration and keep it as it was given. */
export function resolveReadOnlyDeclaration(label: string, declared: unknown, declaresReadOutput = false): { read_only?: true } {
  if (declared !== undefined && typeof declared !== "boolean") throw new TypeError(`${label} must be a boolean when provided`);
  if (declared === false && declaresReadOutput) throw new TypeError(`${label} cannot be false beside read_output, which only a command that reads may declare`);
  return declared === true ? { read_only: true } : {};
}

/**
 * Whether a registration declares that its handler only reads: with `read_only`,
 * or with `read_output`, which only a reader may declare. The guard for an older
 * pm runs an extension command in a pinned project only then (pm-1o4d8t).
 */
export function publishReadOnlyDeclaration({ read_only: declared, read_output: readOutput }: Pick<CommandDefinition, "read_only" | "read_output">): { read_only?: true } {
  return declared === true || readOutput !== undefined ? { read_only: true } : {};
}

/** The same declaration for an exporter. An importer writes items, so it cannot declare it. */
export function resolveAdapterReadOnlyDeclaration(method: "registerImporter" | "registerExporter", options: { read_only?: unknown }): { read_only?: true } {
  if (method === "registerImporter" && options.read_only !== undefined) throw new TypeError("registerImporter options accept no read_only: an importer writes items");
  return resolveReadOnlyDeclaration(`${method} options.read_only`, options.read_only);
}

/** Validate optional command metadata strings and the closed visibility tier. */
export function assertCommandDefinitionMetadataStrings(
  definition: CommandDefinition,
): void {
  assertOptionalStringField(
    "registerCommand definition.action",
    definition.action,
  );
  assertOptionalStringField(
    "registerCommand definition.family",
    definition.family,
  );
  assertOptionalStringField(
    "registerCommand definition.description",
    definition.description,
  );
  assertOptionalStringField(
    "registerCommand definition.intent",
    definition.intent,
  );
  assertOptionalStringField("registerCommand definition.tier", definition.tier);
  const tier = definition.tier;
  if (
    tier !== undefined &&
    tier !== "core" &&
    tier !== "standard" &&
    tier !== "full" &&
    tier !== "internal"
  ) {
    throw new Error(
      "registerCommand definition.tier must be core, standard, full, or internal",
    );
  }
  assertCommandCapabilityFamily(definition.family);
}
