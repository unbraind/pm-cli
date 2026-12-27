/**
 * @module sdk/query
 *
 * Provides focused read, search, pagination, and context-ranking primitives.
 */
export {
  BRIEF_LIST_FIELDS,
  DEFAULT_COMPACT_LIST_FIELDS,
  LIST_COMMAND_DEFAULT_PROJECTIONS,
  LIST_SORT_FIELDS,
  LIST_SORT_ORDER_VALUES,
  _testOnly,
  applyFilterValueEcho,
  buildContentFilterEcho,
  buildGovernanceMissingFilterEcho,
  listListProjectionFields,
  resolveContentFieldFilters,
  resolveMissingMetadataFilters,
  runList,
  type FilterValueEchoEntry,
  type ListCommandName,
  type ListCompactResult,
  type ListFullResult,
  type ListOptions,
  type ListProjectedItem,
  type ListProjectedItemCore,
  type ListProjectionMode,
  type ListResult,
  type ListResultItem,
  type ListSortField,
  type ListSortOrder,
  type ListTreeItem,
  type ListTreeMetadata,
  type ListVerboseResult,
  type ListedItem,
} from "./query/list.js";
export type { PmReadOutputMetadata } from "./read-output-contracts.js";
export * from "./query/complete-list.js";
export * from "./query/search.js";
export {
  readRecentActivity,
  runActivity,
  type ActivityCommandOptions,
  type ActivityEntry,
  type ActivityHistoryReadReceipt,
  type ActivityResult,
  type CompactActivityEntry,
  type RecentActivityResult,
} from "./query/activity.js";
export * from "./query/aggregate.js";
export * from "./query/calendar.js";
export {
  CONTEXT_OUTPUT_VALUES,
  applyContextTagProjection,
  buildChildrenByParent,
  collectSubtreeIds,
  compareCriticalItems,
  mergeSortedWarnings,
  packRankedContextItems,
  parseContextDepth,
  parseContextFocusFields,
  parseContextSections,
  projectContextFocusRows,
  renderContextMarkdown,
  resolveContextOutputFormat,
  resolveContextTokenBudget,
  runContext,
  toContextFocusItem,
  toContextPackingSummary,
  toContextRankingSummary,
  type BlockerEntry,
  type ContextAgendaEvent,
  type ContextFocusItem,
  type ContextOptions,
  type ContextOutputFormat,
  type ContextPackingSummary,
  type ContextRankingSummary,
  type ContextResult,
  type HierarchyChild,
  type HierarchyNode,
  type HotFile,
  type ProgressEntry,
  type RecentContextItem,
  type StaleEntry,
  type TestHealthSummary,
  type WorkloadEntry,
} from "./query/context.js";
export * from "./query/get.js";
export * from "./query/history.js";
export * from "./query/next.js";
export * from "./actionability.js";
export * from "./query/search-pagination.js";
export * from "./query/search-rendering.js";
export * from "./query/item-filter-options.js";
export * from "./query/multi-value-filters.js";
export * from "./query/parsers.js";
export * from "./pagination.js";
export * from "./item-children.js";
export * from "./item-metadata-index.js";
export * from "./context-packing.js";
export * from "./output/fit-envelope.js";
export * from "./context-relevance.js";
export * from "./context-signal-store.js";
export * from "./context-usage.js";
export * from "./workspace-memory.js";
export * from "./duplicates.js";
export {
  evaluateMetricFloors,
  parseEvalMetricFloors,
  EVAL_METRIC_NAMES,
  type EvalMetricFloors,
} from "../core/search/eval-thresholds.js";

export { analyzeDuplicateItems, type DuplicateItemInput, type DuplicateItemsAnalysis } from "./similarity.js";

export { measureItemMetadataReadWork, type ItemMetadataReadWork } from "../core/store/item-metadata-read-work.js";

export {
  executeEmbeddingBatchesWithRetry,
  type EmbeddingBatchReceipt,
  type EmbeddingBatchExecutionOptions,
  type EmbeddingBatchExecutionResult,
  type EmbeddingBatchProgressEvent,
} from "../core/search/embedding-batches.js";
export type { EmbeddingProviderConfig } from "../core/search/providers.js";

// Types named by this entrypoint's exported function signatures, so consumers can import them (pm-gh1667).
export type { ItemTypeRegistry } from "../core/item/type-registry.js";
export type { RuntimeStatusRegistry } from "../core/schema/runtime-schema.js";
export type { GlobalOptions } from "../core/shared/command-types.js";
export type { ContextDepth, ContextSectionName, ContextSettings, HistoryEntry, ItemMetadata, ItemStatus, ItemType, LinkScope, PmSettings } from "../types.js";
export type { ContentFieldFilters } from "../core/governance/content-fields.js";
export type { MissingMetadataFilters } from "../core/governance/metadata-coverage.js";
export type { CliFlagContract } from "./cli-contracts/flag-contracts.js";
export type { SearchRenderingQueryExpansion, SearchRenderingRerank } from "./query/search-rendering.js";
export type { ImplicitSemanticFallbackReason, VectorIndexRecovery, VectorIndexRecoveryRegistrations } from "./query/search/semantic.js";
export type { FindDuplicateClustersOptions } from "./similarity.js";
