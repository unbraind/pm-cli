/**
 * @module sdk/item-metadata-index
 *
 * Exposes the rebuildable item-metadata index projection transaction used by
 * SDK hosts that commit authoritative item documents outside the stock CLI.
 * The lock may return a no-op release below
 * `DEFAULT_DERIVED_INDEX_MINIMUM_ITEMS` or when the manifest is absent. Hosts
 * must surface warning tokens returned by the refresh operation, including
 * invalid-path and refresh-failure diagnostics.
 */
export {
  acquireItemMetadataDerivedIndexLock,
  DEFAULT_DERIVED_INDEX_MINIMUM_ITEMS,
  publishItemMetadataDerivedIndex,
  readItemMetadataDerivedIndexState,
  readVerifiedItemMetadataGeneration,
  refreshItemMetadataDerivedIndex,
  type ItemMetadataDerivedIndexState,
  type ItemMetadataDerivedIndexMutation,
  type ItemMetadataDerivedIndexLockOptions,
} from "../core/store/item-metadata-cache.js";
export {
  queryItemMetadataIndex,
  queryLinkedFileMetadataIndex,
  querySimilarItemMetadataIndex,
  type IndexedLinkedFileMatch,
  type ItemMetadataIndexQuery,
  type ItemMetadataIndexQueryResult,
  type LinkedFileMetadataIndexResult,
  type SimilarItemMetadataIndexResult,
} from "../core/store/item-metadata-query-index.js";
