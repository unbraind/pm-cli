/**
 * @module sdk/index
 *
 * Defines public SDK APIs and package-author helpers for Index.
 */
export type { CompletionRuntimeConfig } from "./completion.js";
export { isItemAlreadyExistsError, type PmItemAlreadyExistsError, isPmTokenBudgetRecovery, type PmTokenBudgetRecovery, PM_CLI_ERROR_DETAILS_LIMITS, isPmCliErrorDetails, projectPmCliErrorDetails, projectPmCliErrorContextDetails, snapshotPmCliErrorContext, type PmCliErrorDetails, type PmCliErrorDetailValue, type PmCliErrorDetailsOmission, type PmCliErrorDetailsRejection } from "./errors.js";
export {
  PM_COMMAND_CAPABILITY_CONTRACTS,
  PM_COMMAND_VISIBILITY_CONTRACTS,
  PM_MCP_PROMPT_CONTRACTS,
  PM_MCP_RESOURCE_CONTRACTS,
  PM_MCP_TOOL_COMMAND_CONTRACTS,
  listPmCommandsForFamily,
  listPmCommandsForTier,
  listPmMcpToolsForProfile,
  renderPmCommandVisibilityMarkdown,
  resolvePmCommandCapabilityFamily,
  resolvePmCommandVisibilityTier,
} from "./agent-capability-contracts.js";
export * from "./mcp/protocol.js";
export * from "./mcp/executable.js";
export * from "./mcp/interactions.js";
export * from "./mcp/tasks.js";
export * from "./mcp/subscriptions.js";
export * from "./mcp/transport.js";
export * from "./mcp/authorization.js";
export * from "./mcp/apps.js";
export * from "./mcp/skills.js";
export * from "./cli-contracts/grammar-contracts.js";
export * from "./agent-session-context.js";
export * from "./environment/agent-environment.js";
export type {
  PmCommandCapabilityContract,
  PmCommandCapabilityFamily,
  PmCommandVisibilityContract,
  PmCommandVisibilityTier,
  PmMcpPromptArgumentContract,
  PmMcpPromptContract,
  PmMcpResourceContract,
  PmMcpToolProfile,
} from "./agent-capability-contracts.js";
export {
  isErrnoError,
  limitAnnotationEntries,
  parseAnnotationTextInput,
  readAnnotationEntries,
  normalizeAnnotationTransportOptions,
  resolveAnnotationInput,
  resolveAnnotationIndex,
  runAnnotationCommand,
  wrapOwnershipConflict,
  type AnnotationCommandConfig,
  type AnnotationCommandOptions,
  type AnnotationCommandResult,
  type AnnotationEntry,
  type AnnotationInput,
  type AnnotationHistoryRestoration,
  type AnnotationMutationReceipt,
  type AnnotationOmissionReceipt,
  type AnnotationSourceOptions,
  type IndexedAnnotationEntry,
  type OwnershipConflictGuidance,
} from "./annotations.js";
export {
  acknowledgeUnknownAuthorHistoryEvents,
  acknowledgeUnknownAuthorHistoryEventsFromTransport,
  inspectHistoryAuthorStream,
  parseUnknownAuthorHistoryEventCoordinates,
  planUnknownAuthorHistoryAcknowledgment,
  resolveUnknownAuthorAcknowledgmentSelector,
  scanHistoryAuthorAttribution,
  type AcknowledgeUnknownAuthorEventsOptions,
  type HistoryAuthorAttributionScan,
  type UnknownAuthorAcknowledgmentPlan,
  type UnknownAuthorAcknowledgmentPlanCoordinate,
  type UnknownAuthorAcknowledgmentResult,
  type UnknownAuthorHistoryEvent,
} from "./author-attribution.js";
export {
  BUILTIN_CORPUS_SHAPES,
  PM_CORPUS_SHAPE_SCHEMA,
  buildCorpusShapeItemPlan,
  createCorpusShapeMeasurement,
  defineCorpusShape,
  listBuiltinCorpusShapes,
  measureCorpusShapePlan,
  resolveBuiltinCorpusShape,
  type BuiltinCorpusShapeName,
  type CorpusShape,
  type CorpusShapeEdgeWeight,
  type CorpusShapeItemPlan,
  type CorpusShapeMeasurement,
  type CorpusShapeProfile,
} from "./corpus-shape.js";
export * from "./core-governance.js";
export { createPmCliProgram } from "./cli-program.js";
export { runSearchRefreshWorkerEntrypoint } from "./search-refresh-worker.js";
export {
  PM_REPRODUCIBLE_PROCESS_ENV,
  createReproducibleProcessRunner,
  resolveReproducibleProcessEnvironment,
  runWithReproducibleProcessEnvironment,
  type ReproducibleExecutionSettings,
  type ReproducibleProcessEnvironment,
  type ReproducibleProcessRunner,
} from "./reproducibility/process.js";
export {
  PM_WORKSPACE_RECIPE_SCHEMA,
  defineWorkspaceRecipe,
  executeWorkspaceRecipe,
  runWithWorkspaceRecipe,
  type WorkspaceRecipe,
  type WorkspaceRecipeJsonValue,
  type WorkspaceRecipeOperation,
} from "./workspace-recipe.js";
export {
  SNAPSHOT_SCHEMA,
  WORKSPACE_SNAPSHOT_ACTIONS,
  createWorkspaceSnapshot,
  deleteWorkspaceSnapshot,
  inspectWorkspaceSnapshot,
  listWorkspaceSnapshots,
  planWorkspaceSnapshotRestore,
  restoreWorkspaceSnapshot,
  restoreWorkspaceSnapshotWithRecovery,
  type CreateWorkspaceSnapshotResult,
  type RestoreWorkspaceSnapshotOptions,
  type RestoreWorkspaceSnapshotResult,
  type WorkspaceSnapshotHistoryImpact,
  type WorkspaceSnapshotManifest,
  type WorkspaceSnapshotReference,
  type WorkspaceSnapshotRestorePlan,
} from "./workspace-snapshot.js";
export type { WorkspaceSnapshotLink } from "./extension/snapshot-links.js";
export { flushTelemetryQueue } from "./telemetry-flush.js";
export { PM_HISTORY_COMMAND_ALIASES, PM_CONTEXT_OPS_COMMAND_ALIASES, PM_BULK_LIFECYCLE_COMMAND_ALIASES, PM_RELOCATED_COMMAND_ALIASES, PM_NAMESPACED_COMMAND_ALIASES, findPmNamespacedCommand, resolvePmCommandOperation, resolvePmHistoryOperation } from "./cli-contracts.js";
export {
  EXECUTABLE_COMMAND_ALIASES,
  PM_COMMAND_ALIAS_CONTRACTS,
  renderPmCommandAliasMigrationHint,
  resolvePmCommandAlias,
  type PmCommandAliasContract,
  type PmCommandAliasLifecycle,
  type PmCommandAliasRegistration,
  applyBootstrapPagerPolicy,
  coalesceRepeatedListFlags,
  listAliasPluralKeys,
  mergeLinkedTestTwoTokenEntries,
  normalizeBootstrapInvocation,
  normalizeLegacyExtensionActionSyntax,
  parseBootstrapCommandName,
  parseBootstrapGlobalOptions,
  parseBootstrapHelpRequest,
  parseBootstrapTypeValue,
  stripGlobalBootstrapTokens,
  type BootstrapGlobalOptions,
  type BootstrapHelpRequest,
  type BootstrapInvocationNormalizationResult,
  type BootstrapNormalizationEvent,
} from "./cli-bootstrap.js";
export {
  COMMAND_SHELL_ENV,
  quoteCmdCommandArg,
  quoteCommandArg,
  quotePosixCommandArg,
  quotePowerShellCommandArg,
  quoteWindowsCommandArg,
  redactUrlCredentialsInText,
  redactUrlCredentialsInToken,
  renderPmCommand,
  resolveCommandShellDialect,
  resolvePmCommandScopeArgs,
  URL_CREDENTIAL_PLACEHOLDER,
  type CommandShellDialect,
} from "./command-line.js";
export * from "./agent/command-recovery.js";
export * from "./agent/linked-resource-recovery.js";
export * from "./agent/command-suggestions.js";
export * from "./agent/item-addressing.js";
export * from "./agent/create-option-policy.js";
export {
  runGc,
  type GcCheckpointsSummary,
  type GcLocksSummary,
} from "./governance/gc.js";
export {
  PM_EXACT_COVERAGE_METRICS,
  findCoverageDeficits,
  type PmCoverageDeficit,
  type PmExactCoverageMetric,
} from "./governance/coverage-assurance.js";
export {
  _testOnlyHealthCommand,
  runHealth,
  type HealthCheck,
} from "./governance/health.js";
export {
  asksForValidateRows,
  projectValidateVerdict,
  type ValidateVerdictCheck,
  type ValidateVerdictResult,
} from "./governance/validate-verdict.js";
export {
  _testOnlyValidateCommand,
  projectValidateCounts,
  runValidate,
  type ValidateCheck,
  type ValidateCountsFixesSummary,
  type ValidateCountsResult,
  type ValidateFixesSummary,
  type ValidateMutationServices,
} from "./governance/validate.js";
export { runExtension, type ExtensionCommandAction } from "./extension.js";
export { inspectStaticExtensionInventory, type StaticExtensionInventoryEntry, type StaticExtensionInventoryError, type StaticExtensionInventoryResult } from "./extension/static-inventory.js";
export {
  buildExtensionInstallPlan,
  planExtensionDirectoryCopy,
  type ExtensionCopyPlan,
  type ExtensionCopyPlanOptions,
  type ExtensionInstallPlan,
} from "./extension/install-plan.js";
export {
  resolveExtensionInstallSourceIdentity,
  type ExtensionInstallSourceCandidate,
  type ExtensionInstallSourceResolution,
  type ExtensionInstallSourceSelection,
  type ResolvedExtensionInstallSource,
} from "./extension/source-resolution.js";
export {
  applyStoredExtensionMigrationState,
  readExtensionMigrationState,
  resolveExtensionMigrationStatePath,
  runExtensionMigrateAction,
  runExtensionMigrations,
  type ExtensionMigrationActionContext,
  type ExtensionMigrationOutcomeStatus,
  type ExtensionMigrationReceipt,
  type ExtensionMigrationRunResult,
  type ExtensionMigrationState,
  type ExtensionMigrationStateEntry,
  type RunExtensionMigrationsOptions,
} from "./extension/migrations.js";
export {
  findInstalledNpmPackageCandidate,
  type GithubInstallSource,
  type InstalledNpmPackageCandidate,
  type InstallSource,
  type LocalInstallSource,
  type NpmInstallSource,
  type ResolvedInstallSource,
} from "./extension/install-sources.js";
export {
  buildExtensionDescribeResult,
  renderExtensionDescribeMarkdown,
  type ExtensionCommandClaimant,
  type ExtensionCommandOwnership,
  type ExtensionDescribeActivationStatus,
  type ExtensionDescribeResult,
  type ExtensionSurfaceDescription,
} from "./extension/describe.js";
export {
  runEvent,
  runMeet,
  runRemind,
  type MeetingEventShortcutOptions,
  type ReminderShortcutOptions,
  type SchedulingShortcutCommonOptions,
} from "./scheduling-shortcuts.js";
export { createExtensionCommandSdk } from "./extension-command-context.js";
export { isRuntimeRecord } from "./runtime-input.js";
export { resolveStartTaskInProgressStatus } from "./start-task-status.js";
export {
  auditMergeAttributeFence,
  buildMergeAttributePatterns,
  findGitWorkspaceRoot,
  installMergeFence,
  refreshMergeAttributeFenceIfInstalled,
  resolveMergeInstallContext,
  resolveProjectMergeTypeFolders,
  runMergeInstall,
  type MergeFenceAuditOptions,
  type MergeFenceAuditResult,
  type MergeFenceRefreshOutcome,
  type MergeInstallOptions,
  type MergeInstallContextResolution,
  type MergeInstallResult,
} from "./merge/install.js";
export {
  deriveSchemaEvolutionMigrationId,
  formatSchemaEvolutionMigrationHuman,
  planSchemaEvolutionMigration,
  runSchemaEvolutionMigration,
  type PlanSchemaEvolutionMigrationOptions,
  type SchemaEvolutionFieldChange,
  type SchemaEvolutionItemPlan,
  type SchemaEvolutionMigrationPlan,
} from "./schema-migration.js";
export type {
  RuntimeFieldDefinition,
  RuntimeFieldValueSchema,
} from "./schema.js";
export { describeFieldFlagSpellingDefect } from "./schema/field-flag-spelling.js";
export {
  runInActiveExtensionScope,
  runWithActiveExtensions,
  type ActiveExtensionScopeOptions,
} from "./runtime.js";
export { applyInvocationAuthorOverride } from "./invocation-author.js";
export {
  describeItemRevisionChanges,
  isItemRevisionConflict,
  ITEM_REVISION_CONFLICT_CHANGE_LIMIT,
  ITEM_REVISION_CONFLICT_CODE,
  normalizeExpectedItemHash,
  parseExpectHashSpecs,
  readItemRevision,
  withExpectedItemRevisions,
  type ExpectedItemRevision,
  type ExpectedItemRevisionsOutcome,
  type ExpectHashSpec,
  type ItemRevision,
  type ItemRevisionChange,
  type ItemRevisionConflictRowFields,
  type ItemRevisionContext,
} from "./lifecycle/item-revision.js";
export type {
  CreateNullClearableOptionKey,
  NullClearableOptionKey,
  UpdateNullClearableOptionKey,
  WithNullClears,
} from "./lifecycle/shared-unset-fields.js";
export type { MutationInputAudience } from "../core/item/literal-mutation-input.js";
export {
  admitStartWithOpenBlockers,
  isStartTransition,
  START_BLOCKED_REFUSAL_CODE,
  START_BLOCKER_ENFORCEMENT_DEFAULT,
} from "./lifecycle/start-blockers.js";
export { bulkContentFilters } from "./query/bulk-filters.js";
export { resolveDeclaredBlockers } from "./query/declared-blockers.js";
export {
  evaluateMutationGuard,
  getMutationActionContract,
  isMutationAction,
  listMutationActions,
  PM_MUTATION_ACTION_CONTRACTS,
  scanMutationSecrets,
  decideSecretGuardFinding,
  parseSecretGuardLocation,
  readSecretGuardBlockedFindings,
  SECRET_GUARD_RULE_CATEGORIES,
  secretGuardRuleCategory,
  type EvaluateMutationGuardOptions,
  type MutationActionContract,
  type MutationGuardResult,
  type MutationGuardSettings,
  type MutationHistoryScope,
  type ScanMutationSecretsOptions,
  type SecretGuardBlockedDetails,
  type SecretGuardBlockedFinding,
  type SecretGuardFinding,
  type SecretGuardLocation,
  type SecretGuardLocationStep,
  type SecretGuardMode,
  type SecretGuardPolicy,
  type SecretGuardPolicyDecision,
  type SecretGuardRule,
  type SecretGuardRuleCategory,
  type SecretNormalizationKind,
} from "./mutation-guard.js";
export {
  findSimilarItems,
  findDuplicateClusters,
  evaluateSimilarityGovernance,
  similarityAdvisoryWarnings,
  jaccardSimilarity,
  normalizeSimilarityText,
  prepareSimilarityText,
  scoreItemSimilarity,
  scorePreparedItemSimilarity,
  tokenizeSimilarityText,
  type FindSimilarItemsOptions,
  type FindDuplicateClustersOptions,
  type DuplicateCluster,
  type DuplicateClusterMatch,
  type DuplicateClustersResult,
  type SimilarItemCandidate,
  type SimilarItemMatch,
  type SimilarItemsResult,
  type SimilarityAdvisory,
  type SimilarityRecovery,
  type PreparedSimilarityText,
} from "./similarity.js";
export {
  STALE_WORK_THRESHOLD_SETTING,
  inspectInProgressWork,
  inspectStaleInProgressItems,
  resolveLastActivityAt,
  scanInProgressWork,
  scanStaleInProgressItems,
  type InProgressWorkGroup,
  type InProgressWorkItem,
  type InProgressWorkScan,
  type InspectStaleInProgressOptions,
  type StaleInProgressItem,
  type StaleInProgressScan,
} from "./governance/stale-work.js";
export {
  buildInProgressSweepCommands,
  type InProgressSweepCommands,
} from "./governance/in-progress-work-health.js";
export {
  callerClaimEndedByClose,
  describeItemOwnershipConflict,
  evaluateClaimActivity,
  resolveItemOwnershipActivity,
  resolveItemOwnershipConflict,
  type ClaimActivityEvidence,
  type ClaimActivityOptions,
  type ItemOwnershipActivity,
  type ItemOwnershipConflict,
} from "./ownership-source.js";
export { discoverNearbyPmRoot } from "./tracker-root-discovery.js";
export {
  assertInitializedTracker,
  assertReadableTrackerRoot,
  buildTrackerInitializationRecovery,
} from "./environment/tracker-preflight.js";
export {
  _testOnly as _testOnlyTemplates,
  type TemplateSource,
} from "./templates.js";
export {
  runConfig,
  _testOnlyConfigCommand,
  type NestedSettingResultValue,
} from "./config.js";
export * from "./agent/identity-config.js";
export {
  INIT_AGENT_GUIDANCE_MODE_VALUES,
  runInitAgentGuidance,
  _testOnly as _testOnlyInitAgentGuidance,
  type InitAgentGuidanceMode,
  type InitAgentGuidanceSummary,
  type RunInitAgentGuidanceOptions,
  type RunInitAgentGuidanceResult,
} from "./init-agent-guidance.js";
export {
  runInit,
  summarizeInitResult,
  _testOnly as _testOnlyInit,
  type InitAgentGuidanceResult,
  type InitConciseResult,
  type InitDisplayResult,
  type InitEffectiveTelemetry,
  type InitInstalledPackagesSummary,
  type InitRegisteredTypePresetSummary,
  type InitTargetResolution,
  type InitTypePresetName,
} from "./init.js";
export {
  PROFILE_SUBCOMMANDS,
  formatProfileApplyHuman,
  formatProfileLintHuman,
  formatProfileListHuman,
  formatProfileShowHuman,
  runProfileApply,
  runProfileLint,
  runProfileList,
  runProfileShow,
  type ProfileApplyDimension,
  type ProfileComposition,
  type ProfileListEntry,
} from "./profile.js";
export * from "./extension-contracts.js";
export { RESERVED_ITEM_FIELD_NAMES } from "../core/extensions/item-fields.js";
export type { LocatedItem } from "../core/store/item-store.js";
export {
  PM_PACKAGE_CONVENTIONAL_RESOURCE_ROOTS,
  PM_PACKAGE_RESOURCE_KINDS,
  collectPackageExtensionDirectories,
  readPmPackageManifest,
  type PmPackageCatalogLinkMap,
  type PmPackageCatalogMediaMap,
  type PmPackageCatalogMetadata,
  type PmPackageManifest,
  type PmPackageResourceKind,
  type PmPackageResourceMap,
} from "../core/packages/manifest.js";
export type {
  CommanderOptionAliasContract,
  CommanderOptionRegistrationContract,
} from "./cli-contracts.js";
export {
  ACTIVITY_FLAG_CONTRACTS,
  ACTIVITY_COMMANDER_STRING_OPTION_CONTRACTS,
  AGGREGATE_FLAG_CONTRACTS,
  ASSURANCE_FLAG_CONTRACTS,
  APPEND_FLAG_CONTRACTS,
  CALENDAR_COMMANDER_STRING_OPTION_CONTRACTS,
  CALENDAR_FLAG_CONTRACTS,
  CLAIM_FLAG_CONTRACTS,
  CLOSE_ACTION_OPTION_KEYS,
  CLOSE_FLAG_CONTRACTS,
  CLOSE_MANY_FLAG_CONTRACTS,
  CLOSE_TASK_FLAG_CONTRACTS,
  COMMENTS_FLAG_CONTRACTS,
  COMPLETION_FLAG_CONTRACTS,
  CONFIG_FLAG_CONTRACTS,
  CONTEXT_COMMANDER_STRING_OPTION_CONTRACTS,
  CONTEXT_FLAG_CONTRACTS,
  CONTRACTS_FLAG_CONTRACTS,
  COPY_FLAG_CONTRACTS,
  CREATE_COMMANDER_OPTION_REGISTRATION_CONTRACTS,
  CREATE_COMMANDER_REPEATABLE_OPTION_CONTRACTS,
  CREATE_COMMANDER_STRING_OPTION_CONTRACTS,
  CREATE_FLAG_CONTRACTS,
  DELETE_FLAG_CONTRACTS,
  DEPS_FLAG_CONTRACTS,
  DOCS_FLAG_CONTRACTS,
  EVAL_FLAG_CONTRACTS,
  EVENT_FLAG_CONTRACTS,
  EVENTS_FLAG_CONTRACTS,
  EXTENSION_ACTIVATE_FLAG_CONTRACTS,
  EXTENSION_ADOPT_ALL_FLAG_CONTRACTS,
  EXTENSION_ADOPT_FLAG_CONTRACTS,
  EXTENSION_CATALOG_FLAG_CONTRACTS,
  EXTENSION_DEACTIVATE_FLAG_CONTRACTS,
  EXTENSION_DESCRIBE_FLAG_CONTRACTS,
  EXTENSION_DOCTOR_FLAG_CONTRACTS,
  EXTENSION_EXPLORE_FLAG_CONTRACTS,
  EXTENSION_INVENTORY_FLAG_CONTRACTS,
  EXTENSION_FLAG_CONTRACTS,
  EXTENSION_INIT_FLAG_CONTRACTS,
  EXTENSION_INSTALL_FLAG_CONTRACTS,
  EXTENSION_MANAGE_FLAG_CONTRACTS,
  EXTENSION_MIGRATE_FLAG_CONTRACTS,
  EXTENSION_RELOAD_FLAG_CONTRACTS,
  EXTENSION_SCOPE_FLAG_CONTRACTS,
  EXTENSION_UNINSTALL_FLAG_CONTRACTS,
  FILES_FLAG_CONTRACTS,
  FOCUS_FLAG_CONTRACTS,
  GC_FLAG_CONTRACTS,
  GET_FLAG_CONTRACTS,
  GRAPH_FLAG_CONTRACTS,
  GLOBAL_FLAG_CONTRACTS,
  GUIDE_FLAG_CONTRACTS,
  HEALTH_FLAG_CONTRACTS,
  HISTORY_COMPACT_FLAG_CONTRACTS,
  HISTORY_FLAG_CONTRACTS,
  HISTORY_REDACT_FLAG_CONTRACTS,
  HISTORY_REPAIR_FLAG_CONTRACTS,
  HISTORY_AUTHOR_ACKNOWLEDGE_FLAG_CONTRACTS,
  INIT_FLAG_CONTRACTS,
  INSTALL_FLAG_CONTRACTS,
  ITEM_MUTATE_FLAG_CONTRACTS,
  ITEM_COMPLETE_FLAG_CONTRACTS,
  ITEM_REOPEN_FLAG_CONTRACTS,
  LEARNINGS_FLAG_CONTRACTS,
  LIST_COMMANDER_STRING_OPTION_CONTRACTS,
  LIST_FILTER_FLAG_CONTRACTS,
  MEET_FLAG_CONTRACTS,
  MERGE_FLAG_CONTRACTS,
  NEXT_COMMANDER_STRING_OPTION_CONTRACTS,
  NEXT_FLAG_CONTRACTS,
  NOTES_FLAG_CONTRACTS,
  PACKAGE_FLAG_CONTRACTS,
  PACKAGE_INIT_FLAG_CONTRACTS,
  PAUSE_TASK_FLAG_CONTRACTS,
  PLAN_CREATE_METADATA_PARAMETER_KEYS,
  PLAN_FLAG_CONTRACTS,
  PM_COMMAND_OUTPUT_BUDGET_CONTRACTS,
  PM_DIAGNOSTIC_DEGRADATION_STEPS,
  PM_DIAGNOSTIC_OUTPUT_BUDGET_CONTRACTS,
  PM_DIAGNOSTIC_OUTPUT_CLASSES,
  PM_CLI_ONLY_TOOL_ACTION_WAIVERS,
  PM_CORE_COMMAND_NAMES,
  PM_EXTENSION_PACKAGE_ACTION_SUBCOMMANDS,
  PM_PACKAGE_ONLY_ACTION_SUBCOMMANDS,
  PM_ITEM_ACTION_SUBCOMMANDS,
  PM_DEPRECATED_TOOL_ACTIONS,
  PM_DISCOVERABLE_TOOL_ACTIONS,
  PM_EXTENSION_CAPABILITY_CONTRACTS,
  PM_EXTENSION_POLICY_MODE_CONTRACTS,
  PM_EXTENSION_POLICY_SURFACE_CONTRACTS,
  PM_EXTENSION_SANDBOX_PROFILE_CONTRACTS,
  PM_EXTENSION_SERVICE_NAME_CONTRACTS,
  PM_EXTENSION_TRUST_MODE_CONTRACTS,
  PM_PROVIDER_TOOL_PARAMETERS_SCHEMA,
  PM_PROVIDER_TOOL_PARAMETERS_SCHEMA_VERSION,
  PM_TOOL_ACTIONS,
  analyzePmToolActionParity,
  PM_TOOL_ACTION_PARAMETER_CONTRACTS,
  PM_TOOL_PARAMETERS_SCHEMA,
  PM_TOOL_PARAMETERS_SCHEMA_MAJOR,
  PM_TOOL_PARAMETERS_SCHEMA_VERSION,
  PM_OUTPUT_BUDGET_CLASSES,
  PM_OUTPUT_DEGRADATION_STEPS,
  PROFILE_FLAG_CONTRACTS,
  REINDEX_FLAG_CONTRACTS,
  RELEASE_FLAG_CONTRACTS,
  REMIND_FLAG_CONTRACTS,
  RESTORE_FLAG_CONTRACTS,
  SCHEMA_FLAG_CONTRACTS,
  SEARCH_COMMANDER_STRING_OPTION_CONTRACTS,
  SEARCH_FLAG_CONTRACTS,
  START_TASK_FLAG_CONTRACTS,
  STATS_FLAG_CONTRACTS,
  DUPLICATES_FLAG_CONTRACTS,
  SUBCOMMAND_GLOBAL_FLAG_CONTRACTS,
  TELEMETRY_FLAG_CONTRACTS,
  TEST_ALL_FLAG_CONTRACTS,
  TEST_FLAG_CONTRACTS,
  TEST_RUNS_FLAG_CONTRACTS,
  TOOL_ACTIVITY_OPTION_CONTRACTS,
  TOOL_AGGREGATE_OPTION_CONTRACTS,
  TOOL_BULK_MUTATION_FILTER_OPTION_CONTRACT_SOURCE,
  TOOL_CALENDAR_OPTION_CONTRACTS,
  TOOL_CLOSE_MANY_FILTER_OPTION_CONTRACTS,
  TOOL_CONTEXT_OPTION_CONTRACTS,
  TOOL_CREATE_OPTION_CONTRACTS,
  TOOL_CREATE_OPTION_CONTRACT_SOURCE,
  TOOL_DEPS_OPTION_CONTRACTS,
  TOOL_GRAPH_OPTION_CONTRACTS,
  TOOL_LIST_FILTER_OPTION_CONTRACTS,
  TOOL_SEARCH_FILTER_OPTION_CONTRACTS,
  TOOL_SHARED_CREATE_UPDATE_OPTION_CONTRACTS,
  TOOL_SHARED_CREATE_UPDATE_OPTION_CONTRACT_SOURCE,
  TOOL_UPDATE_MANY_FILTER_OPTION_CONTRACTS,
  TOOL_UPDATE_OPTION_CONTRACTS,
  TOOL_UPDATE_OPTION_CONTRACT_SOURCE,
  verifyToolOptionCliParity,
  UPDATE_COMMANDER_OPTION_REGISTRATION_CONTRACTS,
  UPDATE_COMMANDER_REPEATABLE_OPTION_CONTRACTS,
  UPDATE_COMMANDER_STRING_OPTION_CONTRACTS,
  UPDATE_FLAG_CONTRACTS,
  UPDATE_MANY_FLAG_CONTRACTS,
  UPGRADE_FLAG_CONTRACTS,
  VALIDATE_FLAG_CONTRACTS,
  WORKSPACE_FLAG_CONTRACTS,
  buildPmActionToolInputSchema,
  PM_TOOL_RESERVED_CUSTOM_FIELD_PROPERTIES,
  compactFlagAliasContracts,
  createPmCommandOutputBudget,
  definePmCommandOutputBudget,
  estimatePmOutputTokens,
  inferPmOutputBudgetClass,
  projectPmDiagnosticOutput,
  projectPmDiagnosticText,
  PM_GENERIC_REFUSAL_GUIDANCE,
  PM_RECOVERY_ECHO_FIELDS,
  isGenericRefusalRequired,
  isGenericRefusalWhy,
  projectLeanRecoveryPayload,
  withoutGenericRefusalExamples,
  analyzeSdkCliParameterCompleteness,
  isPmExtensionCapabilityContract,
  isPmExtensionPolicyModeContract,
  isPmExtensionPolicySurfaceContract,
  isPmExtensionServiceNameContract,
  isPmToolAction,
  hasSubcommandFlagContractsForCommand,
  readFirstStringFromCommanderOptions,
  readFirstValueFromCommanderOptions,
  readStringArrayFromCommanderOptions,
  resolvePmPositionalActionFlagContracts,
  resolveSubcommandFlagContractsForCommand,
  resolvePmCommandOutputBudget,
  resolvePmDiagnosticOutputBudget,
  resolvePmToolCustomFieldCollision,
  toCompletionFlagString,
  withFlagAliasMetadata,
} from "./cli-contracts.js";
export type {
  CliFlagContract,
  OptionsFromContracts,
  PmActionSchemaContract,
  PmActionToolInputSchemaOptions,
  PmToolCustomFieldCollision,
  PmBulkMutationControlOptions,
  PmBulkMutationFilterOptions,
  PmCloseActionOptions,
  PmCloseManyActionOptions,
  PmCreateActionOptions,
  PmMutationAttributionOptions,
  PmOptionScalar,
  PmCommandOutputBudgetContract,
  PmDiagnosticDegradationStep,
  PmDiagnosticOutputBudgetContract,
  PmDiagnosticOutputClass,
  PmDiagnosticOutputReceipt,
  PmOutputBudgetClass,
  PmOutputDegradationStep,
  PmProjectedDiagnostic,
  PmProjectedTextDiagnostic,
  PmUpdateActionFields,
  PmUpdateActionOptions,
  PmUpdateManyActionOptions,
  PmExtensionCapabilityContract,
  PmExtensionPolicyModeContract,
  PmExtensionPolicySurfaceContract,
  PmExtensionSandboxProfileContract,
  PmExtensionServiceNameContract,
  PmExtensionTrustModeContract,
  MergeSubcommand,
  PmToolAction,
  SdkCliActionParameterCoverage,
  SdkCliCompletenessContractSource,
  SdkCliParameterCoverageEntry,
  SdkCliParameterDisposition,
  ToolOptionFlagContract,
  ToolOptionCliParityFinding,
  ToolOptionCliParityReport,
} from "./cli-contracts.js";
export * from "./compose.js";
export * from "./governance/assurance.js";
export * from "./governance/assurance-action.js";
export * from "./governance/assurance-runtime.js";
export * from "./governance/assurance-presets.js";
export * from "./governance/boundary-fixtures.js";
export * from "./governance/defect-recurrence.js";
export * from "./governance/observability-joins.js";
export * from "./governance/merge-receipt-history.js";
export * from "./compile-cache.js";
export * from "./environment/project-runtime-compatibility.js";
export { readCommandInvocation, type CommandInvocation } from "./cli-contracts/command-invocation.js";
export { resolveCommandWriteTargets, type CommandWriteTarget } from "./cli-contracts/command-write-contracts.js";
export { discoverWrittenProjects, type InvocationSelection } from "./environment/written-projects.js";
export * from "./environment/source-context.js";
export * from "./environment/host-environment-errors.js";
export * from "./cli-contracts/command-exit-contracts.js";
export * from "./context-relevance.js";
export * from "./context/recency.js";
export * from "./context-intent-contracts.js";
export * from "./context-intent-runtime.js";
export * from "./context-signal-store.js";
export * from "./workspace-memory.js";
export * from "./lifecycle-completion.js";
export * from "./lifecycle-policy.js";
export * from "./output-projection.js";
export * from "./read-output-contracts.js";
export * from "./read-output-rows.js";
export * from "./read-output-session.js";
export * from "./output-token-accounting.js";
export * from "./output/fit-envelope.js";
export * from "./context-packing.js";
export * from "./context-usage.js";
export {
  classifyHistoryEvent,
  HISTORY_EVENT_CLASSIFICATION_VERSION,
  MAINTENANCE_HISTORY_OPERATIONS,
  SUBSTANTIVE_HISTORY_OPERATIONS,
  type HistoryEventClass,
} from "../core/history/event-classification.js";
export * from "./dependency-provenance.js";
export * from "./duplicates.js";
export * from "./lifecycle/reopen.js";
export * from "./history-compact.js";
export * from "./history-read.js";
export * from "./history/verify-items.js";
export { runWithoutCacheWrites } from "../core/store/cache-write-scope.js";
export * from "../core/history/operation-contract.js";
export * from "./history/maintenance.js";
export { readHistorySnapshot, type HistoryStreamSnapshot } from "../core/history/read.js";
export * from "./history-provenance.js";
export * from "./mutation-events.js";
export * from "./history-redact.js";
export { _testOnly } from "./history-redact.js";
export * from "./history-repair.js";
export * from "./item-children.js";
export * from "./item-schedule.js";
export * from "./merge/index.js";
export {
  runDeps,
  type DepsCollapseMode,
  type DepsFormat,
  type DepsGraphEdge,
  type DepsGraphNode,
  type DepsGraphResult,
  type DepsTreeNode,
} from "./dependencies.js";
export * from "./graph/index.js";
export { runDocs } from "./docs.js";
export {
  runFiles,
  runFilesDiscover,
  runFilesLookup,
  type FilesDiscoveryCandidate,
  type FilesLookupItem,
  type FilesLookupMatch,
} from "./files.js";
export {
  applyPathMigrations,
  applyStandaloneNote,
  artifactKey,
  assertLinkedArtifactMutationIsUnambiguous,
  dedupeLinkedArtifacts,
  ensureScope,
  expandAddGlobEntries,
  normalizeLinkedPath,
  parseAddEntries,
  parseAddGlobEntries,
  parseMigrateEntries,
  parseRemoveEntries,
  renameArtifactsResultKey,
  runLinkedArtifacts,
  sortLinkedArtifacts,
  validateLinkedPaths,
  type AddGlobEntry,
  type LinkedArtifact,
  type LinkedArtifactCommandOptions,
  type LinkedArtifactKindConfig,
  type LinkedArtifactResult,
  type LinkedCollectionMutationProjection,
  type LinkedCollectionMutationReceipt,
  type LinkedPathValidation,
  type PathMigration,
  projectLinkedCollectionMutation,
  writtenLinkedEntries,
} from "./linked-artifacts.js";
export {
  LINKED_ARTIFACT_NOTE_CONFLICT_MODES,
  reviseLinkedNote,
  type LinkedArtifactLinkOutcome,
  type LinkedArtifactLinkOutcomeEntry,
  type LinkedArtifactNoteConflict,
  type LinkedArtifactNoteConflictMode,
} from "./linked-artifacts.js";
export * from "./pagination.js";
export * from "./query/item-filter-options.js";
export * from "./query/parsers.js";
export * from "./output.js";
export * from "./output-contracts.js";
export * from "./agent/task-transcript-contracts.js";
export * from "./relationship-analytics.js";
export * from "./relationship-context.js";
export * from "./relationship-history.js";
export * from "./relationship-migration.js";
export * from "./workspace-transaction.js";
export * from "./workspace-transaction-gc.js";
export * from "./item-transaction.js";
export * from "./item-metadata-index.js";
export * from "./structured-mutations.js";
export * from "./lifecycle/structured-mutation-plan.js";
export * from "./runtime-primitives.js";
export * from "./error-runtime.js";
export * from "./error-code-catalog.js";
export * from "./generated-error-code-catalog.js";
export * from "./agent/refusal-reachability.js";
export * from "./agent/refusal-closure-census.js";
export * from "./agent/refusal-closure.js";
export * from "./agent/closed-domain-contracts.js";
export * from "./agent/refusal-corpus-contracts.js";
export { MERGE_SUBCOMMAND_VALUES } from "./cli-contracts.js";
export * from "./agent/tracker-preflight-contracts.js";
export * from "./agent/subcommand-recovery.js";
export * from "./flag-invocation-contracts.js";
export * from "./cli-contracts/flag-lexicon-contracts.js";
export * from "./relationships.js";
export * from "./actionability.js";
export type {
  PlanCommandOptions,
  PlanOperationOptions,
  PlanCommandResult,
  PlanDispatchInput,
  PlanResultPlan,
  PlanShowDepth,
  PlanStepSummary,
  PlanSubcommand,
  PlanTemplateName,
} from "./lifecycle/plan.js";
export type { CreateOperationOptions } from "./lifecycle/create.js";
export type { PlanMutationReceipt } from "./lifecycle/plan-mutation-receipt.js";
export type { UpdateOperationOptions } from "./lifecycle/update.js";
export type { AppendOperationOptions } from "./lifecycle/append.js";
export type { CloseManyOperationOptions } from "./lifecycle/close-many.js";
export type { UpdateManyOperationOptions } from "./lifecycle/update-many.js";
export { runCreate } from "./lifecycle/create.js";
export { runPlan } from "./lifecycle/plan.js";
export { runAppend } from "./lifecycle/append.js";
export {
  STALE_CLAIM_TAKEOVER_REFUSED_CODE,
  isAlreadyClaimedError,
  runClaim,
  runClaimNext,
  runRelease,
  type StaleClaimTakeoverReceipt,
} from "./lifecycle/claim.js";
export { runStartTask, runPauseTask, runCloseTask, type TaskCompositionOptions } from "./lifecycle/task-composition.js";
export { runCloseMany } from "./lifecycle/close-many.js";
export { runUpdateMany } from "./lifecycle/update-many.js";
export { runComments } from "./comments.js";
export { runNotes } from "./notes.js";
export { runLearnings } from "./learnings.js";
export { runUpgrade } from "./governance/upgrade.js";
export {
  PLAN_SHOW_DEPTH_VALUES,
  PLAN_SUBCOMMANDS,
  PLAN_TEMPLATE_NAMES,
} from "./lifecycle/plan.js";
export * from "./define.js";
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
  acquireLock,
  acquireLockLease,
  appendHistoryEntry,
  canonicalDocument,
  classifyItemFormatVersion,
  clearWorkspaceContractsCache,
  commitImportedItem,
  createHistoryEntry,
  createPmCliExpectedError,
  effectiveItemFormatVersion,
  emptyImportedDocument,
  ensureTrackerInitialized,
  generateItemId,
  getActiveExtensionRegistrations,
  getContracts,
  getHistoryPath,
  getItemPath,
  getSettingsPath,
  getWorkspaceContracts,
  isPmCliExpectedError,
  isTimestampLiteral,
  listAllItemMetadata,
  loadCreateTemplateOptions,
  locateItem,
  normalizeItemMetadata,
  normalizeItemFormatVersion,
  normalizeItemId,
  normalizeRawItemId,
  normalizeStatusInput,
  nowIso,
  parseTags,
  pathExists,
  readBooleanOption,
  readCalendarAgenda,
  readCsvListOption,
  readFileIfExists,
  readLocatedItem,
  readRequiredString,
  readSettings,
  readStringOption,
  removeFileIfExists,
  renderCalendarMarkdown,
  renderCalendarToon,
  renderGuideMarkdown,
  resolveCalendarOutputFormat,
  resolveGuideOutputFormat,
  resolveItemTypeRegistry,
  resolveImplicitPmRoot,
  resolvePmRoot,
  resolveRuntimeFieldRegistry,
  resolveRuntimeStatusRegistry,
  runAction,
  runActiveOnReadHooks,
  runActiveOnWriteHooks,
  runCalendar,
  runCompletion,
  runGuide,
  runList,
  runReindex,
  runSearch,
  runTemplatesList,
  runTemplatesSave,
  runTemplatesShow,
  runTestRunsList,
  runTestRunsLogs,
  runTestRunsResume,
  runTestRunsStatus,
  runTestRunsStop,
  scanItemFormatVersions,
  selectImportAuthor,
  serializeItemDocument,
  splitFrontMatter,
  toEstimatedMinutesValue,
  toImportBoolean,
  toImportConfidence,
  toImportDeferredFields,
  toImportInteger,
  toImportLinkedDocs,
  toImportLinkedFiles,
  toImportLinkedTests,
  toImportLogEntries,
  toImportNormalizedEnum,
  toImportNumberMap,
  toImportPriority,
  toImportStatus,
  toImportStringList,
  toImportStringMap,
  toImportTags,
  toNonEmptyImportString,
  writeFileAtomic,
  aggregate,
  append,
  claim,
  claimNext,
  close,
  reopen,
  closeTask,
  comments,
  config,
  context,
  copy,
  create,
  deleteItem,
  deps,
  docs,
  duplicates,
  extension,
  extensionActivate,
  extensionDeactivate,
  extensionList,
  files,
  filesDiscover,
  filesLookup,
  focus,
  gc,
  get,
  graph,
  health,
  historyCompact,
  historyCompactBulk,
  historyRedact,
  historyRepair,
  historyRepairAll,
  init,
  learnings,
  list,
  listAllComplete,
  next,
  notes,
  packageActivate,
  packageCatalog,
  packageDeactivate,
  packageDescribe,
  packageDoctor,
  packageInstall,
  packageLifecycle,
  packageList,
  packageManage,
  packageReload,
  packageUninstall,
  pauseTask,
  profile,
  profileApply,
  profileLint,
  profileList,
  profileShow,
  release,
  restore,
  schema,
  schemaAddField,
  schemaAddFields,
  schemaAddStatus,
  schemaAddType,
  schemaApplyPreset,
  schemaInferTypes,
  schemaList,
  schemaListFields,
  schemaRemapStatus,
  schemaRemoveField,
  schemaRemoveStatus,
  schemaRemoveType,
  schemaShow,
  schemaShowField,
  schemaShowStatus,
  schemaRenameField,
  schemaRenameType,
  search,
  startTask,
  stats,
  update,
  upgrade,
  validate,
  type AggregateOptions,
  type AggregateResult,
  type AggregateRow,
  type AppendCommandOptions,
  type AppendResult,
  type BlockerEntry,
  type CalendarAgenda,
  type AgendaItemFilter,
  type CalendarOptions,
  type CalendarResult,
  type ClaimResult,
  type ClaimStartReceipt,
  type CloseResult,
  type CloseTaskResult,
  type CommitImportedItemParams,
  type CommitImportedItemResult,
  type CommentsCommandOptions,
  type CommentsResult,
  type ConfigCommandOptions,
  type ConfigResult,
  type CompletionResult,
  type CompletionShell,
  type ContractsCommandOptions,
  type ContractsResult,
  type ContextFocusItem,
  type ContextOptions,
  type ContextOutputFormat,
  type ContextResult,
  type CopyResult,
  type CreatePmCliExpectedErrorOptions,
  type CreateResult,
  type CreateTemplateOptions,
  type Dependency,
  type DeleteResult,
  type DepsCommandOptions,
  type DepsResult,
  type DocsCommandOptions,
  type DocsResult,
  type ExtensionCommandOptions,
  type ExtensionCommandResult,
  type FilesCommandOptions,
  type FilesDiscoverOptions,
  type FilesDiscoverResult,
  type FilesLookupOptions,
  type FilesLookupResult,
  type FilesResult,
  type FocusResult,
  type GcCommandOptions,
  type GcResult,
  type GetContractsOptions,
  type GetOptions,
  type GetResult,
  type GuideDepth,
  type GuideOptions,
  type GuideOutputFormat,
  type GuideResult,
  type HealthResult,
  type ImportLinkedScope,
  type InitCommandOptions,
  type InitResult,
  type ItemFormatVersionScanEntry,
  type ItemFormatVersionScanResult,
  type ItemFormatVersionStatus,
  type LearningsCommandOptions,
  type LearningsResult,
  type LinkedDoc,
  type LinkedFile,
  type LinkedTest,
  type ListedItem,
  type ListCompactResult,
  type ListFullResult,
  type ListOptions,
  type ListProjectedItem,
  type ListProjectedItemCore,
  type ListResult,
  type ListResultItem,
  type ListSortField,
  type ListSortOrder,
  type ListTreeItem,
  type ListTreeMetadata,
  type ListVerboseResult,
  type PmCompleteListCertificate,
  type PmCompleteListFailureReceipt,
  type PmCompleteListFinding,
  type PmCompleteListFindingCode,
  type PmCompleteListInspection,
  type PmCompleteListOptions,
  type PmCompleteListResult,
  type LogNote,
  type NextActionableItem,
  type NextBlockerRef,
  type NextOptions,
  type NextOutputFormat,
  type NextRecommendation,
  type NextResult,
  type NotesCommandOptions,
  type NotesResult,
  type PackageCommandOptions,
  type PackageCommandResult,
  type PauseTaskResult,
  type PmActionInput,
  type PmActionName,
  type PmActionOptions,
  type PmClientCloseActionOptions,
  type PmClientFullMutationOptions,
  type PmClientMutationOptions,
  type PmClientOptions,
  type PmClientRunArgs,
  type PmCliExpectedError,
  type ProfileApplyCommandOptions,
  type ProfileApplyResult,
  type ProfileLintResult,
  type ProfileListResult,
  type ProfileResult,
  type ProfileShowResult,
  type ProfileSubcommand,
  type ReindexOptions,
  type ReindexResult,
  type ReleaseResult,
  type ReleaseMutationOptions,
  type ReopenCommandOptions,
  type ReopenResult,
  type RestoreResult,
  type RunHealthOptions,
  type SchemaAddFieldCommandOptions,
  type SchemaAddFieldResult,
  type SchemaAddFieldsCommandOptions,
  type SchemaAddFieldsResult,
  type SchemaFieldRegistration,
  type SchemaAddStatusCommandOptions,
  type SchemaAddStatusResult,
  type SchemaAddTypeCommandOptions,
  type SchemaAddTypeInferCommandOptions,
  type SchemaAddTypeInferResult,
  type SchemaAddTypeResult,
  type SchemaApplyPresetCommandOptions,
  type SchemaApplyPresetResult,
  type SchemaInspectResult,
  type SchemaListFieldsResult,
  type SchemaListResult,
  type SchemaRemoveFieldCommandOptions,
  type SchemaRemoveFieldResult,
  type SchemaRemoveStatusCommandOptions,
  type SchemaRemoveStatusResult,
  type SchemaRemoveTypeCommandOptions,
  type SchemaRemoveTypeResult,
  type SchemaShowFieldResult,
  type SchemaShowResult,
  type SchemaShowStatusResult,
  type SchemaResult,
  type RunSchemaEvolutionMigrationOptions,
  type SchemaEvolutionMigrationRequest,
  type SchemaEvolutionMigrationResult,
  type SchemaSubcommand,
  type SearchCompactHit,
  type SearchCompactResult,
  type SearchHit,
  type SearchHitHighlight,
  type SearchMatchMode,
  type SearchOptions,
  type ClaimNextOptions,
  type SearchResult,
  type SearchResultItem,
  type SearchRowFor,
  type SearchVerboseResult,
  type StartTaskResult,
  type StatsCommandOptions,
  type StatsResult,
  type TemplatesListResult,
  type TemplatesSaveResult,
  type TemplatesSaveOptions,
  type TemplatesShowResult,
  type TestRunsListCommandOptions,
  type TestRunsLogsCommandOptions,
  type TestRunsResumeCommandOptions,
  type TestRunsStopCommandOptions,
  type ToImportLinkedArtifactsOptions,
  type ToImportLinkedTestsOptions,
  type ToImportLogEntriesOptions,
  type UpdateResult,
  type UpgradeCommandOptions,
  type UpgradeResult,
  type ValidateCommandOptions,
  type ValidateResult,
  type WorkspaceContracts,
  type WorkspaceContractsOptions,
  type WorkspaceExtensionCommandContract,
  type WorkspaceFieldContract,
} from "./runtime.js";
export { extensionMigrate, packageMigrate } from "./package-migrations.js";
export {
  CONTEXT_OUTPUT_VALUES,
  NEXT_OUTPUT_VALUES,
  PM_GITIGNORE_END,
  PM_GITIGNORE_START,
  analyzeSdkActionCoverage,
  ensurePmGitignore,
  getPmGitignoreBlock,
  closeItem,
  runAggregate,
  runClose,
  runCopy,
  runContext,
  runDelete,
  runFocus,
  runGet,
  runNext,
  runRestore,
  runUpdate,
  type CloseCommandOptions,
  type CopyOptions,
  type DeleteCommandOptions,
  type EnsurePmGitignoreResult,
  type HierarchyChild,
  type HierarchyNode,
  type HotFile,
  type LockLease,
  type FocusOptions,
  type ImportPriorityValue,
  type ProgressEntry,
  type RecentContextItem,
  type RestoreCommandOptions,
  type SdkActionCoverageRow,
  type StaleEntry,
  type TestHealthSummary,
  type UpdateCommandOptions,
  type WorkloadEntry,
} from "./runtime.js";
export { runStats } from "./stats.js";
export {
  readImprovementLedger,
  recordImprovementObservation,
  type ImprovementDirection,
  type ImprovementLedgerDocument,
  type ImprovementLedgerResult,
  type ImprovementObservation,
  type ImprovementTrend,
  type ReadImprovementLedgerOptions,
  type RecordImprovementObservationOptions,
  type RecordImprovementObservationResult,
} from "./improvement-ledger.js";
export {
  evaluateProvenanceCoverage,
  projectFleetAttributionAnalytics,
  projectProvenanceCoverageAnalytics,
  readHistoryAnalyticsWindow,
  runFleetAttributionAnalytics,
  runProvenanceCoverageAnalytics,
  type FleetAttributionAnalytics,
  type FleetAttributionDimension,
  type FleetAttributionRow,
  type HistoryAnalyticsWindowOptions,
  type HistoryAnalyticsWindowReceipt,
  type HistoryAnalyticsEvent,
  type HistoryAnalyticsWindow,
  type ProvenanceCoverageAnalytics,
} from "./history-analytics.js";
export {
  DEFAULT_EVAL_QUERIES_RELATIVE_PATH,
  EVAL_QUERY_SET_CONTRACT,
  EVAL_QUERY_SET_EXAMPLE,
  EVAL_QUERY_SET_SCHEMA_ID,
  parseEvalQuerySet,
  runEval,
  type EvalOptions,
  type EvalQueryReport,
  type EvalResult,
} from "./eval.js";
export {
  runTelemetry,
  TELEMETRY_SUBCOMMANDS,
  type TelemetryCommandOptions,
  type TelemetryFlushResult,
  type TelemetryStatusSummary,
  type TelemetrySubcommand,
} from "./telemetry.js";
export {
  classifyLinkedTestCommandSafety,
  classifyLinkedTestFailure,
  countFailureCategories,
  extractReferencedPmItemIdsFromCommand,
  resolveLinkedTestFailureExitCode,
  runLinkedTests,
  runTest,
  summarizeContextPreflight,
  type LinkedTestExecutionReceipt,
  type LinkedTestFailureCategory,
  type LinkedTestCommandSafetyClassification,
  type TestCommandOptions,
  type TestResult,
  type TestRunResult,
} from "./test/execution.js";
export { assertTestMeasurementRun } from "./test/prerequisites.js";
export {
  TEST_RUN_MEASUREMENT_LIMIT,
  diffTestRunMeasurements,
  parseTestRunMeasurements,
  queryTestRunMeasurementsBelow,
  type TestRunMeasurementDiff,
} from "./test/measurements.js";
export {
  runTestAll,
  type TestAllCommandOptions,
  type TestAllItemResult,
  type TestAllResult,
} from "./test/batch.js";
export {
  LINKED_TEST_ENV_NAME_PATTERN,
  LINKED_TEST_PM_CONTEXT_MODE_VALUES,
  LINKED_TEST_WORKSPACE_CONTEXT_MODE_VALUES,
  LINKED_TEST_PROTECTED_ENV_KEYS,
  parseLinkedTestAssertionEqualsMap,
  parseLinkedTestAssertionGteMap,
  parseLinkedTestBoolean,
  parseLinkedTestContextMode,
  parseLinkedTestEnvClear,
  parseLinkedTestEnvSet,
  parseLinkedTestJsonEntries,
  parseLinkedTestMinLines,
  parseLinkedTestRegexList,
  parseLinkedTestStringList,
  parseLinkedTestWorkspaceContextMode,
  type LinkedTestPmContextMode,
  type LinkedTestWorkspaceContextMode,
} from "./test/parsers.js";
export {
  acknowledgeLinkedTests,
  attachLinkedTestMutationProvenance,
  attachLinkedTestProvenance,
  linkedTestTrustFingerprint,
  resolveLinkedTestSourceRef,
  resolveLinkedTestSourceWorkspaceRoot,
  resolveLinkedTestTrust,
  resolveLinkedTestTrustBatch,
  type LinkedTestTrustDecision,
} from "./test/trust.js";
export {
  updateLinkedTest,
  type LinkedTestUpdateSelector,
  type LinkedTestMetadataPatch,
  type UpdateLinkedTestOptions,
  type UpdateLinkedTestResult,
} from "./test/update.js";
export {
  runStartBackgroundRun,
  runTestRunsWorker,
  type StartBackgroundRunCommandOptions,
  type StartBackgroundRunResult,
} from "./test/runs.js";
export {
  BUILTIN_PROFILES,
  listProfiles,
  normalizeProfileName,
  PROFILE_NAMES,
  resolveProfile,
  type ProfileConfigEntry,
  type ProfileName,
  type ProfilePackageRecommendation,
  type ProfileTemplateEntry,
  type ProfileTemplateOptions,
  type ProjectProfileDefinition,
  type ProjectProfileRegistrationInput,
} from "../core/profile/profile-presets.js";
export {
  planProfileApplication,
  type ProfileApplicationPlan,
  type ProfileChangeStatus,
  type ProfileComponentChange,
  type ProfileConfigChange,
  type ProfileConfigPlan,
  type ProfileCurrentState,
  type ProfilePackagePlan,
  type ProfileSchemaPlan,
  type ProfileTemplateChange,
  type ProfileTemplatePlan,
  type ProfileWorkflowChange,
  type ProfileWorkflowPlan,
} from "../core/profile/profile-plan.js";
export {
  describeProfileComposition,
  describeProjectProfile,
  type ProjectProfileComposition,
  type ProjectProfileDescription,
  type ProjectProfilePackageSummary,
} from "../core/profile/profile-describe.js";
export {
  lintProjectProfile,
  PROFILE_LINT_CODES,
  PROFILE_LINT_DIMENSIONS,
  type ProfileLintCode,
  type ProfileLintDimension,
  type ProfileLintSeverity,
  type ProjectProfileLintFinding,
  type ProjectProfileLintReport,
} from "../core/profile/profile-lint.js";
export * from "./authoring.js";
export * from "./governance.js";
export * from "./mcp/discovery.js";
export * from "./query.js";
export * from "./testing.js";

export type { GlobalOptions } from "../core/shared/command-types.js";
export type {
  ItemDocument,
  ItemDeferredField,
  ItemMetadata,
  ItemStatus,
  ItemType,
  PmSettings,
  StructuredJsonValue,
} from "../types/index.js";

// pm-gh1665: the definition-driven option normalizer shared by CLI dispatch, PmClient.run, MCP and the test harness.
export {
  normalizeDirectExtensionCommandOptions,
  resolveExtensionFlagOptionKey,
  type DirectExtensionOptionPolicy,
  type LooseCommandFlagDefinition,
} from "./extension/command-options.js";
// pm-gh1958: the operand check the same dispatchers share.
export { refuseExtraOperands, type OperandDeclaration } from "./extension/action-operands.js";

// Types named by this entrypoint's exported function signatures, so consumers can import them (pm-gh1667).
export type { CheckpointRestoreFn, CheckpointRollbackResult, LoadedMutationCheckpoint } from "../core/checkpoint/mutation-checkpoint.js";
export type { CommandOverrideResult, DiscoverExtensionsOptions, ExtensionLayer, LoadedExtension, ParserOverrideResult, PreflightOverrideResult, RegisteredExtensionCommandOverride, RegisteredExtensionParserOverride, RegisteredExtensionPreflightOverride, RegisteredExtensionRendererOverride, RendererOverrideResult, ScopedPreflightOverrideDefinition, ScopedRendererOverrideDefinition, ServiceOverrideResult } from "../core/extensions/extension-types.js";
export type { FlagValueKind } from "../core/extensions/flag-value-types.js";
export type { HistoryCompactScope } from "../core/history/history-compact-bulk.js";
export type { HistoryStreamPolicyManyParams, HistoryStreamPolicyParams, HistoryStreamPolicyResult } from "../core/history/history-stream-policy.js";
export type { PatchFailureContext, ResolveHistoryTargetOptions, ResolvedHistoryTarget } from "../core/history/projection.js";
export type { ReanchorHistoryOptions, ReanchorResult, ReplayDocument } from "../core/history/replay.js";
export type { BodyFileReader } from "../core/io/body-file.js";
export type { ItemDocumentFormatOptions } from "../core/item/item-format.js";
export type { StdinTokenResolver } from "../core/item/parse.js";
export type { Priority } from "../core/item/priority.js";
export type { ParseStatusFilterOptions } from "../core/item/status-filter.js";
export type { CommandOptionPolicyCommand, CommandOptionPolicyState } from "../core/item/type-registry.js";
export type { AcquireLockOptions } from "../core/lock/lock.js";
export type { OutputOptions } from "../core/output/output.js";
export type { TabularRow } from "../core/output/tabular.js";
export type { LoadedRuntimeSchemaSections, RuntimeFieldDefinitionResolved } from "../core/schema/runtime-schema.js";
export type { EvaluateTransitionInput, EvaluateTransitionResult } from "../core/schema/type-workflows.js";
export type { RefreshSearchArtifactsForMutationOptions, SearchMutationArtifactRefreshResult, VectorizationStatusLedgerReadResult } from "../core/search/cache.js";
export type { SearchCorpusOptions, SemanticCorpusCharacterLimitResolution, SemanticCorpusInputOptions } from "../core/search/corpus.js";
export type { EvalQuerySet } from "../core/search/eval.js";
export type { EmbeddingProviderResolution, ProviderSettingsInput } from "../core/search/providers.js";
export type { SemanticRuntimeDefaultsResolution } from "../core/search/semantic-defaults.js";
export type { ExecuteVectorRequestOptions, VectorRecord, VectorSettingsInput, VectorStoreConfig, VectorStoreResolution, VectorUpsertResult } from "../core/search/vector-stores.js";
export type { SentryLike } from "../core/sentry/instrument.js";
export type { AgentSemanticAttribution } from "../core/session/session-state.js";
export type { SerialQueue } from "../core/shared/serial-queue.js";
export type { SplitCommaListOptions } from "../core/shared/split-comma-list.js";
export type { ItemFormatMigrationResult } from "../core/store/item-format-migration.js";
export type { ListCacheOptions } from "../core/store/item-metadata-cache.js";
export type { SettingsReadResult } from "../core/store/settings.js";
export type { TelemetryCommandContext, TelemetryErrorEventContext } from "../core/telemetry/runtime.js";
export type { BackgroundLogStream, BackgroundTestRunStatus } from "../core/test/background-runs.js";
export type { ValidateFixRecord } from "../core/validate/fix-planning.js";
export type { OwnerItemMetadata, StaleLinkOwnerInput } from "../core/validate/missing-link-owners.js";
export type { ClassifiedStaleLinkedPath } from "../core/validate/stale-file-classification.js";
export type { BuiltinItemType, ConfidenceTextLevel, ContextDepth, ContextSectionName, ContextSettings, GovernanceStartBlockerEnforcement, HistoryEntry, HistoryPatchOp, ItemFormat, ItemTestRunSummary, LinkScope, ParentReferencePolicy, PlanMode, RuntimeSchemaSettings, SprintReleaseFormatPolicy, TestRunMeasurement } from "../types.js";
export type { ContentFieldFilters } from "../core/governance/content-fields.js";
export type { MissingMetadataFilters } from "../core/governance/metadata-coverage.js";
export type { UpdateManyCommandOptions, UpdateManyResult } from "./lifecycle/update-many.js";
export type { CommandScope } from "./command-line.js";
export type { ContextIntentCursorEnvelope } from "./context-intent-contracts.js";
export type { ExactCorpusShape } from "./corpus-shape.js";
export type { ExactDefinition, FlagAuthoringDefinition, ItemFieldAuthoringDefinition, ItemTypeAuthoringDefinition, MigrationAuthoringDefinition, SearchProviderAuthoringDefinition, VectorStoreAdapterAuthoringDefinition } from "./define.js";
export type { ManagedExtensionRecord } from "./extension/managed-state.js";
export type { ValidateItem } from "./governance/validate-item-reader.js";
export type { ProjectedGraphResult } from "./graph/run.js";
export type { ClaimMutationOptions, ClaimNextResult } from "./lifecycle/claim.js";
export type { CloseManyCommandOptions, CloseManyResult } from "./lifecycle/close-many.js";
export type { RenamedLinkedArtifactResult } from "./linked-artifacts.js";
export type { FilterValueEchoEntry } from "./query/list.js";
export type { SearchRenderingQueryExpansion, SearchRenderingRerank } from "./query/search-rendering.js";
export type { ImplicitSemanticFallbackReason, VectorIndexRecovery, VectorIndexRecoveryRegistrations } from "./query/search/semantic.js";
export type { ReadOutputResultForSession } from "./read-output-contracts.js";
export type { InitialReadOptions, ReadOptions, ReadPromise } from "./runtime.js";
export type { LinkedTestExecutionResult, RunLinkedTestsOptions } from "./test/execution.js";
export type { RegisteredHookEntry } from "./testing.js";
export type { TraceabilityCandidate } from "./traceability/source-traceability.js";
export type { ExactWorkspaceRecipe } from "./workspace-recipe.js";
