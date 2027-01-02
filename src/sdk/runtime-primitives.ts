/**
 * @module sdk/runtime-primitives
 *
 * Public host primitives shared by the CLI, MCP server, embedded runtimes, and
 * package adapters. Presentation layers import this SDK seam instead of
 * reaching into private core modules, while higher-level consumers should
 * prefer the typed operations exported by the main SDK barrel.
 */
export { assertSchemaPreviewSupported } from "./runtime/schema-preview.js";
export { resolveLinkedResourcePositionalRecovery, type LinkedResourcePositionalRecovery } from "./agent/linked-resource-recovery.js";
/** Shared long-flag spelling contract for SDK adapters and package discovery. */
export { parseExtensionLongFlagToken, resolveExtensionLongFlagName, type ExtensionLongFlagSpelling } from "../core/extensions/flag-definition-validation.js";
export {
  type MutationCheckpointItem,
  createCheckpointId,
  loadMutationCheckpoint,
  restoreCheckpointItems,
  writeMutationCheckpoint,
} from "../core/checkpoint/mutation-checkpoint.js";
export {
  describeFlagScalarValueFailure,
  flattenFlagListValue,
  resolveExtensionFlagValueContract,
  resolveFlagValueKind,
  type ExtensionFlagValueContract,
  type FlagScalarValueFailure,
} from "../core/extensions/flag-value-types.js";
export {
  createUnknownSubcommandError,
  type UnknownSubcommandErrorOptions,
} from "./agent/subcommand-recovery.js";
export {
  type ActiveExtensionHookContext,
  type BeforeMutationHookInput,
  type ExtensionCommandRegistry,
  type ExtensionDiscoveryResult,
  type ExtensionHookRegistry,
  type ExtensionParserRegistry,
  type ExtensionPreflightRegistry,
  type ExtensionRegistrationRegistry,
  type ExtensionRendererRegistry,
  type ExtensionServiceRegistry,
  type FlagDefinition,
  type PreflightRuntimeDecision,
  type RegisteredExtensionCommandDefinition,
  type RegisteredExtensionFlagDefinitions,
  type RegisteredExtensionSchemaMigrationDefinition,
  activateExtensions,
  clearActiveExtensionHooks,
  consumeAfterCommandAffectedItems,
  createCoreCommandHookContext,
  createEmptyExtensionRegistrationRegistry,
  discoverExtensions,
  resolveRegistrableExtensionCommands,
  collectRegistrableExtensionCommandsByPackage,
  getActiveCommandResult,
  getActiveExtensionRegistrations,
  loadExtensions,
  projectAfterCommandItemSnapshot,
  recordAfterCommandAffectedItem,
  resetActiveExtensionRuntimeState,
  runActiveCommandHandler,
  hasActiveCommandHandler,
  runActiveBeforeMutationHooks,
  runActiveOnIndexHooks,
  runActiveOnReadHooks,
  runActiveOnWriteHooks,
  runActiveParserOverride,
  runActivePreflightOverride,
  runActiveServiceOverride,
  runAfterCommandHooks,
  runBeforeCommandHooks,
  setActiveCommandContext,
  setActiveCommandResult,
  setActiveExtensionCommands,
  setActiveExtensionHooks,
  setActiveExtensionParsers,
  setActiveExtensionPreflight,
  setActiveExtensionRegistrations,
  setActiveExtensionRenderers,
  setActiveExtensionServices,
} from "../core/extensions/index.js";
export {
  applyRegisteredItemFieldDefaultsAndValidation,
  collectRegisteredItemFieldNames,
  parseRegisteredItemFieldAssignments,
} from "../core/extensions/item-fields.js";
export { resolveExtensionRoots } from "../core/extensions/loader.js";
export { defaultConfigScope } from "../core/config/positional-value.js";
export {
  resolveRegisteredSearchProvider,
  resolveRegisteredVectorStoreAdapter,
} from "../core/extensions/runtime-registrations.js";
export {
  isFileMissingError,
  pathExists,
  readFileIfExists,
  removeFileIfExists,
  writeFileAtomic,
} from "../core/fs/fs-utils.js";
export {
  normalizeBulkIdsValue,
  parseBulkIdsText,
  resolveCliBulkIdsInput,
  type BulkIdsFileReader,
  type BulkIdsInputReaders,
  type BulkIdsStdinReader,
  type BulkIdsValue,
} from "../core/io/bulk-ids-input.js";
export {
  type HistoryDiffValueEntry,
  computeHistoryDiff,
  patchPathToChangedField,
} from "../core/history/history-diff.js";
export {
  enforceHistoryStreamPolicyForItem,
  enforceHistoryStreamPolicyForItems,
} from "../core/history/history-stream-policy.js";
export { publishReadOnlyDeclaration } from "../core/extensions/command-visibility-tier.js";
export { runWithoutCacheWrites } from "../core/store/cache-write-scope.js";
export { protectTracker, runWithTrackerProtection } from "../core/store/tracker-protection.js";
/** Version pins of a project for hosts that change it without the CLI or a client. */
export { admitDispatchedCommand, protectIncompatibleTracker, type DispatchedCommand, type TrackerAccess } from "./environment/dispatched-writes.js";
export { runWithRuntimeWarnings } from "./environment/runtime-warnings.js";
export { admitTracker } from "./runtime/pin-admission.js";
export {
  appendHistoryEntry,
  CURRENT_HISTORY_ITEM_HASH_VERSION,
  CURRENT_HISTORY_RECORD_HASH_VERSION,
  createHistoryEntry,
  hashDocument,
  hashDocumentForVersion,
  hashEmptyDocument,
  hashHistoryPatch,
  hashHistoryRecord,
  hashHistoryStream,
  resealHistoryRewrite,
  sealHistoryRecord,
  SUPPORTED_HISTORY_ITEM_HASH_VERSIONS,
  SUPPORTED_HISTORY_RECORD_HASH_VERSIONS,
  verifyHistoryRecordHash,
  verifyHistoryRewriteEvidence,
  type HistoryItemHashVersion,
  type HistoryRecordHashVersion,
} from "../core/history/history.js";
export { readHistoryEntries } from "../core/history/read.js";
export {
  appendWorkspaceAuditEvent,
  appendWorkspaceHistoryChange,
  getWorkspaceHistoryPath,
  inspectWorkspaceHistoryState,
  mutateWorkspaceJsonWithHistory,
  reconcileWorkspaceJsonHistory,
  restoreWorkspaceJsonFromHistory,
  WORKSPACE_HISTORY_ID,
  writeWorkspaceJsonWithHistory,
  type WorkspaceAuditEventOptions,
  type WorkspaceHistoryChange,
  type WorkspaceHistoryStateAgreement,
  type WorkspaceJsonMutation,
  type WorkspaceJsonMutationOptions,
  type WorkspaceJsonReconciliationOptions,
  type WorkspaceJsonRestoreOptions,
  type WorkspaceJsonRestoreResult,
  type WorkspaceJsonWriteOptions,
} from "../core/history/workspace-history.js";
export {
  normalizeReplayPatchOps,
  reanchorHistoryEntries,
  replayToCanonicalItemDocument,
  replayToItemDocument,
  toReplayDocument,
  verifyHistoryChain,
  verifyHistoryChainWithVersion,
  type HistoryBridgedSegment,
} from "../core/history/replay.js";
export { resolveBodyFileContent } from "../core/io/body-file.js";
export {
  generateItemId,
  normalizeItemId,
  normalizeRawItemId,
} from "../core/item/id.js";
export {
  canonicalDocument,
  normalizeItemMetadata,
  parseItemDocument,
  serializeItemDocument,
  withResolvedItemSchema,
} from "../core/item/item-format.js";
export { toItemRecord } from "../core/item/item-record.js";
export {
  assertParentReferenceIsNotSelf,
  isPlaceholderReferenceToken,
  normalizeParentReferenceValue,
  validateMissingParentReference,
} from "../core/item/parent-reference-policy.js";
export {
  applyAcceptanceCriteriaMutations,
  applyTagRemovals,
  assertNoUnknownCsvKeys,
  createStdinTokenResolver,
  looksLikeGenericKeyValueEntry,
  mergeAdditiveTags,
  parseCsvKv,
  parseOptionalNonNegativeInteger,
  parseOptionalNumber,
  parseTags,
  preserveMutationStdinTokenFields,
  preserveMutationStdinTokenLiterals,
  transferMutationStdinTokenPolicy,
  shouldResolveMutationStdinTokenField,
  shouldResolveMutationStdinTokens,
  splitAcceptanceCriteria,
} from "../core/item/parse.js";
export { resolvePriority } from "../core/item/priority.js";
export { withCliMutationInput, withLiteralMutationInput } from "./lifecycle/cli-input.js";
/** The legacy clear-token test and the strict-create cleared-scalar refusal reason the CLI retry owner reads (GH-1838). */
export { isLegacyNoneToken } from "./lifecycle/legacy-none-tokens.js";
/** The one status an update persists, which the unclaimed-work preflight judges too (pm-tjj008). */
export { settleRequestedStatus } from "./lifecycle/requested-status.js";
export { STRICT_REQUIRED_SCALAR_CLEARED_REASON } from "./lifecycle/strict-create-clear-refusal.js";
export { validateSprintOrReleaseValue } from "../core/item/sprint-release-format.js";
export { parseStatusFilterCsv } from "../core/item/status-filter.js";
export {
  isDoneStatus,
  isTerminalStatus,
  normalizeStatusForRegistry,
  normalizeStatusInput,
} from "../core/item/status.js";
export {
  COMMON_MUTATION_COMMAND_OPTION_KEYS,
  type ItemTypeRegistry,
  type ResolvedItemTypeDefinition,
  canonicalizeCommandOptionKey,
  commandOptionFlagLabel,
  resolveCommandOptionPolicyState,
  resolveItemTypeRegistry,
  resolveTypeDefinition,
  resolveTypeName,
  validateTypeOptions,
} from "../core/item/type-registry.js";
export { resolveTypeSynonym } from "../core/item/type-synonyms.js";
export { acquireLock, acquireLockLease } from "../core/lock/lock.js";
export { printError, printResult, writeStderr, writeStdout } from "../core/output/output.js";
export { renderRowsAsCsv, renderRowsAsTable } from "../core/output/tabular.js";
export { parseLimit } from "../core/shared/numeric-parsers.js";
export { captureProcessIdentity, inspectProcessOwner, type ProcessIdentity, type ProcessOwnerState } from "../core/shared/process-identity.js";
export {
  resolveConfiguredPmPackageRoot,
  resolvePmCliVersion,
  resolvePmPackageRootFromModule,
} from "../core/packages/root.js";
export { buildInvalidTypeError } from "../core/schema/item-types-file.js";
export {
  collectRuntimeFilterValues,
  matchesRuntimeFilters,
} from "../core/schema/runtime-field-filters.js";
export {
  collectRuntimeCreateFieldValues,
  collectRuntimeUpdateFieldValues,
} from "../core/schema/runtime-field-values.js";
/**
 * Reads the first defined own option value for a runtime field, checking its
 * configured target, camelized key, CLI flag and aliases in that order.
 * Preserves explicit false and null values; returns undefined when none match.
 */
export { readRuntimeFieldOptionValue } from "../core/schema/runtime-field-values.js";
export {
  type RuntimeFieldCommand,
  type RuntimeFieldRegistry,
  type RuntimeStatusRegistry,
  normalizeStatusInputWithRegistry,
  resolveItemTypesFilePath,
  resolveRuntimeFieldRegistry,
  resolveRuntimeStatusRegistry,
  statusIsTerminal,
} from "../core/schema/runtime-schema.js";
export {
  type NormalizedTypeWorkflow,
  describeAllowedTransitions,
  evaluateTransition,
  resolveTypeWorkflows,
} from "../core/schema/type-workflows.js";
export {
  REINDEX_LOCK_ID,
  shouldRunSearchRefreshInForeground,
} from "../core/search/background-refresh.js";
export {
  readVectorizationStatusLedger,
  refreshSearchArtifactsForMutation,
  writeVectorizationStatusLedger,
} from "../core/search/cache.js";
export {
  buildSearchCorpus,
  buildSemanticCorpusInput,
  resolveSearchCorpusFields,
  resolveSemanticCorpusCharacterLimit,
} from "../core/search/corpus.js";
export {
  executeEmbeddingBatchesWithRetry,
  type EmbeddingBatchReceipt,
  type EmbeddingBatchExecutionOptions,
  type EmbeddingBatchExecutionResult,
  type EmbeddingBatchProgressEvent,
} from "../core/search/embedding-batches.js";
export { resolveEmbeddingProviders } from "../core/search/providers.js";
export { resolveSettingsWithSemanticRuntimeDefaults } from "../core/search/semantic-defaults.js";
export {
  executeVectorDelete,
  executeVectorReset,
  executeVectorUpsert,
  resolveVectorStores,
} from "../core/search/vector-stores.js";
export {
  type VectorizationEmbeddingIdentity,
  type VectorizationEmbeddingMetadata,
  buildVectorizationEmbeddingIdentity,
  buildVectorizationEmbeddingMetadata,
  hasVectorizationEmbeddingIdentityChanged,
  hasVectorizationVectorDimensionChanged,
  inferConsistentVectorDimension,
} from "../core/search/vectorization-metadata.js";
export {
  sentryCaptureCliError,
  sentryDiscardCommandSpan,
  sentryFinishCommandSpan,
  sentryFlush,
  sentryLogCliUsageError,
  sentrySetCommandContext,
  sentryStartCommandSpan,
} from "../core/sentry/helpers.js";
export { ensureSentryInit, ensureSentryCommandTracing } from "../core/sentry/instrument.js";
export {
  clearFocusedItem,
  getFocusedItem,
  setFocusedItem,
} from "../core/session/session-state.js";
export {
  readAuthorEnvironment,
  diagnoseAgentIdentity,
  resolveAuthor,
  resolveClaimPrincipal,
  runWithHarnessDetectionSignals,
  runWithWorkspaceHarnessSignalDescriptors,
  BUILTIN_AGENT_PROVENANCE_ADAPTERS,
  listAgentProvenanceAdapters,
  normalizeAgentProvenanceAdapterValue,
  registerAgentProvenanceAdapters,
  type AgentProvenanceAdapter,
  type AgentClientInfo,
  writeAuthorEnvironment,
} from "../core/shared/author.js";
export {
  agentSessionEnvironment,
  boundAgentEpisodeIdentity,
  runWithAgentSessionContext,
  resolveAgentSessionContextFromSignals,
  type AgentEpisodeIdentity,
  type AgentSessionContext,
} from "../core/shared/agent-session-context.js";
export {
  evaluateMutationGuard,
  isMutationAction,
  listMutationActions,
  parseSecretGuardLocation,
  readSecretGuardBlockedFindings,
  scanMutationSecrets,
  type EvaluateMutationGuardOptions,
  type MutationGuardResult,
  type MutationGuardSettings,
  type ScanMutationSecretsOptions,
  type SecretGuardBlockedDetails,
  type SecretGuardBlockedFinding,
  type SecretGuardFinding,
  type SecretGuardLocation,
  type SecretGuardLocationStep,
  type SecretGuardMode,
  type SecretNormalizationKind,
} from "./mutation-guard.js";
export {
  jaccardSimilarity,
  normalizeSimilarityText,
  scoreItemSimilarity,
  tokenizeSimilarityText,
  type ItemSimilarityScore,
} from "./similarity-scoring.js";
export {
  inspectStaleInProgressItems,
  scanStaleInProgressItems,
  type InspectStaleInProgressOptions,
  type StaleInProgressItem,
  type StaleInProgressScan,
} from "./governance/stale-work.js";
export type { GlobalOptions } from "../core/shared/command-types.js";
export {
  CREATE_DIRECT_CLOSE_REASON_DEFAULT,
  EXIT_CODE,
  ITEM_METADATA_KEY_ORDER,
  SETTINGS_DEFAULTS,
  TYPE_TO_FOLDER,
  type TelemetryErrorCategory,
  resolveTelemetryErrorCategory,
} from "../core/shared/constants.js";
export {
  PmCliError,
  type PmCliErrorContext,
  type PmCliErrorRecoveryPayload,
} from "../core/shared/errors.js";
export { decodeHtmlEntitiesInOptions } from "../core/shared/html-entity-decode.js";
export { createLazyModule } from "../core/shared/lazy-module.js";
export { levenshteinDistanceWithinLimit } from "../core/shared/levenshtein.js";
export { isPureSnakeCaseAlias } from "../core/shared/option-alias-visibility.js";
export {
  asRecordClone,
  asRecordOrNull,
  ownValue,
  toErrorMessage,
  toNonEmptyStringOrUndefined,
} from "../core/shared/primitives.js";
export { createSerialQueue } from "../core/shared/serial-queue.js";
export {
  stableStringify,
  stableValueEquals,
} from "../core/shared/serialization.js";
export { splitCommaList } from "../core/shared/split-comma-list.js";
export {
  compareTimestampStrings,
  nowIso,
  resolveIsoOrRelative,
} from "../core/shared/time.js";
export { migrateItemFilesToFormat } from "../core/store/item-format-migration.js";
export {
  type CachedDocumentCandidate,
  listAllDocumentCandidatesCached,
} from "../core/store/item-metadata-cache.js";
export {
  buildItemNotFoundError,
  createMutationGuardSdk,
  deleteItem,
  listAllItemMetadata,
  listAllItemMetadataLight,
  locateItem,
  mutateItem,
  mutateItemWithHistoryContext,
  readLocatedItem,
  type CallerClaimScope,
  type ItemMutationCallback,
  type ItemMutationLocation,
  type ItemMutationOutcome,
  type PrecedingItemMutation,
} from "../core/store/item-store.js";
export {
  isTerminalPlanMode,
  shouldCompletePlanOnClose,
} from "../core/item/plan-lifecycle.js";
export {
  getHistoryPath,
  getItemPath,
  getSettingsPath,
  resolveGlobalPmRoot,
  resolveImplicitPmRoot,
  resolvePmRoot,
  resolveWorkspaceRoot,
} from "../core/store/paths.js";
export {
  isSettingsReadFallback,
  persistSelectedItemFormat,
  readSettings,
  readSettingsWithMetadata,
  runWithConfigurationOnlySettings,
  writeSettings,
  type WriteSettingsOptions,
} from "../core/store/settings.js";
export {
  readSettingsSection,
  settingsSectionRevision,
  writeSettingsSection,
  type ReadSettingsSectionOptions,
  type SettingsSectionReadResult,
  type SettingsSectionValidator,
  type SettingsSectionWriteResult,
  type WriteSettingsSectionOptions,
} from "../core/store/settings-sections.js";
export { maybeRunFirstUseTelemetryPrompt } from "../core/telemetry/consent.js";
export {
  type TelemetryCommandResolution,
  type TelemetryResolutionStage,
  deriveTelemetryCommandResolution,
} from "../core/telemetry/observability.js";
export {
  type ActiveTelemetryCommand,
  type TelemetryCommandOutcome,
  emitTelemetryErrorEvent,
  finishTelemetryCommand,
  startTelemetryCommand,
} from "../core/telemetry/runtime.js";
export { resolveTelemetrySourceAttribution } from "../core/telemetry/policy.js";
