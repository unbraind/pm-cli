/**
 * @module sdk/query/light-metadata
 *
 * Resolves the workspace of the host-bound lightweight metadata reader.
 */
import { listAllItemMetadataLight } from "../../core/store/item-store.js";
import { resolvePmRoot } from "../../core/store/paths.js";
import type { ItemMetadata } from "../../types/index.js";

/** Read scalar-only metadata of every item the client's workspace holds, with the types of its active extensions. */
export async function listClientItemMetadataLight(
  pmRootOverride: string | undefined,
  cwdOverride: string | undefined,
): Promise<ItemMetadata[]> {
  return listAllItemMetadataLight(resolvePmRoot(cwdOverride ?? process.cwd(), pmRootOverride));
}
