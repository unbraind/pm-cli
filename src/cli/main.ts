/**
 * @module cli/main
 * Coordinates CLI invocation state, extension lifecycle and command dispatch.
 */
import { attachPreflightWarnings, attachSerializedPreflightWarnings, emitPreflightWarning, runWithPreflightWarnings } from "./preflight-warnings.js";
import { assertGuardedDispatchUnchanged, assertInvocationExpectHashAdmissible, bindInvocationExpectedRevisions, invocationRewritten, parseWithInvocationRevisionScope, refuseInventoryExpectHash } from "./expected-revisions.js";
import { Command,CommanderError } from "commander";
import { PM_COMMAND_ALIAS_CONTRACTS,findPmNamespacedCommand,resolvePmCommandOperation } from "../sdk/cli-contracts/command-aliases.js";
import { STATIC_INVENTORY_COMMAND_PATHS } from "../sdk/cli-contracts/flag-contracts.js";
import { createPmCliProgram } from "../sdk/cli-program.js";
import { runWithDiscoveredContextIntentContracts } from "../sdk/context-intent-runtime.js";
import { createExtensionCommandError,describeUnknownError,isCommanderError,normalizeThrownExitCode,readThrownExitCode,wrapThrownErrorForSentry } from "../sdk/error-runtime.js";
import { createExtensionCommandSdk } from "../sdk/extension-command-context.js";
import { STORED_ITEM_REFUSAL_CODES, isPmCliExpectedError, snapshotPmCliErrorContext } from "../sdk/errors.js";
import { runExtensionMigrations } from "../sdk/extension/migrations.js";
import { repairProjectionRecovery } from "./runtime/projection-retry.js";
import { repairReadOutputMutationRecovery } from "./runtime/read-output-mutation-retry.js";
import { redactRefusalArgv } from "./runtime/refusal-credential-redaction.js";
import { redactUrlCredentialsInText, runWithUrlCredentialInvocation } from "../sdk/command-line.js";
import { isTrackerRevisionGuarded } from "../sdk/lifecycle/item-revision.js";
import { repairSchemaFieldRecovery } from "./runtime/field-route-retry.js";
import { RUNTIME_FIELD_COMMAND_BY_COMMAND_PATH, resolveRuntimeFieldOptionSpelling } from "./runtime-field-commands.js";
import { ANNOTATION_OPTION_REFUSAL_CODE, repairAnnotationOptionRecovery } from "./runtime/annotation-option-retry.js";
import { STRICT_CREATE_CLEAR_REFUSAL_REASON, repairStrictCreateClearRecovery } from "./runtime/strict-create-clear-retry.js";
import { CLOSE_FIELDS_REFUSAL_CODE, repairCloseFieldsRecovery } from "./runtime/close-fields-retry.js";
import { admitDispatchedCommand, protectIncompatibleTracker, WORKSPACE_HISTORY_ID, runWithTrackerProtection } from "../sdk/runtime-primitives.js";
import { MISSING_OPTIONS_REFUSAL_CODE, type ParsedCommandOptions, repairMissingOptionsRecovery } from "./runtime/missing-options-retry.js";
import { resolvePmCommandScopeArgs } from "../sdk/command-line.js";
import { applyInvocationAuthorOverride } from "../sdk/invocation-author.js";
import { attachOutputTokenAccounting } from "../sdk/output-token-accounting.js";
import {
  cliReadOutputAdmissionOptions,
  validateReadOutputOptions
} from "../sdk/read-output-contracts.js";
import { runWithReproducibleProcessEnvironment } from "../sdk/reproducibility/process.js";
import {
  hasActiveCommandHandler,
  resolveTelemetrySourceAttribution,
  type ActiveExtensionHookContext,
  type ActiveTelemetryCommand,
  type ExtensionCommandRegistry,
  type ExtensionDiscoveryResult,
  type ExtensionHookRegistry,
  type ExtensionParserRegistry,
  type ExtensionPreflightRegistry,
  type ExtensionRendererRegistry,
  type ExtensionServiceRegistry,
  type GlobalOptions,
  type PmCliErrorContext,
  type PmCliErrorRecoveryPayload,
  type PreflightRuntimeDecision,
  type RegisteredExtensionSchemaMigrationDefinition,
  type TelemetryCommandOutcome,
  type TelemetryCommandResolution,
  type TelemetryErrorCategory,
  type TelemetryResolutionStage,
  EXIT_CODE,
  PmCliError,
  activateExtensions,
  clearActiveExtensionHooks,
  consumeAfterCommandAffectedItems,
  createCoreCommandHookContext,
  createEmptyExtensionRegistrationRegistry,
  createLazyModule,
  deriveTelemetryCommandResolution,
  discoverExtensions,
  emitTelemetryErrorEvent,
  ensureSentryInit,
  ensureSentryCommandTracing,
  getActiveCommandResult,
  getActiveExtensionRegistrations,
  getSettingsPath,
  loadExtensions,
  maybeRunFirstUseTelemetryPrompt,
  pathExists,
  printError,
  printResult,
  readSettings,
  readSettingsWithMetadata,
  resetActiveExtensionRuntimeState,
  resolveGlobalPmRoot,
  resolveItemTypeRegistry,
  resolvePmCliVersion,
  resolvePmPackageRootFromModule,
  resolvePmRoot,
  resolveRuntimeFieldRegistry,
  resolveTelemetryErrorCategory,
  runActiveCommandHandler,
  runActiveParserOverride,
  runActivePreflightOverride,
  runAfterCommandHooks,
  runBeforeCommandHooks,
  runWithConfigurationOnlySettings,
  runWithHarnessDetectionSignals,
  runWithWorkspaceHarnessSignalDescriptors,
  sentryCaptureCliError,
  sentryDiscardCommandSpan,
  sentryFinishCommandSpan,
  sentryFlush,
  sentryLogCliUsageError,
  sentrySetCommandContext,
  sentryStartCommandSpan,
  setActiveCommandContext,
  setActiveCommandResult,
  setActiveExtensionCommands,
  setActiveExtensionHooks,
  setActiveExtensionParsers,
  setActiveExtensionPreflight,
  setActiveExtensionRegistrations,
  setActiveExtensionRenderers,
  setActiveExtensionServices,
  startTelemetryCommand,
  writeStderr
} from "../sdk/runtime-primitives.js";
import { PmClient } from "../sdk/runtime.js";
import { recordDeprecatedAliasUsage } from "../sdk/telemetry.js";
import type { PmSettings } from "../types/index.js";
import { finishActiveTelemetryCommand,recordAfterCommandContextUsage } from "./after-command-context-usage.js";
import { extractProvidedOptionFlags,normalizeLongOptionFlag,redactSensitiveCommandArgs,renderPmCommand } from "./argv-utils.js";
import {
  applyBootstrapPagerPolicy,
  findBootstrapCommandTokenIndex,
  normalizeBootstrapInvocation,
  parseBootstrapCommandName,
  parseBootstrapGlobalOptions,
  parseBootstrapHelpRequest,
  stripGlobalBootstrapTokens,
} from "./bootstrap-args.js";
import { installCommandNamespaces } from "./command-namespaces.js";
import {
  appendCommanderExtensionFailures,
  formatCommanderUsageJson,
  formatCommanderUsageMessage,
  isKnownHelpCommandPath,
  resolveCommanderUsageContext,
  resolveUnknownCommanderToken,
} from "./commander-usage.js";
import { loadContextIntentSnapshotForInvocation } from "./context-intent-invocation.js";
import {
  classifyCommanderError,
  classifyPmCliError,
  classifyUnknownError,
  formatPmCliErrorForDisplay,
  formatPmCliErrorForJson,
  formatUnknownErrorForJson,
  projectLeanErrorEnvelope,
} from "./error-guidance.js";
import {
  type ExtensionCommandHelpDescriptor,
  applyDynamicExtensionArguments,
  applyDynamicExtensionFlagOptions,
  buildDynamicExtensionCommandMetadataHelp,
  buildExtensionInheritedFlagHelp,
  isExtensionCreatedCommand,
  buildResidualDynamicExtensionFlagHelp,
  collectDynamicExtensionFlagHelpByCommand,
  collectExtensionCommandHelpDescriptors,
  collectSafeExtensionCommandPaths,
  commandHasOption,
  ensureCommandPath,
  extensionFlagTakesValueForInvocation,
  findInvokedExtensionCommand,
  findCommandByPath,
  normalizeExtensionCommandPath,
  reportExtensionCommandCollision,
} from "./extension-command-help.js";
import {
  type LooseCommandFlagDefinition,
  type LooseOptionRefusalListing,
  stripLooseCommandOptionTokens
} from "../sdk/extension/command-options.js";
import { buildCanonicalExtensionAliases, refuseExtraOperands } from "../sdk/extension/action-operands.js";
import { plainOutputUnsupported } from "../sdk/output.js";
import { translateUnhandledHostFault } from "../sdk/environment/host-environment-errors.js";
import { loadExtensionRecoveryFailures,loadUnknownCommandRecoveryFailures } from "./extension-recovery.js";
import {
  attachRichHelpText,
  isFullHelpDiscovery,
  setPmCommandHelpVisibilityTier,
} from "./help-content.js";
import { attachCreateUpdatePolicyHelpText,maybeRenderBootstrapJsonHelp } from "./help-json-payload.js";
import {
  type MandatoryMigrationBlocker,
  collectMandatoryMigrationBlockers,
  enforceItemFormatWriteGateAndPreflightMigration,
  enforceMandatoryMigrationWriteGate,
  enforceMutationGuardPreflight,
} from "./migration-gates.js";
import type { registerListQueryCommands as RegisterListQueryCommandsFn } from "./register-list-query.js";
import type { registerMutationCommands as RegisterMutationCommandsFn } from "./register-mutation.js";
import type { registerOperationCommands as RegisterOperationCommandsFn } from "./register-operations.js";
import type { registerSetupCommands as RegisterSetupCommandsFn } from "./register-setup.js";
import {
  applyDefaultOutputFormat,
  clearResolvedGlobalOptions,
  collect,
  formatHookWarnings,
  getCommandPath,
  getGlobalOptions,
  invalidateSearchCachesForMutation,
  setPlainFields,
  setResolvedGlobalOptions,
  syncCommanderActionOptions,
} from "./registration-helpers.js";
import type { RuntimeExtensionActivationProbe } from "./runtime/activation.js";
import { activationCommandMatchesProbe,buildBootstrapActivationProbe,buildRuntimeExtensionActivationScope,buildRuntimeExtensionFilterForProbe,collectActivationCommandCandidates,collectLeadingCommandArgs,collectParsedActivationCommandArgs,commandPathNeedsSearchExtensions,commandPathNeedsTemplateExtensions,discoveryNeedsActivationForProbe,extensionActivationCommands,extensionCapabilities,extensionNeedsActivationForProbe,extensionProvidesTemplatesRuntime,hasAnyCapability,hasGlobalExtensionContributions,matchesStaticExtensionCommand,probeUsesAnyFlag,resolveStaticExtensionActivationDecision } from "./runtime/activation.js";
import { captureCommandOptionTokens,refuseOptionsTakenAbove,refuseConflictingCommandOptionSpellings,resolveExtensionCommandRefusalListing,collectExtensionFlagDefinitionsForCommand,collectExtensionFlagDefinitionsForInvocation,copyReadOutputInvocationProvenance,extractCommandScopedOptions,forwardReadOutputIncludeModes,isImporterOrExporterCommandPath,cliDispatchHandlerOptions,readCliHandlerOptions,recordCliDispatchedHandler,recordCliHandlerReadOptions,recordCliReadOutputInvocationProvenance,requireDeclaredOperands,validateDynamicExtensionCommandInvocation } from "./runtime/invocation-options.js";
import type { CoreCommandRegistrationSelection } from "./runtime/selection.js";
import { LIST_QUERY_COMMAND_NAMES,enforceExplicitRetryForFlagTypos,invocationRequestsVersion,isStaticExtensionInventoryInvocation,resolveStructuredMutationPreviewInvocation,resolveCoreCommandRegistrationSelection,shouldAttachRichHelpTextForInvocation,shouldRegisterDynamicExtensionPaths,shouldRegisterRuntimeSchemaFlags } from "./runtime/selection.js";
import { currentInvocationLegacyActionPath, recordInvocationLegacyAction, recordInvocationPromotions } from "./runtime/invocation-rewrites.js";
import { buildPostActionTelemetryOutcome,inferPostActionErrorCode,inferPostActionFailureMessage,normalizeTelemetryCommandResolution,normalizeTelemetryErrorCategory,normalizeTelemetryResolutionStage,readRecordBoolean,readRecordNumber,readRecordString } from "./runtime/telemetry-outcome.js";

const PM_PACKAGE_ROOT_ENV = "PM_CLI_PACKAGE_ROOT";
const DEPRECATED_ALIAS_INVOCATION = Symbol("pm.deprecatedAliasInvocation");
const COMMAND_ALIASES_BY_FIRST_TOKEN = new Map<string, Array<(typeof PM_COMMAND_ALIAS_CONTRACTS)[number]>>();
for (const contract of PM_COMMAND_ALIAS_CONTRACTS) {
  const firstToken = contract.alias.split(" ")[0];
  const matches = COMMAND_ALIASES_BY_FIRST_TOKEN.get(firstToken) ?? [];
  matches.push(contract);
  COMMAND_ALIASES_BY_FIRST_TOKEN.set(firstToken, matches);
}
for (const matches of COMMAND_ALIASES_BY_FIRST_TOKEN.values()) {
  matches.sort((left, right) => right.alias.split(" ").length - left.alias.split(" ").length);
}

function resolvePmPackageRoot(): string {
  return resolvePmPackageRootFromModule(import.meta.url, ["../.."]);
}

if (typeof process.env[PM_PACKAGE_ROOT_ENV] !== "string" || process.env[PM_PACKAGE_ROOT_ENV]?.trim().length === 0) {
  process.env[PM_PACKAGE_ROOT_ENV] = resolvePmPackageRoot();
}

let activeExtensionHookContext: ActiveExtensionHookContext<MandatoryMigrationBlocker> | null = null;

let activeTelemetryCommandContext: ActiveTelemetryCommand | null = null;
let activeSentryCommandContext: ActiveTelemetryCommand | null = null;

function setActiveExtensionHookContextForTest(context: ActiveExtensionHookContext<MandatoryMigrationBlocker> | null): void {
  activeExtensionHookContext = context;
}

function setActiveRuntimeExtensionCommandDescriptorsForTest(descriptors: Map<string, ExtensionCommandHelpDescriptor>): void {
  activeRuntimeExtensionCommandDescriptors = descriptors;
}

interface RuntimeExtensionSnapshot {
  hooks: ExtensionHookRegistry;
  commands: ExtensionCommandRegistry;
  parsers: ExtensionParserRegistry;
  preflight: ExtensionPreflightRegistry;
  services: ExtensionServiceRegistry;
  renderers: ExtensionRendererRegistry;
  registrations: ReturnType<typeof createEmptyExtensionRegistrationRegistry>;
  pmRoot: string;
  settings: PmSettings;
  commandHandlers: string[];
  commandFlagHelp: Map<string, string>;
  commandDescriptors: Map<string, ExtensionCommandHelpDescriptor>;
  commandAliases: Map<string, string>;
  loadWarnings: string[];
  activationWarnings: string[];
  loadedCount: number;
  loadFailedCount: number;
  activationFailedCount: number;
  contextIntentPackages: Array<{ name: string; module: unknown }>;
}

interface RuntimeExtensionDiscoverySnapshot {
  pmRoot: string;
  settings: PmSettings;
  discovery: ExtensionDiscoveryResult;
  discoveryMs: number;
  settingsReadWarnings: string[];
}

let runtimeExtensionSnapshotCache: {
  key: string;
  snapshot: RuntimeExtensionSnapshot | null;
} | null = null;

let runtimeExtensionDiscoverySnapshotCache: {
  key: string;
  snapshot: RuntimeExtensionDiscoverySnapshot | null;
} | null = null;

let activeRuntimeExtensionCommandDescriptors = new Map<string, ExtensionCommandHelpDescriptor>();

const HANDLED_ERROR_SENTRY_FLUSH_TIMEOUT_MS = 250;

const EXPECTED_HANDLED_ERROR_EXIT_CODES = new Set<number>([EXIT_CODE.USAGE, EXIT_CODE.NOT_FOUND, EXIT_CODE.CONFLICT]);

const TRUE_LIKE_ENV_VALUES = new Set(["1", "true", "yes", "on"]);

type SetupRegistrationModule = {
  registerSetupCommands: typeof RegisterSetupCommandsFn;
};

type ListQueryRegistrationModule = {
  registerListQueryCommands: typeof RegisterListQueryCommandsFn;
};

type MutationRegistrationModule = {
  registerMutationCommands: typeof RegisterMutationCommandsFn;
};

type OperationRegistrationModule = {
  registerOperationCommands: typeof RegisterOperationCommandsFn;
};

const loadSetupRegistrationModule = createLazyModule<SetupRegistrationModule>(() => import("./register-setup.js"));

const loadListQueryRegistrationModule = createLazyModule<ListQueryRegistrationModule>(() => import("./register-list-query.js"));

const loadMutationRegistrationModule = createLazyModule<MutationRegistrationModule>(() => import("./register-mutation.js"));

const loadOperationRegistrationModule = createLazyModule<OperationRegistrationModule>(() => import("./register-operations.js"));

/* c8 ignore start */

function renderAttemptedCommand(argv: string[]): string {
  return renderPmCommand(argv);
}

function inferMissingFieldsFromErrorMessage(message: string): string[] | undefined {
  const matches = message.match(/--[a-zA-Z0-9][a-zA-Z0-9_-]*/g);
  if (!matches || matches.length === 0) {
    return undefined;
  }
  /* c8 ignore next */
  const normalized = [...new Set(matches.map((entry) => normalizeLongOptionFlag(entry) ?? entry))];
  /* c8 ignore next */
  return normalized.length > 0 ? normalized : undefined;
}

/** The registered command an invocation runs, never a word that is the value of a global option before it. */
function findInvokedCommandName(argv: string[]): string | undefined {
  const index = findBootstrapCommandTokenIndex(argv);
  return index === undefined ? undefined : program.commands.find((candidate) => candidate.name() === argv[index])?.name();
}

/**
 * Whether a repair decided about the retry of this refusal, including one it withheld. The close-fields,
 * annotation-option, strict-create-clear and missing-options repairs own their retries: message-text inference must
 * not rebuild one (pm-gh1676, pm-y26mvc, GH-1838, GH-1927), nor read a flag into the stored data a stored-item refusal
 * quotes (GH-1846). Other refusals keep inference, even when they type their missing operand.
 */
function isRetryDecided(argv: readonly string[], recovery: PmCliErrorRecoveryPayload | undefined, code: string | undefined, reason: string | undefined): boolean {
  if (recovery?.suggested_retry || code === CLOSE_FIELDS_REFUSAL_CODE || code === ANNOTATION_OPTION_REFUSAL_CODE || STORED_ITEM_REFUSAL_CODES.has(String(code)) || reason === STRICT_CREATE_CLEAR_REFUSAL_REASON) return true;
  return code === MISSING_OPTIONS_REFUSAL_CODE && recovery?.missing !== undefined && findInvokedExtensionCommand(argv, activeRuntimeExtensionCommandDescriptors) !== undefined;
}

function inferMissingFieldsForRecovery(rawMessage: string, invocationArgv: string[], existingRecovery: PmCliErrorRecoveryPayload | undefined, code: string | undefined, reason: string | undefined): string[] | undefined {
  if (isRetryDecided(invocationArgv, existingRecovery, code, reason) || rawMessage.includes("failed in extension handler (") || !/\b(?:missing|required|requires)\b/i.test(rawMessage)) {
    return undefined;
  }
  const providedFields = extractProvidedOptionFlags(invocationArgv);
  const providedSet = new Set(providedFields.map((flag) => normalizeLongOptionFlag(flag) ?? flag));
  const rawInferred = inferMissingFieldsFromErrorMessage(rawMessage);
  const commandName = findInvokedCommandName(invocationArgv);
  const command = commandName ? program.commands.find((candidate) => candidate.name() === commandName) : undefined;
  const declaredFlags = new Set(
    [...program.options, ...(command?.options ?? [])].flatMap((option) =>
      option.flags
        .split(/[ ,|]+/)
        .map((flag) => normalizeLongOptionFlag(flag))
        .filter((flag): flag is string => flag !== undefined),
    ),
  );
  const trulyMissing = rawInferred?.filter((flag) => {
    const normalized = normalizeLongOptionFlag(flag) ?? flag;
    if (providedSet.has(normalized)) {
      return false;
    }
    return declaredFlags.has(normalized) || extensionFlagTakesValueForInvocation(invocationArgv, normalized, activeRuntimeExtensionCommandDescriptors) !== undefined;
  });
  return trulyMissing && trulyMissing.length > 0 ? trulyMissing : undefined;
}

function resolveRecoverySuggestedRetry(
  invocationArgv: string[],
  attemptedCommand: string,
  inferredMissing: string[] | undefined,
  existingRecovery: PmCliErrorRecoveryPayload | undefined,
): string | undefined {
  if (existingRecovery?.suggested_retry) {
    return existingRecovery.suggested_retry;
  }
  const missingFlag = inferredMissing?.[0];
  const normalizedMissing = missingFlag ? normalizeLongOptionFlag(missingFlag) : undefined;
  const commandName = findInvokedCommandName(invocationArgv);
  const command = commandName ? program.commands.find((candidate) => candidate.name() === commandName) : undefined;
  const missingOption = normalizedMissing ? command?.options.find((option) => option.flags.split(/[ ,|]+/).includes(normalizedMissing)) : undefined;
  const extensionFlagTakesValue = extensionFlagTakesValueForInvocation(invocationArgv, normalizedMissing, activeRuntimeExtensionCommandDescriptors);
  const missingTokens = normalizedMissing ? (missingOption?.isBoolean() === true || extensionFlagTakesValue === false ? [normalizedMissing] : [normalizedMissing, "<value>"]) : [];
  const suggestedRetry = normalizedMissing ? renderAttemptedCommand([...invocationArgv, ...missingTokens]) : attemptedCommand;
  return suggestedRetry === attemptedCommand ? undefined : suggestedRetry;
}

/** Retain whitelisted producer recovery, including malformed domains that the guidance layer must explicitly identify. */
function projectExistingRecoveryOptionalFields(existingRecovery: PmCliErrorRecoveryPayload | undefined): Partial<PmCliErrorRecoveryPayload> {
  if (!existingRecovery) {
    return {};
  }
  const optionalFields: Array<keyof PmCliErrorRecoveryPayload> = [
    "recovery_mode",
    "missing_required_fields",
    "suggested_flags",
    "suggested_retry_args",
    "allowed_values",
    "candidate_commands",
    "candidate_commands_total",
    "candidate_commands_truncated",
    "fallback_candidates",
    "next_best_command",
  ];
  const projected: Partial<PmCliErrorRecoveryPayload> = {};
  for (const field of optionalFields) {
    const value = existingRecovery[field];
    if (value !== undefined && (field === "allowed_values" || value !== null)) {
      (projected as Record<string, unknown>)[field] = value;
    }
  }
  return projected;
}

function buildRecoveryPayload(params: {
  invocationArgv: string[];
  attemptedCommand: string;
  providedFields: string[];
  inferredMissing: string[] | undefined;
  suggestedRetry: string | undefined;
  existingRecovery: PmCliErrorRecoveryPayload | undefined;
}): PmCliErrorRecoveryPayload {
  const existingRecovery = params.existingRecovery;
  return {
    attempted_command: existingRecovery?.attempted_command ?? params.attemptedCommand,
    normalized_args: existingRecovery?.normalized_args ?? [...params.invocationArgv],
    /* c8 ignore next */
    provided_fields: existingRecovery?.provided_fields ?? (params.providedFields.length > 0 ? params.providedFields : undefined),
    missing: existingRecovery?.missing ?? params.inferredMissing,
    ...projectExistingRecoveryOptionalFields(existingRecovery),
    ...(params.suggestedRetry ? { suggested_retry: params.suggestedRetry } : {}),
  };
}

/** Attach recovery to the already-snapshotted plain context. */
function withContextRecovery(context: PmCliErrorContext | undefined, recovery: PmCliErrorRecoveryPayload | undefined): PmCliErrorContext {
  return { ...context, recovery };
}

/** Rewrite producer recovery as minimal edits of the caller's own invocation where the refusal code allows it. */
function repairInvocationRecovery(argv: string[], context: PmCliErrorContext | undefined, rawMessage: string): PmCliErrorRecoveryPayload | undefined {
  if (context === undefined) return undefined;
  const recovery = repairSchemaFieldRecovery(argv, context.code, context.field, repairProjectionRecovery(argv, context.code, context.recovery));
  // The mutation retries bind an environment-selected tracker into the retry, so it acts on the same item anywhere.
  const scopePrefix = closeRetryScopePrefix(argv);
  const annotationRecovery = repairAnnotationOptionRecovery(argv, context.code, context.field, recovery, scopePrefix);
  const outputControlRecovery = repairReadOutputMutationRecovery(argv, context.code, annotationRecovery, scopePrefix, () =>
    isTrackerRevisionGuarded(resolvePmRoot(process.cwd(), parseBootstrapGlobalOptions(argv).path)),
  );
  const closeRecovery = repairCloseFieldsRecovery(argv, context.code, outputControlRecovery, scopePrefix);
  const strictCreateRecovery = repairStrictCreateClearRecovery(argv, context.reason, closeRecovery, scopePrefix);
  const invoked = findInvokedExtensionCommand(argv, activeRuntimeExtensionCommandDescriptors);
  return repairMissingOptionsRecovery(argv, rawMessage, context.code, strictCreateRecovery, invoked, collectParsedOptions(program, invoked?.descriptor.command ?? ""));
}

/** The options Commander reads behind the command a path names: its own, and those of every command above it. */
function collectParsedOptions(root: Command, commandPath: string): ParsedCommandOptions {
  const commands = [root];
  for (const name of commandPath.split(" ")) commands.push(...commands.at(-1)!.commands.filter((command) => command.name() === name));
  return { own: commands.at(-1)!.options, inherited: commands.slice(0, -1).flatMap((command) => [...command.options]) };
}

/** Stands in for an empty value so the bootstrap scanner keeps it; tracker resolution trims it back to empty. */
const EMPTY_VALUE_MARK = " ";

/**
 * Tracker selection a close retry must prepend, decided by the parsed final
 * tracker value rather than a token scan. Empty values are marked so the real
 * bootstrap scanner reports which value the parser keeps last: no typed
 * tracker means the environment's selection must be named; a typed tracker
 * that is not blank needs nothing; a final blank value (empty or whitespace,
 * which tracker resolution trims to nothing and so defers to the environment)
 * would override any prepended selection, so null withdraws the retry when one
 * is needed.
 */
function closeRetryScopePrefix(argv: readonly string[]): readonly string[] | null {
  const marked = argv.map((token) => (token === "" ? EMPTY_VALUE_MARK : /^--(?:pm-)?path=$/u.test(token) ? `${token}${EMPTY_VALUE_MARK}` : token));
  const finalTracker = parseBootstrapGlobalOptions(marked).path;
  if (finalTracker !== undefined && finalTracker.trim() !== "") return [];
  const environmentScope = resolvePmCommandScopeArgs({});
  return finalTracker !== undefined && environmentScope.length > 0 ? null : environmentScope;
}

/**
 * Replace every invocation that a history redaction reported with the one whose matcher is hidden. A retry that pm
 * completed from the hidden form keeps the options it added; only one that the command wrote can hold the matcher.
 */
function withoutHistoryMatcher(recovery: PmCliErrorRecoveryPayload, reported: PmCliErrorRecoveryPayload | undefined, safeArgv: string[]): PmCliErrorRecoveryPayload {
  return {
    ...recovery,
    ...(recovery.attempted_command ? { attempted_command: renderAttemptedCommand(safeArgv) } : {}),
    ...(recovery.normalized_args ? { normalized_args: [...safeArgv] } : {}),
    ...(reported?.suggested_retry ? { suggested_retry: renderAttemptedCommand(safeArgv) } : {}),
    ...(reported?.suggested_retry_args ? { suggested_retry_args: [...safeArgv] } : {}),
  };
}

/** Build replayable recovery guidance after removing sensitive matcher values from every invocation representation. */
function buildPmCliRecoveryContext(context: PmCliErrorContext | undefined, invocationArgv: string[], rawMessage: string): PmCliErrorContext {
  const safeInvocationArgv = redactSensitiveCommandArgs(invocationArgv);
  const commandArgs = stripGlobalBootstrapTokens(safeInvocationArgv);
  const commandIndex = findBootstrapCommandTokenIndex(commandArgs);
  const [rootCommand, subcommand] = commandIndex === undefined ? [] : commandArgs.slice(commandIndex, commandIndex + 2);
  const explainRequested = safeInvocationArgv.includes("--explain");
  // A foreign error's context is read once, as plain data: no getter on it is ever run.
  context = context === undefined ? undefined : (snapshotPmCliErrorContext(context) as PmCliErrorContext);
  const repairedRecovery = repairInvocationRecovery(safeInvocationArgv, context, rawMessage);
  const redactsHistory = rootCommand === "history-redact" || (rootCommand === "history" && subcommand === "redact");
  const existingRecovery = redactsHistory && repairedRecovery ? withoutHistoryMatcher(repairedRecovery, context?.recovery, safeInvocationArgv) : repairedRecovery;
  if (existingRecovery?.recovery_mode === "compact" && !explainRequested) {
    return withContextRecovery(context, existingRecovery);
  }
  const attemptedCommand = renderAttemptedCommand(safeInvocationArgv);
  const providedFields = extractProvidedOptionFlags(safeInvocationArgv);
  const inferredMissing = inferMissingFieldsForRecovery(rawMessage, safeInvocationArgv, existingRecovery, context?.code, context?.reason);
  const suggestedRetry = resolveRecoverySuggestedRetry(safeInvocationArgv, attemptedCommand, inferredMissing, existingRecovery);
  const recovery = buildRecoveryPayload({
    invocationArgv: safeInvocationArgv,
    attemptedCommand,
    providedFields,
    inferredMissing,
    suggestedRetry,
    existingRecovery,
  });
  return withContextRecovery(context, recovery);
}

async function runAndClearAfterCommandHooks(outcome: TelemetryCommandOutcome): Promise<void> {
  const telemetryRuntime = activeTelemetryCommandContext;
  activeTelemetryCommandContext = null;
  await finishActiveTelemetryCommand(telemetryRuntime, outcome);

  const runtime = activeExtensionHookContext;
  activeExtensionHookContext = null;
  if (!runtime) {
    clearActiveExtensionHooks();
    return;
  }

  let hookWarnings: string[] = [];
  const affected = consumeAfterCommandAffectedItems();
  try {
    await recordAfterCommandContextUsage({
      pmRoot: runtime.pmRoot,
      author: runtime.globalOptions.author,
      itemIds: outcome.ok ? (affected?.map((item) => item.id) ?? []) : [],
      intent: runtime.commandName,
    });
  } catch {
    hookWarnings.push("context_usage_feedback_write_failed");
  }
  try {
    hookWarnings.push(
      ...(await runAfterCommandHooks(runtime.hooks, {
        command: runtime.commandName,
        args: runtime.commandArgs,
        options: { ...runtime.commandOptions },
        global: { ...runtime.globalOptions },
        pm_root: runtime.pmRoot,
        ok: outcome.ok,
        error: outcome.error,
        result: getActiveCommandResult(),
        affected,
      })),
    );
  } catch (error) {
    /* c8 ignore next */
    const message = error instanceof Error ? error.message : String(error);
    hookWarnings = [`afterCommand hooks failed: ${message}`];
  } finally {
    clearActiveExtensionHooks();
  }
  if (!runtime.globalOptions.json && hookWarnings.length > 0) {
    printError(`[pm] warning: afterCommand hook_warnings=${formatHookWarnings(hookWarnings)}`);
  }
  if (runtime.profileEnabled && hookWarnings.length > 0) {
    printError(`profile:extensions hook_warnings=${formatHookWarnings(hookWarnings)}`);
  }
}

async function ensureSentryForErrorReporting(attemptedCommand: string, bootstrapGlobal?: GlobalOptions): Promise<void> {
  await ensureSentryInit();
  const runtime = activeTelemetryCommandContext;
  const hook = activeExtensionHookContext;
  const command = runtime?.command ?? hook?.commandName ?? attemptedCommand;
  const attribution = runtime ?? resolveTelemetrySourceAttribution(hook?.globalOptions ?? bootstrapGlobal);
  const source = activeRuntimeExtensionCommandDescriptors.get(normalizeExtensionCommandPath(command))?.source;
  sentrySetCommandContext(command, hook?.commandArgs ?? [], { ...hook?.commandOptions, ...hook?.globalOptions }, {
    source_context: attribution.source_context,
    source_context_source: attribution.source_context_source,
    pm_version: runtime?.pm_version ?? CLI_VERSION,
    extension: source,
  });
}

function envFlagEnabled(key: string): boolean {
  return TRUE_LIKE_ENV_VALUES.has((process.env[key] ?? "").trim().toLowerCase());
}

function shouldLogHandledErrorToSentry(exitCode: number): boolean {
  if (envFlagEnabled("PM_SENTRY_CAPTURE_EXPECTED_ERRORS")) {
    return true;
  }
  return !EXPECTED_HANDLED_ERROR_EXIT_CODES.has(Math.trunc(exitCode));
}

async function maybeLogHandledCliErrorToSentry(params: {
  command: string;
  error_code: string;
  error_category: TelemetryErrorCategory;
  exit_code: number;
  error_message: string;
  command_resolution?: TelemetryCommandResolution;
  resolution_stage?: TelemetryResolutionStage;
  source_context?: string;
}, bootstrapGlobal?: GlobalOptions): Promise<boolean> {
  if (!shouldLogHandledErrorToSentry(params.exit_code)) {
    return false;
  }
  await ensureSentryForErrorReporting(params.command, bootstrapGlobal);
  sentryLogCliUsageError({ ...params, source_context: params.source_context ?? resolveTelemetrySourceAttribution(bootstrapGlobal).source_context });
  return true;
}

async function handleGenericRunPmCliError(params: {
  error: unknown;
  attemptedCommand: string;
  bootstrapGlobal: GlobalOptions;
  emitTelemetryCommandError: (event: {
    command: string;
    errorCode: string;
    errorMessage: string;
    exitCode: number;
    options: Record<string, unknown>;
    resolutionStage: TelemetryResolutionStage;
  }) => Promise<{
    errorCategory: TelemetryErrorCategory;
    commandResolution: TelemetryCommandResolution;
  }>;
}): Promise<void> {
  const message = redactUrlCredentialsInText(describeUnknownError(params.error));
  const classification = classifyUnknownError(message);
  if (params.bootstrapGlobal.json) {
    printError(JSON.stringify(attachPreflightWarnings(formatUnknownErrorForJson(message, EXIT_CODE.GENERIC_FAILURE)), null, 2));
  } else {
    printError(message);
  }
  process.exitCode = EXIT_CODE.GENERIC_FAILURE;

  let errorCategory: TelemetryErrorCategory = "runtime";
  let commandResolution: TelemetryCommandResolution = "runtime_failed";
  try {
    await ensureSentryForErrorReporting(params.attemptedCommand, params.bootstrapGlobal);
    sentryCaptureCliError(params.error);
    const telemetry = await params.emitTelemetryCommandError({
      command: params.attemptedCommand,
      errorCode: classification.code,
      errorMessage: classification.detail,
      exitCode: EXIT_CODE.GENERIC_FAILURE,
      options: {
        bootstrap_global_options: params.bootstrapGlobal,
      },
      resolutionStage: "execute",
    });
    errorCategory = telemetry.errorCategory;
    commandResolution = telemetry.commandResolution;
    await finishActiveSentryCommandSpan(false, message, {
      error_code: classification.code,
      error_category: errorCategory,
      exit_code: EXIT_CODE.GENERIC_FAILURE,
      command_resolution: commandResolution,
      resolution_stage: "execute",
    });
  } catch (reportingError) {
    /* c8 ignore next */
    if (!params.bootstrapGlobal.json) {
      printError(`Failed to report error: ${describeUnknownError(reportingError)}`);
    }
  }
  try {
    await runAndClearAfterCommandHooks({
      ok: false,
      error: message,
      exit_code: EXIT_CODE.GENERIC_FAILURE,
      error_code: classification.code,
      error_category: errorCategory,
      command_resolution: commandResolution,
      resolution_stage: "execute",
    });
  } catch (hookError) {
    /* c8 ignore next */
    if (!params.bootstrapGlobal.json) {
      printError(`Failed to run error hooks: ${describeUnknownError(hookError)}`);
    }
  }
  try {
    await sentryFlush();
  } catch (flushError) {
    /* c8 ignore next */
    if (!params.bootstrapGlobal.json) {
      printError(`Failed to flush error reporting: ${describeUnknownError(flushError)}`);
    }
  }
}

/* c8 ignore stop */


const runtimeFieldLooseFlagDefinitionCache = new Map<string, LooseCommandFlagDefinition[]>();

function toLooseFieldDefinitionType(fieldType: string): "string" | "number" | "boolean" {
  if (fieldType === "number") {
    return "number";
  }
  if (fieldType === "boolean") {
    return "boolean";
  }
  return "string";
}

function addRuntimeFieldOption(command: Command, flagToken: string, description: string, repeatable: boolean): void {
  // A stored spelling the parser would split, or the implicit help option, must not stop the command from
  // starting or take over help; validate reports such a definition (pm-8patuh). Unknown-option recovery
  // indexes long options through the same helper (pm-89egb3).
  const spelling = resolveRuntimeFieldOptionSpelling(flagToken);
  if (spelling === undefined) {
    return;
  }
  const helpText = description.length > 0 ? description : `Runtime schema field (${flagToken})`;
  if (spelling.kind === "short") {
    if (commandHasOption(command, spelling.flag)) {
      return;
    }
    if (repeatable) {
      command.option(`${spelling.flag} <value>`, `${helpText} (repeatable)`, collect);
      return;
    }
    command.option(`${spelling.flag} <value>`, helpText);
    return;
  }
  const longFlag = spelling.flag;
  if (commandHasOption(command, longFlag)) {
    return;
  }
  if (repeatable) {
    command.option(`${longFlag} <value>`, `${helpText} (repeatable)`, collect);
    return;
  }
  command.option(`${longFlag} <value>`, helpText);
}

async function collectRuntimeFieldLooseFlagDefinitionsForCommand(commandPath: string, pmRoot: string): Promise<LooseCommandFlagDefinition[]> {
  const runtimeCommand = RUNTIME_FIELD_COMMAND_BY_COMMAND_PATH[commandPath];
  if (!runtimeCommand) {
    return [];
  }
  const cacheKey = `${pmRoot}:${runtimeCommand}`;
  const cached = runtimeFieldLooseFlagDefinitionCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  if (!(await pathExists(getSettingsPath(pmRoot)))) {
    runtimeFieldLooseFlagDefinitionCache.set(cacheKey, []);
    return [];
  }
  const settings = await readSettings(pmRoot);
  const fieldRegistry = resolveRuntimeFieldRegistry(settings.schema);
  const definitions = (fieldRegistry.command_to_fields.get(runtimeCommand) ?? []).flatMap((field) => {
    const flagTokens = [field.cli_flag, ...field.cli_aliases];
    return flagTokens.map((token) => ({
      long: `--${token}`,
      type: toLooseFieldDefinitionType(field.type),
      value_type: toLooseFieldDefinitionType(field.type),
    }));
  });
  runtimeFieldLooseFlagDefinitionCache.set(cacheKey, definitions);
  return definitions;
}

async function registerRuntimeSchemaFieldFlags(rootProgram: Command, invocationArgv: string[]): Promise<void> {
  const bootstrapGlobalOptions = parseBootstrapGlobalOptions(invocationArgv);
  const pmRoot = resolvePmRoot(process.cwd(), bootstrapGlobalOptions.path);
  if (!(await pathExists(getSettingsPath(pmRoot)))) {
    return;
  }
  const cachedDiscovery =
    runtimeExtensionDiscoverySnapshotCache?.key === buildRuntimeExtensionDiscoverySnapshotCacheKey(pmRoot) ? runtimeExtensionDiscoverySnapshotCache.snapshot : null;
  const settings = cachedDiscovery === null ? await readSettings(pmRoot) : cachedDiscovery.settings;
  const fieldRegistry = resolveRuntimeFieldRegistry(settings.schema);
  // The same table unknown-option recovery reads (pm-89egb3).
  for (const [path, runtimeCommand] of Object.entries(RUNTIME_FIELD_COMMAND_BY_COMMAND_PATH)) {
    const command = findCommandByPath(rootProgram, path.split(" "));
    if (!command) {
      continue;
    }
    for (const field of fieldRegistry.command_to_fields.get(runtimeCommand) ?? []) {
      const description = field.description ?? "";
      addRuntimeFieldOption(command, field.cli_flag, description, field.repeatable);
      for (const alias of field.cli_aliases) {
        addRuntimeFieldOption(command, alias, `Alias for --${field.cli_flag}`, field.repeatable);
      }
    }
  }
}

async function maybeAttachCreateUpdatePolicyHelpText(
  rootProgram: Command,
  pmRoot: string,
  invocationArgv: string[],
  registrations: ReturnType<typeof createEmptyExtensionRegistrationRegistry>,
  settings?: PmSettings,
): Promise<void> {
  const bootstrapCommand = parseBootstrapCommandName(invocationArgv);
  if (bootstrapCommand !== "create" && bootstrapCommand !== "update") {
    return;
  }
  try {
    const resolvedSettings = settings ?? (await readSettings(pmRoot));
    const typeRegistry = resolveItemTypeRegistry(resolvedSettings, registrations);
    attachCreateUpdatePolicyHelpText(rootProgram, typeRegistry, invocationArgv);
  } catch {
    // Help should remain available even when settings cannot be read.
  }
}

function defaultPreflightDecision(): PreflightRuntimeDecision {
  return {
    enforce_item_format_gate: true,
    run_preflight_item_format_sync: true,
    run_extension_migrations: true,
    enforce_mandatory_migration_gate: true,
  };
}

function buildRuntimeExtensionSnapshotCacheKey(pmRoot: string, activationScope = "all"): string {
  return activationScope === "all" ? `pm-root:${pmRoot}` : `pm-root:${pmRoot}:activation:${activationScope}`;
}

function bootstrapProfileEnabled(invocationArgv: string[]): boolean {
  return invocationArgv.some((token) => token === "--profile");
}

function buildRuntimeExtensionDiscoverySnapshotCacheKey(pmRoot: string): string {
  return `pm-root:${pmRoot}`;
}

/** Surface settings-read warnings once per command on stderr. readSettings() silently falls back to defaults when settings.json is invalid, so most commands (create/list/search/...) generate the warning but never show it — a typo would change behavior with no explanation. Only the `settings_read_*` codes are surfaced (the corrupt-settings fallbacks: invalid_json / invalid_schema / merge_failed); other informational settings warnings (schema bootstrap, legacy-format coercion) stay quiet. Mirrors the same finding in `pm health`, which also carries a remediation_map for it. */
function emitSettingsReadWarnings(warnings: readonly string[]): void {
  for (const warning of warnings) {
    if (warning.startsWith("settings_read_")) {
      emitPreflightWarning(warning, `[pm] warning: ${warning} — settings.json could not be loaded and pm fell back to defaults; run pm health for remediation.`);
    }
  }
}

function emitExtensionProfile(globalOptions: GlobalOptions, snapshot: RuntimeExtensionSnapshot): void {
  if (!globalOptions.profile) {
    return;
  }
  printError(
    `profile:extensions loaded=${snapshot.loadedCount} failed=${snapshot.loadFailedCount} warnings=${snapshot.loadWarnings.length} activation_failed=${snapshot.activationFailedCount} hook_counts=before:${snapshot.hooks.beforeCommand.length}|after:${snapshot.hooks.afterCommand.length}|write:${snapshot.hooks.onWrite.length}|read:${snapshot.hooks.onRead.length}|index:${snapshot.hooks.onIndex.length} command_overrides=${snapshot.commands.overrides.length} command_handlers=${snapshot.commands.handlers.length} parser_overrides=${snapshot.parsers.overrides.length} preflight_overrides=${snapshot.preflight.overrides.length} service_overrides=${snapshot.services.overrides.length} renderer_overrides=${snapshot.renderers.overrides.length}`,
  );
  if (snapshot.activationWarnings.length > 0) {
    printError(`profile:extensions activation_warnings=${formatHookWarnings(snapshot.activationWarnings)}`);
  }
}

function emitExtensionSkippedProfile(profileEnabled: boolean | undefined, snapshot: RuntimeExtensionDiscoverySnapshot, probe: RuntimeExtensionActivationProbe): void {
  if (!profileEnabled) {
    return;
  }
  const command = normalizeExtensionCommandPath(probe.commandPath ?? "") || "<none>";
  printError(
    `profile:extensions activation=skipped command=${command} effective=${snapshot.discovery.effective.length} warnings=${snapshot.discovery.warnings.length} discovery_ms=${snapshot.discoveryMs}`,
  );
}

async function loadRuntimeExtensionDiscoverySnapshot(
  pmRoot: string,
  readSettingsWithMetadataFn: typeof readSettingsWithMetadata = readSettingsWithMetadata,
): Promise<RuntimeExtensionDiscoverySnapshot | null> {
  const cacheKey = buildRuntimeExtensionDiscoverySnapshotCacheKey(pmRoot);
  if (runtimeExtensionDiscoverySnapshotCache?.key === cacheKey) {
    return runtimeExtensionDiscoverySnapshotCache.snapshot;
  }

  try {
    const startedAt = Date.now();
    const { settings, warnings: settingsReadWarnings } = await readSettingsWithMetadataFn(pmRoot);
    const discovery = await discoverExtensions({
      pmRoot,
      settings,
      cwd: process.cwd(),
      noExtensions: false,
    });
    const snapshot: RuntimeExtensionDiscoverySnapshot = {
      pmRoot,
      settings,
      discovery,
      discoveryMs: Date.now() - startedAt,
      settingsReadWarnings: [...settingsReadWarnings],
    };
    runtimeExtensionDiscoverySnapshotCache = {
      key: cacheKey,
      snapshot,
    };
    return snapshot;
  } catch {
    runtimeExtensionDiscoverySnapshotCache = {
      key: cacheKey,
      snapshot: null,
    };
    return null;
  }
}

async function loadRuntimeExtensionSnapshot(
  pmRoot: string,
  probe?: RuntimeExtensionActivationProbe,
  readSettingsFn: typeof readSettings = readSettings,
): Promise<RuntimeExtensionSnapshot | null> {
  const activationScope = probe ? buildRuntimeExtensionActivationScope(probe) : "all";
  const cacheKey = buildRuntimeExtensionSnapshotCacheKey(pmRoot, activationScope);
  if (runtimeExtensionSnapshotCache?.key === cacheKey) {
    return runtimeExtensionSnapshotCache.snapshot;
  }

  try {
    const settings = await readSettingsFn(pmRoot);
    const loadResult = await loadExtensions({
      pmRoot,
      settings,
      cwd: process.cwd(),
      noExtensions: false,
      extensionFilter: probe ? buildRuntimeExtensionFilterForProbe(probe) : undefined,
    });
    const activationResult = await activateExtensions({
      ...loadResult,
      loaded: loadResult.loaded,
    });
    const commandHandlers = [...new Set(activationResult.commands.handlers.map((entry) => normalizeExtensionCommandPath(entry.command)))]
      .filter((entry) => entry.length > 0)
      .sort((left, right) => left.localeCompare(right));
    const commandFlagHelp = collectDynamicExtensionFlagHelpByCommand(activationResult.registrations.flags);
    const canonicalAliases = buildCanonicalExtensionAliases(activationResult.commands.handlers, activationResult.registrations.commands);
    const commandDescriptors = collectExtensionCommandHelpDescriptors(
      commandHandlers,
      activationResult.registrations.commands,
      activationResult.registrations.flags,
      canonicalAliases,
    );
    const snapshot: RuntimeExtensionSnapshot = {
      hooks: activationResult.hooks,
      commands: activationResult.commands,
      parsers: activationResult.parsers,
      preflight: activationResult.preflight,
      services: activationResult.services,
      renderers: activationResult.renderers,
      registrations: activationResult.registrations,
      pmRoot,
      settings,
      commandHandlers,
      commandFlagHelp,
      commandDescriptors,
      commandAliases: canonicalAliases,
      loadWarnings: [...loadResult.warnings],
      activationWarnings: [...activationResult.warnings],
      loadedCount: loadResult.loaded.length,
      loadFailedCount: loadResult.failed.length,
      activationFailedCount: activationResult.failed.length,
      contextIntentPackages: loadResult.loaded.map(({ name, module }) => ({
        name,
        module,
      })),
    };
    runtimeExtensionSnapshotCache = {
      key: cacheKey,
      snapshot,
    };
    return snapshot;
  } catch {
    runtimeExtensionSnapshotCache = {
      key: cacheKey,
      snapshot: null,
    };
    return null;
  }
}

/* c8 ignore start */

async function maybeLoadRuntimeExtensions(command: Command): Promise<{
  hooks: ExtensionHookRegistry;
  commands: ExtensionCommandRegistry;
  parsers: ExtensionParserRegistry;
  preflight: ExtensionPreflightRegistry;
  services: ExtensionServiceRegistry;
  renderers: ExtensionRendererRegistry;
  registrations: ReturnType<typeof createEmptyExtensionRegistrationRegistry>;
  pmRoot: string;
} | null> {
  const globalOptions = getGlobalOptions(command);
  if (globalOptions.noExtensions) {
    // Extensions are disabled, so the discovery snapshot that normally carries
    // the settings-read warnings is skipped. Surface them directly here (a single
    // read on this uncommon path) so `pm --no-extensions <cmd>` — the common safe
    // mode — still reports a corrupt settings.json instead of silently running on
    // defaults.
    const noExtPmRoot = resolvePmRoot(process.cwd(), globalOptions.path);
    if (await pathExists(getSettingsPath(noExtPmRoot))) {
      emitSettingsReadWarnings((await readSettingsWithMetadata(noExtPmRoot)).warnings);
    }
    return null;
  }

  const pmRoot = resolvePmRoot(process.cwd(), globalOptions.path);
  const discoverySnapshot = await loadRuntimeExtensionDiscoverySnapshot(pmRoot);
  if (!discoverySnapshot) {
    return null;
  }
  // Surface actionable settings-read warnings once per command, before the
  // activation-skipped fast path returns, so create/list/search/... all report a
  // corrupt settings.json instead of silently running on defaults.
  emitSettingsReadWarnings(discoverySnapshot.settingsReadWarnings);
  const probe: RuntimeExtensionActivationProbe = {
    commandPath: getCommandPath(command),
    commandArgs: collectParsedActivationCommandArgs(command),
  };
  if (!discoveryNeedsActivationForProbe(discoverySnapshot.discovery, probe)) {
    emitExtensionSkippedProfile(globalOptions.profile, discoverySnapshot, probe);
    return null;
  }

  const snapshot = await loadRuntimeExtensionSnapshot(pmRoot, probe);
  /* c8 ignore next */
  if (!snapshot) {
    return null;
  }

  emitExtensionProfile(globalOptions, snapshot);
  return {
    hooks: snapshot.hooks,
    commands: snapshot.commands,
    parsers: snapshot.parsers,
    preflight: snapshot.preflight,
    services: snapshot.services,
    renderers: snapshot.renderers,
    registrations: snapshot.registrations,
    pmRoot,
  };
}

/* c8 ignore stop */

/** Load the complete installed registry for recovery without registering guessed command handlers. */
async function loadRuntimeExtensionCommandDescriptorsForRecovery(pmRoot: string): Promise<Map<string, ExtensionCommandHelpDescriptor>> {
  const snapshot = await loadRuntimeExtensionSnapshot(pmRoot);
  return snapshot ? new Map(snapshot.commandDescriptors) : activeRuntimeExtensionCommandDescriptors;
}

/** Include installed extension paths for refused help while honoring explicit extension suppression. */
async function resolveHelpRecoveryDescriptors(
  helpRequest: ReturnType<typeof parseBootstrapHelpRequest>,
  bootstrapGlobal: ReturnType<typeof parseBootstrapGlobalOptions>,
): Promise<Map<string, ExtensionCommandHelpDescriptor>> {
  if (!helpRequest.requested || bootstrapGlobal.noExtensions ||
    isKnownHelpCommandPath(program, helpRequest.commandPathTokens)) {
    return activeRuntimeExtensionCommandDescriptors;
  }
  return loadRuntimeExtensionCommandDescriptorsForRecovery(resolvePmRoot(process.cwd(), bootstrapGlobal.path));
}

/** Run the pending migrations of the installed packages, or name them when this pm must leave the tracker unchanged (pm-cqbh53). */
async function executeRegisteredRuntimeMigrations(migrations: RegisteredExtensionSchemaMigrationDefinition[], pmRoot: string, trackerProtected = false): Promise<string[]> {
  const result = await runExtensionMigrations({
    pmRoot,
    migrations,
    author: "pm-extension-migration",
    dryRun: trackerProtected,
  });
  const left = trackerProtected ? result.migrations.filter((migration) => migration.outcome === "pending").map((migration) => migration.key) : [];
  if (left.length > 0) {
    emitPreflightWarning(
      `extension_migrations_left_pending:${left.join(",")}`,
      `warning:extension_migrations_left_pending:${left.join(",")}: this pm is not the version the project pins, so it ran no package migration. The project's own pm runs them with its next command.`,
    );
  }
  return result.migrations
    .filter((migration) => migration.outcome === "failed")
    .map((migration) => `extension_migration_failed:${migration.layer}:${migration.extension}:${migration.id}`);
}

/* c8 ignore start */

/** Bind explicit invocation identity while leaving environment and workspace defaults to the SDK. */
function buildExtensionCommandSdk(pmRoot: string, global: GlobalOptions, commandPath: string) {
  const author = global.author;
  return createExtensionCommandSdk(pmRoot, PmClient.forActiveExtensionHost({ pmRoot, author }), author, normalizeExtensionCommandPath(commandPath));
}

async function runRequiredExtensionCommand(
  command: Command,
  options: Record<string, unknown>,
  globalOptions: GlobalOptions,
  extensionFlagDefinitions: LooseCommandFlagDefinition[] = [],
): Promise<unknown> {
  const commandPath = getCommandPath(command);
  let commandArgs = stripLooseCommandOptionTokens(command.args.map(String), extensionFlagDefinitions);
  let commandOptions = { ...options };
  delete commandOptions.author;
  let resolvedGlobalOptions = { ...globalOptions };
  const pmRoot = resolvePmRoot(process.cwd(), globalOptions.path);
  const dispatchInput = { args: [...commandArgs], path: globalOptions.path };
  const parserOverride = await runActiveParserOverride({
    command: commandPath,
    args: commandArgs,
    options: commandOptions,
    global: resolvedGlobalOptions,
    pm_root: pmRoot,
  });
  if (globalOptions.profile && parserOverride.warnings.length > 0) {
    printError(`profile:extensions parser_warnings=${formatHookWarnings(parserOverride.warnings)}`);
  }
  commandArgs = parserOverride.context.args;
  commandOptions = parserOverride.context.options;
  resolvedGlobalOptions = parserOverride.context.global;
  assertGuardedDispatchUnchanged(dispatchInput, { args: commandArgs, path: resolvedGlobalOptions.path }, commandOptions);
  validateDynamicExtensionCommandInvocation(
    activeRuntimeExtensionCommandDescriptors.get(normalizeExtensionCommandPath(commandPath)),
    commandArgs,
    commandOptions,
    extensionFlagDefinitions,
  );
  // The parser override ran once more for this attempt, so what the handler receives now is judged as well.
  admitDispatchedCommand(CLI_VERSION, { command: resolvePmCommandOperation(commandPath), args: commandArgs, options: commandOptions, pmRoot, path: resolvedGlobalOptions.path, packageHandler: { readOnly: declaresReadOnly(commandPath) } });
  setActiveCommandResult(undefined);
  setActiveCommandContext({
    command: commandPath,
    args: commandArgs,
    options: { ...commandOptions },
    global: { ...resolvedGlobalOptions },
    pm_root: pmRoot,
  });
  const extensionCommandResult = await runActiveCommandHandler({
    command: commandPath,
    args: commandArgs,
    options: commandOptions,
    global: resolvedGlobalOptions,
    pm_root: pmRoot,
    sdk: buildExtensionCommandSdk(pmRoot, resolvedGlobalOptions, commandPath),
  });
  if (resolvedGlobalOptions.profile && extensionCommandResult.warnings.length > 0) {
    printError(`profile:extensions command_handler_warnings=${formatHookWarnings(extensionCommandResult.warnings)}`);
  }
  if (!extensionCommandResult.handled) {
    if (extensionCommandResult.warnings.length > 0) {
      throw createExtensionCommandError(commandPath, extensionCommandResult);
    }
    throw new PmCliError(`Command "${commandPath}" is provided by extensions and is not currently available.`, EXIT_CODE.NOT_FOUND);
  }
  if (extensionCommandResult.exitCode !== undefined) {
    process.exitCode = extensionCommandResult.exitCode;
  }
  setActiveCommandResult(extensionCommandResult.result);
  return extensionCommandResult.result;
}

const WRAPPED_ACTION_HANDLER = Symbol("pm.wrappedActionHandler");

type ActionMutableCommand = Command & {
  _actionHandler?: (...args: unknown[]) => unknown;
  [WRAPPED_ACTION_HANDLER]?: boolean;
};

function resolveActionCommand(actionArgs: unknown[], fallback: Command): Command {
  const possibleCommand = actionArgs[actionArgs.length - 1];
  /* c8 ignore next */
  return possibleCommand instanceof Command ? possibleCommand : fallback;
}

function maybePrintExtensionProfileWarnings(enabled: boolean | undefined, label: string, warnings: string[]): void {
  if (enabled && warnings.length > 0) {
    printError(`profile:extensions ${label}=${formatHookWarnings(warnings)}`);
  }
}

/** Refuse operands the handler of a package has no place for before it runs, also where it overrides a core command. */
function validateDynamicInvocationArgs(params: {
  activeRegistrations: ReturnType<typeof getActiveExtensionRegistrations>;
  commandPath: string;
  commandArgs: string[];
  extensionFlagDefinitions: LooseCommandFlagDefinition[];
}): void {
  const dynamicDescriptor = activeRuntimeExtensionCommandDescriptors.get(normalizeExtensionCommandPath(params.commandPath));
  if (!dynamicDescriptor || !hasActiveCommandHandler(params.commandPath)) return;
  refuseExtraOperands(dynamicDescriptor, params.commandArgs);
  if (isImporterOrExporterCommandPath(params.activeRegistrations, params.commandPath)) {
    requireDeclaredOperands(dynamicDescriptor, stripLooseCommandOptionTokens(params.commandArgs, params.extensionFlagDefinitions));
  }
}

function syncCommanderActionArgs(actionCommand: Command, actionArgs: unknown[], commandArgs: string[]): void {
  actionCommand.args = [...commandArgs];
  /* c8 ignore next */
  if ("_processArguments" in actionCommand && typeof actionCommand._processArguments === "function") {
    actionCommand._processArguments();
  }
  /* c8 ignore next */
  if (actionArgs.length > 0 && Array.isArray(actionArgs[0])) {
    actionArgs[0] = [...actionCommand.processedArgs];
  }
}

/**
 * What an unknown-option refusal lists for an extension-created command: its
 * declared flags and inherited host flags (pm-4of199). Undefined for a core
 * command, including one an extension only augments, which lists its own.
 */
function resolveCommandRefusalListing(
  actionCommand: Command,
  commandPath: string,
  definitions: LooseCommandFlagDefinition[],
): LooseOptionRefusalListing | undefined {
  if (!isExtensionCreatedCommand(actionCommand)) return undefined;
  const readOutput = activeRuntimeExtensionCommandDescriptors.get(normalizeExtensionCommandPath(commandPath))?.read_output_declared === true;
  return resolveExtensionCommandRefusalListing(definitions, readOutput);
}

/**
 * Read-output admission for one CLI invocation: the command's options beside
 * the output controls the user typed (read from the raw globals) and any
 * positional annotation write. It runs on the typed options and positionals,
 * and again after each extension override (the preparation parser pass, the
 * preflight override before the mutation-only write gates, and the
 * final-dispatch parser pass), so a write an override adds, as an option or as
 * positional text, is refused as a typed one is, before anything is written.
 */
function admitCliReadOutputOptions(
  commandPath: string,
  commandOptions: Record<string, unknown>,
  positionalArgs: readonly unknown[],
  typedGlobalOptions: Record<string, unknown>,
): void {
  validateReadOutputOptions(commandPath, cliReadOutputAdmissionOptions(commandPath, commandOptions, positionalArgs, typedGlobalOptions));
}

/** Whether the package that owns the handler of a command declares that it only reads. */
function declaresReadOnly(commandPath: string): boolean {
  return activeRuntimeExtensionCommandDescriptors.get(normalizeExtensionCommandPath(commandPath))?.read_only === true;
}

/** Wrap each action once so validated parser overrides and extension handlers precede the original core action. */
function wrapProgramActionsForExtensionHandlers(rootProgram: Command): void {
  /** Traverse nested command registrations and wrap each action at most once. */
  const visit = (entry: Command): void => {
    const actionEntry = entry as ActionMutableCommand;
    // Every command records its own option tokens: an ancestor can consume a leaf's flag (pm-wlxf8f).
    captureCommandOptionTokens(entry);
    if (typeof actionEntry._actionHandler === "function" && actionEntry[WRAPPED_ACTION_HANDLER] !== true) {
      const originalAction = actionEntry._actionHandler;
      /** Apply extension parsing and dispatch while preserving core action receipts. */
      actionEntry._actionHandler = async function wrappedActionHandler(this: unknown, ...actionArgs: unknown[]): Promise<unknown> {
        const actionCommand = resolveActionCommand(actionArgs, entry);
        const startedAt = Date.now();
        clearResolvedGlobalOptions(actionCommand);
        let globalOptions = getGlobalOptions(actionCommand);
        const commandPath = resolvePmCommandOperation(getCommandPath(actionCommand));
        if (STATIC_INVENTORY_COMMAND_PATHS.has(commandPath)) {
          refuseInventoryExpectHash(commandPath, globalOptions.expectHash);
          return await originalAction.apply(this, actionArgs);
        }
        const pmRoot = resolvePmRoot(process.cwd(), globalOptions.path);
        let commandArgs = actionCommand.args.map(String);
        const activeRegistrations = getActiveExtensionRegistrations();
        const extensionFlagDefinitions = activeRegistrations ? collectExtensionFlagDefinitionsForInvocation(activeRegistrations, commandPath, commandArgs) : [];
        const runtimeFieldFlagDefinitions = await collectRuntimeFieldLooseFlagDefinitionsForCommand(commandPath, pmRoot);
        const refusalListing = resolveCommandRefusalListing(actionCommand, commandPath, extensionFlagDefinitions);
        let commandOptions = extractCommandScopedOptions(actionCommand, commandArgs, [...extensionFlagDefinitions, ...runtimeFieldFlagDefinitions], refusalListing);
        refuseConflictingCommandOptionSpellings(actionCommand, extensionFlagDefinitions, commandPath);
        if (activeRuntimeExtensionCommandDescriptors.has(normalizeExtensionCommandPath(commandPath))) {
          delete commandOptions.author;
        }
        const dispatchInput = { args: [...commandArgs], path: globalOptions.path };
        // The output controls the user typed: the root command's parsed options, which no override synchronizes
        // (an earlier pass may already have put an override's control on this leaf, which optsWithGlobals keeps).
        let rootCommand: Command = actionCommand;
        while (rootCommand.parent) rootCommand = rootCommand.parent;
        const typedGlobalOptions = { ...rootCommand.opts() } as Record<string, unknown>;
        const parserOverride = await runActiveParserOverride({
          command: commandPath,
          args: commandArgs,
          options: commandOptions,
          global: globalOptions,
          pm_root: pmRoot,
        });
        maybePrintExtensionProfileWarnings(globalOptions.profile, "parser_warnings", parserOverride.warnings);
        commandArgs = parserOverride.context.args;
        commandOptions = parserOverride.context.options;
        copyReadOutputInvocationProvenance(actionCommand, commandOptions);
        globalOptions = parserOverride.context.global;
        assertGuardedDispatchUnchanged(dispatchInput, { args: commandArgs, path: globalOptions.path }, commandOptions);
        // Judged before the handler runs, so that a typing mistake changes nothing (pm-gh1958).
        validateDynamicInvocationArgs({
          activeRegistrations,
          commandPath,
          commandArgs,
          extensionFlagDefinitions,
        });
        globalOptions = await applyDefaultOutputFormat(globalOptions);
        setResolvedGlobalOptions(actionCommand, globalOptions);
        syncCommanderActionArgs(actionCommand, actionArgs, commandArgs);
        syncCommanderActionOptions(actionCommand, commandOptions);
        // The final-dispatch pass may add a write the first pass did not, and the handler reads Commander's options
        // after synchronization, which keep a key the override omitted (a preflight write flag), through its declared
        // view (a lifecycle handler reads an ancestor's value over the leaf's). Admission and finalization judge that
        // view, before anything is written (PR #1815 review).
        recordCliHandlerReadOptions(commandOptions, cliDispatchHandlerOptions(actionCommand, commandPath, commandOptions));
        admitCliReadOutputOptions(commandPath, commandOptions, commandArgs, typedGlobalOptions);
        setActiveCommandResult(undefined);
        setActiveCommandContext({
          command: commandPath,
          args: commandArgs,
          options: { ...commandOptions },
          global: { ...globalOptions },
          pm_root: pmRoot,
        });

        // A handler of a package acts on the tracker its SDK is bound to, with the options of the override (pm-vo09ia).
        if (hasActiveCommandHandler(commandPath)) admitDispatchedCommand(CLI_VERSION, { command: commandPath, args: commandArgs, options: commandOptions, pmRoot, path: globalOptions.path, packageHandler: { readOnly: declaresReadOnly(commandPath) } });
        const extensionCommandResult = await runActiveCommandHandler({
          command: commandPath,
          args: commandArgs,
          options: commandOptions,
          global: globalOptions,
          pm_root: pmRoot,
          sdk: buildExtensionCommandSdk(pmRoot, globalOptions, commandPath),
        });
        maybePrintExtensionProfileWarnings(globalOptions.profile, "command_handler_warnings", extensionCommandResult.warnings);
        // A handler that failed has had its effects. Only a core command has a native action to fall back to: the
        // action of a package command would run the same handler again (pm-gh1957).
        if (Object.hasOwn(extensionCommandResult, "cause") && isExtensionCreatedCommand(actionCommand)) throw createExtensionCommandError(commandPath, extensionCommandResult);
        if (extensionCommandResult.handled) {
          // Set here, because printing a result knows only the exit codes of pm itself (pm-declared-exit-codes).
          if (extensionCommandResult.exitCode !== undefined) process.exitCode = extensionCommandResult.exitCode;
          setActiveCommandResult(extensionCommandResult.result);
          // The extension's handler produced this page: finalization reads that record rather than a registry
          // lookup by the read surface's normalized name, which misses a handler for list-open.
          recordCliDispatchedHandler(commandOptions, false);
          printResult(extensionCommandResult.result, {
            ...globalOptions,
            command: commandPath,
            commandArgs,
            commandOptions,
            pmRoot,
          });
          if (globalOptions.profile) {
            printError(`profile:command=${commandPath} took_ms=${Date.now() - startedAt}`);
          }
          return;
        }

        // No extension handler took the call, or one over a core command failed with an ordinary error and declined
        // it: the native action runs and reads its own declared view (CodeRabbit review of PR #1815). The invocation records that
        // the native handler runs, so its branch rules apply (a files discover override's apply becomes a
        // discovery write), and admission judges it again before the native action writes; finalization reads the
        // same identity (Codex review round 23).
        const nativeOptions = readCliHandlerOptions(actionCommand);
        // The native action resolves its tracker from the final global options.
        admitDispatchedCommand(CLI_VERSION, { command: commandPath, args: commandArgs, options: nativeOptions, pmRoot: resolvePmRoot(process.cwd(), globalOptions.path), path: globalOptions.path });
        recordCliHandlerReadOptions(commandOptions, nativeOptions, true);
        admitCliReadOutputOptions(commandPath, commandOptions, commandArgs, typedGlobalOptions);
        setActiveCommandContext({
          command: commandPath,
          args: commandArgs,
          options: { ...commandOptions },
          global: { ...globalOptions },
          pm_root: pmRoot,
        });
        return await originalAction.apply(this, actionArgs);
      };
      actionEntry[WRAPPED_ACTION_HANDLER] = true;
    }
    for (const child of entry.commands) {
      visit(child);
    }
  };
  visit(rootProgram);
}

/* c8 ignore stop */

async function clearDynamicExtensionCommandState(params?: { rootProgram: Command; pmRoot: string; invocationArgv: string[]; settings?: PmSettings }): Promise<void> {
  activeRuntimeExtensionCommandDescriptors = new Map<string, ExtensionCommandHelpDescriptor>();
  setActiveExtensionServices({ overrides: [] });
  if (params) {
    await maybeAttachCreateUpdatePolicyHelpText(params.rootProgram, params.pmRoot, params.invocationArgv, createEmptyExtensionRegistrationRegistry(), params.settings);
  }
}

/* v8 ignore start -- dynamic help fallback variants are exercised through registration integration tests; residual legacy branches are defensive */
function attachDynamicExtensionHelp(command: Command, descriptor: ExtensionCommandHelpDescriptor | undefined, flagHelp: string | undefined, metadataHelp: string | null): void {
  if (descriptor?.flags && descriptor.flags.length > 0) {
    applyDynamicExtensionFlagOptions(command, descriptor.flags);
    const residualFlagHelp = buildResidualDynamicExtensionFlagHelp(command, descriptor.flags);
    if (residualFlagHelp) {
      command.addHelpText("after", residualFlagHelp);
    }
  } else if (flagHelp) {
    command.addHelpText("after", flagHelp);
  }
  // An extension-created node reached through an alias path is still an extension command (pm-gh1666).
  if (descriptor && isExtensionCreatedCommand(command)) {
    command.addHelpText("after", buildExtensionInheritedFlagHelp(descriptor));
  }
  if (metadataHelp) {
    command.addHelpText("after", metadataHelp);
  }
}

/* c8 ignore start */

/* v8 ignore stop */


/** Append an extension-created command's help sections in order: residual flags, inherited host flags (pm-gh1666), then metadata. */
function attachDynamicCommandHelpSections(
  command: Command,
  residualFlagHelp: string | undefined,
  descriptor: ExtensionCommandHelpDescriptor | undefined,
  metadataHelp: string | null,
): void {
  if (residualFlagHelp) {
    command.addHelpText("after", residualFlagHelp);
  }
  if (descriptor) {
    command.addHelpText("after", buildExtensionInheritedFlagHelp(descriptor));
  }
  if (metadataHelp) {
    command.addHelpText("after", metadataHelp);
  }
}

/** Apply descendant-derived visibility to every generated extension namespace. */
function applyDynamicExtensionRootHelpVisibility(
  rootProgram: Command,
  preexistingTopLevelCommands: ReadonlySet<string>,
  descriptors: ReadonlyMap<string, ExtensionCommandHelpDescriptor>,
): void {
  const tierRank = { core: 0, standard: 1, full: 2, internal: 3 } as const;
  const applyVisibility = (command: Command, pathParts: string[]): void => {
    const commandPath = pathParts.join(" ");
    const matchingDescriptors = [...descriptors.entries()].filter(([path]) => path === commandPath || path.startsWith(`${commandPath} `)).map(([, descriptor]) => descriptor);
    const tier =
      matchingDescriptors.length === 0
        ? "standard"
        : matchingDescriptors.reduce<"core" | "standard" | "full" | "internal">(
            (selected, descriptor) => (tierRank[descriptor.tier] < tierRank[selected] ? descriptor.tier : selected),
            "internal",
          );
    setPmCommandHelpVisibilityTier(command, tier);
    for (const child of command.commands) {
      applyVisibility(child, [...pathParts, child.name()]);
    }
  };
  for (const command of rootProgram.commands) {
    if (!preexistingTopLevelCommands.has(command.name())) {
      applyVisibility(command, [command.name()]);
    }
  }
}

async function registerDynamicExtensionCommandPaths(rootProgram: Command, invocationArgv: string[]): Promise<void> {
  const bootstrapGlobalOptions = parseBootstrapGlobalOptions(invocationArgv);
  const pmRoot = resolvePmRoot(process.cwd(), bootstrapGlobalOptions.path);
  if (bootstrapGlobalOptions.noExtensions) {
    await clearDynamicExtensionCommandState({
      rootProgram,
      pmRoot,
      invocationArgv,
    });
    return;
  }

  const discoverySnapshot = await loadRuntimeExtensionDiscoverySnapshot(pmRoot);
  const probe = buildBootstrapActivationProbe(invocationArgv);
  if (!discoverySnapshot) {
    await clearDynamicExtensionCommandState();
    return;
  }
  if (!discoveryNeedsActivationForProbe(discoverySnapshot.discovery, probe)) {
    await clearDynamicExtensionCommandState({
      rootProgram,
      pmRoot,
      invocationArgv,
      settings: discoverySnapshot.settings,
    });
    emitExtensionSkippedProfile(bootstrapProfileEnabled(invocationArgv), discoverySnapshot, probe);
    return;
  }

  const snapshot = await loadRuntimeExtensionSnapshot(pmRoot, probe);
  /* c8 ignore next */
  if (!snapshot) {
    await clearDynamicExtensionCommandState({
      rootProgram,
      pmRoot,
      invocationArgv,
      settings: discoverySnapshot.settings,
    });
    return;
  }
  // Ensure usage/help/error formatting overrides are available even when parse
  // errors occur before preAction hooks initialize full runtime extension state.
  setActiveExtensionServices(snapshot.services);
  activeRuntimeExtensionCommandDescriptors = new Map(snapshot.commandDescriptors);
  await maybeAttachCreateUpdatePolicyHelpText(rootProgram, pmRoot, invocationArgv, snapshot.registrations, snapshot.settings);

  const commandPaths = collectSafeExtensionCommandPaths(rootProgram, snapshot.commandHandlers, snapshot.commandDescriptors, snapshot.commandAliases, (warning) =>
    reportExtensionCommandCollision(snapshot.activationWarnings, printError, warning),
  );
  const preexistingTopLevelCommands = new Set(rootProgram.commands.map((command) => command.name()));
  const registerCommandPath = (commandPath: string): void => {
    const pathParts = commandPath.split(" ").filter((part) => part.length > 0);
    const descriptor = snapshot.commandDescriptors.get(commandPath);
    const existingCommand = findCommandByPath(rootProgram, pathParts);
    const flagHelp = snapshot.commandFlagHelp.get(commandPath);
    const metadataHelp = descriptor ? buildDynamicExtensionCommandMetadataHelp(descriptor) : null;
    if (existingCommand) {
      attachDynamicExtensionHelp(existingCommand, descriptor, flagHelp, metadataHelp);
      return;
    }

    // Empty command paths were removed above, so ensureCommandPath cannot return null.
    const dynamicCommand = ensureCommandPath(rootProgram, pathParts) as Command;
    if (descriptor?.description) {
      dynamicCommand.description(descriptor.description);
    }
    let residualDynamicFlagHelp = flagHelp;
    if (descriptor) {
      applyDynamicExtensionArguments(dynamicCommand, descriptor);
      if (descriptor.flags.length > 0) {
        applyDynamicExtensionFlagOptions(dynamicCommand, descriptor.flags);
        residualDynamicFlagHelp = buildResidualDynamicExtensionFlagHelp(dynamicCommand, descriptor.flags) ?? undefined;
      }
    }
    attachDynamicCommandHelpSections(dynamicCommand, residualDynamicFlagHelp, descriptor, metadataHelp);

    dynamicCommand
      .allowUnknownOption(true)
      .allowExcessArguments(true)
      .action(async (...actionArgs: unknown[]) => {
        const maybeCommand = actionArgs[actionArgs.length - 1];
        /* c8 ignore next */
        const command = maybeCommand instanceof Command ? maybeCommand : dynamicCommand;
        const globalOptions = getGlobalOptions(command);
        const startedAt = Date.now();
        const extensionFlagDefinitions = collectExtensionFlagDefinitionsForInvocation(snapshot.registrations, commandPath, command.args.map(String));
        const scopedOptions = extractCommandScopedOptions(command, command.args.map(String), extensionFlagDefinitions, resolveCommandRefusalListing(command, commandPath, extensionFlagDefinitions));
        const result = await runRequiredExtensionCommand(command, scopedOptions, globalOptions, extensionFlagDefinitions);
        await invalidateSearchCachesForMutation(globalOptions, result);
        // An extension-only command's page always comes from its extension handler (CodeRabbit review of PR #1869).
        recordCliDispatchedHandler(scopedOptions, false);
        printResult(result, {
          ...globalOptions,
          command: commandPath,
          commandArgs: command.args.map(String),
          commandOptions: scopedOptions,
          pmRoot,
        });
        if (globalOptions.profile) {
          printError(`profile:command=${commandPath} took_ms=${Date.now() - startedAt}`);
        }
      });
  };
  for (const commandPath of commandPaths) {
    registerCommandPath(commandPath);
  }
  applyDynamicExtensionRootHelpVisibility(rootProgram, preexistingTopLevelCommands, snapshot.commandDescriptors);
}

const CLI_VERSION = resolvePmCliVersion(import.meta.url, ["../.."]) ?? "0.0.0";

/* c8 ignore stop */

let program = createPmCliProgram(CLI_VERSION);

/** Record a resolved deprecated command spelling only for an active telemetry command. */
async function recordActiveDeprecatedAliasUsage(rootProgram: Command): Promise<void> {
  if (!activeTelemetryCommandContext) return;
  const alias = Reflect.get(rootProgram, DEPRECATED_ALIAS_INVOCATION);
  if (typeof alias === "string") await recordDeprecatedAliasUsage(alias);
}

/**
 * Prepare the item format of the typed tracker where this pm may write, and return
 * whether the tracker has to stay unchanged. Its migrations then stay pending, so they
 * block no command either. The command itself is judged when it is dispatched, by
 * what its handler receives.
 */
async function prepareTypedTracker(commandPath: string, args: readonly string[], options: Record<string, unknown>, pmRoot: string, decision: PreflightRuntimeDecision): Promise<{ trackerProtected: boolean; enforcesMigrations: boolean }> {
  const trackerProtected = protectIncompatibleTracker(CLI_VERSION, pmRoot);
  // A restore of the governed documents writes no item, and the pin would meet the very change it undoes (GH-1944).
  const restoresDocuments = ["restore", "history restore"].includes(commandPath) && args[0]?.replace(/^#/u, "") === WORKSPACE_HISTORY_ID;
  if (!trackerProtected && !restoresDocuments) await enforceItemFormatWriteGateAndPreflightMigration(commandPath, options, pmRoot, decision);
  return { trackerProtected, enforcesMigrations: decision.enforce_mandatory_migration_gate && !trackerProtected };
}

/** Skip host-owned durable preparation for structured previews using the same effective inherited options as command dispatch. */
async function runCommandPreparation<T>(actionCommand: Command, skipped: T, run: () => Promise<T>): Promise<T> {
  const commandPath = getCommandPath(actionCommand);
  if (["item mutate", "item complete"].includes(commandPath) && actionCommand.optsWithGlobals().dryRun === true) return skipped;
  return run();
}

/* c8 ignore start */

/** Start a CLI-owned span only after the SDK grants current explicit tracing permission. */
async function startActiveSentryCommandTracing(command: string, args: string[], options: Record<string, unknown>): Promise<void> {
  if (!activeTelemetryCommandContext || !await ensureSentryCommandTracing(true)) return;
  sentrySetCommandContext(command, args, options, {
    source_context: activeTelemetryCommandContext.source_context,
    source_context_source: activeTelemetryCommandContext.source_context_source,
  });
  sentryStartCommandSpan(command);
  activeSentryCommandContext = activeTelemetryCommandContext;
}

/** Re-read consent and installation identity before exporting a CLI-owned command span. */
async function finishActiveSentryCommandSpan(ok: boolean, error?: string, metadata?: Parameters<typeof sentryFinishCommandSpan>[2]): Promise<void> {
  const runtime = activeSentryCommandContext;
  if (!runtime) return;
  activeSentryCommandContext = null;
  let consent = false;
  try {
    const settings = await readSettings(runtime.global_pm_root);
    consent = settings.telemetry.enabled && settings.telemetry.installation_id === runtime.installation_id;
  } catch {
    // Unverifiable consent drops optional diagnostics without changing the action outcome.
  }
  if (await ensureSentryCommandTracing(consent)) sentryFinishCommandSpan(ok, error, metadata);
  else sentryDiscardCommandSpan();
}

/** Publish request-local read declarations before validating host output controls. */
async function loadRuntimeReadDeclarations(actionCommand: Command): Promise<Awaited<ReturnType<typeof maybeLoadRuntimeExtensions>>> {
  const snapshot = await maybeLoadRuntimeExtensions(actionCommand);
  setActiveExtensionRegistrations(snapshot?.registrations ?? null, snapshot?.pmRoot);
  // The winning command handlers too, so the first (typed) admission judges a path by the handler dispatch runs,
  // as every later pass does: an importer's or exporter's command gets its own recovery (Codex review round 23).
  setActiveExtensionCommands(snapshot?.commands ?? null);
  return snapshot;
}

/** A package answers in a shape of its own, which may lack the item, so plain output is refused before a migration, a hook or its handler runs. */
function refusePlainPackageAnswer(globalOptions: GlobalOptions, commandPath: string): void {
  if (globalOptions.plainFields !== undefined && hasActiveCommandHandler(commandPath)) throw plainOutputUnsupported(commandPath);
}

/** Judge `--output-format plain` before any step reads the options. Loaded only for it, so that other commands start as fast as before. */
async function admitPlainOutput(rootProgram: Command, actionCommand: Command, commandPath: string): Promise<void> {
  setPlainFields(rootProgram, undefined);
  if (rootProgram.opts().outputFormat === "plain") (await import("./runtime/plain-values.js")).admitPlainValues(actionCommand, commandPath);
}

/** Bind command policy and observability while keeping structured previews free of host-owned migration and consent writes. */
function attachProgramLifecycleHooks(rootProgram: Command, invocationArgv?: string[]): void {
  if (invocationArgv && isStaticExtensionInventoryInvocation(invocationArgv)) return;
  rootProgram.hook("preAction", async (_thisCommand, actionCommand) => {
    activeExtensionHookContext = null;
    activeTelemetryCommandContext = null;
    activeSentryCommandContext = null;
    clearActiveExtensionHooks();
    clearResolvedGlobalOptions(actionCommand);
    refuseOptionsTakenAbove(actionCommand);
    const commandPath = resolvePmCommandOperation(getCommandPath(actionCommand));
    await admitPlainOutput(rootProgram, actionCommand, commandPath);
    const rawGlobalOptions = actionCommand.optsWithGlobals() as Record<string, unknown>;
    const bootstrapGlobalOptions = getGlobalOptions(actionCommand);
    let commandArgs = actionCommand.args.map(String);
    // The invocation as the user typed it, before any extension override rewrites it (pm-gh1576).
    const invocationStage = { args: [...commandArgs], path: bootstrapGlobalOptions.path };
    let commandOptions = extractCommandScopedOptions(actionCommand, commandArgs);
    let globalOptions = { ...bootstrapGlobalOptions };
    const fallbackPmRoot = resolvePmRoot(process.cwd(), bootstrapGlobalOptions.path);
    const runtimeExtensions = await loadRuntimeReadDeclarations(actionCommand);
    refusePlainPackageAnswer(globalOptions, commandPath);
    admitCliReadOutputOptions(commandPath, commandOptions, actionCommand.processedArgs, rawGlobalOptions);
    forwardReadOutputIncludeModes(actionCommand, commandPath, globalOptions, commandOptions);
    // Refuse an unusable guard before the first-use consent prompt can persist its answer (Codex review round 4 of PR #1813).
    // A legacy action rewrite (extension manage --offline -> extension --manage) is judged by the typed verb (round 14).
    assertInvocationExpectHashAdmissible({ commandPath: currentInvocationLegacyActionPath() ?? commandPath, commandArgs, expectHash: bootstrapGlobalOptions.expectHash });
    await runCommandPreparation(actionCommand, undefined, () => maybeRunFirstUseTelemetryPrompt(commandPath, globalOptions));
    if (!runtimeExtensions) {
      activeExtensionHookContext = createCoreCommandHookContext({
        commandName: commandPath,
        commandArgs,
        commandOptions,
        globalOptions,
        pmRoot: fallbackPmRoot,
      });
      activeTelemetryCommandContext = await startTelemetryCommand({
        command: commandPath,
        pm_version: CLI_VERSION,
        args: commandArgs,
        options: commandOptions,
        global: globalOptions,
        pm_root: fallbackPmRoot,
      });
      await recordActiveDeprecatedAliasUsage(rootProgram);
      await startActiveSentryCommandTracing(commandPath, commandArgs, commandOptions);
      await prepareTypedTracker(commandPath, commandArgs, commandOptions, fallbackPmRoot, defaultPreflightDecision());
      await enforceMutationGuardPreflight(commandPath, commandArgs, commandOptions, globalOptions, fallbackPmRoot);
      await bindInvocationExpectedRevisions({ command: actionCommand, commandPath, commandArgs, commandOptions, expectHash: bootstrapGlobalOptions.expectHash, pmRoot: fallbackPmRoot, globalOptions });
      return;
    }

    setActiveExtensionHooks(runtimeExtensions.hooks);
    setActiveExtensionCommands(runtimeExtensions.commands);
    setActiveExtensionParsers(runtimeExtensions.parsers);
    setActiveExtensionPreflight(runtimeExtensions.preflight);
    setActiveExtensionServices(runtimeExtensions.services);
    setActiveExtensionRenderers(runtimeExtensions.renderers);
    setActiveExtensionRegistrations(runtimeExtensions.registrations, runtimeExtensions.pmRoot);

    const extensionFlagDefinitions = collectExtensionFlagDefinitionsForInvocation(runtimeExtensions.registrations, commandPath, commandArgs);
    commandOptions = extractCommandScopedOptions(actionCommand, commandArgs, extensionFlagDefinitions, resolveCommandRefusalListing(actionCommand, commandPath, extensionFlagDefinitions));
    forwardReadOutputIncludeModes(actionCommand, commandPath, globalOptions, commandOptions);
    const parserOverride = await runActiveParserOverride({
      command: commandPath,
      args: commandArgs,
      options: commandOptions,
      global: globalOptions,
      pm_root: runtimeExtensions.pmRoot,
    });
    /* c8 ignore next */
    if (globalOptions.profile && parserOverride.warnings.length > 0) {
      printError(`profile:extensions parser_warnings=${formatHookWarnings(parserOverride.warnings)}`);
    }
    commandArgs = parserOverride.context.args;
    commandOptions = parserOverride.context.options;
    // An override may add a write (fixManagedState on package manage) after admission judged the typed options, so
    // the options the handler receives are judged again (CodeRabbit review of PR #1815).
    admitCliReadOutputOptions(commandPath, commandOptions, commandArgs, rawGlobalOptions);
    copyReadOutputInvocationProvenance(actionCommand, commandOptions);
    globalOptions = parserOverride.context.global;
    const parserStage = { args: [...commandArgs], path: globalOptions.path };
    syncCommanderActionOptions(actionCommand, commandOptions);

    const preflightOverride = await runActivePreflightOverride({
      command: commandPath,
      args: commandArgs,
      options: commandOptions,
      global: globalOptions,
      pm_root: runtimeExtensions.pmRoot,
      decision: defaultPreflightDecision(),
    });
    /* c8 ignore next */
    if (globalOptions.profile && preflightOverride.warnings.length > 0) {
      printError(`profile:extensions preflight_warnings=${formatHookWarnings(preflightOverride.warnings)}`);
    }
    commandArgs = preflightOverride.context.args;
    commandOptions = preflightOverride.context.options;
    copyReadOutputInvocationProvenance(actionCommand, commandOptions);
    globalOptions = preflightOverride.context.global;
    syncCommanderActionOptions(actionCommand, commandOptions);
    // A preflight override may add a write the mutation-only gates below act on (the item_format pin), so the
    // synchronized view is judged before them (Codex review round 19 of PR #1815).
    recordCliHandlerReadOptions(commandOptions, cliDispatchHandlerOptions(actionCommand, commandPath, commandOptions));
    admitCliReadOutputOptions(commandPath, commandOptions, commandArgs, rawGlobalOptions);
    const preflightDecision = preflightOverride.decision;

    const { trackerProtected, enforcesMigrations } = await prepareTypedTracker(commandPath, commandArgs, commandOptions, runtimeExtensions.pmRoot, preflightDecision);
    await enforceMutationGuardPreflight(commandPath, commandArgs, commandOptions, globalOptions, runtimeExtensions.pmRoot);
    // Bind the user-supplied guard: an extension parser/preflight override cannot drop it from global options.
    // Overrides that rewrote the tracker or arguments refuse a guard; otherwise every view is the typed one.
    await bindInvocationExpectedRevisions({
      command: actionCommand, commandPath, commandArgs: invocationStage.args, commandOptions, expectHash: bootstrapGlobalOptions.expectHash, pmRoot: runtimeExtensions.pmRoot,
      rewritten: invocationRewritten(invocationStage, [parserStage, { args: commandArgs, path: globalOptions.path }]),
      // Recovery replays the typed tracker scope, never one an extension override substituted; output
      // controls come from the full parse, since the bootstrap parse does not read command-position --json.
      globalOptions: { ...globalOptions, path: bootstrapGlobalOptions.path, noExtensions: bootstrapGlobalOptions.noExtensions },
    });

    /* c8 ignore next */
    // The action of init can still refuse the tracker whose migrations these are; the next command runs them (pm-rjcxnk).
    const migrationWarnings = preflightDecision.run_extension_migrations && commandPath !== "init"
      ? await runCommandPreparation(actionCommand, [], () => executeRegisteredRuntimeMigrations(runtimeExtensions.registrations.migrations, runtimeExtensions.pmRoot, trackerProtected))
      : [];
    if (globalOptions.profile && migrationWarnings.length > 0) {
      printError(`profile:extensions migration_warnings=${formatHookWarnings(migrationWarnings)}`);
    }
    const migrationBlockers = collectMandatoryMigrationBlockers(runtimeExtensions.registrations.migrations);
    activeExtensionHookContext = {
      hooks: runtimeExtensions.hooks,
      commandName: commandPath,
      commandArgs,
      commandOptions: { ...commandOptions },
      globalOptions: { ...globalOptions },
      pmRoot: runtimeExtensions.pmRoot,
      profileEnabled: Boolean(globalOptions.profile),
      migrationBlockers,
    };
    setActiveCommandResult(undefined);
    setActiveCommandContext({
      command: commandPath,
      args: commandArgs,
      options: { ...commandOptions },
      global: { ...globalOptions },
      pm_root: runtimeExtensions.pmRoot,
    });
    activeTelemetryCommandContext = await startTelemetryCommand({
      command: commandPath,
      pm_version: CLI_VERSION,
      args: commandArgs,
      options: commandOptions,
      global: globalOptions,
      pm_root: runtimeExtensions.pmRoot,
    });
    await recordActiveDeprecatedAliasUsage(rootProgram);
    await startActiveSentryCommandTracing(commandPath, commandArgs, commandOptions);

    const hookWarnings = await runBeforeCommandHooks(runtimeExtensions.hooks, {
      command: commandPath,
      args: commandArgs,
      options: { ...commandOptions },
      global: { ...globalOptions },
      pm_root: runtimeExtensions.pmRoot,
    });
    /* c8 ignore next */
    if (globalOptions.profile && hookWarnings.length > 0) {
      printError(`profile:extensions hook_warnings=${formatHookWarnings(hookWarnings)}`);
    }
    /* c8 ignore next */
    if (enforcesMigrations) {
      enforceMandatoryMigrationWriteGate(commandPath, commandOptions, migrationBlockers);
    }
  });
  /* c8 ignore stop */

  rootProgram.hook("postAction", async () => {
    const outcome = buildPostActionTelemetryOutcome();
    await finishActiveSentryCommandSpan(outcome.ok, outcome.error, {
      error_code: outcome.error_code,
      error_category: outcome.error_category,
      exit_code: outcome.exit_code,
      command_resolution: outcome.command_resolution,
      resolution_stage: outcome.resolution_stage,
    });
    await runAndClearAfterCommandHooks(outcome);
    await sentryFlush();
  });
}

attachProgramLifecycleHooks(program);

const IDEMPOTENT_TOP_LEVEL_REGISTRATION = Symbol("pmCliIdempotentTopLevelRegistration");

/**
 * The root `program` is a module-level singleton. Any path that enters
 * `runPmCli` a second time in the same process (an embedding host, a long-lived
 * plugin runtime, or a retry) re-runs core command registration against it, and
 * Commander throws `cannot add command 'X' as already have command 'X'` on the
 * second pass. That is a raw `Error` (not a `CommandError`), so it escapes the
 * Sentry release-gate CLI-error allowlist and can silently block the daily
 * auto-release (Sentry PM-CLI-1R / pm-zyez — the fragility class pm-nb08 warns
 * about).
 *
 * Make top-level registration idempotent: a duplicate `program.command(name)`
 * returns a throwaway `Command`, so its chained `.argument()/.option()/.action()`
 * builders apply harmlessly while the already-wired original command is
 * preserved. The guard is installed once per program (Symbol flag) and only
 * short-circuits exact duplicates — every first-time registration still flows
 * through Commander untouched.
 */
function ensureIdempotentTopLevelCommandRegistration(rootProgram: Command): void {
  const guarded = rootProgram as Command & {
    [IDEMPOTENT_TOP_LEVEL_REGISTRATION]?: true;
  };
  if (guarded[IDEMPOTENT_TOP_LEVEL_REGISTRATION]) {
    return;
  }
  guarded[IDEMPOTENT_TOP_LEVEL_REGISTRATION] = true;
  const registerOriginalCommand = rootProgram.command.bind(rootProgram) as (nameAndArgs: string, ...rest: unknown[]) => Command;
  rootProgram.command = ((nameAndArgs: string, ...rest: unknown[]): Command => {
    const commandName = nameAndArgs.split(/\s+/u)[0];
    // Match Commander's own dedup, which collides on an existing command's name
    // OR any of its aliases, so a re-entrant registration can never reach the
    // raw "cannot add command" throw.
    if (rootProgram.commands.some((existing) => existing.name() === commandName || existing.aliases().includes(commandName))) {
      return new Command(commandName);
    }
    return registerOriginalCommand(nameAndArgs, ...rest);
  }) as typeof rootProgram.command;
}

async function registerCoreCommandFamilies(rootProgram: Command, selection: CoreCommandRegistrationSelection): Promise<void> {
  ensureIdempotentTopLevelCommandRegistration(rootProgram);
  if (selection.setup) {
    const { registerSetupCommands } = await loadSetupRegistrationModule();
    registerSetupCommands(rootProgram);
  }
  if (selection.listQuery) {
    const { registerListQueryCommands } = await loadListQueryRegistrationModule();
    const commandFilter =
      typeof selection.targetCommandName === "string" && LIST_QUERY_COMMAND_NAMES.has(selection.targetCommandName) ? new Set([selection.targetCommandName]) : undefined;
    registerListQueryCommands(rootProgram, commandFilter ? { commandFilter } : undefined);
  }
  if (selection.mutation) {
    const { registerMutationCommands } = await loadMutationRegistrationModule();
    registerMutationCommands(rootProgram, {
      targetCommandName: selection.targetCommandName,
    });
  }
  if (selection.operation) {
    const { registerOperationCommands } = await loadOperationRegistrationModule();
    registerOperationCommands(rootProgram);
  }
}

type TelemetryCommandErrorEmitter = (params: {
  command: string;
  errorCode: string;
  errorMessage: string;
  exitCode: number;
  options: Record<string, unknown>;
  resolutionStage: TelemetryResolutionStage;
}) => Promise<{
  errorCategory: TelemetryErrorCategory;
  commandResolution: TelemetryCommandResolution;
}>;

interface RunPmCliErrorContext {
  error: unknown;
  /** Credential-free tokens for every guidance builder (pm-nhauur). */
  invocationArgv: string[];
  /** The caller's own tokens, for resolvers that read options such as the tracker path; they redact what they echo. */
  rawInvocationArgv?: string[];
  bootstrapGlobal: GlobalOptions;
  jsonErrors: boolean;
  bootstrapPmRoot: string;
  attemptedCommand: string;
  emitTelemetryCommandError: TelemetryCommandErrorEmitter;
}

/** Usage resolvers read options from the caller's own tokens and redact what they echo; older callers supply only one argv. */
function usageResolverArgv(context: RunPmCliErrorContext): string[] {
  return context.rawInvocationArgv ?? context.invocationArgv;
}

function createTelemetryCommandErrorEmitter(params: { invocationArgv: string[]; bootstrapGlobal: GlobalOptions; bootstrapPmRoot: string }): TelemetryCommandErrorEmitter {
  return async (event) => {
    const errorCategory = resolveTelemetryErrorCategory(event.errorCode, event.exitCode);
    const commandResolution = deriveTelemetryCommandResolution({
      ok: false,
      errorCode: event.errorCode,
      errorCategory,
    });
    await emitTelemetryErrorEvent({
      command: event.command,
      args: params.invocationArgv,
      options: event.options,
      global: params.bootstrapGlobal,
      pm_version: CLI_VERSION,
      pm_root: params.bootstrapPmRoot,
      error_code: event.errorCode,
      error_message: event.errorMessage,
      exit_code: event.exitCode,
      error_category: errorCategory,
      command_resolution: commandResolution,
      resolution_stage: event.resolutionStage,
    });
    return {
      errorCategory,
      commandResolution,
    };
  };
}

async function prepareExtensionServicesForRunPmCliError(params: { invocationArgv: string[]; bootstrapGlobal: GlobalOptions; bootstrapPmRoot: string }): Promise<void> {
  if (params.bootstrapGlobal.noExtensions || isStaticExtensionInventoryInvocation(params.invocationArgv)) {
    return;
  }
  const bootstrapProbe = buildBootstrapActivationProbe(params.invocationArgv);
  const discoverySnapshot = await loadRuntimeExtensionDiscoverySnapshot(params.bootstrapPmRoot);
  if (discoverySnapshot && discoveryNeedsActivationForProbe(discoverySnapshot.discovery, bootstrapProbe)) {
    const bootstrapSnapshot = await loadRuntimeExtensionSnapshot(params.bootstrapPmRoot, bootstrapProbe);
    setRecoveredExtensionServices(bootstrapSnapshot);
    return;
  }
  if (discoverySnapshot) {
    emitExtensionSkippedProfile(bootstrapProfileEnabled(params.invocationArgv), discoverySnapshot, bootstrapProbe);
  }
  setActiveExtensionServices({ overrides: [] });
}

function setRecoveredExtensionServices(bootstrapSnapshot: Pick<RuntimeExtensionSnapshot, "services"> | null): void {
  if (!bootstrapSnapshot) {
    setActiveExtensionServices({ overrides: [] });
    return;
  }
  setActiveExtensionServices(bootstrapSnapshot.services);
}

async function finishRunPmCliFailure(params: {
  errorMessage: string;
  exitCode: number;
  classificationCode: string;
  errorCategory: TelemetryErrorCategory;
  commandResolution: TelemetryCommandResolution;
  resolutionStage: TelemetryResolutionStage;
}): Promise<void> {
  await finishActiveSentryCommandSpan(false, params.errorMessage, {
    error_code: params.classificationCode,
    error_category: params.errorCategory,
    exit_code: params.exitCode,
    command_resolution: params.commandResolution,
    resolution_stage: params.resolutionStage,
  });
  await runAndClearAfterCommandHooks({
    ok: false,
    error: params.errorMessage,
    exit_code: params.exitCode,
    error_code: params.classificationCode,
    error_category: params.errorCategory,
    command_resolution: params.commandResolution,
    resolution_stage: params.resolutionStage,
  });
}

async function finishRunPmCliSuccessParse(): Promise<void> {
  await finishActiveSentryCommandSpan(true, undefined, {
    exit_code: EXIT_CODE.SUCCESS,
    command_resolution: "success",
    resolution_stage: "parse",
  });
  await runAndClearAfterCommandHooks({
    ok: true,
    exit_code: EXIT_CODE.SUCCESS,
    command_resolution: "success",
    resolution_stage: "parse",
  });
  process.exitCode = EXIT_CODE.SUCCESS;
}

async function handleRunPmCliKnownError(context: RunPmCliErrorContext, numericExitCode: number | undefined): Promise<boolean> {
  const hasExplicitExitCode = typeof numericExitCode === "number" && Number.isFinite(numericExitCode);
  if (!(context.error instanceof PmCliError) && (isCommanderError(context.error) || !hasExplicitExitCode)) {
    return false;
  }
  // Producers may echo the raw invocation, so URL credentials are removed here from every printed or reported field.
  const errorMessage = redactUrlCredentialsInText(describeUnknownError(context.error));
  const exitCode = context.error instanceof PmCliError ? context.error.exitCode : normalizeThrownExitCode(numericExitCode as number);
  const rawContext = context.error instanceof PmCliError || isPmCliExpectedError(context.error) ? context.error.context : undefined;
  // The formatters redact their guidance before rendering, so the context only needs credential-free argv.
  const enrichedContext = buildPmCliRecoveryContext(rawContext, context.invocationArgv, errorMessage);
  const classification = classifyPmCliError(errorMessage, enrichedContext);
  const jsonErrorPayload = attachPreflightWarnings(context.bootstrapGlobal.lean
    ? projectLeanErrorEnvelope(formatPmCliErrorForJson(errorMessage, exitCode, enrichedContext))
    : formatPmCliErrorForJson(errorMessage, exitCode, enrichedContext));
  const renderedError = context.jsonErrors
    ? JSON.stringify(
        context.bootstrapGlobal.tokenAccounting ? attachOutputTokenAccounting(jsonErrorPayload, (value) => `${JSON.stringify(value, null, 2)}\n`) : jsonErrorPayload,
        null,
        2,
      )
    : formatPmCliErrorForDisplay(errorMessage, enrichedContext, { lean: context.bootstrapGlobal.lean === true });
  if (context.jsonErrors) writeStderr(`${renderedError}\n`);
  else printError(renderedError);
  const { errorCategory, commandResolution } = await context.emitTelemetryCommandError({
    command: context.attemptedCommand,
    errorCode: classification.code,
    errorMessage: classification.detail,
    exitCode,
    options: {
      bootstrap_global_options: context.bootstrapGlobal,
    },
    resolutionStage: "execute",
  });
  const loggedHandledErrorToSentry = await maybeLogHandledCliErrorToSentry({
    command: context.attemptedCommand,
    error_code: classification.code,
    error_category: errorCategory,
    exit_code: exitCode,
    error_message: classification.detail,
    command_resolution: commandResolution,
    resolution_stage: "execute",
    source_context: activeTelemetryCommandContext?.source_context,
  }, context.bootstrapGlobal);
  await finishRunPmCliFailure({
    errorMessage,
    exitCode,
    classificationCode: classification.code,
    errorCategory,
    commandResolution,
    resolutionStage: "execute",
  });
  if (loggedHandledErrorToSentry) {
    sentryCaptureCliError(wrapThrownErrorForSentry(context.error, errorMessage));
    await sentryFlush(HANDLED_ERROR_SENTRY_FLUSH_TIMEOUT_MS);
  }
  process.exitCode = exitCode;
  return true;
}

/** Classify failed help requests by semantic operation so optional package recovery and error telemetry retain the attempted command. */
async function handleUnknownHelpCommandError(context: RunPmCliErrorContext, code: string | undefined): Promise<void> {
  const unknownPath = parseBootstrapHelpRequest(context.invocationArgv).commandPathTokens.join(" ") || resolveUnknownCommanderToken(context.invocationArgv);
  const unknownToken = resolvePmCommandOperation(unknownPath);
  const unknownMessage = `unknown command '${unknownPath}'`;
  const pmRoot = resolvePmRoot(process.cwd(), context.bootstrapGlobal.path);
  const recoveryCommandDescriptors = context.bootstrapGlobal.noExtensions
    ? activeRuntimeExtensionCommandDescriptors
    : await loadRuntimeExtensionCommandDescriptorsForRecovery(pmRoot);
  const recoveryProbe = buildBootstrapActivationProbe(context.invocationArgv);
  const failedExtensions = context.bootstrapGlobal.noExtensions
    ? []
    : await loadExtensionRecoveryFailures(pmRoot, {}, collectActivationCommandCandidates(recoveryProbe));
  const usageContext = await resolveCommanderUsageContext({ message: unknownMessage }, program, recoveryCommandDescriptors, { failedExtensions }, usageResolverArgv(context));
  const classification = classifyCommanderError(usageContext.message, usageContext.commandName, usageContext.allowedTypes, {
    unknownCommandExamples: usageContext.unknownCommandExamples,
    unknownCommandNextSteps: usageContext.unknownCommandNextSteps,
    attemptedCommand: usageContext.attemptedCommand,
    normalizedInvocationArgs: usageContext.normalizedInvocationArgs,
    providedOptionFlags: usageContext.providedOptionFlags,
    unknownOptionSuggestions: usageContext.unknownOptionSuggestions,
    suggestedRetryCommand: usageContext.suggestedRetryCommand,
    failedExtensions,
  });
  const { errorCategory, commandResolution } = await context.emitTelemetryCommandError({
    command: unknownToken,
    errorCode: classification.code,
    errorMessage: classification.detail,
    exitCode: EXIT_CODE.USAGE,
    options: {
      bootstrap_global_options: context.bootstrapGlobal,
      commander_code: code ?? "commander.helpDisplayed",
    },
    resolutionStage: "parse",
  });
  const loggedHandledErrorToSentry = await maybeLogHandledCliErrorToSentry({
    command: unknownToken,
    error_code: classification.code,
    error_category: errorCategory,
    exit_code: EXIT_CODE.USAGE,
    error_message: classification.detail,
    command_resolution: commandResolution,
    resolution_stage: "parse",
  }, context.bootstrapGlobal);
  const baseRenderedUsage = context.jsonErrors
    ? await formatCommanderUsageJson({ message: unknownMessage }, program, recoveryCommandDescriptors, context.bootstrapGlobal.lean === true, { failedExtensions }, usageResolverArgv(context))
    : await formatCommanderUsageMessage({ message: unknownMessage }, program, recoveryCommandDescriptors, { failedExtensions }, usageResolverArgv(context));
  const renderedUsage = appendCommanderExtensionFailures(baseRenderedUsage, context.jsonErrors, failedExtensions);
  await finishRunPmCliFailure({
    errorMessage: unknownMessage,
    exitCode: EXIT_CODE.USAGE,
    classificationCode: classification.code,
    errorCategory,
    commandResolution,
    resolutionStage: "parse",
  });
  if (context.jsonErrors) writeStderr(`${attachSerializedPreflightWarnings(renderedUsage)}\n`);
  else printError(renderedUsage);
  if (loggedHandledErrorToSentry) {
    await sentryFlush(HANDLED_ERROR_SENTRY_FLUSH_TIMEOUT_MS);
  }
  process.exitCode = EXIT_CODE.USAGE;
}

async function handleRunPmCliHelpDisplayError(context: RunPmCliErrorContext, code: string | undefined, rawMessage: string): Promise<boolean> {
  const isHelpDisplayCode = code === "commander.helpDisplayed" || code === "commander.help" || code === "commander.helpCommand";
  if (!isHelpDisplayCode && !rawMessage.includes("(outputHelp)")) {
    return false;
  }
  const helpRequest = parseBootstrapHelpRequest(context.invocationArgv);
  if (helpRequest.requested && !isKnownHelpCommandPath(program, helpRequest.commandPathTokens)) {
    await handleUnknownHelpCommandError(context, code);
    return true;
  }
  await finishRunPmCliSuccessParse();
  return true;
}

async function handleRunPmCliCommanderUsageError(context: RunPmCliErrorContext, code: string): Promise<void> {
  const usageContext = await resolveCommanderUsageContext(context.error, program, activeRuntimeExtensionCommandDescriptors, {}, usageResolverArgv(context));
  const classification = classifyCommanderError(usageContext.message, usageContext.commandName, usageContext.allowedTypes, {
    unknownCommandExamples: usageContext.unknownCommandExamples,
    unknownCommandNextSteps: usageContext.unknownCommandNextSteps,
    attemptedCommand: usageContext.attemptedCommand,
    normalizedInvocationArgs: usageContext.normalizedInvocationArgs,
    providedOptionFlags: usageContext.providedOptionFlags,
    unknownOptionSuggestions: usageContext.unknownOptionSuggestions,
    suggestedRetryCommand: usageContext.suggestedRetryCommand,
  });
  const { errorCategory, commandResolution } = await context.emitTelemetryCommandError({
    command: context.attemptedCommand,
    errorCode: classification.code,
    errorMessage: classification.detail,
    exitCode: EXIT_CODE.USAGE,
    options: {
      bootstrap_global_options: context.bootstrapGlobal,
      commander_code: code,
    },
    resolutionStage: "parse",
  });
  const loggedHandledErrorToSentry = await maybeLogHandledCliErrorToSentry({
    command: context.attemptedCommand,
    error_code: classification.code,
    error_category: errorCategory,
    exit_code: EXIT_CODE.USAGE,
    error_message: classification.detail,
    command_resolution: commandResolution,
    resolution_stage: "parse",
    source_context: activeTelemetryCommandContext?.source_context,
  }, context.bootstrapGlobal);
  const baseRenderedUsage = context.jsonErrors
    ? await formatCommanderUsageJson(context.error, program, activeRuntimeExtensionCommandDescriptors, context.bootstrapGlobal.lean === true, {}, usageResolverArgv(context))
    : await formatCommanderUsageMessage(context.error, program, activeRuntimeExtensionCommandDescriptors, {}, usageResolverArgv(context));
  const recoveryFailures = await loadUnknownCommandRecoveryFailures(
    classification.code,
    context.bootstrapPmRoot,
    {},
    collectActivationCommandCandidates(buildBootstrapActivationProbe(context.invocationArgv)),
  );
  const renderedUsage = appendCommanderExtensionFailures(baseRenderedUsage, context.jsonErrors, recoveryFailures);
  await finishRunPmCliFailure({
    errorMessage: usageContext.message,
    exitCode: EXIT_CODE.USAGE,
    classificationCode: classification.code,
    errorCategory,
    commandResolution,
    resolutionStage: "parse",
  });
  if (context.jsonErrors) writeStderr(`${attachSerializedPreflightWarnings(renderedUsage)}\n`);
  else printError(renderedUsage);
  if (loggedHandledErrorToSentry) {
    await sentryFlush(HANDLED_ERROR_SENTRY_FLUSH_TIMEOUT_MS);
  }
  process.exitCode = EXIT_CODE.USAGE;
}

function shouldHandleRunPmCliCommanderError(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string" && (code === "commander.version" || code.startsWith("commander."))) {
    return true;
  }
  const rawMessage = String((error as { message?: unknown }).message ?? "");
  return rawMessage.includes("(outputHelp)");
}

async function handleRunPmCliCommanderError(context: RunPmCliErrorContext): Promise<void> {
  const code = (context.error as { code?: string }).code;
  const rawMessage = String((context.error as { message?: unknown }).message ?? "");
  if (await handleRunPmCliHelpDisplayError(context, code, rawMessage)) {
    return;
  }
  if (code === "commander.version") {
    await finishRunPmCliSuccessParse();
    return;
  }
  await handleRunPmCliCommanderUsageError(context, code as string);
}

async function handleRunPmCliError(failure: { error: unknown; invocationArgv: string[] }): Promise<void> {
  const params = { ...failure, error: translateUnhandledHostFault(failure.error) };
  const bootstrapGlobal = parseBootstrapGlobalOptions(params.invocationArgv);
  const bootstrapPmRoot = resolvePmRoot(process.cwd(), bootstrapGlobal.path);
  // Every refusal builder, and the telemetry taxonomy of an unknown command, derive from credential-free tokens (pm-nhauur).
  const safeInvocationArgv = redactRefusalArgv(params.invocationArgv);
  const context: RunPmCliErrorContext = {
    error: params.error,
    invocationArgv: safeInvocationArgv,
    rawInvocationArgv: params.invocationArgv,
    bootstrapGlobal,
    jsonErrors: bootstrapGlobal.json,
    bootstrapPmRoot,
    attemptedCommand: parseBootstrapCommandName(safeInvocationArgv) ?? "<unknown>",
    emitTelemetryCommandError: createTelemetryCommandErrorEmitter({
      invocationArgv: safeInvocationArgv,
      bootstrapGlobal,
      bootstrapPmRoot,
    }),
  };
  await prepareExtensionServicesForRunPmCliError({
    invocationArgv: params.invocationArgv,
    bootstrapGlobal,
    bootstrapPmRoot,
  });
  if (await handleRunPmCliKnownError(context, readThrownExitCode(params.error))) {
    return;
  }
  if (shouldHandleRunPmCliCommanderError(params.error)) {
    await handleRunPmCliCommanderError(context);
    return;
  }
  await handleGenericRunPmCliError({
    error: params.error,
    attemptedCommand: context.attemptedCommand,
    bootstrapGlobal,
    emitTelemetryCommandError: context.emitTelemetryCommandError,
  });
}

/** Reject unavailable package namespaces before variadic parents consume their names as operands. */
function assertRequestedNamespaceAvailable(program: Command, invocationArgv: string[], helpRequest: ReturnType<typeof parseBootstrapHelpRequest>): void {
  const tokens = helpRequest.requested ? helpRequest.commandPathTokens : stripGlobalBootstrapTokens(invocationArgv);
  const requestedNamespace = findPmNamespacedCommand(tokens);
  if (requestedNamespace && !findCommandByPath(program, [...requestedNamespace.canonical_argv])) {
    throw new CommanderError(EXIT_CODE.USAGE, "commander.unknownCommand", `unknown command '${requestedNamespace.alias}'`);
  }
}

/** Resolve the longest declared deprecated spelling from the original command tokens. */
function captureInvokedDeprecatedAlias(rootProgram: Command, rawArgv: string[]): void {
  let commandIndex = findBootstrapCommandTokenIndex(rawArgv);
  if (commandIndex === undefined) return;
  if (["pm", "pm-cli"].includes(rawArgv[commandIndex]?.trim().toLowerCase())) {
    const offset = findBootstrapCommandTokenIndex(rawArgv.slice(commandIndex + 1));
    if (offset === undefined) return;
    commandIndex += offset + 1;
  }
  const candidates = COMMAND_ALIASES_BY_FIRST_TOKEN.get(rawArgv[commandIndex]);
  const tokens = rawArgv.slice(commandIndex).filter((token) => !["--global", "--project", "--local"].includes(token));
  const resolved = candidates?.find((contract) => contract.alias.split(" ").every((token, index) => tokens[index] === token));
  if (resolved?.lifecycle === "deprecated") Reflect.set(rootProgram, DEPRECATED_ALIAS_INVOCATION, resolved.alias);
}

/** Build Commander's process prefix without mutating an embedding host's argument array. */
function buildInvocationProcessArgv(invocationArgv: string[]): string[] {
  return [process.argv[0], process.argv[1] ?? "pm", ...invocationArgv];
}

/** Dispatch one fresh CLI invocation with deterministic process state and tracker-scoped attribution. */
async function runPmCliInReproducibleContext(rawArgv: string[], settingsPolicy: { configurationOnly: boolean }): Promise<void> {
  program = createPmCliProgram(CLI_VERSION);
  program.hook("preAction", (_thisCommand, actionCommand) => {
    settingsPolicy.configurationOnly = ["item mutate", "item complete"].includes(getCommandPath(actionCommand)) && actionCommand.optsWithGlobals().dryRun === true;
  });
  attachProgramLifecycleHooks(program, rawArgv);
  // The runtime-extension snapshot caches dedupe discovery work within a
  // single invocation only. Reset them on entry so long-lived embeddings
  // (in-process test runners, future SDK hosts) observe the same fresh
  // extension state a one-shot `pm` process would — e.g. an extension
  // installed by the previous invocation must be visible to this one.
  runtimeExtensionSnapshotCache = null;
  runtimeExtensionDiscoverySnapshotCache = null;
  activeRuntimeExtensionCommandDescriptors = new Map<string, ExtensionCommandHelpDescriptor>();
  resetActiveExtensionRuntimeState();
  let invocationArgv = [...rawArgv];
  let restorePmAuthor: (() => void) | undefined;
  let restorePagerPolicy: (() => void) | undefined;
  try {
    const bootstrapInvocation = normalizeBootstrapInvocation(rawArgv);
    invocationArgv = bootstrapInvocation.argv;
    recordInvocationPromotions(bootstrapInvocation.trace);
    recordInvocationLegacyAction(bootstrapInvocation.trace);
    captureInvokedDeprecatedAlias(program, rawArgv);
    const invocationProcessArgv = buildInvocationProcessArgv(invocationArgv);
    const isBareInvocation = invocationArgv.length === 0;
    const bootstrapGlobal = parseBootstrapGlobalOptions(invocationArgv);
    if (bootstrapGlobal.authorMissingValue) {
      throw new PmCliError("--author requires a non-empty value.", EXIT_CODE.USAGE, {
        code: "missing_required_argument",
        nextSteps: ["Pass an explicit author identifier with --author <id>."],
      });
    }
    restorePmAuthor = applyInvocationAuthorOverride(bootstrapGlobal.author);
    enforceExplicitRetryForFlagTypos(bootstrapInvocation, rawArgv);
    restorePagerPolicy = applyBootstrapPagerPolicy(invocationArgv);
    const registrationSelection = resolveCoreCommandRegistrationSelection(invocationArgv);
    await registerCoreCommandFamilies(program, registrationSelection);
    installCommandNamespaces(program, true);
    const registerDynamicCommands = shouldRegisterDynamicExtensionPaths(program, invocationArgv);
    if (registerDynamicCommands) {
      await registerDynamicExtensionCommandPaths(program, invocationArgv);
    } else {
      activeRuntimeExtensionCommandDescriptors = new Map<string, ExtensionCommandHelpDescriptor>();
      setActiveExtensionServices({ overrides: [] });
    }
    if (shouldRegisterRuntimeSchemaFlags(invocationArgv)) {
      await registerRuntimeSchemaFieldFlags(program, invocationArgv);
    }
    installCommandNamespaces(program);
    const helpRequest = parseBootstrapHelpRequest(invocationArgv);
    assertRequestedNamespaceAvailable(program, invocationArgv, helpRequest);
    if (shouldAttachRichHelpTextForInvocation(invocationArgv)) {
      attachRichHelpText(program, invocationArgv);
    }
    wrapProgramActionsForExtensionHandlers(program);
    const recoveryHelpDescriptors = await resolveHelpRecoveryDescriptors(helpRequest, bootstrapGlobal);
    const renderedBootstrapJsonHelp = await maybeRenderBootstrapJsonHelp(program, invocationArgv, recoveryHelpDescriptors, rawArgv);
    if (renderedBootstrapJsonHelp) {
      return;
    }
    if (helpRequest.requested && !isKnownHelpCommandPath(program, helpRequest.commandPathTokens)) {
      throw new CommanderError(EXIT_CODE.USAGE, "commander.helpDisplayed", "(outputHelp)");
    }
    if (
      isBareInvocation ||
      (isFullHelpDiscovery(invocationArgv) &&
        parseBootstrapCommandName(invocationArgv) === undefined)
    ) {
      program.outputHelp();
      return;
    }
    if (isStaticExtensionInventoryInvocation(invocationArgv)) {
      await program.parseAsync(invocationProcessArgv);
      return;
    }
    const invocationPmRoot = resolvePmRoot(process.cwd(), bootstrapGlobal.path);
    const invocationSettings = await readSettings(invocationPmRoot);
    const intentSnapshot = await loadContextIntentSnapshotForInvocation(
      invocationArgv,
      invocationPmRoot,
      bootstrapGlobal.noExtensions,
      loadRuntimeExtensionSnapshot,
    );
    await parseWithInvocationRevisionScope((parse) =>
      runWithDiscoveredContextIntentContracts(
        {
          pmRoot: invocationPmRoot,
          packages: intentSnapshot?.contextIntentPackages,
        },
        () =>
          runWithHarnessDetectionSignals(
            { env: { ...process.env, PM_PATH: invocationPmRoot }, argv: invocationProcessArgv, cwd: process.cwd() },
            () => runWithWorkspaceHarnessSignalDescriptors(invocationSettings.agent_identity!.harness_signals, () => parse(() => program.parseAsync(invocationProcessArgv)), {
              probesEnabled: invocationSettings.agent_identity?.probes_enabled,
            }),
          ),
      ),
    );
  } catch (error: unknown) {
    await handleRunPmCliError({ error, invocationArgv });
  } finally {
    restorePagerPolicy?.();
    restorePmAuthor?.();
  }
}

/** Implements run pm cli for the public runtime surface of this module. */
export async function runPmCli(rawArgv: string[] = process.argv.slice(2)): Promise<void> {
  let invocationArgv = rawArgv;
  try { invocationArgv = normalizeBootstrapInvocation(rawArgv).argv; }
  catch { /* Report normalization failures through the normal invocation path inside the selected settings scope. */ }
  // Every sanitizer (refusals, telemetry, Sentry) removes this invocation's URL userinfo, whatever word layout echoes it.
  await runWithUrlCredentialInvocation([...rawArgv, ...invocationArgv], () => runWithTrackerProtection(() => runPmCliInvocation(rawArgv, invocationArgv)));
}

async function runPmCliInvocation(rawArgv: string[], invocationArgv: string[]): Promise<void> {
  const preview = resolveStructuredMutationPreviewInvocation(invocationArgv);
  const settingsPolicy = { configurationOnly: preview !== undefined };
  const isConfigurationOnly = (): boolean => settingsPolicy.configurationOnly;
  /** Keep bootstrap, execution and error cleanup within the selected settings policy. */
  const runInvocation = (): Promise<void> => runWithPreflightWarnings(parseBootstrapGlobalOptions(invocationArgv).json, async () => {
    try {
      await runWithReproducibleProcessEnvironment(process.env, () => runPmCliInReproducibleContext(rawArgv, settingsPolicy));
    } catch (error: unknown) {
      await handleRunPmCliError({ error, invocationArgv: [...rawArgv] });
    }
  });
  if (preview !== undefined) {
    const bootstrapRoot = resolvePmRoot(process.cwd(), parseBootstrapGlobalOptions(invocationArgv).path);
    const actionRoot = resolvePmRoot(process.cwd(), preview.path);
    const globalRoot = resolveGlobalPmRoot(process.cwd());
    await runWithConfigurationOnlySettings(bootstrapRoot, () =>
      runWithConfigurationOnlySettings(actionRoot, () =>
        runWithConfigurationOnlySettings(globalRoot, runInvocation, isConfigurationOnly),
        isConfigurationOnly,
      ),
      isConfigurationOnly,
    );
  } else {
    await runInvocation();
  }
}

/** Public contract for test only, shared by SDK and presentation-layer consumers. */
export const _testOnly = {
  activationCommandMatchesProbe,
  applyDynamicExtensionRootHelpVisibility,
  bootstrapProfileEnabled,
  buildBootstrapActivationProbe,
  buildPostActionTelemetryOutcome,
  buildPmCliRecoveryContext,
  buildRuntimeExtensionDiscoverySnapshotCacheKey,
  buildRuntimeExtensionActivationScope,
  buildRuntimeExtensionSnapshotCacheKey,
  buildRuntimeExtensionFilterForProbe,
  addRuntimeFieldOption,
  collectActivationCommandCandidates,
  collectExtensionFlagDefinitionsForCommand,
  collectExtensionFlagDefinitionsForInvocation,
  collectLeadingCommandArgs,
  collectParsedActivationCommandArgs,
  collectRuntimeFieldLooseFlagDefinitionsForCommand,
  commandHasOption,
  commandPathNeedsSearchExtensions,
  commandPathNeedsTemplateExtensions,
  describeUnknownError,
  defaultPreflightDecision,
  discoveryNeedsActivationForProbe,
  emitExtensionProfile,
  emitExtensionSkippedProfile,
  emitSettingsReadWarnings,
  ensureIdempotentTopLevelCommandRegistration,
  enforceExplicitRetryForFlagTypos,
  envFlagEnabled,
  executeRegisteredRuntimeMigrations,
  extractCommandScopedOptions,
  extensionActivationCommands,
  extensionCapabilities,
  extensionNeedsActivationForProbe,
  extensionProvidesTemplatesRuntime,
  hasAnyCapability,
  hasGlobalExtensionContributions,
  handleGenericRunPmCliError,
  handleRunPmCliCommanderError,
  handleRunPmCliError,
  handleRunPmCliHelpDisplayError,
  handleRunPmCliKnownError,
  handleRunPmCliCommanderUsageError,
  handleUnknownHelpCommandError,
  inferMissingFieldsFromErrorMessage,
  inferPostActionErrorCode,
  inferPostActionFailureMessage,
  invocationRequestsVersion,
  isCommanderError,
  loadRuntimeExtensionCommandDescriptorsForRecovery,
  loadRuntimeExtensionDiscoverySnapshot,
  loadRuntimeExtensionSnapshot,
  maybeLoadRuntimeExtensions,
  maybeAttachCreateUpdatePolicyHelpText,
  maybeLogHandledCliErrorToSentry,
  matchesStaticExtensionCommand,
  normalizeTelemetryCommandResolution,
  normalizeTelemetryErrorCategory,
  normalizeTelemetryResolutionStage,
  normalizeThrownExitCode,
  probeUsesAnyFlag,
  prepareExtensionServicesForRunPmCliError,
  readRecordBoolean,
  readRecordNumber,
  readRecordString,
  recordCliReadOutputInvocationProvenance,
  registerDynamicExtensionCommandPaths,
  registerRuntimeSchemaFieldFlags,
  resolveCoreCommandRegistrationSelection,
  resolveStaticExtensionActivationDecision,
  resolveUnknownHelpToken: resolveUnknownCommanderToken,
  readThrownExitCode,
  runAndClearAfterCommandHooks,
  runRequiredExtensionCommand,
  shouldAttachRichHelpTextForInvocation,
  shouldLogHandledErrorToSentry,
  shouldRegisterDynamicExtensionPaths,
  shouldRegisterRuntimeSchemaFlags,
  shouldHandleRunPmCliCommanderError,
  setActiveExtensionHookContextForTest,
  setActiveRuntimeExtensionCommandDescriptorsForTest,
  setRecoveredExtensionServices,
  toLooseFieldDefinitionType,
  isImporterOrExporterCommandPath,
  validateDynamicExtensionCommandInvocation,
  wrapProgramActionsForExtensionHandlers,
  wrapThrownErrorForSentry,
};
