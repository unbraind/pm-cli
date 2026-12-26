/**
 * @module sdk/query/light-metadata
 *
 * Resolves the workspace of the host-bound lightweight metadata reader.
 */
import { resolveItemTypeRegistry } from "../../core/item/type-registry.js";
import { listAllItemMetadataLight } from "../../core/store/item-store.js";
import { resolvePmRoot } from "../../core/store/paths.js";
import { readSettings } from "../../core/store/settings.js";
import type { ItemMetadata } from "../../types/index.js";

/** Read scalar-only metadata of every item the client's workspace holds, with the types of its active extensions unless the client runs without any. */
export async function listClientItemMetadataLight(
  pmRootOverride: string | undefined,
  cwdOverride: string | undefined,
  isIsolated: boolean,
): Promise<ItemMetadata[]> {
  const pmRoot = resolvePmRoot(cwdOverride ?? process.cwd(), pmRootOverride);
  if (!isIsolated) return listAllItemMetadataLight(pmRoot);
  const settings = await readSettings(pmRoot);
  return listAllItemMetadataLight(pmRoot, settings.item_format, resolveItemTypeRegistry(settings, null).type_to_folder, undefined, settings.schema);
}
