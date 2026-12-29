/**
 * @module sdk/lifecycle/duplicate-mark
 *
 * The mark `duplicate_of` belongs to the closure that set it (GH-1936): a
 * closure for another reason, a reopen and a copy leave it behind, together
 * with what pm wrote for it.
 */
import { resolveRuntimeFieldRegistry } from "../../core/schema/runtime-schema.js";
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
 * Take the mark of an earlier closure off an item that is about to be closed,
 * with the reason and the evidence pm wrote for it. It runs on the item as the
 * lock found it, before the request writes anything, so what the request stores
 * always stays. Returns the dropped values by field.
 */
export function dropEarlierDuplicateMark(metadata: ItemMetadata): Readonly<Record<string, unknown>> {
  const { duplicate_of: earlier } = metadata as { duplicate_of?: unknown };
  if (typeof earlier !== "string") return {};
  const written = [{ key: "close_reason" as const, value: `Duplicate of ${earlier}` }, ...duplicateEvidence(earlier)];
  const dropped = ["duplicate_of" as const, ...written.filter(({ key, value }) => metadata[key] === value).map(({ key }) => key)];
  const values = Object.fromEntries(dropped.map((key) => [key, metadata[key]]));
  for (const key of dropped) delete metadata[key];
  return values;
}
