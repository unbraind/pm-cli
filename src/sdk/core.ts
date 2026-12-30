/**
 * @module sdk/core
 *
 * Provides the stable item lifecycle client and universal project data types.
 */
export {
  BASELINE_ITEM_FORMAT_VERSION,
  BUILTIN_ITEM_TYPE_VALUES,
  CONFIDENCE_TEXT_VALUES,
  CURRENT_ITEM_FORMAT_VERSION,
  DEPENDENCY_KIND_VALUES,
  EXIT_CODE,
  ISSUE_SEVERITY_VALUES,
  ITEM_TYPE_VALUES,
  PM_CLI_EXPECTED_ERROR_NAME,
  PmCliError,
  PmClient,
  RISK_VALUES,
  STATUS_VALUES,
  canonicalDocument,
  classifyItemFormatVersion,
  createPmCliExpectedError,
  effectiveItemFormatVersion,
  emptyImportedDocument,
  isPmCliExpectedError,
  normalizeItemFormatVersion,
  normalizeItemId,
  normalizeStatusInput,
  nowIso,
  runAction,
  serializeItemDocument,
  aggregate,
  append,
  claim,
  claimNext,
  close,
  comments,
  context,
  copy,
  create,
  deleteItem,
  deps,
  docs,
  files,
  filesDiscover,
  focus,
  get,
  graph,
  learnings,
  list,
  next,
  notes,
  release,
  reopen,
  restore,
  search,
  update,
  type AggregateOptions,
  type AggregateResult,
  type AggregateRow,
  type AssuranceActionInput,
  type AssuranceActionResult,
  type AppendCommandOptions,
  type AppendResult,
  type ClaimNextOptions,
  type ClaimResult,
  type ClaimStartReceipt,
  type CloseResult,
  type CommentsCommandOptions,
  type CommentsResult,
  type ContextOptions,
  type ContextResult,
  type CopyResult,
  type CreateResult,
  type Dependency,
  type DeleteResult,
  type DepsCommandOptions,
  type DepsResult,
  type DocsCommandOptions,
  type DocsResult,
  type FilesCommandOptions,
  type FilesDiscoverOptions,
  type FilesDiscoverResult,
  type FilesResult,
  type FocusResult,
  type GetOptions,
  type GetResult,
  type ItemFormatVersionScanEntry,
  type ItemFormatVersionScanResult,
  type ItemFormatVersionStatus,
  type LearningsCommandOptions,
  type LearningsResult,
  type ListOptions,
  type ListResult,
  listAllComplete,
  type PmCompleteListOptions,
  type PmCompleteListResult,
  type NextOptions,
  type NextResult,
  type NotesCommandOptions,
  type NotesResult,
  type PmActionInput,
  type PmActionName,
  type PmActionOptions,
  type PmClientOptions,
  type ReleaseResult,
  type ReleaseMutationOptions,
  type PreviousTerminalEvidence,
  type RecurrenceReceipt,
  type ReopenCommandOptions,
  type ReopenResult,
  type RestoreResult,
  type SearchCompactHit,
  type SearchHit,
  type SearchOptions,
  type SearchResult,
  type SearchRowFor,
  type UpdateResult,
} from "./runtime.js";
export * from "./core-governance.js";
export {
  updateLinkedTest,
  type LinkedTestUpdateSelector,
  type LinkedTestMetadataPatch,
  type UpdateLinkedTestOptions,
  type UpdateLinkedTestResult,
} from "./test/update.js";
export { isItemAlreadyExistsError, type PmItemAlreadyExistsError, isPmTokenBudgetRecovery, type PmTokenBudgetRecovery } from "./errors.js";
export * from "./agent-session-context.js";
export { isAlreadyClaimedError } from "./lifecycle/claim.js";
export {
  PM_READ_OUTPUT_DIMENSIONS,
  PM_READ_OUTPUT_OPTION_FLAGS,
  PM_READ_OUTPUT_COMPOSITION_OPTION_FLAGS,
  PM_READ_OUTPUT_SURFACE_CONTRACTS,
  applyReadOutputDimensions,
  decodeReadOutputContinuationCursor,
  encodeReadOutputContinuationCursor,
  isReadOutputBudgetExceeded,
  resolveReadOutputDimensions,
  resolveReadOutputEncoding,
  resolveReadOutputSurface,
  validateReadOutputOptions,
} from "./read-output-contracts.js";
export {
  applyReadOutputSessionReferences,
  attachReadOutputSessionReceipt,
  parseReadOutputSession,
  readOutputSessionRemainingTokens,
  isReadOutputSessionReference,
} from "./read-output-session.js";
export type {
  PmReadOutputAppliedBound,
  PmReadOutputBudgetExceeded,
  PmReadOutputContinuation,
  PmReadOutputCursorEnvelope,
  PmReadOutputDimension,
  PmReadOutputLegacyAlias,
  PmReadOutputOptions,
  PmReadOutputProducerContinuation,
  PmReadOutputReceipt,
  PmReadOutputMetadata,
  PmReadOutputResult,
  PmReadOutputResultFor,
  PmReadOutputSessionResult,
  PmReadOutputSurface,
  PmReadOutputSurfaceContract,
} from "./read-output-contracts.js";
export type {
  PmReadOutputSessionReceipt,
  PmReadOutputSessionReference,
  PmReadOutputSessionState,
} from "./read-output-session.js";
export type {
  ItemDocument,
  ItemMetadata,
  ItemStatus,
  ItemType,
  PmSettings,
} from "../types/index.js";

export type { CloseCompletionReceipt, CloseEvidenceFollowUp, ReleasedClaimReceipt } from "./lifecycle-policy.js";
export { assertWellFormedOutputText, toWellFormedText } from "../core/shared/output-unicode.js";

// Types named by this entrypoint's exported function signatures, so consumers can import them (pm-gh1667).
export type { ItemDocumentFormatOptions } from "../core/item/item-format.js";
export type { RuntimeStatusRegistry } from "../core/schema/runtime-schema.js";
export type { AgentSemanticAttribution } from "../core/session/session-state.js";
export type { GlobalOptions } from "../core/shared/command-types.js";
export type { HistoryEntry } from "../types.js";
export type { GraphSubcommand } from "./cli-contracts/enum-contracts.js";
export type { PmCreateActionOptions, PmUpdateActionOptions } from "./cli-contracts/typed-action-inputs.js";
export type { ProjectRuntimeCompatibilityWarning } from "./environment/project-runtime-judgement.js";
export type { CreatePmCliExpectedErrorOptions, PmCliExpectedError } from "./errors.js";
export type { GraphCommandOptions, GraphResult } from "./graph/run.js";
export type { ClaimNextResult } from "./lifecycle/claim.js";
export type { PmResolvedReadOutputDimensions, ReadOutputResultForSession } from "./read-output-contracts.js";
export type { CloseTaskResult, PauseTaskResult, PmClientCloseActionOptions, PmClientFullMutationOptions, StartTaskResult } from "./runtime-public-contracts.js";
export type { InitialReadOptions, ReadOptions, ReadPromise } from "./runtime.js";
export type { TraceabilityCandidate } from "./traceability/source-traceability.js";
