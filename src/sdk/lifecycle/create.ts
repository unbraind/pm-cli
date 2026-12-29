/**
 * @module sdk/lifecycle/create
 *
 * Implements the pm create command surface and its agent-facing runtime behavior.
 */
import { settleCreateStatus, withSettledStatus } from "./requested-status.js";
import { assertInitializedTracker } from "../environment/tracker-preflight.js";
import { createExtensionCommandError } from "../error-runtime.js";
import { isLiteralMutationInput, mutationInputAudience, mutationOptionLabel, type MutationInputAudience } from "../../core/item/literal-mutation-input.js";
import { assertStoredContentsReadable } from "../../core/store/required-field-guard.js";
import { assertMutationStringOperand, prepareNativeMutationOptions } from "../runtime/mutation-value-validation.js";
import { enforceWorkflowMutation } from "../../core/policy/workflow-policy-store.js";
import { runAsExtensionCallback } from "../../core/extensions/callback-scope.js";
import { attributedHistoryContext, historyMessageOf, withOwnAttribution, type AttributedReader } from "../../core/checkpoint/mutation-context.js";
import { historyContextOrUndefined } from "../../core/store/item-store.js";
import { assertNoCreateDeferralConflicts, buildCreateDeferredFieldEntries, resolveCreateDeferrals, resolveRuntimeClearConstraints, withoutDeferredRuntimeRequirements } from "./create-deferrals.js";
import {
  assertNoAmbiguousBareCommaEntry,
  looksLikeStructuredKeyValueEntry,
  resolveMutationStdinTokenFields,
} from "../../core/item/parse.js";
import {
  removeFileIfExists,
  writeFileAtomic,
  appendHistoryEntry,
  createHistoryEntry,
  generateItemId,
  normalizeItemId,
  canonicalDocument,
  serializeItemDocument,
  assertParentReferenceIsNotSelf,
  isPlaceholderReferenceToken,
  normalizeParentReferenceValue,
  validateMissingParentReference,
  validateSprintOrReleaseValue,
  assertNoUnknownCsvKeys,
  looksLikeGenericKeyValueEntry,
  mergeAdditiveTags,
  parseCsvKv,
  parseOptionalNonNegativeInteger,
  parseOptionalNumber,
  parseTags,
  shouldResolveMutationStdinTokens,
  transferMutationStdinTokenPolicy,
  resolvePriority,
  getFocusedItem,
  normalizeStatusInput,
  isTerminalStatus,
  canonicalizeCommandOptionKey,
  commandOptionFlagLabel,
  type ItemTypeRegistry,
  resolveItemTypeRegistry,
  resolveCommandOptionPolicyState,
  type ResolvedItemTypeDefinition,
  resolveTypeDefinition,
  resolveTypeName,
  validateTypeOptions,
  acquireLockLease,
  printError,
  buildInvalidTypeError,
  resolveTypeSynonym,
  type RuntimeFieldRegistry,
  resolveItemTypesFilePath,
  resolveRuntimeFieldRegistry,
  resolveRuntimeStatusRegistry,
  type RuntimeStatusRegistry,
  EXIT_CODE,
  ITEM_METADATA_KEY_ORDER,
  type GlobalOptions,
  PmCliError,
  nowIso,
  resolveIsoOrRelative,
  getActiveExtensionRegistrations,
  projectAfterCommandItemSnapshot,
  recordAfterCommandAffectedItem,
  runActiveCommandHandler,
  runActiveBeforeMutationHooks,
  runActiveOnWriteHooks,
  collectRegisteredItemFieldNames,
  parseRegisteredItemFieldAssignments,
  listAllItemMetadataLight,
  locateItem,
  createMutationGuardSdk,
  getHistoryPath,
  getItemPath,
  resolvePmRoot,
  readSettings,
  resolveAuthor,
} from "../runtime-primitives.js";
import { EXPLICIT_ITEM_ID_PATTERN } from "../../core/item/id.js";
import { requireTerminalReasonWithRecovery } from "../lifecycle-policy.js";
import {
  evaluateSimilarityGovernance,
  similarityAdvisoryWarnings,
  type SimilarityAdvisory,
} from "../similarity.js";
import {
  acquireItemMetadataDerivedIndexLock,
  publishItemMetadataDerivedIndex,
  readVerifiedItemMetadataGeneration,
} from "../item-metadata-index.js";
import { collectNewOrderingCycleWarnings } from "../graph/mutation-advisory.js";
import { assertHierarchyMutationAllowed } from "../graph/hierarchy-integrity.js";
import { assertNonHierarchyCardinalityMutationAllowed, relationshipKindNeedsIntegrityLock } from "../graph/cardinality-integrity.js";
import { resolveWorkspaceRelationshipKindRegistry } from "../graph/assembly.js";
import { acquireHierarchyMutationLock } from "./hierarchy-mutation-lock.js";
import {
  normalizeRiskInput,
  normalizeSeverityInput,
  parseConfidenceInput,
  parseRegressionInput,
} from "./metadata-normalizers.js";
import { createSchemaFieldRecoveryResolver, resolveCoreFieldRecovery } from "./core-field-recovery.js";
import {
  applyLegacyNoneCollectionNormalizers,
  createLegacyNoneCollectionNormalizers,
  assertNoLegacyNoneToken,
  assertNoLegacyNoneTokens,
  isLegacyNoneToken,
} from "./legacy-none-tokens.js";
import { strictRequiredScalarClearRefusal } from "./strict-create-clear-refusal.js";
import { type StrictCreateRetry, readCreateDeferralAdmission, templateAuthorClear, readCreateWorkflowFieldRequirement, strictCreateRouteContext, withSchemaFieldReaders, type StrictCreateRouteContext, type StrictCreateTemplateClears } from "./strict-create-routes.js";
import { assertCreateCanStoreRequiredFields, assertCreateWritesReadableItem, assertNoMissingRequiredCreateOptions, CLEAR_FLAG_BY_REQUIRED_CREATE_FLAG, missingCreateOptionFlags } from "./create-missing-option-refusal.js";
import { DEFERRABLE_ITEM_FIELDS } from "../../core/item/deferred-fields.js";
import { mergeCreateOptionsWithTemplate, resolveCreateUnsetFields, restoreTypeOptionOverriddenClears, templateTokenClears, withTemplateConflictHint, type TemplateOverriddenClear } from "./create-template-merge.js";
import {
  suggestNextLifecycleTransition,
  type LifecycleTransitionSuggestion,
} from "./lifecycle-transitions.js";
import {
  parseLinkedTestAssertionEqualsMap,
  parseLinkedTestAssertionGteMap,
  parseLinkedTestBoolean,
  parseLinkedTestContextMode,
  parseLinkedTestEnvClear,
  parseLinkedTestEnvSet,
  parseLinkedTestMinLines,
  parseLinkedTestRegexList,
  parseLinkedTestStringList,
  parseLinkedTestWorkspaceContextMode,
} from "../test/parsers.js";
import {
  STRUCTURED_LINKED_TEST_KEYS,
  normalizeStructuredLinkedTestEntry,
} from "../test/entry.js";
import { attachLinkedTestMutationProvenance } from "../test/trust.js";
import { parseLinkedTestPhase } from "../test/run-phases.js";
import { stampRequiredItemFormat } from "../environment/project-runtime-compatibility.js";
import { hasClientDefaultAuthor } from "../invocation-author.js";
import { missingRequiredSchemaFields, normalizeItemMetadataWithStatusRegistry } from "../../core/item/item-format.js";
import {
  CREATE_UNSET_FIELD_DEFINITIONS,
  literalSentinelAdvisories,
  parseCreateUnsetTargets,
  createCoreOptionKeysStoring,
  type CreateNullClearableOptionKey,
  type WithNullClears,
  resolveRuntimeUnsetFieldDefinition,
} from "./shared-unset-fields.js";
import type {
  MutationMetadataCommandOptions,
  SharedLinkedResourceClearOptions,
  SharedLinkedResourceOptions,
} from "./mutation-command-options.js";
import { addDependencies } from "./dependency-additions.js";
import { completionTimeOfCreate, schemaFieldValue } from "./completion-time.js";
import { ensureEnumValue } from "./recurrence-parsers.js";
import {
  requireDependencyKind,
  assertDependencyEdgesAllowed,
  assertDependencyTargetsResolvable,
  assertValidBareDependencyFlagValue,
} from "../dependency-flag-validation.js";
import {
  normalizeDependencySeedId,
  normalizeItemReference,
  isExternalDependencyReference,
  normalizeDependencySourceKind,
} from "../dependency-provenance.js";
import { supportsCreateExplicitEmpty } from "../agent/create-option-policy.js";
import {
  parseEventEntries,
  parseReminderEntries,
  parseTypeOptionEntries,
} from "./repeatable-metadata-parsers.js";
import type {
  CalendarEvent,
  Comment,
  Dependency,
  ItemDocument,
  ItemMetadata,
  ItemStatus,
  LinkedDoc,
  LinkedFile,
  LinkedTest,
  LogNote,
  PmSettings,
  Reminder,
} from "../../types/index.js";
import {
  ISSUE_SEVERITY_VALUES,
  RISK_VALUES,
  SCOPE_VALUES,
} from "../../types/index.js";
import { normalizeStatusInputWithRegistry, type RuntimeFieldDefinitionResolved } from "../../core/schema/runtime-schema.js";
import { isCliMutationInput } from "../../core/item/literal-mutation-input.js";
import { collectRuntimeCreateFieldValues, resolveCandidateOptionKeys, shouldRequireFieldOnCreate } from "../../core/schema/runtime-field-values.js";
import { applyRegisteredItemFieldDefaultsForWrite } from "../../core/extensions/item-fields.js";
import { assertIdentityFieldsWithoutUrlCredentials, parseIdentityOption } from "../../core/shared/url-credentials.js";

/** Documents the create command options payload exchanged by command, SDK, and package integrations. */
export interface CreateCommandOptions
  extends
    MutationMetadataCommandOptions,
    SharedLinkedResourceOptions,
    SharedLinkedResourceClearOptions {
  /** Value that configures or reports title for this contract. */
  title?: string;
  /** Explicit item id, normalized with the workspace prefix instead of randomly generated. */
  id?: string;
  /** Value that configures or reports description for this contract. */
  description?: string;
  /** Schema type that determines the shape and validation rules for this value. */
  type?: string;
  /** Lifecycle state reported for status. */
  status?: string;
  /** Author-controlled reason when creating directly in a terminal status. */
  closeReason?: string;
  /** Actual completion time when importing an already-completed item. */
  completedAt?: string;
  /** Value that configures or reports priority for this contract. */
  priority?: string | number;
  /** Value that configures or reports tags for this contract. */
  tags?: string;
  /** Value that configures or reports add tags for this contract. */
  addTags?: string[];
  /** Value that configures or reports body for this contract. */
  body?: string;
  /** Value that configures or reports allow missing parent for this contract. */
  allowMissingParent?: boolean;
  /** Explicitly permit unresolved local dependency targets with warning receipts. */
  allowUnresolvedDeps?: boolean;
  /** Value that configures or reports template for this contract. */
  template?: string;
  /** Creates mode using the validated operation inputs. */
  createMode?: string;
  /** Strict-required fields whose values are not known yet (GH-1713): deadline, assignee, acceptance_criteria, estimated_minutes. */
  defer?: string[];
  /** Why the deferred values are not known yet; required with `defer` and recorded on every deferred entry. */
  deferReason?: string;
  /** Value that configures or reports schedule preset for this contract. */
  schedulePreset?: string;
  /** Explicitly permit a likely duplicate when strict governance is enabled. */
  allowDuplicate?: boolean;
  /** Opt into saved session focus as parent when neither parent nor unset-parent is supplied. Defaults to false in SDK/MCP; the CLI enables it by default. */
  inheritFocus?: boolean;
  [key: string]: unknown;
}

/** Presentation-neutral input accepted by the SDK-owned create operation; clearable fields also accept `null`. */
export type CreateOperationOptions = WithNullClears<CreateCommandOptions, CreateNullClearableOptionKey>;

/** Documents the create result payload exchanged by command, SDK, and package integrations. */
export interface CreateResult {
  /** Value that configures or reports item for this contract. */
  item: ItemMetadata;
  /** Value that configures or reports changed fields for this contract. */
  changed_fields: string[];
  /** Value that configures or reports warnings for this contract. */
  warnings: string[];
  // GH-161: set to "focus" when the item's parent was inherited from the
  // session focused item (`pm focus <id>`) rather than an explicit --parent.
  /** Value that configures or reports parent source for this contract. */
  parent_source?: "focus";
  // GH-216: optional non-binding nudge toward the next lifecycle transition
  // (e.g. `pm start-task <id>`), present only when a richer transition exists.
  /** Value that configures or reports next transition for this contract. */
  next_transition?: LifecycleTransitionSuggestion;
  /** Likely existing items found before the mutation committed. */
  similarity_advisory?: SimilarityAdvisory;
}

type CreateMode = "strict" | "progressive";
const CREATE_MODE_VALUES = ["strict", "progressive"] as const;
type ScheduleCreatePreset = "lightweight";
const SCHEDULE_CREATE_PRESET_VALUES = ["lightweight"] as const;
const SCHEDULE_CREATE_PRESET_TYPES = new Set(["Reminder", "Meeting", "Event"]);
const LOG_SEED_ALLOWED_KEYS = new Set(["author", "created_at", "text"]);

const CREATE_OPTION_KEY_TO_UNSET_CANONICAL = new Map<string, string>(
  CREATE_UNSET_FIELD_DEFINITIONS.map((definition) => [
    definition.optionKey,
    definition.canonical,
  ]),
);

function buildInvalidLogSeedKeysMessage(
  optionName: "--comment" | "--note" | "--learning",
  unsupportedKeys: string[],
): string {
  const sortedUnsupported = [...unsupportedKeys].sort((left, right) =>
    left.localeCompare(right),
  );
  const keyLabel = sortedUnsupported.length === 1 ? "key" : "keys";
  return (
    `${optionName} supports only author, created_at, and text seed fields. ` +
    `Found unsupported ${keyLabel}: ${sortedUnsupported.join(", ")}. ` +
    `If text contains comma-separated key:value-like fragments, wrap text in quotes ` +
    '(for example text="first,scope:project"), use markdown-style key/value input, ' +
    `or pass ${optionName} - with piped stdin.`
  );
}

function parseStatusValue(
  value: string,
  statusRegistry: RuntimeStatusRegistry,
): ItemStatus {
  const normalized = normalizeStatusInput(value, statusRegistry);
  if (!normalized) {
    const allowedStatuses = statusRegistry.definitions.map(
      (definition) => definition.id,
    );
    throw new PmCliError(
      `Invalid status value "${value}". Allowed: ${allowedStatuses.join(", ")}`,
      EXIT_CODE.USAGE,
      { code: "invalid_argument_value", field: "status", value, allowed: allowedStatuses },
    );
  }
  return normalized;
}

/** Resolve the create-time status when `--status` is omitted: a config-driven per-type `default_status` (from `pm schema add-type --default-status`) wins, then the workflow open status. An unknown configured value degrades to the open status rather than blocking the create (never-block-the-agent). */
function resolveCreateDefaultStatus(
  typeDefinition: ResolvedItemTypeDefinition,
  statusRegistry: RuntimeStatusRegistry,
): ItemStatus {
  const configured = typeDefinition.default_status;
  if (configured !== undefined) {
    const normalized = normalizeStatusInput(configured, statusRegistry);
    if (normalized) {
      return normalized;
    }
  }
  return statusRegistry.open_status;
}

function parseCreatedAt(value: string | undefined, currentIso: string): string {
  if (!value || value.trim() === "" || value.trim().toLowerCase() === "now") {
    return currentIso;
  }
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw new PmCliError(
      `Invalid created_at timestamp "${value}"`,
      EXIT_CODE.USAGE,
    );
  }
  return new Date(parsed).toISOString();
}

const CREATE_LEGACY_NONE_COLLECTION_NORMALIZERS =
  createLegacyNoneCollectionNormalizers<CreateCommandOptions>();

/** The unset entries the create's normalization wrote for the template's legacy `none` values that reached the merged options. */
function templateTokenClearEntries(templateOptions: Record<string, unknown>, merged: Record<string, unknown>, normalized: Record<string, unknown>): string[] {
  return Object.keys(templateOptions)
    .filter((key) => typeof templateOptions[key] === "string" && merged[key] === templateOptions[key] && isLegacyNoneToken(templateOptions[key] as string) && normalized[key] === undefined)
    .map(legacyNoneUnsetEntry);
}

/** The unset entry the legacy `none` normalization writes for an option: its canonical clear name (`estimate` for `estimatedMinutes`). */
function legacyNoneUnsetEntry(optionKey: string): string {
  return optionKey === "rank" ? "order" : (CREATE_OPTION_KEY_TO_UNSET_CANONICAL.get(optionKey) ?? optionKey);
}

function normalizeLegacyNoneCreateOptions(
  options: CreateCommandOptions,
): CreateCommandOptions {
  if (isLiteralMutationInput(options)) return options;
  const normalized: CreateCommandOptions = {
    ...options,
    unset: options.unset ? [...options.unset] : undefined,
  };
  /* c8 ignore start -- unset dedupe helper branch permutations are covered by legacy option compatibility suites. */
  const appendUnsetTarget = (value: string): void => {
    const current = normalized.unset ? [...normalized.unset] : [];
    if (!current.includes(value)) {
      current.push(value);
    }
    normalized.unset = current;
  };
  /* c8 ignore stop */

  if (isLegacyNoneToken(normalized.template)) {
    normalized.template = undefined;
  }

  const scalarOptionKeys = new Set<string>([
    ...CREATE_OPTION_KEY_TO_UNSET_CANONICAL.keys(),
    "rank",
  ]);
  for (const optionKey of scalarOptionKeys) {
    if (isLiteralMutationInput(options, optionKey)) continue;
    const candidate = normalized[optionKey];
    if (typeof candidate !== "string" || !isLegacyNoneToken(candidate)) {
      continue;
    }
    appendUnsetTarget(legacyNoneUnsetEntry(optionKey));
    normalized[optionKey] = undefined;
  }

  return transferMutationStdinTokenPolicy(
    options,
    applyLegacyNoneCollectionNormalizers(
      normalized,
      CREATE_LEGACY_NONE_COLLECTION_NORMALIZERS,
    ),
  );
}

/**
 * Split an SDK client's default author off the create input. That default names who runs the create: it attributes
 * history, but states no value for the item's author, so a template that clears author still applies (pm-u3f7di).
 */
function splitClientDefaultAuthor(
  source: CreateOperationOptions,
  global: GlobalOptions,
): { input: CreateOperationOptions; clientDefaultAuthor: string | undefined } {
  // CLI-marked input is not cloned later, so it is read once here: every later read of an accessor sees one value.
  const input = isCliMutationInput(source) ? transferMutationStdinTokenPolicy(source, { ...source }) : source;
  // An own author the spread does not copy (a non-enumerable one) is stated all the same; an inherited one is not.
  if (input !== source && !Object.hasOwn(input, "author") && Object.hasOwn(source, "author")) input.author = source.author;
  if (!hasClientDefaultAuthor(global) || input.author === undefined) return { input, clientDefaultAuthor: undefined };
  const { author: clientDefaultAuthor, ...rest } = input;
  // The CLI/literal input markers and stdin-token policy are keyed by the caller's own options object; the copy carries them.
  return { input: transferMutationStdinTokenPolicy(input, rest), clientDefaultAuthor };
}

/**
 * Keep the client's default a stated author where a create schema field reads the `author` option: that option then
 * feeds the project's own field, whose requirement, deferral and clear all read it, so it stays among the options as any
 * stated value does. Elsewhere the default only attributes the write (pm-u3f7di).
 */
function settleDefaultAuthor(resolvedOptions: CreateCommandOptions, clientDefault: string | undefined, stated: string | undefined, runtimeFields: readonly RuntimeFieldDefinitionResolved[]): { resolvedOptions: CreateCommandOptions; clientDefaultAuthor: string | undefined; keepsBlankAuthor: boolean } {
  const authorIsShared = runtimeFields.some((field) => field.commands.includes("create") && resolveCandidateOptionKeys(field).includes("author"));
  const keepsBlankAuthor = authorIsShared || stated !== undefined;
  if (!authorIsShared || clientDefault === undefined) return { resolvedOptions, clientDefaultAuthor: clientDefault, keepsBlankAuthor };
  resolvedOptions.author = clientDefault;
  return { resolvedOptions: normalizeLegacyNoneCreateOptions(resolvedOptions), clientDefaultAuthor: undefined, keepsBlankAuthor };
}

/**
 * A blank author the template gives is no value: it is dropped, so a clear of the author does not meet it, and the client's
 * default or the configured one supplies the item's author as when the template gives none (pm-u3f7di). One the request
 * states, or one a schema field reads, is kept.
 */
function dropBlankTemplateAuthor(resolvedOptions: CreateCommandOptions, kept: boolean): void {
  if (!kept && resolvedOptions.author?.trim() === "") delete resolvedOptions.author;
}

/**
 * The identity a create is attributed to before configured defaults. When the dispatch stated no author, the SDK
 * client's default is the actor: an author the template supplies is a value for the item, not who wrote it (pm-u3f7di).
 * Otherwise the resolved author option attributes it, as on the CLI.
 */
function attributionAuthorCandidate(resolvedAuthor: string | undefined, clientDefault: string | undefined): string | undefined {
  return clientDefault ?? resolvedAuthor;
}

function parseOptionalString(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return value;
}


/** Allowed CSV/markdown keys for the create `--dep` seed (GH-258). */
const DEP_SEED_KEYS = [
  "id",
  "kind",
  "type",
  "author",
  "created_at",
  "source_kind",
] as const;
/** Allowed CSV/markdown keys for create `--file`/`--doc` seeds (GH-258). */
const LINKED_ARTIFACT_SEED_KEYS = ["path", "scope", "note"] as const;

function parseDependencies(
  raw: string[] | undefined,
  nowValue: string,
  prefix: string,
  fallbackAuthor: string,
): { values: Dependency[] | undefined; explicitEmpty: boolean } {
  if (!raw || raw.length === 0)
    return { values: undefined, explicitEmpty: false };
  assertNoLegacyNoneTokens(
    raw,
    "--dep",
    "Use --clear-deps to clear dependencies.",
  );
  const values: Dependency[] = raw.map((entry) => {
    const trimmedEntry = entry.trim();
    const isStructured = looksLikeStructuredEntry(trimmedEntry, DEP_SEED_KEYS);
    assertValidBareDependencyFlagValue(trimmedEntry, isStructured);
    const kv = isStructured
      ? parseCsvKv(entry, "--dep")
      : { id: trimmedEntry, kind: "related" };
    if (isStructured) {
      assertNoUnknownCsvKeys(kv, "--dep", DEP_SEED_KEYS);
    }
    const id = parseOptionalString(kv.id);
    const kind = normalizeDependencyKindInput(
      parseOptionalString(kv.kind ?? kv.type),
    );
    if (!id || !kind) {
      throw new PmCliError(
        "--dep requires id and kind, or a bare item id to create a related dependency",
        EXIT_CODE.USAGE,
      );
    }
    if (id.trim().toLowerCase() === "undefined") {
      throw new PmCliError(
        `--dep id must not use placeholder token "${id}". Use --clear-deps to clear dependencies.`,
        EXIT_CODE.USAGE,
      );
    }
    const sourceKind = normalizeDependencySourceKind(
      parseOptionalString(kv.source_kind),
    );
    const explicitAuthor = parseIdentityOption(kv.author, "--dep author");
    return {
      id: normalizeDependencySeedId(id, prefix, sourceKind),
      kind: requireDependencyKind(kind),
      created_at: parseCreatedAt(kv.created_at, nowValue),
      author: explicitAuthor ?? fallbackAuthor,
      source_kind: sourceKind ?? "cli:create:dep",
      author_source: explicitAuthor ? "asserted" : "detected",
    };
  });
  return { values: addDependencies([], values), explicitEmpty: false };
}

function normalizeDependencyKindInput(
  raw: string | undefined,
): string | undefined {
  return typeof raw === "string"
    ? (resolveWorkspaceRelationshipKindRegistry().resolve(raw)?.kind ?? raw.trim())
    : raw;
}

function looksLikeStructuredEntry(
  raw: string,
  keys: readonly string[],
): boolean {
  if (looksLikeStructuredKeyValueEntry(raw, keys)) {
    return true;
  }
  // A first-key typo (e.g. `bogus=v,id=pm-2`) must still be parsed so the unknown
  // key is rejected rather than swallowed as a bare id/path value (GH-258).
  return looksLikeGenericKeyValueEntry(raw);
}

/** Implements parse log seed for the public runtime surface of this module. */
export function parseLogSeed(
  optionName: "--comment" | "--note" | "--learning",
  raw: string[] | undefined,
  nowValue: string,
  fallbackAuthor: string,
): { values: LogNote[] | Comment[] | undefined; explicitEmpty: boolean } {
  if (!raw || raw.length === 0)
    return { values: undefined, explicitEmpty: false };
  const clearHint =
    optionName === "--comment"
      ? "Use --clear-comments to clear comments."
      : optionName === "--note"
        ? "Use --clear-notes to clear notes."
        : "Use --clear-learnings to clear learnings.";
  assertNoLegacyNoneTokens(raw, optionName, clearHint);
  const values = raw.map((entry) => {
    const trimmedEntry = entry.trim();
    const buildPlainTextCommentSeed = (): Comment => {
      /* c8 ignore start -- empty plaintext fallback is guarded by option parsing before create execution. */
      if (trimmedEntry.length === 0) {
        throw new PmCliError(
          `${optionName} requires text=<value>`,
          EXIT_CODE.USAGE,
        );
      }
      /* c8 ignore stop */
      return {
        created_at: nowValue,
        author: fallbackAuthor,
        text: trimmedEntry,
      };
    };
    let kv: Record<string, string>;
    try {
      kv = parseCsvKv(entry, optionName);
    } catch (error: unknown) {
      /* c8 ignore start -- optionName is type-narrowed to --comment/--note/--learning, so this branch is always true and the rethrow is unreachable. */
      if (
        optionName === "--comment" ||
        optionName === "--note" ||
        optionName === "--learning"
      ) {
        return buildPlainTextCommentSeed();
      }
      throw error;
      /* c8 ignore stop */
    }
    const unsupportedKeys = Object.keys(kv).filter(
      (key) => !LOG_SEED_ALLOWED_KEYS.has(key),
    );
    if (unsupportedKeys.length > 0) {
      return {
        created_at: parseCreatedAt(kv.created_at, nowValue),
        author: parseIdentityOption(kv.author, `${optionName} author`) ?? fallbackAuthor,
        text: trimmedEntry,
      };
    }
    const text = kv.text ?? "";
    if (text === "") {
      throw new PmCliError(
        `${optionName} requires text=<value>`,
        EXIT_CODE.USAGE,
      );
    }
    return {
      created_at: parseCreatedAt(kv.created_at, nowValue),
      author: parseIdentityOption(kv.author, `${optionName} author`) ?? fallbackAuthor,
      text,
    };
  });
  return { values, explicitEmpty: false };
}

/** Implements parse files for the public runtime surface of this module. */
export function parseFiles(raw: string[] | undefined): {
  values: LinkedFile[] | undefined;
  explicitEmpty: boolean;
} {
  if (!raw || raw.length === 0)
    return { values: undefined, explicitEmpty: false };
  assertNoLegacyNoneTokens(
    raw,
    "--file",
    "Use --clear-files to clear linked files.",
  );
  const values = raw.map((entry) => {
    const trimmedEntry = entry.trim();
    const isStructured = looksLikeStructuredEntry(
      trimmedEntry,
      LINKED_ARTIFACT_SEED_KEYS,
    );
    assertNoAmbiguousBareCommaEntry(
      trimmedEntry,
      "--file",
      "file path",
      isStructured,
    );
    const kv = isStructured
      ? parseCsvKv(entry, "--file")
      : { path: trimmedEntry };
    if (isStructured) {
      assertNoUnknownCsvKeys(kv, "--file", LINKED_ARTIFACT_SEED_KEYS);
    }
    if (!kv.path) {
      throw new PmCliError(
        "--file requires path=<value> or a bare file path",
        EXIT_CODE.USAGE,
      );
    }
    return {
      path: kv.path,
      scope: ensureEnumValue(kv.scope ?? "project", SCOPE_VALUES, "file scope"),
      note: parseOptionalString(kv.note),
    };
  });
  return { values, explicitEmpty: false };
}

/** Implements parse tests for the public runtime surface of this module. */
export function parseTests(raw: string[] | undefined): {
  values: LinkedTest[] | undefined;
  explicitEmpty: boolean;
} {
  if (!raw || raw.length === 0)
    return { values: undefined, explicitEmpty: false };
  assertNoLegacyNoneTokens(
    raw,
    "--test",
    "Use --clear-tests to clear linked tests.",
  );
  const values = raw.map((entry) => {
    const trimmedEntry = entry.trim();
    const isStructured = looksLikeStructuredEntry(
      trimmedEntry,
      STRUCTURED_LINKED_TEST_KEYS,
    );
    assertNoAmbiguousBareCommaEntry(
      trimmedEntry,
      "--test",
      "test command",
      isStructured,
    );
    const kv = isStructured
      ? normalizeStructuredLinkedTestEntry(
          parseCsvKv(entry, "--test"),
          "--test",
        )
      : { command: trimmedEntry };
    const command = parseOptionalString(kv.command);
    const filePath = parseOptionalString(kv.path);
    if (!command) {
      throw new PmCliError(
        "--test requires command=<value> or a bare command (path=<value> is optional metadata)",
        EXIT_CODE.USAGE,
      );
    }
    const timeoutSecondsRaw = parseOptionalString(kv.timeout_seconds);
    const timeoutAliasRaw = parseOptionalString(kv.timeout);
    if (
      timeoutSecondsRaw &&
      timeoutAliasRaw &&
      timeoutSecondsRaw !== timeoutAliasRaw
    ) {
      throw new PmCliError(
        "--test timeout and timeout_seconds must match when both are provided",
        EXIT_CODE.USAGE,
      );
    }
    const timeoutRaw = timeoutSecondsRaw ?? timeoutAliasRaw;
    return {
      command,
      path: filePath,
      scope: ensureEnumValue(kv.scope ?? "project", SCOPE_VALUES, "test scope"),
      timeout_seconds: timeoutRaw
        ? parseOptionalNumber(timeoutRaw, "timeout_seconds")
        : undefined,
      pm_context_mode: parseLinkedTestContextMode(kv.pm_context_mode, "--test"),
      workspace_context_mode: parseLinkedTestWorkspaceContextMode(
        kv.workspace_context_mode,
        "--test",
      ),
      env_set: parseLinkedTestEnvSet(kv.env_set, "--test"),
      env_clear: parseLinkedTestEnvClear(kv.env_clear, "--test"),
      shared_host_safe: parseLinkedTestBoolean(
        kv.shared_host_safe,
        "--test",
        "shared_host_safe",
      ),
      assert_stdout_contains: parseLinkedTestStringList(
        kv.assert_stdout_contains,
      ),
      assert_stdout_regex: parseLinkedTestRegexList(
        kv.assert_stdout_regex,
        "--test",
        "assert_stdout_regex",
      ),
      assert_stderr_contains: parseLinkedTestStringList(
        kv.assert_stderr_contains,
      ),
      assert_stderr_regex: parseLinkedTestRegexList(
        kv.assert_stderr_regex,
        "--test",
        "assert_stderr_regex",
      ),
      assert_stdout_min_lines: parseLinkedTestMinLines(
        kv.assert_stdout_min_lines,
        "--test",
      ),
      assert_json_field_equals: parseLinkedTestAssertionEqualsMap(
        kv.assert_json_field_equals,
        "--test",
      ),
      assert_json_field_gte: parseLinkedTestAssertionGteMap(
        kv.assert_json_field_gte,
        "--test",
      ),
      note: parseOptionalString(kv.note),
      phase: parseLinkedTestPhase(kv.phase, "--test"),
    };
  });
  return { values, explicitEmpty: false };
}

/** Implements parse docs for the public runtime surface of this module. */
export function parseDocs(raw: string[] | undefined): {
  values: LinkedDoc[] | undefined;
  explicitEmpty: boolean;
} {
  if (!raw || raw.length === 0)
    return { values: undefined, explicitEmpty: false };
  assertNoLegacyNoneTokens(
    raw,
    "--doc",
    "Use --clear-docs to clear linked docs.",
  );
  const values = raw.map((entry) => {
    const trimmedEntry = entry.trim();
    const isStructured = looksLikeStructuredEntry(
      trimmedEntry,
      LINKED_ARTIFACT_SEED_KEYS,
    );
    const kv = isStructured
      ? parseCsvKv(entry, "--doc")
      : { path: trimmedEntry };
    if (isStructured) {
      assertNoUnknownCsvKeys(kv, "--doc", LINKED_ARTIFACT_SEED_KEYS);
    }
    if (!kv.path) {
      throw new PmCliError(
        "--doc requires path=<value> or a bare doc path",
        EXIT_CODE.USAGE,
      );
    }
    return {
      path: kv.path,
      scope: ensureEnumValue(kv.scope ?? "project", SCOPE_VALUES, "doc scope"),
      note: parseOptionalString(kv.note),
    };
  });
  return { values, explicitEmpty: false };
}

function parseReminders(
  raw: string[] | undefined,
  nowValue: string,
): { values: Reminder[] | undefined; explicitEmpty: boolean } {
  if (!raw || raw.length === 0)
    return { values: undefined, explicitEmpty: false };
  assertNoLegacyNoneTokens(
    raw,
    "--reminder",
    "Use --clear-reminders to clear reminders.",
  );
  return {
    values: parseReminderEntries(raw, new Date(nowValue), { valueMode: "raw" }),
    explicitEmpty: false,
  };
}

function parseEvents(
  raw: string[] | undefined,
  nowValue: string,
): { values: CalendarEvent[] | undefined; explicitEmpty: boolean } {
  if (!raw || raw.length === 0)
    return { values: undefined, explicitEmpty: false };
  assertNoLegacyNoneTokens(
    raw,
    "--event",
    "Use --clear-events to clear linked events.",
  );
  return {
    values: parseEventEntries(raw, new Date(nowValue), {
      allDayEmptyGuard: "defined",
      recurrenceEmptyNumericGuard: "defined",
    }),
    explicitEmpty: false,
  };
}

function buildChangedFields(
  itemMetadata: ItemMetadata,
  body: string,
  explicitUnsets: string[],
  additionalItemMetadataKeys: readonly string[] = [],
): string[] {
  const changed = [
    ...ITEM_METADATA_KEY_ORDER.filter((key) => itemMetadata[key] !== undefined),
    ...additionalItemMetadataKeys.filter(
      (key) =>
        (itemMetadata as unknown as Record<string, unknown>)[key] !== undefined,
    ),
    ...(body.length > 0 ? ["body"] : []),
    ...explicitUnsets.map((key) => `unset:${key}`),
  ];
  return Array.from(new Set(changed));
}

function buildHistoryMessage(
  baseMessage: string | undefined,
  explicitUnsets: string[],
): string | undefined {
  const trimmed = baseMessage ?? "";
  if (explicitUnsets.length === 0) {
    return trimmed;
  }
  const suffix = `explicit_unset=${explicitUnsets.join(",")}`;
  return trimmed ? `${trimmed} | ${suffix}` : suffix;
}

function normalizeCreatePolicyOptionKey(
  raw: string,
  typeName: string,
  sourceLabel: string,
): string {
  const canonical = canonicalizeCommandOptionKey("create", raw);
  if (!canonical) {
    throw new PmCliError(
      `Unsupported ${sourceLabel} entry "${raw}" for type "${typeName}"`,
      EXIT_CODE.CONFLICT,
    );
  }
  return canonical;
}

interface CreateOptionValueLookup {
  scalarValues: Record<string, unknown>;
  repeatableValues: Record<string, unknown>;
  addTags: string[] | undefined;
}

function buildCreateOptionValueLookup(
  options: CreateCommandOptions,
): CreateOptionValueLookup {
  return {
    scalarValues: {
      title: options.title,
      description: options.description,
      type: options.type,
      status: options.status,
      priority: options.priority,
      tags: options.tags,
      body: options.body,
      deadline: options.deadline,
      estimatedMinutes: options.estimatedMinutes,
      acceptanceCriteria: options.acceptanceCriteria,
      definitionOfReady: options.definitionOfReady,
      order: options.order ?? options.rank,
      goal: options.goal,
      objective: options.objective,
      value: options.value,
      impact: options.impact,
      outcome: options.outcome,
      whyNow: options.whyNow,
      author: options.author,
      message: options.message,
      assignee: options.assignee,
      parent: options.parent,
      reviewer: options.reviewer,
      risk: options.risk,
      confidence: options.confidence,
      sprint: options.sprint,
      release: options.release,
      blockedBy: options.blockedBy,
      blockedReason: options.blockedReason,
      unblockNote: options.unblockNote,
      reporter: options.reporter,
      severity: options.severity,
      environment: options.environment,
      reproSteps: options.reproSteps,
      resolution: options.resolution,
      expectedResult: options.expectedResult,
      actualResult: options.actualResult,
      affectedVersion: options.affectedVersion,
      fixedVersion: options.fixedVersion,
      component: options.component,
      regression: options.regression,
      customerImpact: options.customerImpact,
    },
    repeatableValues: {
      dep: options.dep,
      comment: options.comment,
      note: options.note,
      learning: options.learning,
      file: options.file,
      test: options.test,
      doc: options.doc,
      reminder: options.reminder,
      event: options.event,
      typeOption: options.typeOption,
      field: options.field,
    },
    addTags: options.addTags,
  };
}

function hasCreateOptionValue(
  lookup: CreateOptionValueLookup,
  optionKey: string,
): boolean {
  // `--add-tags` mutates the same `tags` field as `--tags`, so it must count
  // toward the `tags` command_option_policy (both the disabled guard and the
  // required check) — otherwise `--add-tags` would bypass a rule disabling
  // tags, or fail to satisfy a rule requiring them even though the created
  // item ends up tagged.
  if (optionKey === "tags") {
    return (
      lookup.scalarValues.tags !== undefined ||
      (Array.isArray(lookup.addTags) && lookup.addTags.length > 0)
    );
  }
  if (Object.prototype.hasOwnProperty.call(lookup.scalarValues, optionKey)) {
    return lookup.scalarValues[optionKey] !== undefined;
  }
  /* c8 ignore start -- policy probes only pass canonical CREATE_COMMAND_OPTION_KEYS, all of which exist in scalarValues/repeatableValues, so the in-repeatableValues false arm and trailing return are unreachable. */
  if (
    Object.prototype.hasOwnProperty.call(lookup.repeatableValues, optionKey)
  ) {
    const value = lookup.repeatableValues[optionKey];
    return Array.isArray(value) && value.length > 0;
  }
  return false;
  /* c8 ignore stop */
}

function buildRequiredCreateOptions(
  typeDefinition: ResolvedItemTypeDefinition,
  createMode: CreateMode,
): Set<string> {
  const requiredOptions = new Set<string>(["title", "type"]);
  if (createMode !== "strict") {
    return requiredOptions;
  }
  for (const field of typeDefinition.required_create_fields) {
    requiredOptions.add(
      normalizeCreatePolicyOptionKey(
        field,
        typeDefinition.name,
        "required_create_fields",
      ),
    );
  }
  for (const field of typeDefinition.required_create_repeatables) {
    requiredOptions.add(
      normalizeCreatePolicyOptionKey(
        field,
        typeDefinition.name,
        "required_create_repeatables",
      ),
    );
  }
  return requiredOptions;
}

function assertNoDisabledCreateOptions(
  disabledOptions: readonly string[],
  lookup: CreateOptionValueLookup,
  clearOptionKeys: Set<string>,
  typeName: string,
): void {
  for (const option of disabledOptions) {
    if (!hasCreateOptionValue(lookup, option) && !clearOptionKeys.has(option)) {
      continue;
    }
    throw new PmCliError(
      `Option ${commandOptionFlagLabel("create", option)} is disabled for type "${typeName}" by command_option_policies`,
      EXIT_CODE.USAGE,
    );
  }
}

async function assertNoStrictRequiredOptionClears(
  requiredOptions: readonly string[],
  createMode: CreateMode,
  clearOptionKeys: Set<string>,
  audience: MutationInputAudience,
  routeContext: StrictCreateRouteContext,
): Promise<void> {
  if (createMode !== "strict") {
    return;
  }
  const strictRequiredClears = requiredOptions.filter(
    (required) =>
      clearOptionKeys.has(required) && !supportsCreateExplicitEmpty(required),
  );
  if (strictRequiredClears.length === 0) {
    return;
  }
  // The refusal names each cleared option as missing, never --unset, and offers only the routes the rest of the create
  // admits: progressive mode and deferral where no type policy, schema field or workflow policy still requires the value.
  throw strictRequiredScalarClearRefusal({ optionKeys: strictRequiredClears, audience, routes: await routeContext.routes(strictRequiredClears, { dropsRequestUnsets: true }), template: routeContext.template });
}

function parseTypeOptions(raw: string[] | undefined): {
  values: Record<string, string> | undefined;
  explicitEmpty: boolean;
} {
  if (!raw || raw.length === 0) {
    return { values: undefined, explicitEmpty: false };
  }
  assertNoLegacyNoneTokens(
    raw,
    "--type-option",
    "Use --clear-type-options to clear existing type options.",
  );
  return {
    values: parseTypeOptionEntries(raw),
    explicitEmpty: false,
  };
}

async function resolveCreateStdinInputs(
  options: CreateCommandOptions,
): Promise<CreateCommandOptions> {
  const scalarFields = [
    ["body", "--body"],
    ["description", "--description"],
  ] as const;
  const listFields = [
    ["dep", "--dep"],
    ["comment", "--comment"],
    ["note", "--note"],
    ["learning", "--learning"],
    ["file", "--file"],
    ["test", "--test"],
    ["doc", "--doc"],
    ["reminder", "--reminder"],
    ["event", "--event"],
    ["typeOption", "--type-option"],
    ["field", "--field"],
  ] as const;
  return await resolveMutationStdinTokenFields(
    options,
    scalarFields,
    listFields,
  );
}

async function resolveCreateTransportInputs(
  options: CreateCommandOptions,
): Promise<CreateCommandOptions> {
  return shouldResolveMutationStdinTokens(options)
    ? await resolveCreateStdinInputs(options)
    : options;
}

function resolveCreateMode(
  createMode: string | undefined,
  defaultMode: CreateMode,
): CreateMode {
  if (createMode === undefined) {
    return defaultMode;
  }
  const normalized = createMode.trim().toLowerCase();
  if (normalized.length === 0) {
    return defaultMode;
  }
  if (normalized === "strict" || normalized === "progressive") {
    return normalized;
  }
  throw new PmCliError(
    `Invalid --create-mode value "${createMode}". Allowed: ${CREATE_MODE_VALUES.join(", ")}`,
    EXIT_CODE.USAGE,
  );
}

function resolveScheduleCreatePreset(
  raw: string | undefined,
): ScheduleCreatePreset | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized.length === 0) {
    throw new PmCliError(
      "--schedule-preset must not be empty",
      EXIT_CODE.USAGE,
    );
  }
  if (
    normalized === "lightweight" ||
    normalized === "lite" ||
    normalized === "schedule-lite"
  ) {
    return "lightweight";
  }
  throw new PmCliError(
    `Invalid --schedule-preset value "${raw}". Allowed: ${SCHEDULE_CREATE_PRESET_VALUES.join(", ")}`,
    EXIT_CODE.USAGE,
  );
}

function resolveEffectiveCreateMode(
  createMode: string | undefined,
  schedulePreset: ScheduleCreatePreset | undefined,
  defaultMode: CreateMode,
): CreateMode {
  const resolvedMode = resolveCreateMode(createMode, defaultMode);
  if (schedulePreset === undefined) {
    return resolvedMode;
  }
  const createModeWasExplicit =
    typeof createMode === "string" && createMode.trim().length > 0;
  if (createModeWasExplicit && resolvedMode === "strict") {
    throw new PmCliError(
      "--schedule-preset lightweight cannot be combined with --create-mode strict. Use --create-mode progressive or omit --create-mode.",
      EXIT_CODE.USAGE,
    );
  }
  return "progressive";
}

/** A transaction step gives the history its message where the row gives none, which satisfies a required one. */
function stepSuppliedOptionKeys(pmRoot: string, explicitId: string | undefined, idPrefix: string): string[] {
  const isSupplied = explicitId !== undefined && historyMessageOf(undefined, pmRoot, normalizeItemId(explicitId, idPrefix)) !== undefined;
  return isSupplied ? ["message"] : [];
}

/** Validate explicit policy, then identify the unmet strict option keys using resolved identity and configured type defaults. */
async function requireCreateOptionByType(
  typeDefinition: ResolvedItemTypeDefinition,
  options: CreateCommandOptions,
  createMode: CreateMode,
  clearOptionKeys: Set<string>,
  clearedStoredFields: ReadonlySet<string>,
  resolvedAuthor: string,
  deferredOptionKeys: ReadonlySet<string>,
  audience: MutationInputAudience,
  routeContext: StrictCreateRouteContext,
): Promise<string[]> {
  const typeName = typeDefinition.name;
  const optionLookup = buildCreateOptionValueLookup(options);
  const baseRequiredOptions = buildRequiredCreateOptions(
    typeDefinition,
    createMode,
  );

  const policyState = resolveCommandOptionPolicyState(
    typeDefinition,
    "create",
    baseRequiredOptions,
  );
  if (policyState.errors.length > 0) {
    throw new PmCliError(policyState.errors.join("; "), EXIT_CODE.CONFLICT);
  }

  assertNoDisabledCreateOptions(
    policyState.disabled,
    optionLookup,
    clearOptionKeys,
    typeName,
  );
  // A clear of a schema field storing the option's field clears the option (pm-u3f7di). A disabled option is judged by the
  // caller's own input above, so clearing the schema field that replaces it stays allowed.
  const strictClears = new Set([...clearOptionKeys, ...createCoreOptionKeysStoring(clearedStoredFields)]);
  await assertNoStrictRequiredOptionClears(policyState.required, createMode, strictClears, audience, routeContext);

  // A configured per-type default_status satisfies a required `status` policy:
  // when --status is omitted, runCreate resolves to that default (or degrades to
  // the workflow open status), so blocking the agent for a "missing --status"
  // would contradict the config-driven default. Scoped to status so an explicit
  // status-required policy on a type WITHOUT a default still holds. Only the
  // required check is relaxed; the disabled check above keeps using hasOptionValue.
  /** Evaluate required fields without relaxing disabled-input policy or inventing scalar defaults. */
  const satisfiesRequiredOption = (optionKey: string): boolean => {
    // Required identity follows mutation attribution; disabled policy above
    // still evaluates explicit input, and unknown attribution is not a default.
    if (optionKey === "author" && resolvedAuthor !== "unknown") {
      return true;
    }
    if (optionKey === "status" && typeDefinition.default_status !== undefined) {
      return true;
    }
    // An explicit, reasoned deferral satisfies strict create; strict close still demands the value (GH-1713).
    if (deferredOptionKeys.has(optionKey)) {
      return true;
    }
    if (
      clearOptionKeys.has(optionKey) &&
      supportsCreateExplicitEmpty(optionKey)
    ) {
      return true;
    }
    return hasCreateOptionValue(optionLookup, optionKey);
  };
  return policyState.required.filter((required) => !satisfiesRequiredOption(required));
}

const MISSING_REQUIRED_TYPE_OPTION_PATTERN =
  /^Missing required type option "([^"]+)" for type "([^"]+)"$/;

function collectMissingRequiredTypeOptionKeys(
  errors: string[],
  typeName: string,
): string[] {
  const missingKeys: string[] = [];
  for (const error of errors) {
    const match = error.match(MISSING_REQUIRED_TYPE_OPTION_PATTERN);
    if (!match) {
      continue;
    }
    if (match[2] !== typeName) {
      continue;
    }
    missingKeys.push(match[1]);
  }
  return [...new Set(missingKeys)].sort((left, right) =>
    left.localeCompare(right),
  );
}

function filterNonMissingTypeOptionErrors(
  errors: string[],
  typeName: string,
): string[] {
  return errors.filter((error) => {
    const match = error.match(MISSING_REQUIRED_TYPE_OPTION_PATTERN);
    return !match || match[2] !== typeName;
  });
}

function assertNoInvalidTypeOptions(
  errors: string[],
  type: string,
  typeDefinition: ResolvedItemTypeDefinition,
  statusRegistry: RuntimeStatusRegistry,
): void {
  const nonMissingTypeOptionErrors = filterNonMissingTypeOptionErrors(
    errors,
    type,
  );
  if (nonMissingTypeOptionErrors.length === 0) {
    return;
  }
  const nextValidExample = buildTypeSpecificCreateExample(
    typeDefinition,
    [],
    [],
    statusRegistry.open_status,
  );
  throw new PmCliError(nonMissingTypeOptionErrors.join("; "), EXIT_CODE.USAGE, {
    code: "invalid_argument_value",
    required: `Provide valid --type-option key/value pairs for type "${type}".`,
    examples: [nextValidExample],
    nextSteps: [
      `Run "pm create --help --type ${type}" to review allowed type-option keys and values.`,
    ],
  });
}

function typeOptionExampleValue(
  typeDefinition: ResolvedItemTypeDefinition,
  key: string,
): string {
  const optionDefinition = typeDefinition.options.find(
    (option) => option.key === key,
  );
  const firstAllowed = optionDefinition?.values[0];
  if (typeof firstAllowed === "string" && firstAllowed.trim().length > 0) {
    return firstAllowed;
  }
  return "<value>";
}

/** Render canonical scalar flags, retaining placeholders only where the caller must supply project-specific intent. */
function createExampleTokensForFlag(
  flag: string,
  typeName: string,
  openStatus: string,
): string[] {
  const canonicalFlag = flag.split("/")[0]!;
  switch (canonicalFlag) {
    case "--title":
      return ["--title", `"${typeName} example title"`];
    case "--description":
      return ["--description", `"${typeName} example description"`];
    case "--type":
      return ["--type", typeName];
    case "--status":
      return ["--status", openStatus];
    case "--priority":
      return ["--priority", "1"];
    case "--message":
      return ["--message", `"Create ${typeName} item"`];
    case "--comment":
      return [
        "--comment",
        '"author=maintainer,created_at=now,text=Implementation context"',
      ];
    default:
      return [canonicalFlag, '"<value>"'];
  }
}

/** Build a runnable option shape for one configured type, expressing empty required collections with explicit clear flags. */
function buildTypeSpecificCreateExample(
  typeDefinition: ResolvedItemTypeDefinition,
  missingCreateFlags: string[],
  missingTypeOptionKeys: string[],
  openStatus: string,
): string {
  const tokens = [
    "pm",
    "create",
    "--title",
    `"${typeDefinition.name} example title"`,
    "--description",
    `"${typeDefinition.name} example description"`,
    "--type",
    typeDefinition.name,
  ];
  const optionalRecommendationFlags = ["--status", "--priority", "--message"];
  const orderedFlags = [
    ...new Set([...optionalRecommendationFlags, ...missingCreateFlags]),
  ];
  const includedFlags = new Set<string>(["--title", "--description", "--type"]);
  for (const flag of orderedFlags) {
    if (includedFlags.has(flag)) {
      continue;
    }
    const clearFlag = CLEAR_FLAG_BY_REQUIRED_CREATE_FLAG[flag];
    tokens.push(...(clearFlag ? [clearFlag] : createExampleTokensForFlag(flag, typeDefinition.name, openStatus)));
    includedFlags.add(flag);
  }
  for (const key of missingTypeOptionKeys) {
    const value = typeOptionExampleValue(typeDefinition, key);
    tokens.push("--type-option", `${key}=${value}`);
  }
  return tokens.join(" ");
}

/** Require a trimmed option value while preserving title-specific recovery guidance. */
export function requireStringOption(
  value: string | undefined,
  flag: string,
  audience: MutationInputAudience = "cli",
): string {
  const normalized = value?.trim();
  if (!normalized) {
    const sdk = audience === "sdk";
    if (flag === "--title") {
      if (value !== undefined) {
        throw new PmCliError(
          sdk
            ? "Title cannot be empty or whitespace-only. Retry: pass a non-empty title."
            : "Title cannot be empty or whitespace-only. Retry: pass a non-empty title with --title.",
          EXIT_CODE.USAGE,
        );
      }
      throw new PmCliError(
        sdk
          ? 'Missing required option title. Why required: every item needs a human-readable title for lookup, search, and reporting. Retry: pass title (example: client.create({ type: "Issue", title: "Fix login bug" })).'
          : 'Missing required option --title. Why required: every item needs a human-readable title for lookup, search, and reporting. Retry: pass the title as the first positional argument (example: pm create "Fix login bug" --type Issue) or with --title.',
        EXIT_CODE.USAGE,
      );
    }
    throw new PmCliError(`Missing required option ${sdk ? mutationOptionLabel("sdk", flag.replace(/^--/u, "")) : flag}`, EXIT_CODE.USAGE);
  }
  return normalized;
}

function normalizeExtensionCommandPath(command: string): string {
  return command
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((part) => part.length > 0)
    .join(" ");
}

function hasTemplatesShowHandler(): boolean {
  const registrations = getActiveExtensionRegistrations();
  if (!registrations) {
    return false;
  }
  return registrations.commands.some((entry) => {
    return (
      entry.action === "templates-show" ||
      normalizeExtensionCommandPath(entry.command) === "templates show"
    );
  });
}

function readTemplateOptionsFromRuntimeResult(
  result: unknown,
  templateName: string,
): Record<string, string | string[] | number | boolean> {
  if (typeof result !== "object" || result === null || !("options" in result)) {
    throw new PmCliError(
      `Templates package returned invalid payload for template "${templateName}". Expected an options object.`,
      EXIT_CODE.GENERIC_FAILURE,
    );
  }
  const options = (result as { options?: unknown }).options;
  if (
    typeof options !== "object" ||
    options === null ||
    Array.isArray(options)
  ) {
    throw new PmCliError(
      `Templates package returned invalid options for template "${templateName}".`,
      EXIT_CODE.GENERIC_FAILURE,
    );
  }
  const normalized: Record<string, string | string[] | number | boolean> = {};
  for (const [key, value] of Object.entries(
    options as Record<string, unknown>,
  )) {
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      normalized[key] = value;
      continue;
    }
    if (
      Array.isArray(value) &&
      value.every((entry) => typeof entry === "string")
    ) {
      normalized[key] = [...value];
      continue;
    }
    throw new PmCliError(
      `Templates package returned unsupported option value for "${key}" in template "${templateName}".`,
      EXIT_CODE.GENERIC_FAILURE,
    );
  }
  return normalized;
}

async function loadCreateTemplateOptionsFromRuntime(
  templateName: string,
  global: GlobalOptions,
  pmRoot: string,
): Promise<Record<string, string | string[] | number | boolean>> {
  if (!hasTemplatesShowHandler()) {
    throw new PmCliError(
      `--template requires the templates package. Install it first (for example: pm install templates --project).`,
      EXIT_CODE.USAGE,
    );
  }
  const handlerResult = await runActiveCommandHandler({
    command: "templates show",
    args: [templateName],
    options: {},
    global,
    pm_root: pmRoot,
  });
  if (!handlerResult.handled) {
    if (Object.hasOwn(handlerResult, "cause")) throw createExtensionCommandError("templates show", handlerResult);
    throw new PmCliError(
      `Unable to resolve template "${templateName}" via templates package. Run "pm templates show ${templateName}" for details.`,
      EXIT_CODE.USAGE,
    );
  }
  /* c8 ignore next -- template runtime success path is covered by package-level integration tests. */
  return readTemplateOptionsFromRuntimeResult(
    handlerResult.result,
    templateName,
  );
}

/**
 * Resolve an optional string item-metadata field for {@link runCreate}: yields
 * `undefined` when the field is being cleared via `--unset <key>` or was never
 * supplied, otherwise the (identity-parsed) raw value. Collapses the pervasive
 * `unset ? undefined : raw === undefined ? undefined : parseOptionalString(raw)`
 * triple-ternary each optional scalar field repeated inline, keeping `runCreate`
 * under the complexity ceiling without changing any resolved value.
 */
function resolveUnsettableOptionalString(
  unsetKeys: ReadonlySet<string>,
  metadataKey: string,
  raw: string | undefined,
): string | undefined {
  return unsetKeys.has(metadataKey) || raw === undefined
    ? undefined
    : parseOptionalString(raw);
}

/** Resolve an optional field that maps its raw string through `transform` once present: yields `undefined` when the field is being cleared via `--unset` or was never supplied, otherwise `transform(raw)`. The non-string return type is inferred from `transform`, so this serves numeric, ISO-date, and enum fields alike while keeping the unset/absent guard in one place. */
function resolveUnsettableTransformed<Value>(
  unsetKeys: ReadonlySet<string>,
  metadataKey: string,
  raw: string | undefined,
  transform: (value: string) => Value,
): Value | undefined {
  return unsetKeys.has(metadataKey) || raw === undefined
    ? undefined
    : transform(raw);
}

/** Calendar-relevant item types whose entries are invisible on `pm calendar` without a schedule. */
const CALENDAR_RELEVANT_CREATE_TYPES = new Set([
  "milestone",
  "meeting",
  "reminder",
  "event",
]);

/** Whether a calendar-relevant item would be invisible on `pm calendar`: a Milestone/Meeting/Reminder/Event created with no deadline AND no reminders AND no events never surfaces there. Shared by the structured create warning and the post-write stderr hint so both stay in lockstep. */
function createItemLacksSchedule(
  type: string,
  deadline: string | undefined,
  reminders: readonly unknown[] | undefined,
  events: readonly unknown[] | undefined,
): boolean {
  const hasDeadline = deadline !== undefined;
  const hasReminders = reminders !== undefined && reminders.length > 0;
  const hasEvents = events !== undefined && events.length > 0;
  return (
    CALENDAR_RELEVANT_CREATE_TYPES.has(type.toLowerCase()) &&
    !hasDeadline &&
    !hasReminders &&
    !hasEvents
  );
}

/** Build the never-blocking schedule-visibility warnings for a new item: an `event_without_schedule` token for Event-type items with no attached events, and a `calendar_item_without_schedule` token (with an actionable hint) for any calendar-relevant type that would be invisible on `pm calendar`. The structured prefixes are stable for automation/telemetry (pm-2cgu / GH-174). */
function collectCreateScheduleWarnings(
  type: string,
  id: string,
  deadline: string | undefined,
  reminders: readonly unknown[] | undefined,
  events: readonly unknown[] | undefined,
): string[] {
  const warnings: string[] = [];
  if (
    type.toLowerCase() === "event" &&
    (events === undefined || events.length === 0)
  ) {
    warnings.push(`event_without_schedule:${id}:no_time_set`);
  }
  if (createItemLacksSchedule(type, deadline, reminders, events)) {
    warnings.push(
      `calendar_item_without_schedule:${id}:no_deadline_or_reminder_or_event (hint: set --deadline <ISO> or --reminder "<when>", or link an Event via --event "start=<ISO>,end=<ISO>"; otherwise this item never appears on pm calendar)`,
    );
  }
  return warnings;
}

/** Consult saved focus only after explicit inheritance opt-in and absent caller/template/unset-parent choices. Inherited ids use the normal parent validation path (GH-161 / pm-72xf). */
async function inheritFocusedParent(
  parent: string | undefined,
  resolvedOptions: CreateCommandOptions,
  unsetKeys: ReadonlySet<string>,
  pmRoot: string,
): Promise<{ parent: string | undefined; parentSource: "focus" | undefined }> {
  if (
    resolvedOptions.inheritFocus !== true ||
    parent !== undefined ||
    unsetKeys.has("parent") ||
    resolvedOptions.parent !== undefined
  ) {
    return { parent, parentSource: undefined };
  }
  const focused = await getFocusedItem(pmRoot);
  if (focused === undefined) {
    return { parent, parentSource: undefined };
  }
  return { parent: focused, parentSource: "focus" };
}

/** Normalize and locate a new item's parent reference, returning the normalized value plus any never-blocking missing-parent warnings the configured `parent_reference` policy produces when the target does not resolve. */
async function validateCreateParentReference(
  pmRoot: string,
  settings: PmSettings,
  typeRegistry: ItemTypeRegistry,
  itemId: string,
  parent: string,
  policy: Parameters<typeof validateMissingParentReference>[1],
  audience: MutationInputAudience,
): Promise<{ parent: string; warnings: string[] }> {
  const normalized = normalizeItemReference(
    normalizeParentReferenceValue(parent, audience),
    settings.id_prefix,
  );
  if (isExternalDependencyReference(normalized)) {
    return { parent: normalized, warnings: [] };
  }
  assertParentReferenceIsNotSelf(itemId, normalized, settings.id_prefix, audience);
  const parentLocated = await locateItem(
    pmRoot,
    normalized,
    settings.id_prefix,
    settings.item_format,
    typeRegistry.type_to_folder,
  );
  if (parentLocated) {
    return { parent: normalized, warnings: [] };
  }
  const normalizedParentId = normalizeItemId(normalized, settings.id_prefix);
  return {
    parent: normalized,
    warnings: validateMissingParentReference(normalizedParentId, policy, audience)
      .warnings,
  };
}

async function resolveCreateParentWithWarnings(params: {
  itemId: string;
  parent: string | undefined;
  pmRoot: string;
  settings: PmSettings;
  typeRegistry: ItemTypeRegistry;
  policy: Parameters<typeof validateMissingParentReference>[1];
  audience: MutationInputAudience;
}): Promise<{ parent: string | undefined; warnings: string[] }> {
  if (params.parent === undefined) {
    return { parent: undefined, warnings: [] };
  }
  const parentValidation = await validateCreateParentReference(
    params.pmRoot,
    params.settings,
    params.typeRegistry,
    params.itemId,
    params.parent,
    params.policy,
    params.audience,
  );
  return parentValidation;
}

async function resolveCreateItemId(params: {
  pmRoot: string;
  settings: PmSettings;
  typeRegistry: ItemTypeRegistry;
  explicitId: unknown;
}): Promise<string> {
  if (params.explicitId === undefined) {
    return generateItemId(params.pmRoot, params.settings.id_prefix, {
      tokenLength: params.settings.ids.token_length,
      typeToFolder: params.typeRegistry.type_to_folder,
      probeExisting: false,
    });
  }
  assertMutationStringOperand(params.explicitId, "create", "id");
  const trimmedId = params.explicitId.trim();
  if (trimmedId.length === 0 || isPlaceholderReferenceToken(trimmedId)) {
    throw new PmCliError(
      "--id must not be empty or use a placeholder token",
      EXIT_CODE.USAGE,
    );
  }
  const normalizedId = normalizeItemId(trimmedId, params.settings.id_prefix);
  if (!EXPLICIT_ITEM_ID_PATTERN.test(normalizedId)) {
    throw new PmCliError(
      "--id must contain only letters, numbers, and dashes after normalization",
      EXIT_CODE.USAGE,
    );
  }
  return normalizedId;
}

/** Resolve a sprint or release field: `undefined` when cleared/absent, otherwise the format-validated value plus any never-blocking format warnings from the configured `sprint_release_format` policy. */
function resolveCreateSprintOrRelease(
  unsetKeys: ReadonlySet<string>,
  metadataKey: string,
  raw: string | undefined,
  field: Parameters<typeof validateSprintOrReleaseValue>[0],
  policy: Parameters<typeof validateSprintOrReleaseValue>[2],
  audience: MutationInputAudience,
): { value: string | undefined; warnings: string[] } {
  const resolved = resolveUnsettableOptionalString(unsetKeys, metadataKey, raw);
  if (resolved === undefined) {
    return { value: undefined, warnings: [] };
  }
  const validation = validateSprintOrReleaseValue(field, resolved, policy, audience);
  return { value: validation.value, warnings: validation.warnings };
}

/** Apply the `--blocked-by` convenience: when the target locates, add a `blocked_by` dependency (if not already present) and, unless `--status` was given explicitly, move the new item into the blocked status. Returns the (possibly augmented) dependency list and the (possibly rerouted) status; a `blockedBy` that is absent or does not locate leaves both unchanged. */
async function resolveCreateBlockedByDependency(params: {
  pmRoot: string;
  settings: PmSettings;
  typeRegistry: ItemTypeRegistry;
  statusRegistry: RuntimeStatusRegistry;
  blockedBy: string | undefined;
  dependencyValues: Dependency[] | undefined;
  status: ItemStatus;
  statusExplicit: boolean;
  nowValue: string;
  author: string;
}): Promise<{
  dependencyValues: Dependency[] | undefined;
  status: ItemStatus;
}> {
  const {
    pmRoot,
    settings,
    typeRegistry,
    statusRegistry,
    blockedBy,
    status,
    statusExplicit,
    nowValue,
    author,
  } = params;
  let dependencyValues = params.dependencyValues;
  if (blockedBy === undefined) {
    return { dependencyValues, status };
  }
  const normalizedBlockedBy = normalizeItemId(blockedBy, settings.id_prefix);
  const blockedByLocated = await locateItem(
    pmRoot,
    normalizedBlockedBy,
    settings.id_prefix,
    settings.item_format,
    typeRegistry.type_to_folder,
  );
  if (!blockedByLocated) {
    return { dependencyValues, status };
  }
  const hasBlockedByDependency = (dependencyValues ?? []).some(
    (dependency) =>
      dependency.id === blockedByLocated.id && dependency.kind === "blocked_by",
  );
  if (!hasBlockedByDependency) {
    dependencyValues = [
      ...(dependencyValues ?? []),
      {
        id: blockedByLocated.id,
        kind: "blocked_by",
        created_at: nowValue,
        author,
        source_kind: "cli:create:blocked_by",
        author_source: "detected",
      },
    ];
  }
  if (statusExplicit) {
    return { dependencyValues, status };
  }
  // The `blocked` name resolves through the registry first, since the role sets hold the persisted ids (pm-bivcrl).
  const preferredBlocked = normalizeStatusInputWithRegistry("blocked", statusRegistry) ?? "blocked";
  const blockedStatus = statusRegistry.blocked_statuses.has(preferredBlocked)
    ? preferredBlocked
    : ([...statusRegistry.blocked_statuses].sort((left, right) =>
        left.localeCompare(right),
      )[0] ?? statusRegistry.open_status);
  return { dependencyValues, status: blockedStatus };
}

/**
 * The status the create persists. A schema field may store the status (`intake_state` storing `status`), and the write
 * spreads its value over the resolved one, so close governance, the closure stamps and the start hint judge it too
 * (pm-bivcrl).
 */
function persistedCreateStatus(status: ItemStatus, runtimeValues: Record<string, unknown> | undefined, statusRegistry: RuntimeStatusRegistry): ItemStatus {
  // Resolved as the metadata writer resolves it, built-in spellings included, so governance judges the status it stores.
  return normalizeStatusInput(runtimeValues?.status, statusRegistry) ?? status;
}

/** Apply the governance default-type fallback when `pm create` was invoked with no `--type`: honor `governance.create_default_type` when it resolves in the active registry, else fall back to the built-in `Task`. Suppressed under explicit `--create-mode strict`, where the strict required-option contract must surface the missing_required_option envelope instead. Mutates `resolvedOptions.type`. */
function applyCreateDefaultType(
  resolvedOptions: CreateCommandOptions,
  settings: PmSettings,
  typeRegistry: ItemTypeRegistry,
): void {
  // Default-type fallback is suppressed under explicit --create-mode strict, where the strict
  // required-option contract takes precedence and surfaces the missing_required_option envelope.
  /* c8 ignore next -- explicit strict-mode template interactions are exercised in governance integration tests. */
  const explicitStrictMode =
    typeof resolvedOptions.createMode === "string" &&
    resolvedOptions.createMode.trim().toLowerCase() === "strict";
  if (explicitStrictMode) {
    return;
  }
  /* c8 ignore next -- governance default-type fallback is validated in governance integration tests. */
  const defaultType = settings.governance.create_default_type?.trim();
  if (
    defaultType &&
    defaultType.length > 0 &&
    resolveTypeName(defaultType, typeRegistry)
  ) {
    resolvedOptions.type = defaultType;
    return;
  }
  /* c8 ignore start -- "Task" is a built-in type present in every default registry; reaching this arm requires a custom schema that removed Task with no create_default_type configured. */
  if (resolveTypeName("Task", typeRegistry)) {
    resolvedOptions.type = "Task";
  }
  /* c8 ignore stop */
}

/** Select template-provided custom type options that can enter the scalar `--type-option` pipeline, protecting core create fields and rejecting non-scalar custom defaults instead of silently dropping them. */
function collectTemplateCustomTypeOptions(
  typeDefinition: ResolvedItemTypeDefinition,
  resolvedOptions: CreateCommandOptions,
): ResolvedItemTypeDefinition["options"] {
  return typeDefinition.options
    .filter(
      (option) =>
        canonicalizeCommandOptionKey("create", option.key) === undefined,
    )
    .flatMap((option) => {
      const value = resolvedOptions[option.key];
      if (value === undefined) {
        return [];
      }
      if (
        typeof value === "string" ||
        typeof value === "number" ||
        typeof value === "boolean"
      ) {
        return [option];
      }
      throw new PmCliError(
        `Template custom type option "${option.key}" must be a string, number, or boolean value`,
        EXIT_CODE.USAGE,
      );
    });
}

/** Merge the template `--template` names into the request, recording what the template cleared, contested and masked. */
async function mergeSelectedCreateTemplate(options: CreateCommandOptions, global: GlobalOptions, pmRoot: string, settings: PmSettings): Promise<{
  resolvedOptions: CreateCommandOptions;
  template?: CreateTemplateProvenance;
  overriddenClears: readonly TemplateOverriddenClear[];
}> {
  if (options.template === undefined) return { resolvedOptions: options, overriddenClears: [] };
  const templateName = options.template.trim();
  if (templateName.length === 0) {
    throw new PmCliError(
      "--template must not be empty. Omit --template to disable template usage.",
      EXIT_CODE.USAGE,
    );
  }
  /* c8 ignore next -- template merge path is exercised in templates package integration tests. */
  const templateOptions = await runAsExtensionCallback(() => loadCreateTemplateOptionsFromRuntime(templateName, global, pmRoot));
  const fieldRegistry = resolveRuntimeFieldRegistry(settings.schema);
  const merge = mergeCreateOptionsWithTemplate(templateOptions, options, fieldRegistry);
  const resolvedOptions = normalizeLegacyNoneCreateOptions(prepareNativeMutationOptions("create", merge.options));
  const tokens = templateTokenClears(templateTokenClearEntries(templateOptions, merge.options, resolvedOptions as Record<string, unknown>), templateOptions, fieldRegistry);
  const maskedConflicts = [...merge.templateMasked.conflicts];
  // A masked clear that meets a value once a retry restores it is contested as a live one is; no value settles the author's.
  const maskedContested = new Map(maskedConflicts.filter(([, storedField]) => storedField !== "author"));
  const clearedStoredFields = new Map([...merge.templateClearedStoredFields, ...tokens.clearedStored]);
  const template: CreateTemplateProvenance = {
    name: templateName,
    // A refusal naming a core option attributes the template's clear of a schema field storing it (pm-u3f7di).
    clearedOptionKeys: new Set([...merge.templateClearedOptionKeys, ...tokens.cleared, ...createCoreOptionKeysStoring(clearedStoredFields.keys())]),
    clearedStoredFields,
    ...(merge.templateMasked.authorClear === undefined ? {} : { maskedAuthorClear: merge.templateMasked.authorClear }),
    maskedAuthorConflict: maskedConflicts.some(([, storedField]) => storedField === "author"),
    contestedOptionKeys: new Set([...merge.templateContestedOptionKeys, ...tokens.contested.keys(), ...maskedContested.keys()]),
    contestedStoredFields: new Map([...merge.templateContestedStoredFields, ...tokens.contested, ...maskedContested]),
    suppliesDeferList: merge.templateSuppliesDeferList,
  };
  return { resolvedOptions, template, overriddenClears: merge.templateOverriddenClears };
}

/** Resolve the target item type and creation mode for `pm create`: merge any `--template` options, apply the governance default-type fallback, map a near-miss `--type` to its canonical synonym (never blocking), and derive the schedule preset and effective create mode. Returns the (possibly template-merged) options alongside the resolved type definition, canonical type name, schedule preset, and create mode. */
async function resolveCreateTypeSelection(
  options: CreateCommandOptions,
  global: GlobalOptions,
  pmRoot: string,
  settings: PmSettings,
  typeRegistry: ItemTypeRegistry,
): Promise<{
  resolvedOptions: CreateCommandOptions;
  typeDefinition: ResolvedItemTypeDefinition;
  type: string;
  schedulePreset: ReturnType<typeof resolveScheduleCreatePreset>;
  createMode: ReturnType<typeof resolveEffectiveCreateMode>;
  warnings: string[];
  /** The selected template, the cleared options its own unset contributes (pm-t4m959), and whether it supplies the deferral list. */
  template?: CreateTemplateProvenance;
}> {
  const merged = await mergeSelectedCreateTemplate(options, global, pmRoot, settings);
  const { resolvedOptions, overriddenClears } = merged;
  let { template } = merged;
  const warnings: string[] = [];
  if (resolvedOptions.type === undefined) {
    applyCreateDefaultType(resolvedOptions, settings, typeRegistry);
  }
  /* c8 ignore start -- missing/invalid type fallback guards are exercised by create command integration suites. */
  if (resolvedOptions.type === undefined) {
    throw new PmCliError(
      "Missing required option --type <value>",
      EXIT_CODE.USAGE,
    );
  }
  let resolvedTypeName = resolveTypeName(resolvedOptions.type, typeRegistry);
  if (!resolvedTypeName) {
    // Never block on a near-miss type: map a known synonym (e.g. Bug -> Issue,
    // Change -> Chore) to its canonical built-in type when that type exists in the
    // active registry, and tell the agent how to make it a distinct custom type.
    const synonymCanonical = resolveTypeSynonym(resolvedOptions.type);
    const synonymResolved = synonymCanonical
      ? resolveTypeName(synonymCanonical, typeRegistry)
      : undefined;
    if (synonymResolved) {
      warnings.push(
        `type_coercion:${resolvedOptions.type.trim()}:${synonymResolved}`,
      );
      resolvedOptions.type = synonymResolved;
      resolvedTypeName = synonymResolved;
    } else {
      throw new PmCliError(
        buildInvalidTypeError(
          resolvedOptions.type,
          typeRegistry.types,
          resolveItemTypesFilePath(pmRoot, settings.schema),
        ),
        EXIT_CODE.USAGE,
      );
    }
  }
  /* c8 ignore stop */
  const typeDefinition = resolveTypeDefinition(resolvedTypeName, typeRegistry);
  /* c8 ignore start -- resolvedTypeName came from resolveTypeName succeeding, so resolveTypeDefinition always returns a definition here. */
  if (!typeDefinition) {
    throw new PmCliError(
      `Invalid type value "${resolvedOptions.type}"`,
      EXIT_CODE.USAGE,
    );
  }
  /* c8 ignore stop */
  const type = typeDefinition.name;
  const matchedTemplateTypeOptions = collectTemplateCustomTypeOptions(
    typeDefinition,
    resolvedOptions,
  );
  const templateTypeOptions = matchedTemplateTypeOptions.map(
    (option) => `${option.key}=${String(resolvedOptions[option.key])}`,
  );
  if (templateTypeOptions.length > 0) {
    resolvedOptions.typeOption = [
      ...templateTypeOptions,
      ...(resolvedOptions.typeOption ?? []),
    ];
    for (const option of matchedTemplateTypeOptions) {
      delete resolvedOptions[option.key];
    }
  }
  // A value consumed as a type option writes no field, so a template clear only such values overrode still holds.
  const restoredClears = restoreTypeOptionOverriddenClears(resolvedOptions.unset, overriddenClears, new Set(matchedTemplateTypeOptions.map((option) => option.key)));
  if (restoredClears !== undefined) {
    resolvedOptions.unset = restoredClears.unset;
    template = { ...template!, clearedOptionKeys: new Set([...template!.clearedOptionKeys, ...restoredClears.optionKeys]), clearedStoredFields: new Map([...template!.clearedStoredFields, ...restoredClears.storedFields]) };
  }
  const schedulePreset = resolveScheduleCreatePreset(
    resolvedOptions.schedulePreset,
  );
  /* c8 ignore next -- schedule preset/type compatibility conflicts are validated in scheduler integration tests. */
  if (schedulePreset !== undefined && !SCHEDULE_CREATE_PRESET_TYPES.has(type)) {
    throw new PmCliError(
      `--schedule-preset ${schedulePreset} is only supported for Reminder, Meeting, or Event types`,
      EXIT_CODE.USAGE,
    );
  }
  const createMode = resolveEffectiveCreateMode(
    resolvedOptions.createMode,
    schedulePreset,
    settings.governance.create_mode_default,
  );
  return {
    resolvedOptions,
    typeDefinition,
    type,
    schedulePreset,
    createMode,
    warnings,
    template,
  };
}

/** Seed the explicit-unset and clear-option key sets from the parsed `--unset` targets, then fold in each enabled `--clear-<collection>` flag: it marks the collection's item-metadata key as explicitly unset and its option key as cleared, and rejects combining a clear flag with its own value flag. Returns the augmented sets used downstream for required-flag relaxation and history messaging. */
function collectCreateClearTargets(
  resolvedOptions: CreateCommandOptions,
  unsetTargets: { metadataKeys: Set<string>; optionKeys: Set<string> },
): { explicitUnsets: Set<string>; clearOptionKeys: Set<string> } {
  const explicitUnsets = new Set<string>(unsetTargets.metadataKeys);
  const clearOptionKeys = new Set<string>(unsetTargets.optionKeys);
  const clearCollectionDefinitions: ReadonlyArray<{
    enabled: boolean | undefined;
    optionKey: string;
    clearFlag: string;
    valueFlag: string;
    values: string[] | undefined;
    metadataKey: string;
  }> = [
    {
      enabled: resolvedOptions.clearDeps,
      optionKey: "dep",
      clearFlag: "--clear-deps",
      valueFlag: "--dep",
      values: resolvedOptions.dep,
      metadataKey: "dependencies",
    },
    {
      enabled: resolvedOptions.clearComments,
      optionKey: "comment",
      clearFlag: "--clear-comments",
      valueFlag: "--comment",
      values: resolvedOptions.comment,
      metadataKey: "comments",
    },
    {
      enabled: resolvedOptions.clearNotes,
      optionKey: "note",
      clearFlag: "--clear-notes",
      valueFlag: "--note",
      values: resolvedOptions.note,
      metadataKey: "notes",
    },
    {
      enabled: resolvedOptions.clearLearnings,
      optionKey: "learning",
      clearFlag: "--clear-learnings",
      valueFlag: "--learning",
      values: resolvedOptions.learning,
      metadataKey: "learnings",
    },
    {
      enabled: resolvedOptions.clearFiles,
      optionKey: "file",
      clearFlag: "--clear-files",
      valueFlag: "--file",
      values: resolvedOptions.file,
      metadataKey: "files",
    },
    {
      enabled: resolvedOptions.clearTests,
      optionKey: "test",
      clearFlag: "--clear-tests",
      valueFlag: "--test",
      values: resolvedOptions.test,
      metadataKey: "tests",
    },
    {
      enabled: resolvedOptions.clearDocs,
      optionKey: "doc",
      clearFlag: "--clear-docs",
      valueFlag: "--doc",
      values: resolvedOptions.doc,
      metadataKey: "docs",
    },
    {
      enabled: resolvedOptions.clearReminders,
      optionKey: "reminder",
      clearFlag: "--clear-reminders",
      valueFlag: "--reminder",
      values: resolvedOptions.reminder,
      metadataKey: "reminders",
    },
    {
      enabled: resolvedOptions.clearEvents,
      optionKey: "event",
      clearFlag: "--clear-events",
      valueFlag: "--event",
      values: resolvedOptions.event,
      metadataKey: "events",
    },
    {
      enabled: resolvedOptions.clearTypeOptions,
      optionKey: "typeOption",
      clearFlag: "--clear-type-options",
      valueFlag: "--type-option",
      values: resolvedOptions.typeOption,
      metadataKey: "type_options",
    },
  ];
  for (const definition of clearCollectionDefinitions) {
    if (!definition.enabled) {
      continue;
    }
    /* c8 ignore next -- clear+value conflict paths are covered by command-surface parser tests. */
    if (definition.values && definition.values.length > 0) {
      throw new PmCliError(
        `Cannot combine ${definition.clearFlag} with ${definition.valueFlag}`,
        EXIT_CODE.USAGE,
      );
    }
    explicitUnsets.add(definition.metadataKey);
    clearOptionKeys.add(definition.optionKey);
  }
  return { explicitUnsets, clearOptionKeys };
}

/**
 * Reject combining `--unset <field>` with the same field's scalar value flag
 * (for example `--unset goal --goal ...`) — the single-value analog of the
 * collection clear/value conflict enforced by {@link collectCreateClearTargets}.
 * The clear is judged by the stored field it empties, so an unset of a schema
 * field storing `author` meets `--author` as `--unset author` does (pm-u3f7di).
 */
function assertNoCreateScalarUnsetConflicts(
  resolvedOptions: CreateCommandOptions,
  unsetTargets: { metadataKeys: Set<string>; optionKeys: Set<string> },
): void {
  const clearedOptionKeys = new Set([...unsetTargets.optionKeys, ...createCoreOptionKeysStoring(unsetTargets.metadataKeys)]);
  const scalarOptionPresence: Record<string, boolean> = {
    tags: resolvedOptions.tags !== undefined,
    deadline: resolvedOptions.deadline !== undefined,
    estimatedMinutes: resolvedOptions.estimatedMinutes !== undefined,
    acceptanceCriteria: resolvedOptions.acceptanceCriteria !== undefined,
    /* c8 ignore next -- definitionOfReady option presence is covered by legacy migration tests. */
    definitionOfReady: resolvedOptions.definitionOfReady !== undefined,
    order:
      resolvedOptions.order !== undefined || resolvedOptions.rank !== undefined,
    goal: resolvedOptions.goal !== undefined,
    objective: resolvedOptions.objective !== undefined,
    value: resolvedOptions.value !== undefined,
    impact: resolvedOptions.impact !== undefined,
    outcome: resolvedOptions.outcome !== undefined,
    whyNow: resolvedOptions.whyNow !== undefined,
    author: resolvedOptions.author !== undefined,
    assignee: resolvedOptions.assignee !== undefined,
    parent: resolvedOptions.parent !== undefined,
    reviewer: resolvedOptions.reviewer !== undefined,
    risk: resolvedOptions.risk !== undefined,
    confidence: resolvedOptions.confidence !== undefined,
    sprint: resolvedOptions.sprint !== undefined,
    release: resolvedOptions.release !== undefined,
    blockedBy: resolvedOptions.blockedBy !== undefined,
    blockedReason: resolvedOptions.blockedReason !== undefined,
    unblockNote: resolvedOptions.unblockNote !== undefined,
    reporter: resolvedOptions.reporter !== undefined,
    severity: resolvedOptions.severity !== undefined,
    environment: resolvedOptions.environment !== undefined,
    reproSteps: resolvedOptions.reproSteps !== undefined,
    resolution: resolvedOptions.resolution !== undefined,
    expectedResult: resolvedOptions.expectedResult !== undefined,
    actualResult: resolvedOptions.actualResult !== undefined,
    affectedVersion: resolvedOptions.affectedVersion !== undefined,
    fixedVersion: resolvedOptions.fixedVersion !== undefined,
    component: resolvedOptions.component !== undefined,
    regression: resolvedOptions.regression !== undefined,
    customerImpact: resolvedOptions.customerImpact !== undefined,
  };
  /* c8 ignore next -- scalar unset conflict checks are covered by update/create argument contract tests. */
  for (const [optionKey, hasValue] of Object.entries(scalarOptionPresence)) {
    if (!hasValue || !clearedOptionKeys.has(optionKey)) {
      continue;
    }
    /* c8 ignore start -- every scalarOptionPresence key is in CREATE_OPTION_KEY_TO_UNSET_CANONICAL, so the `?? optionKey` fallback is unreachable. */
    const unsetField =
      CREATE_OPTION_KEY_TO_UNSET_CANONICAL.get(optionKey) ?? optionKey;
    /* c8 ignore stop */
    throw new PmCliError(
      `Cannot combine --unset ${unsetField} with ${commandOptionFlagLabel("create", optionKey)}`,
      EXIT_CODE.USAGE,
    );
  }
}

/** Reject the legacy literal `none`/`null` sentinel on any create scalar option, pointing the author at the modern `--unset <field>` clear syntax (surfacing the canonical unset key in the hint when the option maps to one). */
function assertNoLegacyCreateScalarTokens(
  resolvedOptions: CreateCommandOptions,
): void {
  if (isLiteralMutationInput(resolvedOptions)) return;
  const assertNoLegacyScalarToken = (
    value: string | undefined,
    optionKey: string,
  ): void => {
    if (isLiteralMutationInput(resolvedOptions, optionKey)) return;
    const unsetField = CREATE_OPTION_KEY_TO_UNSET_CANONICAL.get(optionKey);
    const hint = unsetField
      ? `Use --unset ${unsetField} to clear this field.`
      : undefined;
    assertNoLegacyNoneToken(
      value,
      commandOptionFlagLabel("create", optionKey),
      hint,
    );
  };
  assertNoLegacyScalarToken(resolvedOptions.tags, "tags");
  assertNoLegacyScalarToken(resolvedOptions.deadline, "deadline");
  assertNoLegacyScalarToken(
    resolvedOptions.estimatedMinutes,
    "estimatedMinutes",
  );
  assertNoLegacyScalarToken(
    resolvedOptions.acceptanceCriteria,
    "acceptanceCriteria",
  );
  /* c8 ignore next -- legacy none-token guard for definitionOfReady is covered in compatibility test suites. */
  assertNoLegacyScalarToken(
    resolvedOptions.definitionOfReady,
    "definitionOfReady",
  );
  assertNoLegacyScalarToken(
    resolvedOptions.order ?? resolvedOptions.rank,
    "order",
  );
  assertNoLegacyScalarToken(resolvedOptions.goal, "goal");
  assertNoLegacyScalarToken(resolvedOptions.objective, "objective");
  assertNoLegacyScalarToken(resolvedOptions.value, "value");
  assertNoLegacyScalarToken(resolvedOptions.impact, "impact");
  assertNoLegacyScalarToken(resolvedOptions.outcome, "outcome");
  assertNoLegacyScalarToken(resolvedOptions.whyNow, "whyNow");
  assertNoLegacyScalarToken(resolvedOptions.author, "author");
  assertNoLegacyScalarToken(resolvedOptions.assignee, "assignee");
  assertNoLegacyScalarToken(resolvedOptions.parent, "parent");
  assertNoLegacyScalarToken(resolvedOptions.reviewer, "reviewer");
  assertNoLegacyScalarToken(resolvedOptions.risk, "risk");
  assertNoLegacyScalarToken(resolvedOptions.confidence, "confidence");
  assertNoLegacyScalarToken(resolvedOptions.sprint, "sprint");
  assertNoLegacyScalarToken(resolvedOptions.release, "release");
  assertNoLegacyScalarToken(resolvedOptions.blockedBy, "blockedBy");
  assertNoLegacyScalarToken(resolvedOptions.blockedReason, "blockedReason");
  assertNoLegacyScalarToken(resolvedOptions.unblockNote, "unblockNote");
  assertNoLegacyScalarToken(resolvedOptions.reporter, "reporter");
  assertNoLegacyScalarToken(resolvedOptions.severity, "severity");
  assertNoLegacyScalarToken(resolvedOptions.environment, "environment");
  assertNoLegacyScalarToken(resolvedOptions.reproSteps, "reproSteps");
  assertNoLegacyScalarToken(resolvedOptions.resolution, "resolution");
  assertNoLegacyScalarToken(resolvedOptions.expectedResult, "expectedResult");
  assertNoLegacyScalarToken(resolvedOptions.actualResult, "actualResult");
  assertNoLegacyScalarToken(resolvedOptions.affectedVersion, "affectedVersion");
  assertNoLegacyScalarToken(resolvedOptions.fixedVersion, "fixedVersion");
  assertNoLegacyScalarToken(resolvedOptions.component, "component");
  assertNoLegacyScalarToken(resolvedOptions.regression, "regression");
  assertNoLegacyScalarToken(resolvedOptions.customerImpact, "customerImpact");
}

/** Reject combining `--unset <field>` with an extension-registered or runtime-schema field's value flag. These custom fields are validated separately from the built-in scalar options but honor the same clear/value mutual exclusion. */
function assertNoCreateFieldUnsetConflicts(
  registeredItemFieldValues: Record<string, unknown>,
  runtimeCreateFieldValues: { values?: Record<string, unknown> },
  unsetTargets: { metadataKeys: Set<string> },
): void {
  for (const fieldKey of Object.keys(registeredItemFieldValues)) {
    if (!unsetTargets.metadataKeys.has(fieldKey)) {
      continue;
    }
    throw new PmCliError(
      `Cannot combine --unset ${fieldKey.replaceAll("_", "-")} with --field ${fieldKey}=...`,
      EXIT_CODE.USAGE,
    );
  }
  /* c8 ignore start -- collectRuntimeCreateFieldValues always returns a `values` object, so the `?? {}` fallback is unreachable. */
  for (const fieldKey of Object.keys(runtimeCreateFieldValues.values ?? {})) {
    /* c8 ignore stop */
    if (!unsetTargets.metadataKeys.has(fieldKey)) {
      continue;
    }
    throw new PmCliError(
      `Cannot combine --unset ${fieldKey.replaceAll("_", "-")} with its value flag`,
      EXIT_CODE.USAGE,
    );
  }
}

/** Resolve the new item's tags: an empty list when `--unset tags` clears the field (rejecting a contradictory `--add-tags`), otherwise the parsed `--tags` merged with any additive `--add-tags`. */
function resolveCreateTags(
  unsetKeys: ReadonlySet<string>,
  resolvedOptions: CreateCommandOptions,
): string[] {
  if (
    unsetKeys.has("tags") &&
    Array.isArray(resolvedOptions.addTags) &&
    resolvedOptions.addTags.length > 0
  ) {
    throw new PmCliError(
      "Cannot combine --unset tags with --add-tags",
      EXIT_CODE.USAGE,
    );
  }
  const baseTags = unsetKeys.has("tags")
    ? []
    : resolvedOptions.tags !== undefined
      ? parseTags(resolvedOptions.tags)
      : [];
  return mergeAdditiveTags(baseTags, resolvedOptions.addTags);
}

/** Resolve the new item's integer `order`: `undefined` when cleared/absent, else the parsed value. Rejects mismatched `--order`/`--rank` and non-integer values. */
function resolveCreateOrder(
  unsetKeys: ReadonlySet<string>,
  resolvedOptions: CreateCommandOptions,
): number | undefined {
  if (
    resolvedOptions.order !== undefined &&
    resolvedOptions.rank !== undefined &&
    resolvedOptions.order !== resolvedOptions.rank
  ) {
    throw new PmCliError(
      "--order and --rank must match when both are provided",
      EXIT_CODE.USAGE,
    );
  }
  const orderRaw = resolvedOptions.order ?? resolvedOptions.rank;
  const order = resolveUnsettableTransformed(
    unsetKeys,
    "order",
    orderRaw,
    (raw) => parseOptionalNumber(raw, "order"),
  );
  if (order !== undefined && !Number.isInteger(order)) {
    throw new PmCliError("Order must be an integer", EXIT_CODE.USAGE);
  }
  return order;
}

/** The text a create schema field stores under a metadata key; a blank or a value of another type is no text. */
function storedCreateText(runtimeValues: Readonly<Record<string, unknown>>, metadataKey: string): string | undefined {
  const value = runtimeValues[metadataKey];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/**
 * Judge the close reason the item will hold, which a create schema field may store as it may store the status. Closing
 * takes a text, so a field that stores none never erases the reason judged here. In any other status the item keeps what
 * the field stores, text or not, and nothing is lost that a warning could report.
 */
function settleCreateCloseReason(status: ItemStatus, statusRegistry: RuntimeStatusRegistry, settings: PmSettings, resolvedOptions: CreateCommandOptions, resolution: string | undefined, nowValue: string, runtimeValues: Record<string, unknown>): ReturnType<typeof resolveCreateCloseReason> {
  const stored = storedCreateText(runtimeValues, "close_reason");
  const judged = resolveCreateCloseReason(status, statusRegistry, settings, stored === undefined ? resolvedOptions : { ...resolvedOptions, closeReason: stored }, storedCreateText(runtimeValues, "resolution") ?? resolution, nowValue);
  const blank = runtimeValues.close_reason === undefined || (stored === undefined && typeof runtimeValues.close_reason === "string");
  if (status !== statusRegistry.close_status && !blank) return { ...judged, closeReason: stored, warnings: [] };
  if (stored === undefined && judged.closeReason !== undefined) delete runtimeValues.close_reason;
  return judged;
}

/** Judge the completion time a create schema field stores. An empty one never erases the time the create gives the item. */
function settleCreateCompletionField(runtimeValues: Record<string, unknown>, fieldRegistry: RuntimeFieldRegistry, status: ItemStatus, statusRegistry: RuntimeStatusRegistry, nowValue: string): void {
  const { completed_at: given } = runtimeValues;
  if (given === undefined) return;
  if (String(given).trim() === "") delete runtimeValues.completed_at;
  else runtimeValues.completed_at = schemaFieldValue("completed_at", given, fieldRegistry.definitions, status, statusRegistry, nowValue);
}

/**
 * Resolve the reason an item created in a terminal status stores. The closure
 * policies judge only the close status; another one, such as canceled, stores
 * the reason it was given, as an update to it does, and an active one has no
 * end to explain, so the unused reason is reported.
 */
function resolveCreateCloseReason(
  status: ItemStatus,
  statusRegistry: RuntimeStatusRegistry,
  settings: PmSettings,
  resolvedOptions: CreateCommandOptions,
  resolution: string | undefined,
  nowValue: string,
): {
  closeReason: string | undefined;
  completedAt: string | undefined;
  warnings: string[];
} {
  const completedAt = completionTimeOfCreate(resolvedOptions.completedAt, status, statusRegistry, nowValue);
  if (status !== statusRegistry.close_status) {
    const given = resolvedOptions.closeReason;
    if (given === undefined || isTerminalStatus(status, statusRegistry)) return { closeReason: given, completedAt, warnings: [] };
    return { closeReason: undefined, completedAt, warnings: [`close_reason_not_stored:${status}:a close reason explains a terminal status`] };
  }
  const reasonInput = settings.governance.require_close_reason
    ? {
        explicit: resolvedOptions.closeReason ?? resolvedOptions.message,
        resolution,
      }
    : { explicit: resolvedOptions.closeReason };
  return {
    closeReason: requireTerminalReasonWithRecovery(
      reasonInput,
      settings.governance.require_close_reason,
      { operation: "create", status },
    ).closeReason,
    completedAt,
    warnings: [],
  };
}

/** Everything one create commits. */
interface CreatedItemWrite {
  pmRoot: string;
  type: string;
  id: string;
  settings: PmSettings;
  typeRegistry: ItemTypeRegistry;
  author: string;
  extensionFieldNames: ReturnType<typeof collectRegisteredItemFieldNames>;
  afterDocument: ItemDocument;
  beforeDocument: ItemDocument;
  historyMessage: string | undefined;
  changedFields: ReturnType<typeof buildChangedFields>;
  nowValue: string;
  similarityCandidate: {
    title: string;
    description: string;
    body: string;
  };
  allowDuplicate: boolean | undefined;
}

/** Commit a freshly built item under its per-id lock: write the serialized document, append the create history entry (rolling back the item file if the history append throws), run the item + history `onWrite` hooks, and record the after-command affected item. Returns the collected hook warnings; the lock is always released. */
function writeCreatedItem(params: CreatedItemWrite): Promise<string[]> {
  return withOwnAttribution((attributed) => commitCreatedItem(params, attributed));
}

/** Perform the locked write of one create; `attributed` reads what the bulk operation or transaction step around it says about it. */
async function commitCreatedItem(params: CreatedItemWrite, attributed: AttributedReader): Promise<string[]> {
  const {
    pmRoot,
    type,
    id,
    settings,
    typeRegistry,
    author,
    extensionFieldNames,
    afterDocument,
    beforeDocument,
    historyMessage,
    changedFields,
    nowValue,
    similarityCandidate,
    allowDuplicate,
  } = params;
  const itemPath = getItemPath(
    pmRoot,
    type,
    id,
    settings.item_format,
    typeRegistry.type_to_folder,
  );
  const historyPath = getHistoryPath(pmRoot, id);
  const relationshipRegistry = resolveWorkspaceRelationshipKindRegistry();
  const hierarchyMutationRequired =
    afterDocument.metadata.parent !== undefined ||
    (afterDocument.metadata.dependencies ?? []).some(
      (dependency) => relationshipKindNeedsIntegrityLock(dependency.kind, relationshipRegistry),
    );
  const hierarchyLockRelease = await acquireHierarchyMutationLock({
    pmRoot,
    author,
    ttlSeconds: settings.locks.ttl_seconds,
    waitMs: settings.locks.wait_ms,
    required: hierarchyMutationRequired,
  });
  let hierarchyLockHeld = hierarchyMutationRequired;
  let hookWarnings: string[] = [];
  try {
    const lease = await acquireLockLease(
      pmRoot,
      id,
      settings.locks.ttl_seconds,
      author,
      false,
      settings.governance.force_required_for_stale_lock,
      settings.locks.wait_ms,
    );
    try {
      const graphBeforeCreate =
        afterDocument.metadata.parent !== undefined ||
        (afterDocument.metadata.dependencies !== undefined &&
          afterDocument.metadata.dependencies.length > 0)
          ? await listAllItemMetadataLight(
              pmRoot,
              settings.item_format,
              typeRegistry.type_to_folder,
              undefined,
              settings.schema,
            )
          : undefined;
      const existing = await locateItem(
        pmRoot,
        id,
        settings.id_prefix,
        settings.item_format,
        typeRegistry.type_to_folder,
      );
      if (existing) {
        throw new PmCliError(`Item "${id}" already exists`, EXIT_CODE.CONFLICT, {
          code: "item_already_exists",
          id: existing.id,
          path: existing.itemPath,
          required: "Read the existing item before deciding whether to update it or create a different ID.",
          nextSteps: [`Inspect the existing item with pm get ${existing.id}.`],
        });
      }
      if (graphBeforeCreate) {
        assertNonHierarchyCardinalityMutationAllowed(graphBeforeCreate, [...graphBeforeCreate, afterDocument.metadata], relationshipRegistry);
        const statusRegistry = resolveRuntimeStatusRegistry(settings.schema);
        assertHierarchyMutationAllowed(
          graphBeforeCreate,
          [...graphBeforeCreate, afterDocument.metadata],
          id,
          (status) => isTerminalStatus(status, statusRegistry),
          relationshipRegistry,
        );
      }
      const workflowPolicy = await enforceWorkflowMutation({
        pmRoot, settings, operation: "create", author, before: null, after: afterDocument,
      });
      await runActiveBeforeMutationHooks({
        pm_root: pmRoot,
        operation: "create",
        before: null,
        after: afterDocument,
        changed_fields: changedFields,
        author,
        sdk: createMutationGuardSdk({
          pmRoot,
          settings,
          typeToFolder: typeRegistry.type_to_folder,
        }),
      });
      const releaseDerivedIndexLock = await acquireItemMetadataDerivedIndexLock(
        pmRoot,
        author,
        {
          required:
            settings.governance.duplicate_detection_mode === "strict" &&
            allowDuplicate !== true,
        },
      );
      let derivedIndexWarnings: string[] = [];
      try {
        if (
          settings.governance.duplicate_detection_mode === "strict" &&
          allowDuplicate !== true
        ) {
          await evaluateSimilarityGovernance(similarityCandidate, {
            pmRoot,
            mode: "strict",
            threshold: settings.governance.duplicate_detection_threshold,
            limit: settings.governance.duplicate_detection_limit,
            allowDuplicate: false,
          });
        }
        const contents = serializeItemDocument(afterDocument, { format: settings.item_format, schema: settings.schema, extensionFieldNames });
        assertStoredContentsReadable(id, itemPath, contents, { settings, extensionFieldNames, document: afterDocument });
        const startedFrom = await readVerifiedItemMetadataGeneration(pmRoot, releaseDerivedIndexLock);
        // Policies, guards and governance may outlast the lock TTL: a lease taken over meanwhile refuses instead of overwriting.
        await lease.fence(async () => {
          await writeFileAtomic(itemPath, contents);
          try {
            const entry = createHistoryEntry({
              nowIso: nowValue,
              author,
              op: "create",
              before: beforeDocument,
              after: afterDocument,
              message: historyMessage,
              context: historyContextOrUndefined({
                ...attributed(() => attributedHistoryContext(pmRoot, id)),
                ...(workflowPolicy.decisions.length === 0 ? {} : { workflow_policies: workflowPolicy.decisions }),
              }),
            });
            await appendHistoryEntry(historyPath, entry);
          } catch (error: unknown) {
            await removeFileIfExists(itemPath);
            throw error;
          }
        });
        if (hierarchyLockHeld) {
          await hierarchyLockRelease();
          hierarchyLockHeld = false;
        }
        derivedIndexWarnings = await publishItemMetadataDerivedIndex({
          pmRoot,
          preferredFormat: settings.item_format,
          typeToFolder: typeRegistry.type_to_folder,
          schema: settings.schema,
          itemPath,
          document: afterDocument,
        }, startedFrom);
      } finally {
        await releaseDerivedIndexLock();
      }
      hookWarnings = [
        ...workflowPolicy.warnings,
        ...(graphBeforeCreate
          ? collectNewOrderingCycleWarnings(
              graphBeforeCreate,
              [...graphBeforeCreate, afterDocument.metadata],
              id,
            )
          : []),
        ...derivedIndexWarnings,
        ...(await runActiveOnWriteHooks({
          path: itemPath,
          scope: "project",
          op: "create",
          item_id: afterDocument.metadata.id,
          item_type: afterDocument.metadata.type,
          before: beforeDocument,
          after: afterDocument,
          changed_fields: changedFields,
        })),
        ...(await runActiveOnWriteHooks({
          path: historyPath,
          scope: "project",
          op: "create:history",
          item_id: afterDocument.metadata.id,
          item_type: afterDocument.metadata.type,
          before: beforeDocument,
          after: afterDocument,
          changed_fields: changedFields,
        })),
      ];
      recordAfterCommandAffectedItem({
        id: afterDocument.metadata.id,
        op: "create",
        item_type: afterDocument.metadata.type,
        status: afterDocument.metadata.status,
        current: projectAfterCommandItemSnapshot(
          afterDocument.metadata,
          changedFields,
        ),
        changed_fields: changedFields,
      });
    } finally {
      await lease.release();
    }
  } finally {
    if (hierarchyLockHeld) await hierarchyLockRelease();
  }
  return hookWarnings;
}

/** The selected template's provenance a create hands its strict refusals. */
interface CreateTemplateProvenance extends StrictCreateTemplateClears {
  suppliesDeferList: boolean;
}

/**
 * The destination status a workflow policy would judge, or undefined when the request leaves it open: an explicit
 * status, else the type default, unless `--blocked-by` may still move a default status to a blocked one, or the
 * refusal itself asks the caller for a status, or for a blocker without one, or a schema field may store the status.
 */
function createProbeStatus(
  typeDefinition: ResolvedItemTypeDefinition,
  options: CreateCommandOptions,
  statusRegistry: RuntimeStatusRegistry,
  refusedOptionKeys: readonly string[],
  runtimeFields: readonly RuntimeFieldDefinitionResolved[],
): string | undefined {
  // Schema-field values are applied after the core status, so a create field that stores `status` can replace it.
  if (refusedOptionKeys.includes("status") || runtimeFields.some((field) => field.metadata_key === "status" && field.commands.includes("create"))) return undefined;
  if (options.status !== undefined) return normalizeStatusInput(options.status, statusRegistry) ?? undefined;
  // The default may be an alias (`workflow.open_status: todo`); create stores, and policies select, the canonical id.
  return options.blockedBy === undefined && !refusedOptionKeys.includes("blockedBy") ? normalizeStatusInput(resolveCreateDefaultStatus(typeDefinition, statusRegistry), statusRegistry) : undefined;
}

/**
 * Whether a retry with a template that clears the author needs one: the type requires it, a required create field stores it, or
 * every stored item must hold it whatever command declares the field. A stated author needs it too once a retry drops the unset
 * list masking the template's clear, which it then meets; and a type that disables the author option refuses the restored
 * clear itself (pm-u3f7di).
 */
function retryNeedsAuthor(template: CreateTemplateProvenance | undefined, typeDefinition: ResolvedItemTypeDefinition, runtimeFields: readonly RuntimeFieldDefinitionResolved[]): boolean {
  if (template?.maskedAuthorConflict === true) return true;
  const policy = resolveCommandOptionPolicyState(typeDefinition, "create", buildRequiredCreateOptions(typeDefinition, "strict"));
  if (policy.required.includes("author") || policy.disabled.includes("author")) return true;
  const type = typeDefinition.name;
  return runtimeFields.some((field) => field.metadata_key === "author" && ((field.commands.includes("create") && shouldRequireFieldOnCreate(field, type)) || missingRequiredSchemaFields({}, [field], type).length > 0));
}

/**
 * The route context a create hands its strict refusals: they offer only the routes the rest of this create admits,
 * reading workflow policies only when refusing, probed with the request's type and destination status. A create
 * schema field that stores `type` is applied after the selected type, so the stored type, and every requirement it
 * carries, stays unknown: both routes are withheld.
 */
function buildCreateRouteContext(params: {
  pmRoot: string;
  typeDefinition: ResolvedItemTypeDefinition;
  options: CreateCommandOptions;
  runtimeFields: readonly RuntimeFieldDefinitionResolved[];
  statusRegistry: RuntimeStatusRegistry;
  template: CreateTemplateProvenance | undefined;
  deferredFields: readonly string[];
  /** The author the create writes as, whom field-writer declarations judge. */
  author: string;
  /** The fields the request's unset entries clear. */
  unsetFields: ReadonlyArray<{ optionKey: string; metadataKey: string }>;
}): StrictCreateRouteContext {
  const { typeDefinition, options, template } = params;
  const type = typeDefinition.name;
  // A deferral conflicts with an unset of the same stored field. A template's unset gives way to the deferral; the caller's own
  // stays in the retry unless it is the clear the refusal replaces, so a field it clears cannot be deferred.
  const keptUnsets = params.unsetFields.filter((field) => template?.clearedOptionKeys.has(field.optionKey) !== true);
  const unsetHeld = (optionKeys: readonly string[]): string[] =>
    DEFERRABLE_ITEM_FIELDS.filter((entry) => keptUnsets.some((field) => field.metadataKey === entry.field && !optionKeys.includes(field.optionKey))).map((entry) => entry.option);
  if (params.runtimeFields.some((field) => field.metadata_key === "type" && field.commands.includes("create"))) {
    // The destination type is undecided, so a workflow policy may require the author a template clears (pm-u3f7di).
    const authorBlock = (retry: StrictCreateRetry | undefined) =>
      template !== undefined && templateAuthorClear(template, retry) !== undefined ? { templateBlocksRetry: { template: template.name, cause: "author_required" as const } } : {};
    return { routes: async (_optionKeys, retry) => ({ progressiveRelaxes: false, deferFields: [], ...authorBlock(retry) }), template };
  }
  // A custom type option takes its key before create reads it: one named `defer` or `deferReason` swallows that deferral input,
  // and one a schema field storing a deferrable field also reads is pruned by that field's deferral.
  const typeOptionKeys = new Set(typeDefinition.options.map((option) => option.key));
  const typeOptionHeld = DEFERRABLE_ITEM_FIELDS.filter((entry) => typeOptionKeys.has("defer") || typeOptionKeys.has("deferReason") || params.runtimeFields.some((field) =>
    field.commands.includes("create") && field.metadata_key === entry.field && resolveCandidateOptionKeys(field).some((key) => typeOptionKeys.has(key)))).map((entry) => entry.option);
  return strictCreateRouteContext({
    progressiveRequired: () => new Set(resolveCommandOptionPolicyState(typeDefinition, "create", buildRequiredCreateOptions(typeDefinition, "progressive")).required),
    runtime: (optionKeys) => {
      const constraints = resolveRuntimeClearConstraints(optionKeys, params.runtimeFields, type, options as Record<string, unknown>);
      return { ...constraints, undeferrable: new Set([...constraints.undeferrable, ...unsetHeld(optionKeys), ...typeOptionHeld]) };
    },
    workflow: async (optionKeys) =>
      withSchemaFieldReaders(
        await readCreateWorkflowFieldRequirement(params.pmRoot, { type, status: createProbeStatus(typeDefinition, options, params.statusRegistry, optionKeys, params.runtimeFields) }),
        // The deferral step repeats the request's own deferrals, so their options are judged the same way.
        [...optionKeys, ...DEFERRABLE_ITEM_FIELDS.filter((entry) => params.deferredFields.includes(entry.field)).map((entry) => entry.option)],
        params.runtimeFields,
      ),
    deferralAdmitted: (optionKeys) =>
      readCreateDeferralAdmission(params.pmRoot, { type, status: createProbeStatus(typeDefinition, options, params.statusRegistry, optionKeys, params.runtimeFields) }, params.author, params.runtimeFields),
    template,
    authorNeeded: () => retryNeedsAuthor(template, typeDefinition, params.runtimeFields),
    ...(params.deferredFields.length === 0
      ? {}
      : { existingDeferral: { fields: params.deferredFields, ...(template?.suppliesDeferList === true ? { template: template.name } : {}) } }),
  });
}

/** Refuse the create for every missing required input, offering in strict mode only the routes the rest of the create admits. */
async function refuseMissingCreateOptions(params: {
  combinedMissingFlags: string[];
  missingRequiredCreateOptions: readonly string[];
  missingRequiredCreateFlags: string[];
  missingRequiredTypeOptionKeys: string[];
  missingRequiredRuntimeFields: RuntimeFieldDefinitionResolved[];
  typeDefinition: ResolvedItemTypeDefinition;
  openStatus: string;
  createMode: CreateMode;
  audience: MutationInputAudience;
  routeContext: StrictCreateRouteContext;
}): Promise<never> {
  const { combinedMissingFlags, missingRequiredCreateFlags, typeDefinition } = params;
  return assertNoMissingRequiredCreateOptions({
    combinedMissingFlags,
    type: typeDefinition.name,
    typeExample: buildTypeSpecificCreateExample(typeDefinition, missingRequiredCreateFlags, params.missingRequiredTypeOptionKeys, params.openStatus),
    missingRequiredRuntimeFields: params.missingRequiredRuntimeFields,
    schedulePresetType: SCHEDULE_CREATE_PRESET_TYPES.has(typeDefinition.name),
    audience: params.audience,
    // Required type options and schema-field flags stay required in every create mode. A template's contested clear
    // meets every retry with the template, so it withholds every route (pm-u3f7di).
    routes: params.createMode === "strict" ? await params.routeContext.routes(params.missingRequiredCreateOptions, { alsoRequiredInEveryMode: combinedMissingFlags.length > missingRequiredCreateFlags.length }) : undefined,
  });
}

/** Implements run create for the public runtime surface of this module. */
export async function runCreate(
  input: CreateOperationOptions,
  global: GlobalOptions,
): Promise<CreateResult> {
  const { input: statedInput, clientDefaultAuthor: splitAuthor } = splitClientDefaultAuthor(input, global);
  // Typed nulls on clearable fields fold into unset here, and value validation refuses any other null (GH-1655).
  const options = prepareNativeMutationOptions("create", statedInput) as CreateCommandOptions;
  // Refusals speak the caller's vocabulary: CLI flags, or SDK option keys (GH-1655).
  const audience = mutationInputAudience(options);
  let resolvedOptions = normalizeLegacyNoneCreateOptions(
    await resolveCreateTransportInputs(options),
  );
  const pmRoot = resolvePmRoot(process.cwd(), global.path);
  await assertInitializedTracker(pmRoot);

  const settings = await readSettings(pmRoot);
  const statusRegistry = resolveRuntimeStatusRegistry(settings.schema);
  const runtimeFieldRegistry = resolveRuntimeFieldRegistry(settings.schema);
  const settled = settleDefaultAuthor(resolvedOptions, splitAuthor, options.author, runtimeFieldRegistry.definitions);
  const { clientDefaultAuthor, keepsBlankAuthor } = settled;
  resolvedOptions = settled.resolvedOptions;
  const typeRegistry = resolveItemTypeRegistry(
    settings,
    getActiveExtensionRegistrations(),
  );
  const callerOptions = { ...resolvedOptions } as Record<string, unknown>;
  const typeSelection = await resolveCreateTypeSelection(
    resolvedOptions,
    global,
    pmRoot,
    settings,
    typeRegistry,
  );
  resolvedOptions = typeSelection.resolvedOptions;
  const settledStatus = settleCreateStatus(callerOptions, resolvedOptions as Record<string, unknown>, runtimeFieldRegistry.definitions, statusRegistry);
  const { typeDefinition, type, createMode } = typeSelection;
  const unsetTargets = parseCreateUnsetTargets(
    resolvedOptions.unset,
    runtimeFieldRegistry,
  );
  dropBlankTemplateAuthor(resolvedOptions, keepsBlankAuthor);
  const { explicitUnsets, clearOptionKeys } = collectCreateClearTargets(
    resolvedOptions,
    unsetTargets,
  );
  const templateName = typeSelection.template?.name;
  withTemplateConflictHint(templateName, () => assertNoCreateScalarUnsetConflicts(resolvedOptions, unsetTargets));
  assertNoLegacyCreateScalarTokens(resolvedOptions);
  const deferrals = resolveCreateDeferrals(resolvedOptions, audience);
  const extensionRegistrations = getActiveExtensionRegistrations();
  const extensionFieldNames = collectRegisteredItemFieldNames(extensionRegistrations);
  const registeredItemFieldValues = parseRegisteredItemFieldAssignments(resolvedOptions.field, extensionRegistrations, resolveCoreFieldRecovery, createSchemaFieldRecoveryResolver(runtimeFieldRegistry, "create", resolvedOptions as Record<string, unknown>));
  const runtimeCreateFieldValues = withSettledStatus(collectRuntimeCreateFieldValues(resolvedOptions as Record<string, unknown>, runtimeFieldRegistry, type), settledStatus);
  // Every contradiction in the option input (a template's included) refuses before the strict contract, so no strict
  // refusal offers a retry that meets one: the retry would carry it unchanged (pm-u3f7di).
  const { tags, order } = withTemplateConflictHint(templateName, () => {
    assertNoCreateDeferralConflicts(deferrals, resolvedOptions, unsetTargets.metadataKeys, audience, runtimeCreateFieldValues.values);
    assertNoCreateFieldUnsetConflicts(registeredItemFieldValues, runtimeCreateFieldValues, unsetTargets);
    return { tags: resolveCreateTags(unsetTargets.metadataKeys, resolvedOptions), order: resolveCreateOrder(unsetTargets.metadataKeys, resolvedOptions) };
  });

  const author = resolveAuthor(
    attributionAuthorCandidate(resolvedOptions.author, clientDefaultAuthor),
    settings.author_default,
  );
  assertCreateCanStoreRequiredFields(runtimeFieldRegistry.definitions, typeDefinition.name, extensionFieldNames, runtimeCreateFieldValues.values);
  const routeContext = buildCreateRouteContext({
    pmRoot,
    typeDefinition,
    options: resolvedOptions,
    runtimeFields: runtimeFieldRegistry.definitions,
    statusRegistry,
    template: typeSelection.template,
    deferredFields: deferrals.fields.map((entry) => entry.field),
    author,
    unsetFields: resolveCreateUnsetFields(resolvedOptions.unset, runtimeFieldRegistry),
  });
  const satisfiedOptionKeys = new Set([...deferrals.optionKeys, ...stepSuppliedOptionKeys(pmRoot, resolvedOptions.id, settings.id_prefix)]);
  const missingRequiredCreateOptions = await requireCreateOptionByType(typeDefinition, resolvedOptions, createMode, clearOptionKeys, unsetTargets.metadataKeys, author, satisfiedOptionKeys, audience, routeContext);
  const missingRequiredCreateFlags = missingCreateOptionFlags(missingRequiredCreateOptions);
  const nowValue = nowIso();

  const dependencies = parseDependencies(
    resolvedOptions.dep,
    nowValue,
    settings.id_prefix,
    author,
  );
  const comments = parseLogSeed(
    "--comment",
    resolvedOptions.comment,
    nowValue,
    author,
  );
  const notes = parseLogSeed("--note", resolvedOptions.note, nowValue, author);
  const learnings = parseLogSeed(
    "--learning",
    resolvedOptions.learning,
    nowValue,
    author,
  );
  const files = parseFiles(resolvedOptions.file);
  const tests = parseTests(resolvedOptions.test);
  tests.values = await attachLinkedTestMutationProvenance(
    tests.values,
    author,
    nowValue,
  );
  const docs = parseDocs(resolvedOptions.doc);
  const reminders = parseReminders(resolvedOptions.reminder, nowValue);
  const events = parseEvents(resolvedOptions.event, nowValue);
  const typeOptions = parseTypeOptions(resolvedOptions.typeOption);
  const validatedTypeOptions = validateTypeOptions(
    type,
    typeOptions.values,
    typeRegistry,
  );
  // A deferral satisfies a schema field's create requirement for the key it writes, as it does a type's.
  runtimeCreateFieldValues.missing_required_flags = withoutDeferredRuntimeRequirements(runtimeCreateFieldValues.missing_required_flags, deferrals, runtimeFieldRegistry.definitions, type, resolvedOptions as Record<string, unknown>);
  const missingRequiredRuntimeFlagSet = new Set(
    runtimeCreateFieldValues.missing_required_flags,
  );
  const missingRequiredRuntimeFields = runtimeFieldRegistry.definitions.filter(
    (field) => missingRequiredRuntimeFlagSet.has(`--${field.cli_flag}`),
  );
  const missingRequiredTypeOptionKeys = collectMissingRequiredTypeOptionKeys(
    validatedTypeOptions.errors,
    type,
  );
  const missingRequiredTypeOptionFlags = missingRequiredTypeOptionKeys.map(
    (key) => `--type-option ${key}=<value>`,
  );
  const combinedMissingFlags = [
    ...new Set([
      ...missingRequiredCreateFlags,
      ...missingRequiredTypeOptionFlags,
      /* c8 ignore next -- runtime-required flag aggregation is covered in runtime schema create tests. */
      ...runtimeCreateFieldValues.missing_required_flags,
    ]),
  ].sort((left, right) => left.localeCompare(right));
  if (combinedMissingFlags.length > 0) {
    await refuseMissingCreateOptions({ combinedMissingFlags, missingRequiredCreateOptions, missingRequiredCreateFlags, missingRequiredTypeOptionKeys, missingRequiredRuntimeFields, typeDefinition, openStatus: statusRegistry.open_status, createMode, audience, routeContext });
  }
  assertNoInvalidTypeOptions(
    validatedTypeOptions.errors,
    type,
    typeDefinition,
    statusRegistry,
  );

  const id = await resolveCreateItemId({
    pmRoot,
    settings,
    typeRegistry,
    explicitId: resolvedOptions.id,
  });
  let status =
    resolvedOptions.status !== undefined
      ? parseStatusValue(resolvedOptions.status, statusRegistry)
      : resolveCreateDefaultStatus(typeDefinition, statusRegistry);
  const priority =
    resolvedOptions.priority !== undefined
      ? resolvePriority(resolvedOptions.priority)
      : 2;
  const unsetKeys = unsetTargets.metadataKeys;
  const deadline = resolveUnsettableTransformed(
    unsetKeys,
    "deadline",
    resolvedOptions.deadline,
    (raw) => resolveIsoOrRelative(raw, new Date(nowValue), "deadline"),
  );
  const estimatedMinutes = resolveUnsettableTransformed(
    unsetKeys,
    "estimated_minutes",
    resolvedOptions.estimatedMinutes,
    (raw) => parseOptionalNonNegativeInteger(raw, "estimated-minutes"),
  );
  const acceptanceCriteria = resolveUnsettableOptionalString(
    unsetKeys,
    "acceptance_criteria",
    resolvedOptions.acceptanceCriteria,
  );
  const definitionOfReady = resolveUnsettableOptionalString(
    unsetKeys,
    "definition_of_ready",
    resolvedOptions.definitionOfReady,
  );
  const goal = resolveUnsettableOptionalString(
    unsetKeys,
    "goal",
    resolvedOptions.goal,
  );
  const objective = resolveUnsettableOptionalString(
    unsetKeys,
    "objective",
    resolvedOptions.objective,
  );
  const value = resolveUnsettableOptionalString(
    unsetKeys,
    "value",
    resolvedOptions.value,
  );
  const impact = resolveUnsettableOptionalString(
    unsetKeys,
    "impact",
    resolvedOptions.impact,
  );
  const outcome = resolveUnsettableOptionalString(
    unsetKeys,
    "outcome",
    resolvedOptions.outcome,
  );
  const whyNow = resolveUnsettableOptionalString(
    unsetKeys,
    "why_now",
    resolvedOptions.whyNow,
  );
  const assignee = resolveUnsettableOptionalString(
    unsetKeys,
    "assignee",
    resolvedOptions.assignee,
  );
  const authorValue = unsetKeys.has("author")
    ? undefined
    : (parseOptionalString(resolvedOptions.author) ?? author);
  // GH-161 (pm-72xf): inherit the session-focused parent when no explicit
  // --parent was supplied and parent is not being unset; an explicit --parent
  // (including `--parent ""`) overrides focus. The inherited value flows through
  // the same locate/validate path below as an explicit parent.
  const initialParent = resolveUnsettableOptionalString(
    unsetKeys,
    "parent",
    resolvedOptions.parent,
  );
  const inheritedParent = await inheritFocusedParent(
    initialParent,
    resolvedOptions,
    unsetKeys,
    pmRoot,
  );
  let parent = inheritedParent.parent;
  const parentSource = inheritedParent.parentSource;
  const reviewer = resolveUnsettableOptionalString(
    unsetKeys,
    "reviewer",
    resolvedOptions.reviewer,
  );
  const risk = resolveUnsettableTransformed(
    unsetKeys,
    "risk",
    resolvedOptions.risk,
    (raw) => ensureEnumValue(normalizeRiskInput(raw), RISK_VALUES, "risk"),
  );
  const confidence = resolveUnsettableTransformed(
    unsetKeys,
    "confidence",
    resolvedOptions.confidence,
    (raw) => parseConfidenceInput(raw),
  );
  const parentReferencePolicy =
    resolvedOptions.allowMissingParent === true &&
    settings.validation.parent_reference === "strict_error"
      ? "warn"
      : settings.validation.parent_reference;
  const sprintReleasePolicy = settings.validation.sprint_release_format;
  const validationWarnings: string[] = [
    ...typeSelection.warnings,
    ...collectCreateScheduleWarnings(
      type,
      id,
      deadline,
      reminders.values,
      events.values,
    ),
  ];
  const parentValidation = await resolveCreateParentWithWarnings({
    itemId: id,
    parent,
    pmRoot,
    settings,
    typeRegistry,
    policy: parentReferencePolicy,
    audience,
  });
  parent = parentValidation.parent;
  validationWarnings.push(...parentValidation.warnings);
  const sprintResolved = resolveCreateSprintOrRelease(
    unsetKeys,
    "sprint",
    resolvedOptions.sprint,
    "sprint",
    sprintReleasePolicy,
    audience,
  );
  const sprint = sprintResolved.value;
  validationWarnings.push(...sprintResolved.warnings);
  const releaseResolved = resolveCreateSprintOrRelease(
    unsetKeys,
    "release",
    resolvedOptions.release,
    "release",
    sprintReleasePolicy,
    audience,
  );
  const release = releaseResolved.value;
  validationWarnings.push(...releaseResolved.warnings);
  const blockedBy = resolveUnsettableOptionalString(
    unsetKeys,
    "blocked_by",
    resolvedOptions.blockedBy,
  );
  const blockedByResolution = await resolveCreateBlockedByDependency({
    pmRoot,
    settings,
    typeRegistry,
    statusRegistry,
    blockedBy,
    dependencyValues: dependencies.values,
    status,
    statusExplicit: resolvedOptions.status !== undefined,
    nowValue,
    author,
  });
  const dependencyValues = blockedByResolution.dependencyValues;
  assertDependencyEdgesAllowed(id, dependencyValues);
  validationWarnings.push(
    ...(await assertDependencyTargetsResolvable({
      pmRoot,
      dependencies: dependencyValues,
      idPrefix: settings.id_prefix,
      itemFormat: settings.item_format,
      typeToFolder: typeRegistry.type_to_folder,
      allowUnresolved: resolvedOptions.allowUnresolvedDeps,
      holders: [{ id, createdAt: nowValue }],
      schema: settings.schema,
    })),
  );
  status = blockedByResolution.status;
  status = persistedCreateStatus(status, runtimeCreateFieldValues.values, statusRegistry);
  const blockedReason = resolveUnsettableOptionalString(
    unsetKeys,
    "blocked_reason",
    resolvedOptions.blockedReason,
  );
  const unblockNote = resolveUnsettableOptionalString(
    unsetKeys,
    "unblock_note",
    resolvedOptions.unblockNote,
  );
  const reporter = resolveUnsettableOptionalString(
    unsetKeys,
    "reporter",
    resolvedOptions.reporter,
  );
  const severity = resolveUnsettableTransformed(
    unsetKeys,
    "severity",
    resolvedOptions.severity,
    (raw) =>
      ensureEnumValue(
        normalizeSeverityInput(raw),
        ISSUE_SEVERITY_VALUES,
        "severity",
      ),
  );
  const environment = resolveUnsettableOptionalString(
    unsetKeys,
    "environment",
    resolvedOptions.environment,
  );
  const reproSteps = resolveUnsettableOptionalString(
    unsetKeys,
    "repro_steps",
    resolvedOptions.reproSteps,
  );
  const resolution = resolveUnsettableOptionalString(
    unsetKeys,
    "resolution",
    resolvedOptions.resolution,
  );
  const expectedResult = resolveUnsettableOptionalString(
    unsetKeys,
    "expected_result",
    resolvedOptions.expectedResult,
  );
  const actualResult = resolveUnsettableOptionalString(
    unsetKeys,
    "actual_result",
    resolvedOptions.actualResult,
  );
  const affectedVersion = resolveUnsettableOptionalString(
    unsetKeys,
    "affected_version",
    resolvedOptions.affectedVersion,
  );
  const fixedVersion = resolveUnsettableOptionalString(
    unsetKeys,
    "fixed_version",
    resolvedOptions.fixedVersion,
  );
  const component = resolveUnsettableOptionalString(
    unsetKeys,
    "component",
    resolvedOptions.component,
  );
  const regression = resolveUnsettableTransformed(
    unsetKeys,
    "regression",
    resolvedOptions.regression,
    (raw) => parseRegressionInput(raw),
  );
  const customerImpact = resolveUnsettableOptionalString(
    unsetKeys,
    "customer_impact",
    resolvedOptions.customerImpact,
  );
  const title = requireStringOption(resolvedOptions.title, "--title", audience);
  const description = resolvedOptions.description ?? "";
  const body = resolvedOptions.body ?? "";
  const similarityAdvisory = await evaluateSimilarityGovernance(
    { title, description, body },
    {
      pmRoot,
      mode: settings.governance.duplicate_detection_mode,
      threshold: settings.governance.duplicate_detection_threshold,
      limit: settings.governance.duplicate_detection_limit,
      allowDuplicate: resolvedOptions.allowDuplicate,
    },
  );
  validationWarnings.push(...similarityAdvisoryWarnings(similarityAdvisory));

  // GH-249: creating an item directly in the close status must honor
  // governance.require_close_reason, just like `pm close` (errors when missing)
  // and `pm update --status closed` (defaults + warns).
  const closeReasonResolution = settleCreateCloseReason(status, statusRegistry, settings, resolvedOptions, resolution, nowValue, runtimeCreateFieldValues.values);
  const closeReason = closeReasonResolution.closeReason;
  const closedAt =
    status === statusRegistry.close_status ? nowValue : undefined;
  const completedAt = closeReasonResolution.completedAt;
  validationWarnings.push(...closeReasonResolution.warnings);
  settleCreateCompletionField(runtimeCreateFieldValues.values, runtimeFieldRegistry, status, statusRegistry, nowValue);

  const itemMetadata: ItemMetadata = normalizeItemMetadataWithStatusRegistry({
    id,
    title,
    description,
    type,
    type_options: validatedTypeOptions.normalized,
    status,
    closed_at: closedAt,
    completed_at: completedAt,
    close_reason: closeReason,
    priority,
    tags,
    created_at: nowValue,
    updated_at: nowValue,
    deadline,
    assignee,
    author: authorValue,
    estimated_minutes: estimatedMinutes,
    acceptance_criteria: acceptanceCriteria,
    deferred_fields: buildCreateDeferredFieldEntries(deferrals),
    definition_of_ready: definitionOfReady,
    order,
    goal,
    objective,
    value,
    impact,
    outcome,
    why_now: whyNow,
    parent,
    reviewer,
    risk,
    confidence,
    sprint,
    release,
    blocked_by: blockedBy,
    blocked_reason: blockedReason,
    unblock_note: unblockNote,
    reporter,
    severity,
    environment,
    repro_steps: reproSteps,
    resolution,
    expected_result: expectedResult,
    actual_result: actualResult,
    affected_version: affectedVersion,
    fixed_version: fixedVersion,
    component,
    regression,
    customer_impact: customerImpact,
    dependencies: dependencyValues,
    comments: comments.values as Comment[] | undefined,
    notes: notes.values as LogNote[] | undefined,
    learnings: learnings.values as LogNote[] | undefined,
    files: files.values,
    tests: tests.values,
    docs: docs.values,
    reminders: reminders.values,
    events: events.values,
    ...registeredItemFieldValues,
    ...runtimeCreateFieldValues.values,
    // The status was resolved through the registry above; normalize it through the same registry, not the built-in alias map.
  }, {}, statusRegistry);
  assertIdentityFieldsWithoutUrlCredentials(itemMetadata);
  applyRegisteredItemFieldDefaultsForWrite(
    itemMetadata as unknown as Record<string, unknown>,
    extensionRegistrations,
  );
  assertCreateWritesReadableItem(itemMetadata as unknown as Record<string, unknown>, runtimeFieldRegistry, itemMetadata.type);

  stampRequiredItemFormat(itemMetadata, pmRoot);
  const afterDocument: ItemDocument = canonicalDocument(
    {
      metadata: itemMetadata,
      body,
    },
    { schema: settings.schema, extensionFieldNames },
  );
  const beforeDocument: ItemDocument = {
    metadata: {} as ItemMetadata,
    body: "",
  };

  const explicitUnsetKeys = [...explicitUnsets].sort((left, right) =>
    left.localeCompare(right),
  );
  const historyMessage = buildHistoryMessage(
    historyMessageOf(resolvedOptions.message, pmRoot, id),
    explicitUnsetKeys,
  );
  const changedFields = buildChangedFields(
    itemMetadata,
    body,
    explicitUnsetKeys,
    [
      ...Object.keys(registeredItemFieldValues),
      /* c8 ignore start -- collectRuntimeCreateFieldValues always returns a `values` object, so the `?? {}` fallback is unreachable. */
      ...Object.keys(runtimeCreateFieldValues.values ?? {}),
      /* c8 ignore stop */
    ],
  );
  const hookWarnings = await writeCreatedItem({
    pmRoot,
    type,
    id,
    settings,
    typeRegistry,
    author,
    extensionFieldNames,
    afterDocument,
    beforeDocument,
    historyMessage,
    changedFields,
    nowValue,
    similarityCandidate: { title, description, body },
    allowDuplicate: resolvedOptions.allowDuplicate,
  });

  const outputItem = structuredClone(itemMetadata);
  if (createMode === "strict" && explicitUnsets.has("dependencies")) {
    outputItem.dependencies = [];
  }

  // GH-216: nudge agents toward the underutilized in_progress state instead of
  // jumping open -> closed. Only surfaces for workable types created in the open
  // status when the workflow defines a distinct in_progress status to move to.
  const nextTransition = suggestNextLifecycleTransition(
    id,
    type,
    status,
    statusRegistry,
  );

  // After the create has committed (so the ID is real and shows up in the suggestion),
  // emit a single non-blocking stderr hint when the new item would be invisible on `pm
  // calendar`. The structured `calendar_item_without_schedule:*` warning above is what
  // automation reads; this stderr line is the human/agent-facing version with a
  // copy-pasteable `pm update` recipe.
  if (
    createItemLacksSchedule(type, deadline, reminders.values, events.values)
  ) {
    printError(
      `[pm] warning: ${type} '${id}' has no deadline/reminder/event — it will not appear on the calendar. Add one via 'pm update ${id} --deadline <ISO>' or 'pm update ${id} --event "start=<ISO>,end=<ISO>"'.`,
    );
  }

  return {
    item: outputItem,
    changed_fields: changedFields,
    warnings: [
      ...literalSentinelAdvisories("create", resolvedOptions as Record<string, unknown>, audience === "sdk", outputItem as Record<string, unknown>),
      ...validationWarnings,
      ...hookWarnings,
    ],
    ...Object.fromEntries(
      [
        ["parent_source", parentSource],
        ["next_transition", nextTransition],
        ["similarity_advisory", similarityAdvisory],
      ].filter((entry) => entry[1] !== undefined),
    ),
  };
}

/** Public contract for test only create command, shared by SDK and presentation-layer consumers. */
export const _testOnlyCreateCommand = {
  buildHistoryMessage,
  buildInvalidLogSeedKeysMessage,
  buildTypeSpecificCreateExample,
  collectMissingRequiredTypeOptionKeys,
  createExampleTokensForFlag,
  filterNonMissingTypeOptionErrors,
  hasTemplatesShowHandler,
  hasCreateOptionValue,
  loadCreateTemplateOptionsFromRuntime,
  looksLikeStructuredEntry,
  normalizeCreatePolicyOptionKey,
  normalizeDependencyKindInput,
  parseDependencies,
  normalizeExtensionCommandPath,
  parseCreateUnsetTargets,
  requireStringOption,
  readTemplateOptionsFromRuntimeResult,
  resolveRuntimeCreateUnsetDefinition: (
    token: string,
    registry: RuntimeFieldRegistry | undefined,
  ) => resolveRuntimeUnsetFieldDefinition(token, "create", registry),
  typeOptionExampleValue,
};
