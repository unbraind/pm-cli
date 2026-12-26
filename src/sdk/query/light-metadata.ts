/**
 * @module sdk/query/light-metadata
 *
 * Resolves the workspace of the host-bound lightweight metadata reader.
 */
import { listAllItemMetadataLight } from "../../core/store/item-store.js";
import { resolvePmRoot } from "../../core/store/paths.js";
import { resolveTrackerReadScope } from "../../core/store/tracker-read-scope.js";
import type { ItemMetadata } from "../../types/index.js";

/** Read scalar-only metadata of every item the client's workspace holds, with the types of its active extensions unless the client runs without any. */
export async function listClientItemMetadataLight(
  pmRootOverride: string | undefined,
  cwdOverride: string | undefined,
  isIsolated: boolean,
): Promise<ItemMetadata[]> {
  const pmRoot = resolvePmRoot(cwdOverride ?? process.cwd(), pmRootOverride);
  const { preferredFormat, typeToFolder, schema } = await resolveTrackerReadScope(pmRoot, { preferredFormat: undefined, typeToFolder: undefined, schema: undefined }, [], isIsolated);
  return listAllItemMetadataLight(pmRoot, preferredFormat, typeToFolder, undefined, schema);
}
