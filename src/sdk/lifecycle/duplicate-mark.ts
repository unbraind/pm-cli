/**
 * @module sdk/lifecycle/duplicate-mark
 *
 * The mark `duplicate_of` belongs to the closure that set it (GH-1936): a
 * closure for another reason, a reopen and a copy leave it behind, together
 * with what pm wrote for it.
 */
import { resolveRuntimeFieldRegistry, type RuntimeFieldCommand, type RuntimeFieldRegistry } from "../../core/schema/runtime-schema.js";
import type { ItemMetadata, PmSettings } from "../../types/index.js";

/** The evidence a closure as a duplicate stores where the caller gives none. */
export function duplicateEvidence(duplicateOf: string): Array<{ key: "resolution" | "expected_result" | "actual_result"; value: string }> {
  return [
    { key: "resolution", value: `Duplicate of ${duplicateOf}` },
    { key: "expected_result", value: `Canonical item ${duplicateOf} tracks the work.` },
    { key: "actual_result", value: `Closed as duplicate of ${duplicateOf}.` },
  ];
}

/** Whether a schema field of the workspace stores the mark, so that active items hold one on purpose. */
export function schemaStoresDuplicateMark(schema: PmSettings["schema"]): boolean {
  return resolveRuntimeFieldRegistry(schema).definitions.some((field) => field.metadata_key === "duplicate_of");
}

/**
 * Whether `--unset duplicate-of` removes the mark. A schema field that stores
 * the mark can forbid it, and one of these commands that goes by this name
 * itself keeps it.
 */
export function mayUnsetDuplicateMark(fields: RuntimeFieldRegistry["definitions"], commands: readonly RuntimeFieldCommand[] = ["update"]): boolean {
  return !fields.some((field) => field.metadata_key === "duplicate_of"
    ? !field.allow_unset
    : field.commands.some((command) => commands.includes(command)) && [field.key, field.metadata_key, field.cli_flag, ...field.cli_aliases].some((name) => name.toLowerCase().replaceAll("-", "_") === "duplicate_of"));
}

/** Whether the item names another one as the one it duplicates. A schema field can store something else under the key. */
export function isMarkedDuplicate({ duplicate_of: mark }: { duplicate_of?: unknown }): boolean {
  return typeof mark === "string" && mark.trim() !== "";
}

/** The mark of an earlier closure as the lock found it, with the reason and the evidence pm wrote for it, by field. */
export function readEarlierDuplicateMark(metadata: ItemMetadata): Readonly<Record<string, unknown>> {
  const { duplicate_of: earlier } = metadata as { duplicate_of?: unknown };
  if (typeof earlier !== "string") return {};
  const written = [{ key: "close_reason" as const, value: `Duplicate of ${earlier}` }, ...duplicateEvidence(earlier)].filter(({ key, value }) => metadata[key] === value);
  return Object.fromEntries([["duplicate_of", earlier], ...written.map(({ key, value }) => [key, value])]);
}

/** Take the found mark and its texts off an item that is being closed, except what the closing request itself supplies. */
export function dropEarlierDuplicateMark(metadata: ItemMetadata, found: Readonly<Record<string, unknown>>, supplied: ReadonlySet<string> | undefined): void {
  const fields = metadata as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(found)) {
    if (fields[key] === value && supplied?.has(key) !== true) delete fields[key];
  }
}
