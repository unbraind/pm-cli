/**
 * @module sdk/lifecycle/update
 *
 * Implements the pm update command surface and its agent-facing runtime behavior.
 */
import {
  applyRepeatedTerminalStateUpdate,
  assertRoutedCloseKeepsRequiredReason,
  describesCurrentTerminalState,
  readRoutedItemMetadata,
  withFieldCloseReason,
} from "./repeated-terminal-state.js";
import { dropEarlierDuplicateMark, mayUnsetDuplicateMark, readEarlierDuplicateMark } from "./duplicate-mark.js";
import { clearTerminalEvidence, clearedTerminalEvidenceWarnings, readReturningState, returnPlanMode, terminalEvidenceSnapshot, type StateBeforeEnd } from "./terminal-evidence.js";
import { assertInitializedTracker } from "../environment/tracker-preflight.js";
import { resolveClaimPrincipal } from "../../core/shared/author.js";
import type { ReleasedClaimReceipt } from "../lifecycle-policy.js";
import { settleUpdateStatus } from "./requested-status.js";
import { attributedReader, historyMessageOf, type AttributedReader } from "../../core/checkpoint/mutation-context.js";
import { clearClaimOwnership, releasedClaimByOther, releasedClaimWarning } from "./released-claim.js";
import { applyRegisteredItemFieldDefaultsForWrite } from "../../core/extensions/item-fields.js";
import { emptyMutationOptionMessage, isLiteralMutationInput, mutationInputAudience } from "../../core/item/literal-mutation-input.js";
import { resolveMutationStdinTokenFields } from "../../core/item/parse.js";
import { assertMutationStringOperand, prepareNativeMutationOptions } from "../runtime/mutation-value-validation.js";
import {
  COMMON_MUTATION_COMMAND_OPTION_KEYS,
  canonicalizeCommandOptionKey,
  commandOptionFlagLabel,
  resolveItemTypeRegistry,
  resolveCommandOptionPolicyState,
  resolveTypeDefinition,
  resolveTypeName,
  validateTypeOptions,
  normalizeItemId,
  toItemRecord,
  buildInvalidTypeError,
  assertParentReferenceIsNotSelf,
  normalizeParentReferenceValue,
  validateMissingParentReference,
  validateSprintOrReleaseValue,
  applyAcceptanceCriteriaMutations,
  applyTagRemovals,
  assertNoUnknownCsvKeys,
  looksLikeGenericKeyValueEntry,
  mergeAdditiveTags,
  parseCsvKv,
  parseOptionalNonNegativeInteger,
  parseOptionalNumber,
  parseTags,
  shouldResolveMutationStdinTokens,
  transferMutationStdinTokenPolicy,
  splitAcceptanceCriteria,
  resolvePriority,
  normalizeStatusInput,
  isTerminalStatus,
  resolveItemTypesFilePath,
  resolveRuntimeFieldRegistry,
  resolveRuntimeStatusRegistry,
  type RuntimeFieldRegistry,
  type RuntimeStatusRegistry,
  resolveTypeWorkflows,
  type NormalizedTypeWorkflow,
  EXIT_CODE,
  type GlobalOptions,
  PmCliError,
  stableValueEquals,
  resolveIsoOrRelative,
  getActiveExtensionRegistrations,
  collectRegisteredItemFieldNames,
  parseRegisteredItemFieldAssignments,
  buildItemNotFoundError,
  listAllItemMetadataLight,
  locateItem,
  readLocatedItem,
  resolvePmRoot,
  readSettings,
  resolveAuthor,
} from "../runtime-primitives.js";
import { storedItemOf, mutateItemWithHistoryContextResolver } from "../../core/store/item-store.js";
import { isCloseStatus } from "../../core/item/status.js";
import { finishClose, planClose, writeClose, type ClosingEdits, type WrittenClose } from "./close.js";
import { enforceTypeWorkflowTransition } from "./workflow-transition.js";
import { admitStartTransition, scalarClearRemovesDependency } from "./start-blockers.js";
import {
  assertDependencyRemovalSelectorsMatch,
  describeRemovedDependencies,
  matchesDependencySelector,
} from "./dependency-removal.js";
import { addDependencies, mergeDependencies } from "./dependency-additions.js";
import { admitCompletionField, readCompletionTime, settleCompletionTime } from "./completion-time.js";

/**
 * Structural twin of dependency-removal's selector, declared locally so the
 * emitted update declarations never import that internal module (its
 * declarations stay out of the published package, pm-998juj).
 */
interface DependencyRemovalSelector {
  id?: string;
  kind?: string;
  source_kind?: string;
  author?: string;
  created_at?: string;
}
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
import { ensureEnumValue as ensureEnum } from "./recurrence-parsers.js";
import {
  parseEventEntries,
  parseReminderEntries,
  parseTypeOptionEntries,
} from "./repeatable-metadata-parsers.js";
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
import { collectNewOrderingCycleWarnings } from "../graph/mutation-advisory.js";
import { assertHierarchyMutationAllowed } from "../graph/hierarchy-integrity.js";
import { assertNonHierarchyCardinalityMutationAllowed, relationshipKindNeedsIntegrityLock } from "../graph/cardinality-integrity.js";
import { resolveWorkspaceRelationshipKindRegistry } from "../graph/assembly.js";
import { acquireHierarchyMutationLock } from "./hierarchy-mutation-lock.js";
import type {
  Comment,
  Dependency,
  GovernanceWorkflowEnforcement,
  ItemFormat,
  ItemDocument,
  ItemMetadata,
  ItemStatus,
  LinkedDoc,
  LinkedFile,
  LinkedTest,
  LogNote,
} from "../../types/index.js";
import {
  ISSUE_SEVERITY_VALUES,
  RISK_VALUES,
} from "../../types/index.js";
import {
  parseDocs,
  parseFiles,
  parseLogSeed,
  parseTests,
  requireStringOption,
} from "./create.js";
import { attachLinkedTestMutationProvenance } from "../test/trust.js";
import {
  literalSentinelAdvisories,
  parseCommandUnsetTargets,
  resolveRuntimeUnsetFieldDefinition,
  UPDATE_UNSET_FIELD_DEFINITIONS,
  type UpdateNullClearableOptionKey,
  type WithNullClears,
} from "./shared-unset-fields.js";
import type {
  MutationMetadataCommandOptions,
  SharedLinkedResourceClearOptions,
  SharedLinkedResourceOptions,
} from "./mutation-command-options.js";
import { assertIdentityWithoutUrlCredentials } from "../../core/shared/url-credentials.js";

/** Documents the update command options payload exchanged by command, SDK, and package integrations. */
export interface UpdateCommandOptions
  extends
    MutationMetadataCommandOptions,
    SharedLinkedResourceOptions,
    SharedLinkedResourceClearOptions {
  /** Value that configures or reports title for this contract. */
  title?: string;
  /** Value that configures or reports description for this contract. */
  description?: string;
  /** Value that configures or reports body for this contract. */
  body?: string;
  /** Persisted annotations in a full-item JSON round trip, checked under the item lock. */
  documentAnnotationSnapshot?: Partial<Record<"comments" | "notes" | "learnings", unknown[]>>;
  /** Lifecycle state reported for status. */
  status?: string;
  /** Value that configures or reports close reason for this contract. */
  closeReason?: string;
  /** Correct the actual completion time on a terminal item. */
  completedAt?: string;
  /** Value that configures or reports priority for this contract. */
  priority?: string | number;
  /** Schema type that determines the shape and validation rules for this value. */
  type?: string;
  /** Value that configures or reports tags for this contract. */
  tags?: string;
  /** Value that configures or reports add tags for this contract. */
  addTags?: string[];
  /** Value that configures or reports remove tags for this contract. */
  removeTags?: string[];
  /** Acceptance criteria appended individually without replacing the existing list. */
  addAc?: string[];
  /** Acceptance criteria removed individually by exact text match. */
  removeAc?: string[];
  /** Value that configures or reports force for this contract. */
  force?: boolean;
  /** Permit an intentional unresolved parent reference under strict validation. */
  allowMissingParent?: boolean;
  /** Explicitly permit unresolved local dependency targets with warning receipts. */
  allowUnresolvedDeps?: boolean;
  /** Value that configures or reports dep remove for this contract. */
  depRemove?: string[];
  /** Value that configures or reports replace deps for this contract. */
  replaceDeps?: boolean;
  /** Value that configures or reports replace tests for this contract. */
  replaceTests?: boolean;
  /** Atomically replace linked files with the supplied file entries. */
  replaceFiles?: boolean;
  /** Atomically replace linked docs with the supplied doc entries. */
  replaceDocs?: boolean;
  /** Value that configures or reports runtime field commands for this contract. */
  runtimeFieldCommands?: Array<"update" | "update_many">;
  [key: string]: unknown;
}

/** Presentation-neutral input accepted by the SDK-owned update operation. */
export type UpdateOperationOptions = WithNullClears<UpdateCommandOptions, UpdateNullClearableOptionKey>;

/** Documents the update result payload exchanged by command, SDK, and package integrations. */
export interface UpdateResult {
  /** Value that configures or reports item for this contract. */
  item: Record<string, unknown>;
  /** Value that configures or reports changed fields for this contract. */
  changed_fields: string[];
  /** Value that configures or reports warnings for this contract. */
  warnings: string[];
  /** Present when the terminal transition cleared an active claim another principal held (GH-1851). */
  released_claim?: ReleasedClaimReceipt;
}

/** Terminal evidence captured atomically before a recurrence transition. */
export interface PreviousTerminalEvidence {
  /** Prior close reason, when recorded. */
  close_reason?: string;
  /** Prior structured resolution, when recorded. */
  resolution?: string;
  /** Prior expected result, when recorded. */
  expected_result?: string;
  /** Prior actual result, when recorded. */
  actual_result?: string;
  /** Prior fixed version, when recorded. */
  fixed_version?: string;
  /** Item the closure named as the one this item duplicates, when recorded. */
  duplicate_of?: string;
}

/** Internal update-path receipt consumed by the public recurrence primitive. */
export interface ReopenUpdateReceipt {
  /** Recurrence reason stored in immutable history context. */
  reason: string;
  /** Terminal status observed while holding the item lock. */
  from_status: string;
  /** Active status written by the update path. */
  to_status: string;
  /** Terminal evidence removed from active metadata but retained in history. */
  previous_terminal: PreviousTerminalEvidence;
}

/** Update result carrying the recurrence receipt produced by the locked transition. */
export interface ReopenUpdateResult extends UpdateResult {
  /** Lifecycle-specific receipt populated by the recurrence primitive. */
  lifecycle_transition: ReopenUpdateReceipt;
}

interface UpdateExecutionContext {
  /** The routed close writes the status itself, so this field update stores neither the status option nor a field storing status (pm-tjj008). */
  statusSettled?: boolean;
  recurrenceReason?: string;
  /** Judges the item this update would leave, under its lock and before it is written; what it throws ends the update. */
  admit?: (prospective: ItemMetadata) => void;
  /** Hands the edits to the closure writer, which stores them together with the closure (pm-9u18ud). */
  closeWith?: (edits: ClosingEdits) => Promise<WrittenClose["result"]>;
}

interface RecurrenceHistoryContext extends Record<string, unknown> {
  recurrence: ReopenUpdateReceipt;
}

interface UpdateUnsetFieldDefinition {
  optionKey: string;
  metadataKey: string;
}

const UPDATE_UNSET_ALIAS_MAP: Map<string, UpdateUnsetFieldDefinition> = (() => {
  const map = new Map<string, UpdateUnsetFieldDefinition>();
  for (const definition of UPDATE_UNSET_FIELD_DEFINITIONS) {
    for (const alias of definition.aliases) {
      map.set(alias, {
        optionKey: definition.optionKey,
        metadataKey: definition.metadataKey,
      });
    }
  }
  return map;
})();

const UPDATE_OPTION_KEY_TO_UNSET_CANONICAL = new Map<string, string>(
  UPDATE_UNSET_FIELD_DEFINITIONS.map((definition) => [
    definition.optionKey,
    definition.canonical,
  ]),
);

const UPDATE_UNSET_SUPPORTED_CANONICAL_FIELDS =
  UPDATE_UNSET_FIELD_DEFINITIONS.map((definition) => definition.canonical)
    .sort((left, right) => left.localeCompare(right))
    .join(", ");

const OWNERSHIP_BYPASS_DISALLOWED_UNSET_ITEM_METADATA_KEYS = new Set<string>([
  "close_reason",
  "duplicate_of",
  "assignee",
  "parent",
  "blocked_by",
  "blocked_reason",
  "unblock_note",
  "dependencies",
  "comments",
  "notes",
  "learnings",
  "files",
  "tests",
  "docs",
  "reminders",
  "events",
]);

const UPDATE_LEGACY_NONE_COLLECTION_NORMALIZERS =
  createLegacyNoneCollectionNormalizers<UpdateCommandOptions>({
    depDisableFlagKey: "replaceDeps",
    fileDisableFlagKey: "replaceFiles",
    testDisableFlagKey: "replaceTests",
    docDisableFlagKey: "replaceDocs",
  });

/** Turn every option spelling a legacy clear, such as `none`, into the clear it asks for, before anything else reads the options. */
export function normalizeLegacyNoneUpdateOptions(
  options: UpdateCommandOptions,
): UpdateCommandOptions {
  if (isLiteralMutationInput(options)) return options;
  const normalized: UpdateCommandOptions = {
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

  const scalarOptionKeys = new Set<string>([
    ...UPDATE_OPTION_KEY_TO_UNSET_CANONICAL.keys(),
    "rank",
  ]);
  for (const optionKey of scalarOptionKeys) {
    if (isLiteralMutationInput(options, optionKey)) continue;
    const candidate = normalized[optionKey];
    if (typeof candidate !== "string" || !isLegacyNoneToken(candidate)) {
      continue;
    }
    /* c8 ignore start -- rank alias canonicalization is exercised in legacy-option compatibility tests. */
    const canonicalUnset =
      optionKey === "rank"
        ? "order"
        : (UPDATE_OPTION_KEY_TO_UNSET_CANONICAL.get(optionKey) ?? optionKey);
    appendUnsetTarget(canonicalUnset);
    normalized[optionKey] = undefined;
    /* c8 ignore stop */
  }

  return transferMutationStdinTokenPolicy(
    options,
    applyLegacyNoneCollectionNormalizers(
      normalized,
      UPDATE_LEGACY_NONE_COLLECTION_NORMALIZERS,
    ),
  );
}

/**
 * Refuse unsupported or empty `--unset` field names before a bulk plan can
 * skip items silently, returning the stored metadata keys they resolve to so
 * planning checks the same fields validation accepted.
 */
export function assertUpdateUnsetFieldsSupported(
  raw: readonly string[],
  runtimeFieldRegistry: RuntimeFieldRegistry,
  extensionFieldNames: readonly string[],
  commands: UpdateCommandOptions["runtimeFieldCommands"] = ["update"],
): string[] {
  return [
    ...parseUpdateUnsetTargets([...raw], runtimeFieldRegistry, extensionFieldNames, commands)
      .metadataKeys,
  ];
}

/** Resolve `--unset` tokens; runtime fields resolve under the invoking command scope (`update` or `update_many`). */
/** The core field a token names. The schema fields of the workspace decide about the duplicate mark, which they could name before update could unset it. */
function admittedCoreUnset(token: string, commands: UpdateCommandOptions["runtimeFieldCommands"], registry: RuntimeFieldRegistry | undefined): UpdateUnsetFieldDefinition | undefined {
  const definition = UPDATE_UNSET_ALIAS_MAP.get(token);
  return definition?.metadataKey === "duplicate_of" && !mayUnsetDuplicateMark(registry?.definitions ?? [], commands) ? undefined : definition;
}

function parseUpdateUnsetTargets(
  raw: string[] | undefined,
  runtimeFieldRegistry?: RuntimeFieldRegistry,
  extensionFieldNames: readonly string[] = [],
  commands: UpdateCommandOptions["runtimeFieldCommands"] = ["update"],
): { metadataKeys: Set<string>; optionKeys: Set<string> } {
  /** The name the caller gave for each stored field. */
  const typed = new Map<string, string>();
  const targets = parseCommandUnsetTargets({
    raw,
    supportedFields: UPDATE_UNSET_SUPPORTED_CANONICAL_FIELDS,
    resolveDefinition: (trimmed) => {
      const extensionFieldName = extensionFieldNames.find((fieldName) => {
        const normalizedFieldName = fieldName.toLowerCase();
        return (
          normalizedFieldName === trimmed ||
          normalizedFieldName.replaceAll("_", "-") === trimmed ||
          normalizedFieldName.replaceAll("-", "_") === trimmed
        );
      });
      const definition =
        admittedCoreUnset(trimmed, commands, runtimeFieldRegistry) ??
        commands
          .map((command) => resolveRuntimeUnsetFieldDefinition(trimmed, command, runtimeFieldRegistry))
          .find((resolved) => resolved !== undefined) ??
        (extensionFieldName
          ? { optionKey: "field", metadataKey: extensionFieldName }
          : undefined);
      if (definition !== undefined) typed.set(definition.metadataKey, trimmed);
      return definition;
    },
  });
  const held = (["status", "type"] as const).find((field) => targets.metadataKeys.has(field));
  if (held !== undefined) {
    const name = typed.get(held);
    const required = `Name the ${held} the item should have in ${name} instead of unsetting it.`;
    throw new PmCliError(`Cannot unset ${name}, a schema field that stores ${held}: every item holds one. No changes were made.`, EXIT_CODE.USAGE, {
      code: "invalid_argument_value",
      reason: `schema_field_${held}_unset`,
      field: held,
      required,
      nextSteps: [required],
    });
  }
  return targets;
}

// Restricted append-style flags have dedicated commands with their own
// ownership semantics; map each one to its exact replacement invocation so
// scope errors tell the agent how to retry instead of dead-ending. The
// evidence append flags are allowed by the metadata ownership bypass, but still used by
// narrower scopes such as the dependency ownership bypass.
const OWNERSHIP_BYPASS_RESTRICTED_FLAG_REPLACEMENTS: ReadonlyMap<
  string,
  (id: string) => string
> = new Map([
  ["--comment", (id: string) => `pm comments ${id} --add "<text>" --force`],
  [
    "--file",
    (id: string) =>
      `pm files ${id} --add "path=<path>,scope=<scope>,note=<note>" --force`,
  ],
  [
    "--doc",
    (id: string) =>
      `pm docs ${id} --add "path=<path>,scope=<scope>,note=<note>" --force`,
  ],
]);

function buildOwnershipBypassRestrictedOptionsError(params: {
  id: string;
  code: string;
  message: string;
  required: string;
  why: string;
  disallowedFlags: string[];
}): PmCliError {
  // Only surface replacement commands for restricted flags the caller actually
  // passed, so the guidance is an exact retry path.
  const replacementCommands = params.disallowedFlags.flatMap((flag) => {
    const replacement = OWNERSHIP_BYPASS_RESTRICTED_FLAG_REPLACEMENTS.get(flag);
    return replacement ? [replacement(params.id)] : [];
  });
  const replacementSteps = params.disallowedFlags.flatMap((flag) => {
    const replacement = OWNERSHIP_BYPASS_RESTRICTED_FLAG_REPLACEMENTS.get(flag);
    return replacement
      ? [`Replace ${flag} with: ${replacement(params.id)}`]
      : [];
  });
  return new PmCliError(params.message, EXIT_CODE.USAGE, {
    code: params.code,
    required: params.required,
    why: params.why,
    ...(replacementCommands.length > 0
      ? { examples: replacementCommands }
      : {}),
    nextSteps: [
      `Re-run without: ${params.disallowedFlags.join(", ")}`,
      ...replacementSteps,
    ],
  });
}

function enforceOwnershipBypassScope(
  id: string,
  options: UpdateCommandOptions,
  clearItemMetadataKeys: Set<string>,
): void {
  const ownershipMetadataBypass = options.ownershipMetadataBypass === true;
  const ownershipDependencyBypass = options.ownershipDependencyBypass === true;
  if (!ownershipMetadataBypass && !ownershipDependencyBypass) {
    return;
  }
  if (ownershipMetadataBypass && ownershipDependencyBypass) {
    throw new PmCliError(
      "Choose only one package-provided ownership bypass mode.",
      EXIT_CODE.USAGE,
    );
  }
  const pushIf = (condition: boolean, flag: string, list: string[]): void => {
    if (condition) {
      list.push(flag);
    }
  };
  if (ownershipDependencyBypass) {
    const disallowedFlags: string[] = [];
    pushIf(options.title !== undefined, "--title", disallowedFlags);
    pushIf(options.description !== undefined, "--description", disallowedFlags);
    pushIf(options.body !== undefined, "--body", disallowedFlags);
    pushIf(options.status !== undefined, "--status", disallowedFlags);
    pushIf(
      options.closeReason !== undefined,
      "--close-reason",
      disallowedFlags,
    );
    pushIf(options.priority !== undefined, "--priority", disallowedFlags);
    pushIf(options.type !== undefined, "--type", disallowedFlags);
    pushIf(options.tags !== undefined, "--tags", disallowedFlags);
    pushIf(
      Array.isArray(options.addTags) && options.addTags.length > 0,
      "--add-tags",
      disallowedFlags,
    );
    pushIf(
      Array.isArray(options.removeTags) && options.removeTags.length > 0,
      "--remove-tags",
      disallowedFlags,
    );
    pushIf(options.deadline !== undefined, "--deadline", disallowedFlags);
    pushIf(
      options.estimatedMinutes !== undefined,
      "--estimate",
      disallowedFlags,
    );
    pushIf(
      options.acceptanceCriteria !== undefined,
      "--acceptance-criteria",
      disallowedFlags,
    );
    pushIf(
      Array.isArray(options.addAc) && options.addAc.length > 0,
      "--add-ac",
      disallowedFlags,
    );
    pushIf(
      Array.isArray(options.removeAc) && options.removeAc.length > 0,
      "--remove-ac",
      disallowedFlags,
    );
    pushIf(
      options.definitionOfReady !== undefined,
      "--definition-of-ready",
      disallowedFlags,
    );
    pushIf(
      options.order !== undefined || options.rank !== undefined,
      "--order/--rank",
      disallowedFlags,
    );
    pushIf(options.goal !== undefined, "--goal", disallowedFlags);
    pushIf(options.objective !== undefined, "--objective", disallowedFlags);
    pushIf(options.value !== undefined, "--value", disallowedFlags);
    pushIf(options.impact !== undefined, "--impact", disallowedFlags);
    pushIf(options.outcome !== undefined, "--outcome", disallowedFlags);
    pushIf(options.whyNow !== undefined, "--why-now", disallowedFlags);
    pushIf(options.assignee !== undefined, "--assignee", disallowedFlags);
    pushIf(options.parent !== undefined, "--parent", disallowedFlags);
    pushIf(options.reviewer !== undefined, "--reviewer", disallowedFlags);
    pushIf(options.risk !== undefined, "--risk", disallowedFlags);
    pushIf(options.confidence !== undefined, "--confidence", disallowedFlags);
    pushIf(options.sprint !== undefined, "--sprint", disallowedFlags);
    pushIf(options.release !== undefined, "--release", disallowedFlags);
    pushIf(options.blockedBy !== undefined, "--blocked-by", disallowedFlags);
    pushIf(
      options.blockedReason !== undefined,
      "--blocked-reason",
      disallowedFlags,
    );
    pushIf(
      options.unblockNote !== undefined,
      "--unblock-note",
      disallowedFlags,
    );
    pushIf(options.reporter !== undefined, "--reporter", disallowedFlags);
    pushIf(options.severity !== undefined, "--severity", disallowedFlags);
    pushIf(options.environment !== undefined, "--environment", disallowedFlags);
    pushIf(options.reproSteps !== undefined, "--repro-steps", disallowedFlags);
    pushIf(options.resolution !== undefined, "--resolution", disallowedFlags);
    pushIf(
      options.expectedResult !== undefined,
      "--expected-result",
      disallowedFlags,
    );
    pushIf(
      options.actualResult !== undefined,
      "--actual-result",
      disallowedFlags,
    );
    pushIf(
      options.affectedVersion !== undefined,
      "--affected-version",
      disallowedFlags,
    );
    pushIf(
      options.fixedVersion !== undefined,
      "--fixed-version",
      disallowedFlags,
    );
    pushIf(options.component !== undefined, "--component", disallowedFlags);
    pushIf(options.regression !== undefined, "--regression", disallowedFlags);
    pushIf(
      options.customerImpact !== undefined,
      "--customer-impact",
      disallowedFlags,
    );
    pushIf(options.depRemove !== undefined, "--dep-remove", disallowedFlags);
    pushIf(options.replaceDeps === true, "--replace-deps", disallowedFlags);
    pushIf(options.replaceTests === true, "--replace-tests", disallowedFlags);
    pushIf(options.replaceFiles === true, "--replace-files", disallowedFlags);
    pushIf(options.replaceDocs === true, "--replace-docs", disallowedFlags);
    pushIf(options.comment !== undefined, "--comment", disallowedFlags);
    pushIf(options.note !== undefined, "--note", disallowedFlags);
    pushIf(options.learning !== undefined, "--learning", disallowedFlags);
    pushIf(options.file !== undefined, "--file", disallowedFlags);
    pushIf(options.test !== undefined, "--test", disallowedFlags);
    pushIf(options.doc !== undefined, "--doc", disallowedFlags);
    pushIf(options.reminder !== undefined, "--reminder", disallowedFlags);
    pushIf(options.event !== undefined, "--event", disallowedFlags);
    pushIf(options.typeOption !== undefined, "--type-option", disallowedFlags);
    pushIf(options.clearDeps === true, "--clear-deps", disallowedFlags);
    pushIf(options.clearComments === true, "--clear-comments", disallowedFlags);
    pushIf(options.clearNotes === true, "--clear-notes", disallowedFlags);
    pushIf(
      options.clearLearnings === true,
      "--clear-learnings",
      disallowedFlags,
    );
    pushIf(options.clearFiles === true, "--clear-files", disallowedFlags);
    pushIf(options.clearTests === true, "--clear-tests", disallowedFlags);
    pushIf(options.clearDocs === true, "--clear-docs", disallowedFlags);
    pushIf(
      options.clearReminders === true,
      "--clear-reminders",
      disallowedFlags,
    );
    pushIf(options.clearEvents === true, "--clear-events", disallowedFlags);
    pushIf(
      options.clearTypeOptions === true,
      "--clear-type-options",
      disallowedFlags,
    );
    pushIf(options.force === true, "--force", disallowedFlags);
    pushIf(clearItemMetadataKeys.size > 0, "--unset", disallowedFlags);
    if (options.dep === undefined || options.dep.length === 0) {
      throw new PmCliError(
        "The dependency ownership bypass requires at least one --dep value",
        EXIT_CODE.USAGE,
      );
    }
    if (disallowedFlags.length > 0) {
      throw buildOwnershipBypassRestrictedOptionsError({
        id,
        code: "ownership_dependency_bypass_restricted_options",
        message: `The dependency ownership bypass supports append-only dependency additions via --dep. Remove restricted options: ${disallowedFlags.join(", ")}`,
        required:
          "Pass only --dep additions (plus --message/--author) with the dependency ownership bypass.",
        why: "the dependency ownership bypass is a narrow non-owner override scoped to append-only dependency additions; every other mutation keeps its normal ownership rules.",
        disallowedFlags,
      });
    }
    return;
  }

  const disallowedFlags: string[] = [];
  pushIf(options.status !== undefined, "--status", disallowedFlags);
  pushIf(options.closeReason !== undefined, "--close-reason", disallowedFlags);
  pushIf(options.assignee !== undefined, "--assignee", disallowedFlags);
  pushIf(options.parent !== undefined, "--parent", disallowedFlags);
  pushIf(options.blockedBy !== undefined, "--blocked-by", disallowedFlags);
  pushIf(
    options.blockedReason !== undefined,
    "--blocked-reason",
    disallowedFlags,
  );
  pushIf(options.unblockNote !== undefined, "--unblock-note", disallowedFlags);
  pushIf(options.dep !== undefined, "--dep", disallowedFlags);
  pushIf(options.depRemove !== undefined, "--dep-remove", disallowedFlags);
  pushIf(options.replaceDeps === true, "--replace-deps", disallowedFlags);
  pushIf(options.replaceTests === true, "--replace-tests", disallowedFlags);
  pushIf(options.replaceFiles === true, "--replace-files", disallowedFlags);
  pushIf(options.replaceDocs === true, "--replace-docs", disallowedFlags);
  pushIf(options.note !== undefined, "--note", disallowedFlags);
  pushIf(options.learning !== undefined, "--learning", disallowedFlags);
  pushIf(options.test !== undefined, "--test", disallowedFlags);
  pushIf(options.reminder !== undefined, "--reminder", disallowedFlags);
  pushIf(options.event !== undefined, "--event", disallowedFlags);
  pushIf(options.clearDeps === true, "--clear-deps", disallowedFlags);
  pushIf(options.clearComments === true, "--clear-comments", disallowedFlags);
  pushIf(options.clearNotes === true, "--clear-notes", disallowedFlags);
  pushIf(options.clearLearnings === true, "--clear-learnings", disallowedFlags);
  pushIf(options.clearFiles === true, "--clear-files", disallowedFlags);
  pushIf(options.clearTests === true, "--clear-tests", disallowedFlags);
  pushIf(options.clearDocs === true, "--clear-docs", disallowedFlags);
  pushIf(options.clearReminders === true, "--clear-reminders", disallowedFlags);
  pushIf(options.clearEvents === true, "--clear-events", disallowedFlags);

  /* c8 ignore start -- unset ordering fallback is validated by package-governance integration coverage. */
  const disallowedUnset = [...clearItemMetadataKeys]
    .filter((field) =>
      OWNERSHIP_BYPASS_DISALLOWED_UNSET_ITEM_METADATA_KEYS.has(field),
    )
    .sort((left, right) => left.localeCompare(right))
    .map((field) => `--unset ${field.replaceAll("_", "-")}`);
  /* c8 ignore stop */
  disallowedFlags.push(...disallowedUnset);

  if (disallowedFlags.length > 0) {
    throw buildOwnershipBypassRestrictedOptionsError({
      id,
      code: "ownership_metadata_bypass_restricted_options",
      message: `The metadata ownership bypass only supports non-lifecycle metadata fields and evidence appends. Remove restricted options: ${disallowedFlags.join(", ")}`,
      required:
        "Limit the metadata ownership bypass to non-lifecycle metadata fields plus append-only --comment/--file/--doc evidence; route restricted appends and lifecycle changes through their dedicated commands.",
      why: "the metadata ownership bypass is a non-owner override scoped to metadata maintenance and append-only evidence; lifecycle, ownership, dependency mutations, restricted append fields, and clear/replace operations keep their normal ownership rules.",
      disallowedFlags,
    });
  }
}

/* c8 ignore start -- lifecycle/dependency edge branches are exercised by dedicated update workflow integration tests. */
function parseStatus(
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


interface ParsedDependencyUpdates {
  additions: Dependency[];
}

function parseDependencyCreatedAt(
  value: string | undefined,
  currentIso: string,
): string {
  if (!value || value.trim() === "" || value.trim().toLowerCase() === "now") {
    return currentIso;
  }
  return normalizeDependencyTimestamp(value);
}

function normalizeDependencyTimestamp(value: string): string {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw new PmCliError(
      `Invalid dependency created_at timestamp "${value}"`,
      EXIT_CODE.USAGE,
    );
  }
  return new Date(parsed).toISOString();
}

function parseOptionalDependencyString(
  value: string | undefined,
): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Allowed CSV/markdown keys for the update `--dep` addition seed (GH-258). */
const DEP_ADDITION_KEYS = [
  "id",
  "kind",
  "type",
  "author",
  "created_at",
  "source_kind",
] as const;
/** Allowed CSV/markdown keys for the `--dep-remove` selector (GH-258). */
const DEP_REMOVE_KEYS = [
  "id",
  "kind",
  "type",
  "author",
  "created_at",
  "source_kind",
] as const;

function looksLikeStructuredDependencyEntry(raw: string): boolean {
  if (raw.startsWith("```") || raw.includes("\n")) {
    return true;
  }
  if (
    /^(?:[-*+]\s+)?(?:id|kind|type|author|created_at|source_kind)\s*[:=]/i.test(
      raw,
    )
  ) {
    return true;
  }
  // A first-key typo (e.g. `bogus=v,id=pm-2`) must still be parsed so the unknown
  // key is rejected rather than swallowed as a bare item id (GH-258).
  return looksLikeGenericKeyValueEntry(raw);
}

function normalizeDependencyKindInput(
  raw: string | undefined,
): string | undefined {
  return typeof raw === "string"
    ? (resolveWorkspaceRelationshipKindRegistry().resolve(raw)?.kind ?? raw.trim())
    : raw;
}

/** Parse dependency additions into their canonical storage representation. */
export function parseDependencyAdditions(
  raw: string[] | undefined,
  prefix: string,
  nowIso: string,
  fallbackAuthor: string,
): ParsedDependencyUpdates {
  if (!raw) {
    return { additions: [] };
  }
  assertNoLegacyNoneTokens(
    raw,
    "--dep",
    "Use --clear-deps to clear dependencies.",
  );
  const additions: Dependency[] = raw.map((entry) => {
    const trimmedEntry = entry.trim();
    const isStructured = looksLikeStructuredDependencyEntry(trimmedEntry);
    assertValidBareDependencyFlagValue(trimmedEntry, isStructured);
    const kv = isStructured
      ? parseCsvKv(entry, "--dep")
      : { id: trimmedEntry, kind: "related" };
    if (isStructured) {
      assertNoUnknownCsvKeys(kv, "--dep", DEP_ADDITION_KEYS);
    }
    const id = kv.id?.trim();
    const kind = normalizeDependencyKindInput((kv.kind ?? kv.type)?.trim());
    if (!id || !kind) {
      throw new PmCliError(
        "--dep requires id and kind, or a bare item id to add a related dependency",
        EXIT_CODE.USAGE,
      );
    }
    if (id.toLowerCase() === "undefined") {
      throw new PmCliError(
        `--dep id must not use placeholder token "${id}". Use --clear-deps to clear dependencies.`,
        EXIT_CODE.USAGE,
      );
    }
    const sourceKind = normalizeDependencySourceKind(
      parseOptionalDependencyString(kv.source_kind),
    );
    const explicitAuthor = parseOptionalDependencyString(kv.author);
    return {
      id: normalizeDependencySeedId(id, prefix, sourceKind),
      kind: requireDependencyKind(kind),
      created_at: parseDependencyCreatedAt(kv.created_at, nowIso),
      author: explicitAuthor ?? fallbackAuthor,
      source_kind: sourceKind ?? "cli:update:dep",
      author_source: explicitAuthor ? "asserted" : "detected",
    };
  });
  return { additions };
}

function parseDependencyRemovals(
  raw: string[] | undefined,
  prefix: string,
): DependencyRemovalSelector[] {
  if (!raw) {
    return [];
  }
  assertNoLegacyNoneTokens(raw, "--dep-remove");
  return raw.map((entry) => {
    const trimmed = entry.trim();
    if (!trimmed) {
      throw new PmCliError(
        "--dep-remove requires id or key/value selectors",
        EXIT_CODE.USAGE,
      );
    }
    const isStructured = looksLikeStructuredDependencyEntry(trimmed);
    assertValidBareDependencyFlagValue(trimmed, isStructured, "--dep-remove");
    if (isStructured) {
      const kv = parseCsvKv(trimmed, "--dep-remove");
      assertNoUnknownCsvKeys(kv, "--dep-remove", DEP_REMOVE_KEYS);
      const idRaw = kv.id?.trim();
      // Only an absent id selects the kind-wide form; an empty one (an unset shell variable) is refused.
      if (kv.id === undefined) {
        return parseKindWideDependencyRemoval(kv);
      }
      if (!idRaw) {
        throw new PmCliError(
          "--dep-remove key/value form requires a non-empty id=<value>",
          EXIT_CODE.USAGE,
        );
      }
      if (idRaw.toLowerCase() === "undefined") {
        throw new PmCliError(
          `--dep-remove id must not use placeholder token "${idRaw}"`,
          EXIT_CODE.USAGE,
        );
      }
      const kindRaw = normalizeDependencyKindInput(
        parseOptionalDependencyString(kv.kind ?? kv.type),
      );
      const sourceKind = normalizeDependencySourceKind(
        parseOptionalDependencyString(kv.source_kind),
      );
      const author = parseOptionalDependencyString(kv.author);
      const createdAt = parseOptionalDependencyString(kv.created_at);
      return {
        id: normalizeDependencySeedId(idRaw, prefix, sourceKind),
        kind: kindRaw
          ? requireDependencyKind(kindRaw)
          : undefined,
        source_kind: sourceKind,
        author,
        created_at: createdAt
          ? normalizeDependencyTimestamp(createdAt)
          : undefined,
      };
    }
    if (trimmed.toLowerCase() === "undefined") {
      throw new PmCliError(
        `--dep-remove id must not use placeholder token "${trimmed}"`,
        EXIT_CODE.USAGE,
      );
    }
    return {
      id: normalizeItemId(trimmed, prefix),
    };
  });
}

/**
 * The explicit kind-wide removal `--dep-remove kind=<kind>` (pm-4yxzvd): every
 * stored row of exactly that kind, named in the dependencies_removed receipt.
 * No other key may accompany it, so a row-identifying selector that merely
 * forgot its id is still refused instead of widening silently.
 */
function parseKindWideDependencyRemoval(
  kv: Record<string, string | undefined>,
): DependencyRemovalSelector {
  const kindRaw = normalizeDependencyKindInput(
    parseOptionalDependencyString(kv.kind ?? kv.type),
  );
  const otherKeys = Object.keys(kv).filter(
    (key) => key !== "kind" && key !== "type",
  );
  // kind and its input alias type together could name two kinds; never pick one silently.
  if (!kindRaw || otherKeys.length > 0 || (kv.kind !== undefined && kv.type !== undefined)) {
    throw new PmCliError(
      "--dep-remove key/value form requires id=<value>, or kind=<kind> alone to remove every row of that kind",
      EXIT_CODE.USAGE,
    );
  }
  return { kind: requireDependencyKind(kindRaw) };
}

// pm-kyd6: `--blocked-by` writes the `blocked_by` scalar, but the dependency
// graph (`pm deps`) is built only from the `dependencies` array. Mirror the
// behaviour create.ts already has so the metadata and the graph agree: a
// resolvable blocker also gets a `blocked_by` dependency edge. Repeated
// `--blocked-by` updates preserve prior blocker edges because the graph is the
// full dependency record; the scalar remains the latest primary blocker for
// backward compatibility. Clearing the scalar removes only the blocked_by rows
// that name the scalar's own target (pm-4yxzvd, scalarClearRemovesDependency):
// an independent prerequisite recorded as its own blocked_by edge keeps blocking.
function reconcileBlockedByDependency(
  current: Dependency[] | undefined,
  nextBlockedById: string | undefined,
  nowIsoValue: string,
  author: string,
  clearedScalar?: { value: unknown; idPrefix: string },
): { dependencies: Dependency[] | undefined; changed: boolean } {
  let next = [...(current ?? [])];
  let changed = false;
  if (nextBlockedById === undefined) {
    const filtered = next.filter(
      (dep) =>
        clearedScalar === undefined ||
        !scalarClearRemovesDependency(dep, clearedScalar.value, clearedScalar.idPrefix),
    );
    if (filtered.length !== next.length) {
      next = filtered;
      changed = true;
    }
    if (!changed) {
      return { dependencies: current, changed: false };
    }
    return { dependencies: next.length > 0 ? next : undefined, changed: true };
  }
  if (
    !next.some((dep) => dep.kind === "blocked_by" && dep.id === nextBlockedById)
  ) {
    next.push({
      id: nextBlockedById,
      kind: "blocked_by",
      created_at: nowIsoValue,
      author,
      source_kind: "cli:update:blocked_by",
      author_source: "detected",
    });
    changed = true;
  }
  if (!changed) {
    return { dependencies: current, changed: false };
  }
  return { dependencies: next.length > 0 ? next : undefined, changed: true };
}

// pm-kyd6: resolve the --blocked-by target before the synchronous mutate
// callback so a real blocker can also become a `blocked_by` dependency edge.
// `id` is set when the target resolves; `unresolved` carries the raw value when
// --blocked-by points at an item that does not exist (the scalar is still set,
// mirroring create.ts and the never-block missing-parent behaviour, but the
// caller surfaces a warning so the metadata/graph mismatch is visible).
async function resolveBlockedByDependencyTarget(
  blockedByOption: string | undefined,
  blockedByCleared: boolean,
  pmRoot: string,
  idPrefix: string,
  itemFormat: ItemFormat,
  typeToFolder: Record<string, string>,
): Promise<{ id?: string; unresolved?: string }> {
  if (blockedByOption === undefined || blockedByCleared) {
    return {};
  }
  const blockedByValue = blockedByOption.trim();
  if (blockedByValue.length === 0) {
    return {};
  }
  const located = await locateItem(
    pmRoot,
    normalizeItemId(blockedByValue, idPrefix),
    idPrefix,
    itemFormat,
    typeToFolder,
  );
  return located ? { id: located.id } : { unresolved: blockedByValue };
}

// pm-kyd6: apply the reconciled blocked_by dependency edge to the item metadata
// and record the `dependencies` change. Kept out of the mutate callback so the
// large runUpdate function stays under the static-quality complexity budget.
function applyBlockedByDependencyEdge(
  metadata: ItemMetadata,
  resolvedBlockedById: string | undefined,
  nowIsoValue: string,
  author: string,
  changedFields: string[],
  clearedScalar?: { value: unknown; idPrefix: string },
): void {
  const reconciled = reconcileBlockedByDependency(
    metadata.dependencies,
    resolvedBlockedById,
    nowIsoValue,
    author,
    clearedScalar,
  );
  if (!reconciled.changed) {
    return;
  }
  if (reconciled.dependencies === undefined) {
    delete metadata.dependencies;
  } else {
    metadata.dependencies = reconciled.dependencies;
  }
  if (!changedFields.includes("dependencies")) {
    changedFields.push("dependencies");
  }
}

function fileKey(value: Pick<LinkedFile, "path" | "scope">): string {
  return `${value.path}::${value.scope}`;
}

function docKey(value: Pick<LinkedDoc, "path" | "scope">): string {
  return `${value.path}::${value.scope}`;
}

function testKey(
  value: Pick<
    LinkedTest,
    "command" | "path" | "scope" | "pm_context_mode" | "workspace_context_mode"
  >,
): string {
  return `${value.command}::${value.path ?? ""}::${value.scope}::${value.pm_context_mode ?? ""}::${value.workspace_context_mode ?? ""}`;
}

function normalizeUpdatePolicyOptionKey(raw: string, typeName: string): string {
  const canonical = canonicalizeCommandOptionKey("update", raw);
  if (!canonical) {
    throw new PmCliError(
      `Unsupported command_option_policies option "${raw}" for update command on type "${typeName}"`,
      EXIT_CODE.CONFLICT,
    );
  }
  return canonical;
}

function collectProvidedUpdatePolicyOptions(
  options: UpdateCommandOptions,
  runtimeFieldRegistry: RuntimeFieldRegistry,
  extensionFieldNames: readonly string[],
): Set<string> {
  const provided = new Set<string>();
  const mark = (optionKey: string, isProvided: boolean): void => {
    if (isProvided) {
      provided.add(optionKey);
    }
  };
  mark("title", options.title !== undefined);
  mark("description", options.description !== undefined);
  mark("body", options.body !== undefined);
  mark("status", options.status !== undefined);
  mark("closeReason", options.closeReason !== undefined);
  mark("priority", options.priority !== undefined);
  mark("type", options.type !== undefined);
  // `--add-tags` / `--remove-tags` mutate the same `tags` field as `--tags`, so
  // they count toward the `tags` command_option_policy (disabled + required).
  mark(
    "tags",
    options.tags !== undefined ||
      (Array.isArray(options.addTags) && options.addTags.length > 0) ||
      (Array.isArray(options.removeTags) && options.removeTags.length > 0),
  );
  mark("deadline", options.deadline !== undefined);
  mark("estimatedMinutes", options.estimatedMinutes !== undefined);
  // `--add-ac` / `--remove-ac` mutate the same `acceptance_criteria` field as
  // `--acceptance-criteria`, so they count toward its command_option_policy.
  mark(
    "acceptanceCriteria",
    options.acceptanceCriteria !== undefined ||
      (Array.isArray(options.addAc) && options.addAc.length > 0) ||
      (Array.isArray(options.removeAc) && options.removeAc.length > 0),
  );
  mark("definitionOfReady", options.definitionOfReady !== undefined);
  mark("order", options.order !== undefined || options.rank !== undefined);
  mark("goal", options.goal !== undefined);
  mark("objective", options.objective !== undefined);
  mark("value", options.value !== undefined);
  mark("impact", options.impact !== undefined);
  mark("outcome", options.outcome !== undefined);
  mark("whyNow", options.whyNow !== undefined);
  mark("author", options.author !== undefined);
  mark("message", options.message !== undefined);
  mark("assignee", options.assignee !== undefined);
  mark("parent", options.parent !== undefined);
  mark("reviewer", options.reviewer !== undefined);
  mark("risk", options.risk !== undefined);
  mark("confidence", options.confidence !== undefined);
  mark("sprint", options.sprint !== undefined);
  mark("release", options.release !== undefined);
  mark("blockedBy", options.blockedBy !== undefined);
  mark("blockedReason", options.blockedReason !== undefined);
  mark("unblockNote", options.unblockNote !== undefined);
  mark("reporter", options.reporter !== undefined);
  mark("severity", options.severity !== undefined);
  mark("environment", options.environment !== undefined);
  mark("reproSteps", options.reproSteps !== undefined);
  mark("resolution", options.resolution !== undefined);
  mark("expectedResult", options.expectedResult !== undefined);
  mark("actualResult", options.actualResult !== undefined);
  mark("affectedVersion", options.affectedVersion !== undefined);
  mark("fixedVersion", options.fixedVersion !== undefined);
  mark("component", options.component !== undefined);
  mark("regression", options.regression !== undefined);
  mark("customerImpact", options.customerImpact !== undefined);
  mark("dep", options.dep !== undefined);
  mark("depRemove", options.depRemove !== undefined);
  mark("dep", options.replaceDeps === true);
  mark("comment", options.comment !== undefined);
  mark("note", options.note !== undefined);
  mark("learning", options.learning !== undefined);
  mark("file", options.file !== undefined);
  mark("test", options.test !== undefined);
  mark("test", options.replaceTests === true);
  mark("file", options.replaceFiles === true);
  mark("doc", options.replaceDocs === true);
  mark("doc", options.doc !== undefined);
  mark("reminder", options.reminder !== undefined);
  mark("event", options.event !== undefined);
  mark("typeOption", options.typeOption !== undefined);
  mark("field", options.field !== undefined);
  mark("force", options.force === true);
  mark("ownershipMetadataBypass", options.ownershipMetadataBypass === true);
  mark("ownershipDependencyBypass", options.ownershipDependencyBypass === true);
  mark("dep", options.clearDeps === true);
  mark("comment", options.clearComments === true);
  mark("note", options.clearNotes === true);
  mark("learning", options.clearLearnings === true);
  mark("file", options.clearFiles === true);
  mark("test", options.clearTests === true);
  mark("doc", options.clearDocs === true);
  mark("reminder", options.clearReminders === true);
  mark("event", options.clearEvents === true);
  mark("typeOption", options.clearTypeOptions === true);
  if (options.unset && options.unset.length > 0) {
    const unsetTargets = parseUpdateUnsetTargets(
      options.unset,
      runtimeFieldRegistry,
      extensionFieldNames,
      options.runtimeFieldCommands,
    );
    for (const optionKey of unsetTargets.optionKeys) {
      mark(optionKey, true);
    }
  }
  return provided;
}

function enforceUpdateOptionsByType(
  typeName: string,
  options: UpdateCommandOptions,
  typeRegistry: ReturnType<typeof resolveItemTypeRegistry>,
  runtimeFieldRegistry: RuntimeFieldRegistry,
  extensionFieldNames: readonly string[],
  historyMessage: string | undefined,
): void {
  const typeDefinition = resolveTypeDefinition(typeName, typeRegistry);
  if (!typeDefinition) {
    throw new PmCliError(`Invalid type value "${typeName}"`, EXIT_CODE.USAGE);
  }
  const policyState = resolveCommandOptionPolicyState(
    typeDefinition,
    "update",
    [],
  );
  if (policyState.errors.length > 0) {
    throw new PmCliError(policyState.errors.join("; "), EXIT_CODE.CONFLICT);
  }

  const provided = collectProvidedUpdatePolicyOptions(
    options,
    runtimeFieldRegistry,
    extensionFieldNames,
  );
  for (const disabled of policyState.disabled) {
    if (provided.has(normalizeUpdatePolicyOptionKey(disabled, typeName))) {
      throw new PmCliError(
        `Option ${commandOptionFlagLabel("update", disabled)} is disabled for type "${typeName}" by command_option_policies`,
        EXIT_CODE.USAGE,
      );
    }
  }

  // A bulk operation gives the history its message where the caller gave none.
  if (historyMessage !== undefined) provided.add("message");
  for (const required of policyState.required) {
    if (!provided.has(normalizeUpdatePolicyOptionKey(required, typeName))) {
      throw new PmCliError(
        `Missing required option ${commandOptionFlagLabel("update", required)} for type "${typeName}"`,
        EXIT_CODE.USAGE,
      );
    }
  }
}

interface UpdateScalarMutationContext {
  metadataRecord: Record<string, unknown>;
  clearItemMetadataKeys: ReadonlySet<string>;
  changedFields: string[];
  nowValue: Date;
}

interface UpdateScalarMutationDefinition {
  optionKey: keyof UpdateCommandOptions;
  metadataKey: string;
  transform?: (value: string, context: UpdateScalarMutationContext) => unknown;
}

interface UpdateClearCollectionDefinition {
  enabled: boolean | undefined;
  optionKey: string;
  clearFlag: string;
  valueFlag: string;
  values: string[] | undefined;
  metadataKey: string;
}

interface UpdateMutationContext {
  options: UpdateCommandOptions;
  settings: Awaited<ReturnType<typeof readSettings>>;
  typeRegistry: ReturnType<typeof resolveItemTypeRegistry>;
  statusRegistry: RuntimeStatusRegistry;
  runtimeFieldRegistry: RuntimeFieldRegistry;
  extensionRegistrations: ReturnType<typeof getActiveExtensionRegistrations>;
  extensionFieldNames: readonly string[];
  clearItemMetadataKeys: ReadonlySet<string>;
  dependencyUpdates: ParsedDependencyUpdates;
  dependencyRemovals: DependencyRemovalSelector[];
  commentUpdates: ReturnType<typeof parseLogSeed>;
  noteUpdates: ReturnType<typeof parseLogSeed>;
  learningUpdates: ReturnType<typeof parseLogSeed>;
  fileUpdates: ReturnType<typeof parseFiles>;
  testUpdates: ReturnType<typeof parseTests>;
  docUpdates: ReturnType<typeof parseDocs>;
  resolvedParentValue: string | undefined;
  resolvedBlockedByDependencyId: string | undefined;
  runtimeFieldUpdates: Record<string, unknown>;
  nowValue: Date;
  nowIso: string;
  author: string;
  pmRoot: string;
  /** Whether the same write closes the item, so its closure settles the claim. */
  closing: boolean;
  /** What a return to active work brings back of the results the item held before it ended. */
  returningState?: StateBeforeEnd | undefined;
  /** Receives the claim a canceled transition clears from another principal. */
  onReleasedClaim: (receipt: ReleasedClaimReceipt) => void;
  /** Reads what the bulk operation or transaction step around the update says about it, from inside the locked write. */
  attributed: AttributedReader;
}

/** Judges a requested status change for an item of this type in this status: throws where it is forbidden, else returns warnings. */
type TransitionRule = (item: Pick<ItemMetadata, "status" | "type">) => string[];

/** Inputs shared by the close-status routing of an update and its repeated-terminal-state check. */
export interface CloseRouteContext {
  /** Close reason a schema field storing `close_reason` supplies: the evidence of a new closure, before the reason option. */
  fieldCloseReason?: unknown;
  /** Normalized update options of the invocation. */
  options: UpdateCommandOptions;
  /** Which update fields the invocation set, keyed by option name. */
  fieldFlags: Record<string, boolean>;
  /** Runtime status registry that names the configured close status. */
  statusRegistry: RuntimeStatusRegistry;
  /** Judges the requested status change from an item's state; absent where the workspace has no rule for it. */
  admitTransition?: TransitionRule | undefined;
  /** Global CLI options forwarded to nested commands. */
  global: GlobalOptions;
  /** Target item id. */
  id: string;
  /** Resolved tracker root. */
  pmRoot: string;
  /** Tracker settings in effect. */
  settings: Awaited<ReturnType<typeof readSettings>>;
  /** Item type registry used to locate the item document. */
  typeRegistry: ReturnType<typeof resolveItemTypeRegistry>;
}

// `rank` is a legacy alias for `order`; keep it out of the scalar loop if the
// shared mutation key list ever grows to include that alias.
const UPDATE_LEGACY_COMMON_SCALAR_OPTION_EXCLUSIONS = new Set<string>([
  "order",
  "rank",
]);
const UPDATE_LEGACY_COMMON_SCALAR_OPTION_KEYS =
  COMMON_MUTATION_COMMAND_OPTION_KEYS.filter(
    (key) => !UPDATE_LEGACY_COMMON_SCALAR_OPTION_EXCLUSIONS.has(key),
  ) as readonly (keyof UpdateCommandOptions)[];

const UPDATE_LEGACY_SCALAR_OPTION_KEYS: readonly (keyof UpdateCommandOptions)[] =
  ["tags", "closeReason", ...UPDATE_LEGACY_COMMON_SCALAR_OPTION_KEYS];

const UPDATE_SIMPLE_FIELD_FLAG_KEYS: readonly (keyof UpdateCommandOptions)[] = [
  "title",
  "description",
  "body",
  "status",
  "closeReason",
  "completedAt",
  "priority",
  "type",
  ...COMMON_MUTATION_COMMAND_OPTION_KEYS,
  "dep",
  "depRemove",
  "comment",
  "note",
  "learning",
  "file",
  "test",
  "doc",
  "reminder",
  "event",
  "typeOption",
  "field",
];

const UPDATE_POST_TAG_SCALAR_MUTATIONS: ReadonlyArray<UpdateScalarMutationDefinition> =
  [
    {
      optionKey: "deadline",
      metadataKey: "deadline",
      transform: (value, context) =>
        resolveIsoOrRelative(value, context.nowValue, "deadline"),
    },
    {
      optionKey: "estimatedMinutes",
      metadataKey: "estimated_minutes",
      transform: (value) =>
        parseOptionalNonNegativeInteger(value, "estimated-minutes"),
    },
    {
      optionKey: "acceptanceCriteria",
      metadataKey: "acceptance_criteria",
      transform: (value) => value,
    },
    { optionKey: "definitionOfReady", metadataKey: "definition_of_ready" },
    { optionKey: "goal", metadataKey: "goal" },
    { optionKey: "objective", metadataKey: "objective" },
    { optionKey: "value", metadataKey: "value" },
    { optionKey: "impact", metadataKey: "impact" },
    { optionKey: "outcome", metadataKey: "outcome" },
    { optionKey: "whyNow", metadataKey: "why_now" },
  ];

const UPDATE_STAKEHOLDER_SCALAR_MUTATIONS: ReadonlyArray<UpdateScalarMutationDefinition> =
  [
    { optionKey: "reviewer", metadataKey: "reviewer" },
    {
      optionKey: "risk",
      metadataKey: "risk",
      transform: (value) =>
        ensureEnum(normalizeRiskInput(value), RISK_VALUES, "risk"),
    },
    {
      optionKey: "confidence",
      metadataKey: "confidence",
      transform: (value) => parseConfidenceInput(value),
    },
  ];

const UPDATE_ISSUE_SCALAR_MUTATIONS: ReadonlyArray<UpdateScalarMutationDefinition> =
  [
    { optionKey: "blockedReason", metadataKey: "blocked_reason" },
    { optionKey: "unblockNote", metadataKey: "unblock_note" },
    { optionKey: "reporter", metadataKey: "reporter" },
    {
      optionKey: "severity",
      metadataKey: "severity",
      transform: (value) =>
        ensureEnum(
          normalizeSeverityInput(value),
          ISSUE_SEVERITY_VALUES,
          "severity",
        ),
    },
    { optionKey: "environment", metadataKey: "environment" },
    { optionKey: "reproSteps", metadataKey: "repro_steps" },
    { optionKey: "resolution", metadataKey: "resolution" },
    { optionKey: "expectedResult", metadataKey: "expected_result" },
    { optionKey: "actualResult", metadataKey: "actual_result" },
    { optionKey: "affectedVersion", metadataKey: "affected_version" },
    { optionKey: "fixedVersion", metadataKey: "fixed_version" },
    { optionKey: "component", metadataKey: "component" },
    {
      optionKey: "regression",
      metadataKey: "regression",
      transform: (value) => parseRegressionInput(value),
    },
    { optionKey: "customerImpact", metadataKey: "customer_impact" },
  ];

function applyUpdateScalarMutations(
  definitions: ReadonlyArray<UpdateScalarMutationDefinition>,
  options: UpdateCommandOptions,
  context: UpdateScalarMutationContext,
): void {
  for (const definition of definitions) {
    const optionValue = options[definition.optionKey];
    const shouldClear = context.clearItemMetadataKeys.has(
      definition.metadataKey,
    );
    if (optionValue === undefined && !shouldClear) {
      continue;
    }
    if (shouldClear) {
      delete context.metadataRecord[definition.metadataKey];
      context.changedFields.push(definition.metadataKey);
      continue;
    }
    if (typeof optionValue !== "string") {
      throw new PmCliError(
        `${commandOptionFlagLabel("update", String(definition.optionKey))} must be a string value`,
        EXIT_CODE.USAGE,
      );
    }
    context.metadataRecord[definition.metadataKey] = definition.transform
      ? definition.transform(optionValue, context)
      : optionValue.trim();
    context.changedFields.push(definition.metadataKey);
  }
}

async function resolveStdinUpdateOptions(
  options: UpdateCommandOptions,
): Promise<UpdateCommandOptions> {
  const scalarFields = [
    ["body", "--body"],
    ["description", "--description"],
  ] as const;
  const listFields = [
    ["dep", "--dep"],
    ["depRemove", "--dep-remove"],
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
  return normalizeLegacyNoneUpdateOptions(
    await resolveMutationStdinTokenFields(options, scalarFields, listFields),
  );
}

/** Resolve update stdin tokens once while preserving transport-marked literals. */
export async function resolveUpdateTransportOptions(
  input: UpdateOperationOptions,
): Promise<UpdateCommandOptions> {
  // Typed nulls on clearable fields fold into unset here, and value validation refuses any other null (GH-1655).
  const options = prepareNativeMutationOptions("update", input) as UpdateCommandOptions;
  return shouldResolveMutationStdinTokens(options)
    ? await resolveStdinUpdateOptions(options)
    : normalizeLegacyNoneUpdateOptions(options);
}

function buildClearCollectionDefinitions(
  options: UpdateCommandOptions,
): readonly UpdateClearCollectionDefinition[] {
  return [
    {
      enabled: options.clearDeps || options.replaceDeps,
      optionKey: "dep",
      clearFlag: "--clear-deps",
      valueFlag: "--dep",
      values: options.dep,
      metadataKey: "dependencies",
    },
    {
      enabled: options.clearComments,
      optionKey: "comment",
      clearFlag: "--clear-comments",
      valueFlag: "--comment",
      values: options.comment,
      metadataKey: "comments",
    },
    {
      enabled: options.clearNotes,
      optionKey: "note",
      clearFlag: "--clear-notes",
      valueFlag: "--note",
      values: options.note,
      metadataKey: "notes",
    },
    {
      enabled: options.clearLearnings,
      optionKey: "learning",
      clearFlag: "--clear-learnings",
      valueFlag: "--learning",
      values: options.learning,
      metadataKey: "learnings",
    },
    {
      enabled: options.clearFiles || options.replaceFiles,
      optionKey: "file",
      clearFlag: "--clear-files",
      valueFlag: "--file",
      values: options.file,
      metadataKey: "files",
    },
    {
      enabled: options.clearTests || options.replaceTests,
      optionKey: "test",
      clearFlag: "--clear-tests",
      valueFlag: "--test",
      values: options.test,
      metadataKey: "tests",
    },
    {
      enabled: options.clearDocs || options.replaceDocs,
      optionKey: "doc",
      clearFlag: "--clear-docs",
      valueFlag: "--doc",
      values: options.doc,
      metadataKey: "docs",
    },
    {
      enabled: options.clearReminders,
      optionKey: "reminder",
      clearFlag: "--clear-reminders",
      valueFlag: "--reminder",
      values: options.reminder,
      metadataKey: "reminders",
    },
    {
      enabled: options.clearEvents,
      optionKey: "event",
      clearFlag: "--clear-events",
      valueFlag: "--event",
      values: options.event,
      metadataKey: "events",
    },
    {
      enabled: options.clearTypeOptions,
      optionKey: "typeOption",
      clearFlag: "--clear-type-options",
      valueFlag: "--type-option",
      values: options.typeOption,
      metadataKey: "type_options",
    },
  ];
}

function validateLinkedArtifactReplacement(params: {
  enabled: boolean;
  values: string[] | undefined;
  replaceFlag: string;
  clearEnabled: boolean;
  clearFlag: string;
  valueFlag: string;
}): void {
  if (params.enabled && (!params.values || params.values.length === 0)) {
    throw new PmCliError(
      `${params.replaceFlag} requires at least one ${params.valueFlag} entry`,
      EXIT_CODE.USAGE,
    );
  }
  if (params.enabled && params.clearEnabled) {
    throw new PmCliError(
      `${params.replaceFlag} cannot be combined with ${params.clearFlag}`,
      EXIT_CODE.USAGE,
    );
  }
}

/** Validate mutually exclusive and required update mutation option combinations. */
export function assertUpdateMutationOptionCombinations(
  options: UpdateCommandOptions,
): void {
  const hasAdditiveAcceptanceCriteriaMutation =
    (options.addAc?.length ?? 0) > 0 || (options.removeAc?.length ?? 0) > 0;
  if (
    options.acceptanceCriteria !== undefined &&
    hasAdditiveAcceptanceCriteriaMutation
  ) {
    throw new PmCliError(
      "Cannot combine --acceptance-criteria replacement with --add-ac or --remove-ac. Use --remove-ac and --add-ac together for an atomic one-entry repair.",
      EXIT_CODE.USAGE,
      {
        code: "acceptance_criteria_mutation_conflict",
        reason: "replacement_and_additive_mutation_combined",
        nextSteps: [
          "Use --acceptance-criteria alone to replace the complete list.",
          "Use --remove-ac <old> --add-ac <new> to repair one criterion without replacing unrelated entries.",
        ],
      },
    );
  }
  if (
    options.replaceDeps === true &&
    (options.dep === undefined || options.dep.length === 0)
  ) {
    throw new PmCliError(
      "--replace-deps requires at least one --dep entry",
      EXIT_CODE.USAGE,
    );
  }
  if (
    options.replaceDeps === true &&
    options.depRemove !== undefined &&
    options.depRemove.length > 0
  ) {
    throw new PmCliError(
      "--replace-deps cannot be combined with --dep-remove",
      EXIT_CODE.USAGE,
    );
  }
  validateLinkedArtifactReplacement({
    enabled: options.replaceTests === true,
    values: options.test,
    replaceFlag: "--replace-tests",
    clearEnabled: options.clearTests === true,
    clearFlag: "--clear-tests",
    valueFlag: "--test",
  });
  validateLinkedArtifactReplacement({
    enabled: options.replaceFiles === true,
    values: options.file,
    replaceFlag: "--replace-files",
    clearEnabled: options.clearFiles === true,
    clearFlag: "--clear-files",
    valueFlag: "--file",
  });
  validateLinkedArtifactReplacement({
    enabled: options.replaceDocs === true,
    values: options.doc,
    replaceFlag: "--replace-docs",
    clearEnabled: options.clearDocs === true,
    clearFlag: "--clear-docs",
    valueFlag: "--doc",
  });
}

function applyClearCollectionDefinitions(params: {
  definitions: readonly UpdateClearCollectionDefinition[];
  options: UpdateCommandOptions;
  clearOptionKeys: Set<string>;
  clearItemMetadataKeys: Set<string>;
}): void {
  for (const definition of params.definitions) {
    if (!definition.enabled) {
      continue;
    }
    const isReplacement =
      (definition.optionKey === "dep" && params.options.replaceDeps === true) ||
      (definition.optionKey === "test" &&
        params.options.replaceTests === true) ||
      (definition.optionKey === "file" &&
        params.options.replaceFiles === true) ||
      (definition.optionKey === "doc" && params.options.replaceDocs === true);
    if (definition.values && definition.values.length > 0 && !isReplacement) {
      throw new PmCliError(
        `Cannot combine ${definition.clearFlag} with ${definition.valueFlag}`,
        EXIT_CODE.USAGE,
      );
    }
    params.clearOptionKeys.add(definition.optionKey);
    params.clearItemMetadataKeys.add(definition.metadataKey);
  }
}

function buildScalarOptionPresence(
  options: UpdateCommandOptions,
): Record<string, boolean> {
  const presence: Record<string, boolean> = {};
  for (const key of UPDATE_LEGACY_SCALAR_OPTION_KEYS) {
    presence[String(key)] = options[key] !== undefined;
  }
  presence.order = options.order !== undefined || options.rank !== undefined;
  return presence;
}

function rejectUnsetScalarConflicts(
  options: UpdateCommandOptions,
  unsetTargets: { optionKeys: Set<string>; metadataKeys: Set<string> },
): void {
  const scalarOptionPresence = buildScalarOptionPresence(options);
  for (const [optionKey, hasValue] of Object.entries(scalarOptionPresence)) {
    if (!hasValue || !unsetTargets.optionKeys.has(optionKey)) {
      continue;
    }
    const unsetField =
      UPDATE_OPTION_KEY_TO_UNSET_CANONICAL.get(optionKey) ?? optionKey;
    throw new PmCliError(
      `Cannot combine --unset ${unsetField} with ${commandOptionFlagLabel("update", optionKey)}`,
      EXIT_CODE.USAGE,
    );
  }
  if (unsetTargets.metadataKeys.has("acceptance_criteria")) {
    if (Array.isArray(options.addAc) && options.addAc.length > 0) {
      throw new PmCliError(
        "Cannot combine --unset acceptance-criteria with --add-ac",
        EXIT_CODE.USAGE,
      );
    }
    if (Array.isArray(options.removeAc) && options.removeAc.length > 0) {
      throw new PmCliError(
        "Cannot combine --unset acceptance-criteria with --remove-ac",
        EXIT_CODE.USAGE,
      );
    }
  }
  if (!unsetTargets.metadataKeys.has("tags")) {
    return;
  }
  if (Array.isArray(options.addTags) && options.addTags.length > 0) {
    throw new PmCliError(
      "Cannot combine --unset tags with --add-tags",
      EXIT_CODE.USAGE,
    );
  }
  if (Array.isArray(options.removeTags) && options.removeTags.length > 0) {
    throw new PmCliError(
      "Cannot combine --unset tags with --remove-tags",
      EXIT_CODE.USAGE,
    );
  }
}

function rejectLegacyScalarTokens(options: UpdateCommandOptions): void {
  if (isLiteralMutationInput(options)) return;
  const assertNoLegacyScalarToken = (
    value: string | undefined,
    optionKey: string,
  ): void => {
    if (isLiteralMutationInput(options, optionKey)) return;
    const unsetField = UPDATE_OPTION_KEY_TO_UNSET_CANONICAL.get(optionKey);
    const hint = unsetField
      ? `Use --unset ${unsetField} to clear this field.`
      : undefined;
    assertNoLegacyNoneToken(
      value,
      commandOptionFlagLabel("update", optionKey),
      hint,
    );
  };
  for (const key of UPDATE_LEGACY_SCALAR_OPTION_KEYS) {
    assertNoLegacyScalarToken(options[key] as string | undefined, String(key));
  }
  assertNoLegacyScalarToken(options.order ?? options.rank, "order");
  assertNoLegacyNoneTokens(
    options.reminder,
    "--reminder",
    "Use --clear-reminders to clear reminders.",
  );
  assertNoLegacyNoneTokens(
    options.event,
    "--event",
    "Use --clear-events to clear linked events.",
  );
}

function buildUpdateFieldFlags(
  options: UpdateCommandOptions,
  runtimeFieldUpdates: Record<string, unknown>,
): Record<string, boolean> {
  const flags: Record<string, boolean> = {};
  for (const key of UPDATE_SIMPLE_FIELD_FLAG_KEYS) {
    flags[String(key)] = options[key] !== undefined;
  }
  flags.tags = options.tags !== undefined;
  flags.addTags = Array.isArray(options.addTags) && options.addTags.length > 0;
  flags.removeTags =
    Array.isArray(options.removeTags) && options.removeTags.length > 0;
  flags.addAc = Array.isArray(options.addAc) && options.addAc.length > 0;
  flags.removeAc =
    Array.isArray(options.removeAc) && options.removeAc.length > 0;
  flags.order = options.order !== undefined;
  flags.rank = options.rank !== undefined;
  flags.replaceDeps = options.replaceDeps === true;
  flags.replaceTests = options.replaceTests === true;
  flags.replaceFiles = options.replaceFiles === true;
  flags.replaceDocs = options.replaceDocs === true;
  flags.unset = options.unset !== undefined && options.unset.length > 0;
  flags.clearDeps = options.clearDeps === true;
  flags.clearComments = options.clearComments === true;
  flags.clearNotes = options.clearNotes === true;
  flags.clearLearnings = options.clearLearnings === true;
  flags.clearFiles = options.clearFiles === true;
  flags.clearTests = options.clearTests === true;
  flags.clearDocs = options.clearDocs === true;
  flags.clearReminders = options.clearReminders === true;
  flags.clearEvents = options.clearEvents === true;
  flags.clearTypeOptions = options.clearTypeOptions === true;
  flags.documentAnnotationSnapshot = options.documentAnnotationSnapshot !== undefined;
  flags.runtimeFields = Object.keys(runtimeFieldUpdates).length > 0;
  return flags;
}

async function buildNoopUpdateResult(params: {
  pmRoot: string;
  id: string;
  settings: Awaited<ReturnType<typeof readSettings>>;
  typeRegistry: ReturnType<typeof resolveItemTypeRegistry>;
}): Promise<UpdateResult> {
  const located = await locateItem(
    params.pmRoot,
    params.id,
    params.settings.id_prefix,
    params.settings.item_format,
    params.typeRegistry.type_to_folder,
  );
  if (!located) {
    throw await buildItemNotFoundError(
      params.pmRoot,
      params.id,
      params.settings.id_prefix,
      params.typeRegistry.type_to_folder,
    );
  }
  const { document } = await readLocatedItem(located, {
    schema: params.settings.schema,
  });
  return {
    item: toItemRecord(document.metadata),
    changed_fields: [],
    warnings: ["noop_no_update_fields"],
  };
}

async function loadUpdateRelationshipGraph(params: {
  fieldFlags: Readonly<Record<string, boolean>>;
  clearedMetadataKeys: ReadonlySet<string>;
  pmRoot: string;
  settings: Awaited<ReturnType<typeof readSettings>>;
  typeToFolder: Record<string, string>;
}): Promise<ItemMetadata[] | undefined> {
  if (
    !params.fieldFlags.dep &&
    !params.fieldFlags.blockedBy &&
    !params.fieldFlags.parent &&
    !params.clearedMetadataKeys.has("parent")
  )
    return undefined;
  return listAllItemMetadataLight(
    params.pmRoot,
    params.settings.item_format,
    params.typeToFolder,
    undefined,
    params.settings.schema,
  );
}

function assertUpdateHierarchyIntegrity(params: {
  before: readonly ItemMetadata[] | undefined;
  document: ItemDocument;
  statusRegistry: RuntimeStatusRegistry;
}): void {
  if (!params.before) return;
  assertNonHierarchyCardinalityMutationAllowed(
    params.before,
    params.before.map((item) => item.id === params.document.metadata.id ? params.document.metadata : item),
  );
  assertHierarchyMutationAllowed(
    params.before,
    params.before.map((item) =>
      item.id === params.document.metadata.id ? params.document.metadata : item,
    ),
    params.document.metadata.id,
    (status) => isTerminalStatus(status, params.statusRegistry),
    resolveWorkspaceRelationshipKindRegistry(),
  );
}

function assertMatchingOrderRank(options: UpdateCommandOptions): void {
  if (
    options.order !== undefined &&
    options.rank !== undefined &&
    options.order !== options.rank
  ) {
    throw new PmCliError(
      "--order and --rank must match when both are provided",
      EXIT_CODE.USAGE,
    );
  }
}

/** Canonicalize local parent input before self/existence checks; preserve explicit remote locators and explicit unsets. */
async function resolveParentReferenceForUpdate(params: {
  id: string;
  options: UpdateCommandOptions;
  unsetTargets: { metadataKeys: Set<string> };
  pmRoot: string;
  settings: Awaited<ReturnType<typeof readSettings>>;
  typeRegistry: ReturnType<typeof resolveItemTypeRegistry>;
  parentReferencePolicy: Awaited<
    ReturnType<typeof readSettings>
  >["validation"]["parent_reference"];
}): Promise<{ resolvedParentValue: string | undefined; warnings: string[] }> {
  if (
    params.options.parent === undefined ||
    params.unsetTargets.metadataKeys.has("parent")
  ) {
    return { resolvedParentValue: undefined, warnings: [] };
  }
  const audience = mutationInputAudience(params.options);
  const resolvedParentValue = normalizeItemReference(normalizeParentReferenceValue(params.options.parent, audience), params.settings.id_prefix);
  if (isExternalDependencyReference(resolvedParentValue)) {
    return { resolvedParentValue, warnings: [] };
  }
  assertParentReferenceIsNotSelf(params.id, resolvedParentValue, params.settings.id_prefix, audience);
  const parentLocated = await locateItem(
    params.pmRoot,
    resolvedParentValue,
    params.settings.id_prefix,
    params.settings.item_format,
    params.typeRegistry.type_to_folder,
  );
  if (parentLocated) {
    return { resolvedParentValue, warnings: [] };
  }
  const normalizedParentId = normalizeItemId(
    resolvedParentValue,
    params.settings.id_prefix,
  );
  return {
    resolvedParentValue,
    warnings: validateMissingParentReference(normalizedParentId, params.parentReferencePolicy, audience).warnings,
  };
}

function blockedByResolutionWarnings(resolution: {
  unresolved?: string;
}): string[] {
  return resolution.unresolved === undefined
    ? []
    : [`blocked_by_unresolved:${resolution.unresolved}`];
}

/**
 * The rule the workspace has for the status change this update asks for, or
 * undefined where it has none. It judges the status and type it is given: the
 * stored ones before the update, and the locked ones when it is written.
 */
function resolveTransitionRule(params: {
  options: UpdateCommandOptions;
  fieldFlags: Record<string, boolean>;
  workflowEnforcement: GovernanceWorkflowEnforcement;
  typeWorkflows: NormalizedTypeWorkflow[];
  statusRegistry: RuntimeStatusRegistry;
}): TransitionRule | undefined {
  if (
    params.workflowEnforcement === "off" ||
    params.typeWorkflows.length === 0 ||
    !params.fieldFlags.status ||
    params.options.status === undefined
  ) {
    return undefined;
  }
  const toStatus = params.options.status;
  return ({ status, type }) => {
    const warning = enforceTypeWorkflowTransition({
      enforcement: params.workflowEnforcement,
      typeWorkflows: params.typeWorkflows,
      statusRegistry: params.statusRegistry,
      typeName: type,
      fromStatus: status,
      toStatus,
    });
    return warning ? [warning] : [];
  };
}

/** The type an update stores, or undefined where it leaves the type alone. A schema field that stores it is written after the option, as it is. */
function requestedTypeName(option: string | undefined, fieldType: unknown, typeRegistry: ReturnType<typeof resolveItemTypeRegistry>): string | undefined {
  if (typeof fieldType === "string") return fieldType;
  return option === undefined ? undefined : (resolveTypeName(option, typeRegistry) ?? option);
}

/**
 * Judge the status change of an update from the item as it is stored. Whether a
 * closure writes the type that a schema field supplies shows only in the locked
 * write, which judges every closure once more and reports its warnings.
 */
async function collectWorkflowTransitionWarnings(params: {
  admitTransition: TransitionRule | undefined;
  options: UpdateCommandOptions;
  /** What a schema field that stores the type supplies. */
  fieldType: unknown;
  statusRegistry: RuntimeStatusRegistry;
  typeRegistry: ReturnType<typeof resolveItemTypeRegistry>;
  pmRoot: string;
  id: string;
  settings: Awaited<ReturnType<typeof readSettings>>;
}): Promise<string[]> {
  const { admitTransition, options, fieldType } = params;
  if (admitTransition === undefined || (fieldType !== undefined && isCloseStatus(options.status, params.statusRegistry))) {
    return [];
  }
  const located = await locateItem(
    params.pmRoot,
    params.id,
    params.settings.id_prefix,
    params.settings.item_format,
    params.typeRegistry.type_to_folder,
  );
  if (!located) {
    throw await buildItemNotFoundError(
      params.pmRoot,
      params.id,
      params.settings.id_prefix,
      params.typeRegistry.type_to_folder,
    );
  }
  const { document } = await readLocatedItem(located, {
    schema: params.settings.schema,
  });
  const { status, type } = document.metadata;
  return admitTransition({ status, type: requestedTypeName(options.type, fieldType, params.typeRegistry) ?? type });
}

/** Route an update that asks for the close status to the closure writer, which stores its other fields in the same write. */
async function routeCloseStatusUpdate(
  context: CloseRouteContext,
): Promise<UpdateResult | undefined> {
  if (!context.fieldFlags.status || !isCloseStatus(context.options.status, context.statusRegistry)) {
    return undefined;
  }
  assertRoutedCloseKeepsRequiredReason(context);

  const otherFieldKeys = Object.entries(context.fieldFlags)
    .filter(
      ([key, value]) =>
        value &&
        key !== "status" &&
        key !== "closeReason" &&
        key !== "completedAt",
    )
    .map(([key]) => key);
  const currentMetadata = await readRoutedItemMetadata(context);
  const close = () => closeRoutedItem(withFieldCloseReason(context), otherFieldKeys.length > 0);
  if (!describesCurrentTerminalState(currentMetadata, context.options, context)) return close();
  return applyRepeatedTerminalStateUpdate(
    context,
    currentMetadata,
    otherFieldKeys,
    (id, options, global, admit) => runUpdateWithContext(id, options, global, { statusSettled: true, admit }),
    close,
  );
}

/**
 * Close the item an update closes. Its other fields and the closure are one
 * locked write with one history entry, so a refusal of either leaves the item
 * as it was (pm-9u18ud).
 */
async function closeRoutedItem(context: CloseRouteContext, hasOtherFields: boolean): Promise<UpdateResult> {
  const { author, message, force, completedAt, closeReason } = context.options;
  const plan = { ...await planClose(context.id, closeReason, { author, message, force, completedAt }, context.global, true), admitTransition: context.admitTransition };
  let written: WrittenClose | undefined;
  let fieldWarnings: string[] = [];
  if (hasOtherFields) {
    // The closure records the message, so no field that also reads that option takes it for a value of its own.
    const fieldOptions = transferMutationStdinTokenPolicy(context.options, { ...context.options, status: undefined, closeReason: undefined, completedAt: undefined, message: undefined });
    const fields = await runUpdateWithContext(context.id, fieldOptions, context.global, {
      statusSettled: true,
      closeWith: async (edits) => {
        written = await writeClose(plan, edits);
        // The closure reports what the shared write warned about.
        return { ...written.result, warnings: [] };
      },
    });
    // The advisories below speak for the whole request.
    fieldWarnings = fields.warnings.filter((warning) => !warning.startsWith("literal_sentinel_stored:"));
  }
  // Fields that turn out to name nothing to store leave the closure to be written alone.
  written ??= await writeClose(plan);
  const closed = await finishClose(plan, written);
  return {
    item: closed.item,
    changed_fields: closed.changed_fields,
    warnings: [
      ...literalSentinelAdvisories("update", context.options as Record<string, unknown>, mutationInputAudience(context.options) === "sdk", closed.item),
      ...written.transitionWarnings,
      ...fieldWarnings,
      ...closed.warnings,
      "auto_routed_from_update_to_close",
    ],
    ...(closed.released_claim === undefined ? {} : { released_claim: closed.released_claim }),
  };
}

function applySimpleItemMutations(
  document: ItemDocument,
  options: UpdateCommandOptions,
  statusRegistry: RuntimeStatusRegistry,
  changedFields: string[],
): string {
  if (options.title !== undefined) {
    document.metadata.title = requireStringOption(options.title, "--title", mutationInputAudience(options));
    changedFields.push("title");
  }
  if (options.description !== undefined) {
    document.metadata.description = options.description;
    changedFields.push("description");
  }
  if (options.body !== undefined) {
    document.body = options.body;
    changedFields.push("body");
  }
  return (
    normalizeStatusInput(document.metadata.status, statusRegistry) ??
    document.metadata.status
  );
}

type UpdateStatusMutationContext = Pick<
  UpdateMutationContext,
  "options" | "statusRegistry" | "clearItemMetadataKeys" | "nowIso" | "returningState"
>;

function applyStatusMutation(
  document: ItemDocument,
  context: UpdateStatusMutationContext,
  statusInput: string,
  previousStatusNormalized: string,
  changedFields: string[],
): void {
  const status = parseStatus(statusInput, context.statusRegistry);
  document.metadata.status = status;
  changedFields.push("status");
  if (!isTerminalStatus(status, context.statusRegistry) && isTerminalStatus(previousStatusNormalized, context.statusRegistry)) {
    clearTerminalEvidence(document.metadata, changedFields, context.returningState);
  }
  if (status === context.statusRegistry.close_status && (document.metadata.closed_at ?? null) === null) {
    document.metadata.closed_at = context.nowIso;
    changedFields.push("closed_at");
  }
  // A time the caller gives is stored after this, with its own change row.
  if (context.options.completedAt === undefined && settleCompletionTime(document.metadata, previousStatusNormalized, context.statusRegistry, context.nowIso)) changedFields.push("completed_at");
}

function applyStatusAndCompletionMutations(
  document: ItemDocument,
  context: UpdateStatusMutationContext,
  previousStatusNormalized: string,
  changedFields: string[],
): void {
  if (context.options.status !== undefined) {
    applyStatusMutation(
      document,
      context,
      context.options.status,
      previousStatusNormalized,
      changedFields,
    );
  }
  if (context.options.completedAt !== undefined) {
    document.metadata.completed_at = readCompletionTime(context.options.completedAt, document.metadata.status, context.statusRegistry, context.nowIso);
    changedFields.push("completed_at");
  }
}

function applyCloseReasonMutations(
  document: ItemDocument,
  context: UpdateStatusMutationContext,
  previousStatusNormalized: string,
  changedFields: string[],
): void {
  if (
    context.options.closeReason !== undefined ||
    context.clearItemMetadataKeys.has("close_reason")
  ) {
    if (context.clearItemMetadataKeys.has("close_reason")) {
      delete document.metadata.close_reason;
    } else {
      const closeReason = context.options.closeReason?.trim() ?? "";
      if (closeReason.length === 0) {
        throw new PmCliError(
          emptyMutationOptionMessage(mutationInputAudience(context.options), "close-reason"),
          EXIT_CODE.USAGE,
        );
      }
      document.metadata.close_reason = closeReason;
    }
    changedFields.push("close_reason");
    return;
  }
  if (
    context.options.status !== undefined &&
    isTerminalStatus(previousStatusNormalized, context.statusRegistry) &&
    !isTerminalStatus(document.metadata.status, context.statusRegistry) &&
    document.metadata.close_reason !== undefined
  ) {
    delete document.metadata.close_reason;
    changedFields.push("close_reason");
  }
}

function applyStatusAndCloseReasonMutations(
  document: ItemDocument,
  context: UpdateStatusMutationContext,
  previousStatusNormalized: string,
  changedFields: string[],
): void {
  applyStatusAndCompletionMutations(
    document,
    context,
    previousStatusNormalized,
    changedFields,
  );
  applyCloseReasonMutations(
    document,
    context,
    previousStatusNormalized,
    changedFields,
  );
  // Only a closure sets the mark, so an update has no value for it to store. What pm wrote for it is not true without it.
  if (context.clearItemMetadataKeys.has("duplicate_of")) {
    const mark = readEarlierDuplicateMark(document.metadata);
    dropEarlierDuplicateMark(document.metadata, mark, new Set(context.options.closeReason === undefined ? [] : ["close_reason"]));
    delete document.metadata.duplicate_of;
    changedFields.push("duplicate_of", ...Object.keys(mark));
  }
}

/** Let a plan be changed again when its item goes on after its end, unless a schema field of the update states its mode. */
function returnToActivePlan(metadata: ItemMetadata, { returningState, runtimeFieldUpdates, statusRegistry }: UpdateMutationContext, previousStatus: string, changedFields: string[]): void {
  const goesOn = isTerminalStatus(previousStatus, statusRegistry) && !isTerminalStatus(metadata.status, statusRegistry);
  if (goesOn && !Object.hasOwn(runtimeFieldUpdates, "plan_mode")) returnPlanMode(metadata, changedFields, returningState?.planMode);
}

/** Resolve priority and type changes against runtime registries before enforcing type-specific options and recording changed fields. */
function applyPriorityTypeAndOptions(
  document: ItemDocument,
  context: UpdateMutationContext,
  changedFields: string[],
): string {
  let activeTypeName =
    resolveTypeName(document.metadata.type, context.typeRegistry) ??
    document.metadata.type;
  if (context.options.priority !== undefined) {
    document.metadata.priority = resolvePriority(context.options.priority);
    changedFields.push("priority");
  }
  if (context.options.type !== undefined) {
    const resolvedTypeName = resolveTypeName(
      context.options.type,
      context.typeRegistry,
    );
    if (!resolvedTypeName) {
      throw new PmCliError(
        buildInvalidTypeError(
          context.options.type,
          context.typeRegistry.types,
          resolveItemTypesFilePath(context.pmRoot, context.settings.schema),
        ),
        EXIT_CODE.USAGE,
      );
    }
    document.metadata.type = resolvedTypeName;
    activeTypeName = resolvedTypeName;
    changedFields.push("type");
  }
  enforceUpdateOptionsByType(
    activeTypeName,
    context.options,
    context.typeRegistry,
    context.runtimeFieldRegistry,
    context.extensionFieldNames,
    context.attributed(() => historyMessageOf(context.options.message, context.pmRoot, document.metadata.id)),
  );
  applyTypeOptionMutation(document, context, activeTypeName, changedFields);
  return activeTypeName;
}

function applyTypeOptionMutation(
  document: ItemDocument,
  context: UpdateMutationContext,
  activeTypeName: string,
  changedFields: string[],
): void {
  if (
    context.options.typeOption !== undefined ||
    context.clearItemMetadataKeys.has("type_options")
  ) {
    if (context.clearItemMetadataKeys.has("type_options")) {
      delete document.metadata.type_options;
    } else {
      const parsedTypeOptions = parseTypeOptionEntries(
        context.options.typeOption ?? [],
      );
      const validation = validateTypeOptions(
        activeTypeName,
        parsedTypeOptions,
        context.typeRegistry,
      );
      if (validation.errors.length > 0) {
        throw new PmCliError(validation.errors.join("; "), EXIT_CODE.USAGE);
      }
      document.metadata.type_options = validation.normalized;
    }
    changedFields.push("type_options");
    return;
  }
  if (
    context.options.type === undefined ||
    document.metadata.type_options === undefined
  ) {
    return;
  }
  const validation = validateTypeOptions(
    activeTypeName,
    document.metadata.type_options,
    context.typeRegistry,
  );
  if (validation.errors.length > 0) {
    throw new PmCliError(
      `Current type options are incompatible with type "${activeTypeName}". ${validation.errors.join("; ")}. Use --clear-type-options to clear them.`,
      EXIT_CODE.USAGE,
    );
  }
  document.metadata.type_options = validation.normalized;
}

function applyDependencyMutations(
  document: ItemDocument,
  context: UpdateMutationContext,
  changedFields: string[],
): void {
  if (
    context.options.dep === undefined &&
    context.options.depRemove === undefined &&
    !context.clearItemMetadataKeys.has("dependencies")
  ) {
    return;
  }
  const storedDependencies = context.clearItemMetadataKeys.has("dependencies") ? [] : (document.metadata.dependencies ?? []);
  const { additions } = context.dependencyUpdates;
  if (context.dependencyRemovals.length > 0) {
    // An addition that a stored row or an earlier addition covers adds none, so a selector cannot match it.
    const { added } = mergeDependencies(storedDependencies, additions);
    assertDependencyRemovalSelectorsMatch([...storedDependencies, ...added], context.dependencyRemovals, document.metadata.id);
  }
  // A row this request removes does not stand for one that it adds.
  const isKept = (entry: Dependency): boolean => !context.dependencyRemovals.some((selector) => matchesDependencySelector(entry, selector));
  const nextDependencies = addDependencies(storedDependencies.filter(isKept), additions.filter(isKept));
  if (nextDependencies.length === 0) {
    delete document.metadata.dependencies;
  } else {
    document.metadata.dependencies = nextDependencies;
  }
  changedFields.push("dependencies");
}

function applyLogCollectionMutations(
  document: ItemDocument,
  context: UpdateMutationContext,
  changedFields: string[],
): void {
  applyLogCollectionMutation(
    document,
    "comments",
    context.options.comment,
    context.commentUpdates.values as Comment[] | undefined,
    context.clearItemMetadataKeys,
    changedFields,
  );
  applyLogCollectionMutation(
    document,
    "notes",
    context.options.note,
    context.noteUpdates.values as LogNote[] | undefined,
    context.clearItemMetadataKeys,
    changedFields,
  );
  applyLogCollectionMutation(
    document,
    "learnings",
    context.options.learning,
    context.learningUpdates.values as LogNote[] | undefined,
    context.clearItemMetadataKeys,
    changedFields,
  );
}

function applyLogCollectionMutation(
  document: ItemDocument,
  key: "comments" | "notes" | "learnings",
  optionValue: string[] | undefined,
  values: Comment[] | LogNote[] | undefined,
  clearItemMetadataKeys: ReadonlySet<string>,
  changedFields: string[],
): void {
  if (optionValue === undefined && !clearItemMetadataKeys.has(key)) {
    return;
  }
  if (clearItemMetadataKeys.has(key) || !values || values.length === 0) {
    delete document.metadata[key];
  } else {
    document.metadata[key] = [
      ...(document.metadata[key] ?? []),
      ...values,
    ] as never;
  }
  changedFields.push(key);
}

function applyEvidenceCollectionMutations(
  document: ItemDocument,
  context: UpdateMutationContext,
  changedFields: string[],
): void {
  applyUniqueLinkedCollectionMutation(
    document,
    "files",
    context.options.file,
    context.fileUpdates.values,
    fileKey,
    context.options.replaceFiles === true,
    context.clearItemMetadataKeys,
    changedFields,
  );
  applyTestCollectionMutation(document, context, changedFields);
  applyUniqueLinkedCollectionMutation(
    document,
    "docs",
    context.options.doc,
    context.docUpdates.values,
    docKey,
    context.options.replaceDocs === true,
    context.clearItemMetadataKeys,
    changedFields,
  );
}

function applyUniqueLinkedCollectionMutation<T extends LinkedFile | LinkedDoc>(
  document: ItemDocument,
  key: "files" | "docs",
  optionValue: string[] | undefined,
  values: T[] | undefined,
  keyOf: (value: T) => string,
  replace: boolean,
  clearItemMetadataKeys: ReadonlySet<string>,
  changedFields: string[],
): void {
  if (optionValue === undefined && !clearItemMetadataKeys.has(key)) {
    return;
  }
  if (replace) {
    document.metadata[key] = values as never;
  } else if (clearItemMetadataKeys.has(key) || !values || values.length === 0) {
    delete document.metadata[key];
  } else {
    const next = [...((document.metadata[key] as T[] | undefined) ?? [])];
    const seen = new Set(next.map((entry) => keyOf(entry)));
    for (const entry of values) {
      const keyValue = keyOf(entry);
      if (!seen.has(keyValue)) {
        next.push(entry);
        seen.add(keyValue);
      }
    }
    document.metadata[key] = next as never;
  }
  changedFields.push(key);
}

function applyTestCollectionMutation(
  document: ItemDocument,
  context: UpdateMutationContext,
  changedFields: string[],
): void {
  if (
    context.options.test === undefined &&
    !context.clearItemMetadataKeys.has("tests")
  ) {
    return;
  }
  if (
    context.clearItemMetadataKeys.has("tests") &&
    context.options.replaceTests === true
  ) {
    document.metadata.tests =
      dedupeLinkedTests(context.testUpdates.values) ?? [];
  } else if (
    context.clearItemMetadataKeys.has("tests") ||
    !context.testUpdates.values ||
    context.testUpdates.values.length === 0
  ) {
    delete document.metadata.tests;
  } else {
    document.metadata.tests = dedupeLinkedTests([
      ...(document.metadata.tests ?? []),
      ...context.testUpdates.values,
    ]);
  }
  if (
    document.metadata.tests !== undefined &&
    document.metadata.tests.length === 0
  ) {
    delete document.metadata.tests;
  }
  changedFields.push("tests");
}

function dedupeLinkedTests(
  values: LinkedTest[] | undefined,
): LinkedTest[] | undefined {
  if (!values || values.length === 0) {
    return undefined;
  }
  const next: LinkedTest[] = [];
  const seen = new Set<string>();
  for (const entry of values) {
    const key = testKey(entry);
    if (!seen.has(key)) {
      next.push(entry);
      seen.add(key);
    }
  }
  return next;
}

function applyTagsAndPlanningMutations(
  document: ItemDocument,
  context: UpdateMutationContext,
  scalarMutationContext: UpdateScalarMutationContext,
): void {
  const addTagsValues = context.options.addTags;
  const removeTagsValues = context.options.removeTags;
  const hasAdditiveTagMutation =
    (Array.isArray(addTagsValues) && addTagsValues.length > 0) ||
    (Array.isArray(removeTagsValues) && removeTagsValues.length > 0);
  if (
    context.options.tags !== undefined ||
    context.clearItemMetadataKeys.has("tags") ||
    hasAdditiveTagMutation
  ) {
    const baseTags = context.clearItemMetadataKeys.has("tags")
      ? []
      : context.options.tags !== undefined
        ? parseTags(context.options.tags)
        : Array.isArray(document.metadata.tags)
          ? [...(document.metadata.tags as string[])]
          : [];
    document.metadata.tags = applyTagRemovals(
      mergeAdditiveTags(baseTags, addTagsValues),
      removeTagsValues,
    );
    scalarMutationContext.changedFields.push("tags");
  }
  applyUpdateScalarMutations(
    UPDATE_POST_TAG_SCALAR_MUTATIONS,
    context.options,
    scalarMutationContext,
  );
  applyOrderMutation(document, context, scalarMutationContext.changedFields);
}

// GH-612: `--add-ac` / `--remove-ac` edit individual "; "-separated criteria so
// concurrent branch edits with disjoint additions merge instead of clobbering
// the whole acceptance_criteria value (tag-API parity). Runs after the scalar
// mutations so composition with a `--ac` replace uses the replaced base.
function applyAcceptanceCriteriaAdditiveMutation(
  document: ItemDocument,
  context: UpdateMutationContext,
  scalarMutationContext: UpdateScalarMutationContext,
): void {
  const addValues = context.options.addAc;
  const removeValues = context.options.removeAc;
  if (
    !(Array.isArray(addValues) && addValues.length > 0) &&
    !(Array.isArray(removeValues) && removeValues.length > 0)
  ) {
    return;
  }
  const mutation = applyAcceptanceCriteriaMutations(
    splitAcceptanceCriteria(document.metadata.acceptance_criteria),
    addValues,
    removeValues,
  );
  if (mutation.unmatchedRemovals.length > 0) {
    throw new PmCliError(
      `Acceptance criteria removal did not match: ${mutation.unmatchedRemovals.join(", ")}`,
      EXIT_CODE.NOT_FOUND,
      {
        code: "acceptance_criteria_remove_unmatched",
        reason: "exact_match_not_found",
        field: "acceptance_criteria",
        unmatched: mutation.unmatchedRemovals,
        why: "Lossless removal fails instead of silently applying the remaining mutations when an exact selector is wrong.",
        nextSteps: [
          "Read the current acceptance_criteria value and retry with the exact criterion text.",
          "Use --acceptance-criteria alone only when replacing the complete list is intentional.",
        ],
      },
    );
  }
  const nextValue = mutation.criteria.join("; ");
  if (document.metadata.acceptance_criteria === nextValue) {
    return;
  }
  if (nextValue === "" && document.metadata.acceptance_criteria === undefined) {
    return;
  }
  document.metadata.acceptance_criteria = nextValue;
  if (!scalarMutationContext.changedFields.includes("acceptance_criteria")) {
    scalarMutationContext.changedFields.push("acceptance_criteria");
  }
}

function applyOrderMutation(
  document: ItemDocument,
  context: UpdateMutationContext,
  changedFields: string[],
): void {
  const orderRaw = context.options.order ?? context.options.rank;
  if (orderRaw === undefined && !context.clearItemMetadataKeys.has("order")) {
    return;
  }
  if (context.clearItemMetadataKeys.has("order")) {
    delete document.metadata.order;
  } else {
    const parsedOrder = parseOptionalNumber(orderRaw ?? "", "order");
    if (!Number.isInteger(parsedOrder)) {
      throw new PmCliError("Order must be an integer", EXIT_CODE.USAGE);
    }
    document.metadata.order = parsedOrder;
  }
  changedFields.push("order");
}

function applyOwnershipAndIssueMutations(
  document: ItemDocument,
  context: UpdateMutationContext,
  scalarMutationContext: UpdateScalarMutationContext,
  warnings: string[],
): void {
  applyAssigneeMutation(document, context, scalarMutationContext.changedFields);
  applyParentMutation(document, context, scalarMutationContext.changedFields);
  applyUpdateScalarMutations(
    UPDATE_STAKEHOLDER_SCALAR_MUTATIONS,
    context.options,
    scalarMutationContext,
  );
  applySprintReleaseMutation(
    document,
    context,
    "sprint",
    warnings,
    scalarMutationContext.changedFields,
  );
  applySprintReleaseMutation(
    document,
    context,
    "release",
    warnings,
    scalarMutationContext.changedFields,
  );
  applyBlockedByMutation(
    document,
    context,
    scalarMutationContext.changedFields,
  );
  applyUpdateScalarMutations(
    UPDATE_ISSUE_SCALAR_MUTATIONS,
    context.options,
    scalarMutationContext,
  );
}

function applyAssigneeMutation(
  document: ItemDocument,
  context: UpdateMutationContext,
  changedFields: string[],
): void {
  if (
    context.options.assignee === undefined &&
    !context.clearItemMetadataKeys.has("assignee")
  ) {
    return;
  }
  if (context.clearItemMetadataKeys.has("assignee")) {
    delete document.metadata.assignee;
  } else {
    const assignee = context.options.assignee?.trim() ?? "";
    if (assignee === "") {
      throw new PmCliError(
        emptyMutationOptionMessage(mutationInputAudience(context.options), "assignee", ". Use --unset assignee to clear it."),
        EXIT_CODE.USAGE,
      );
    }
    assertIdentityWithoutUrlCredentials(assignee, "--assignee");
    document.metadata.assignee = assignee;
  }
  changedFields.push("assignee");
}

function applyParentMutation(
  document: ItemDocument,
  context: UpdateMutationContext,
  changedFields: string[],
): void {
  if (
    context.options.parent === undefined &&
    !context.clearItemMetadataKeys.has("parent")
  ) {
    return;
  }
  if (context.clearItemMetadataKeys.has("parent")) {
    delete document.metadata.parent;
  } else {
    document.metadata.parent = context.resolvedParentValue ?? "";
  }
  changedFields.push("parent");
}

function applySprintReleaseMutation(
  document: ItemDocument,
  context: UpdateMutationContext,
  key: "sprint" | "release",
  warnings: string[],
  changedFields: string[],
): void {
  if (
    context.options[key] === undefined &&
    !context.clearItemMetadataKeys.has(key)
  ) {
    return;
  }
  if (context.clearItemMetadataKeys.has(key)) {
    delete document.metadata[key];
  } else {
    const validation = validateSprintOrReleaseValue(
      key,
      context.options[key] ?? "",
      context.settings.validation.sprint_release_format,
      mutationInputAudience(context.options),
    );
    document.metadata[key] = validation.value;
    warnings.push(...validation.warnings);
  }
  changedFields.push(key);
}

function applyBlockedByMutation(
  document: ItemDocument,
  context: UpdateMutationContext,
  changedFields: string[],
): void {
  if (
    context.options.blockedBy === undefined &&
    !context.clearItemMetadataKeys.has("blocked_by")
  ) {
    return;
  }
  const clearedScalar = context.clearItemMetadataKeys.has("blocked_by")
    ? document.metadata.blocked_by
    : undefined;
  if (context.clearItemMetadataKeys.has("blocked_by")) {
    delete document.metadata.blocked_by;
  } else {
    document.metadata.blocked_by = context.options.blockedBy?.trim() ?? "";
  }
  changedFields.push("blocked_by");
  if (
    context.clearItemMetadataKeys.has("blocked_by") ||
    context.resolvedBlockedByDependencyId !== undefined
  ) {
    applyBlockedByDependencyEdge(
      document.metadata,
      context.resolvedBlockedByDependencyId,
      context.nowIso,
      context.author,
      changedFields,
      { value: clearedScalar, idPrefix: context.settings.id_prefix },
    );
  }
}

function applyScheduleMutations(
  document: ItemDocument,
  context: UpdateMutationContext,
  changedFields: string[],
): void {
  if (
    context.options.reminder !== undefined ||
    context.clearItemMetadataKeys.has("reminders")
  ) {
    if (context.clearItemMetadataKeys.has("reminders")) {
      delete document.metadata.reminders;
    } else {
      document.metadata.reminders = parseReminderEntries(
        context.options.reminder ?? [],
        context.nowValue,
        { valueMode: "trimmed" },
      );
    }
    changedFields.push("reminders");
  }
  if (
    context.options.event !== undefined ||
    context.clearItemMetadataKeys.has("events")
  ) {
    if (context.clearItemMetadataKeys.has("events")) {
      delete document.metadata.events;
    } else {
      document.metadata.events = parseEventEntries(
        context.options.event ?? [],
        context.nowValue,
        {
          allDayEmptyGuard: "truthy",
          recurrenceEmptyNumericGuard: "truthy",
        },
      );
    }
    changedFields.push("events");
  }
}

function applyRuntimeAndRegisteredFieldMutations(
  metadataRecord: Record<string, unknown>,
  context: UpdateMutationContext,
  changedFields: string[],
): void {
  clearDynamicFields(
    metadataRecord,
    context.runtimeFieldRegistry.definitions.map(
      (definition) => definition.metadata_key,
    ),
    context.clearItemMetadataKeys,
    changedFields,
  );
  clearDynamicFields(
    metadataRecord,
    context.extensionFieldNames,
    context.clearItemMetadataKeys,
    changedFields,
  );
  // The closure stores its status after these edits, which are part of it.
  const status = context.closing ? context.statusRegistry.close_status : metadataRecord.status as ItemStatus;
  for (const [fieldKey, fieldValue] of Object.entries(
    context.runtimeFieldUpdates,
  )) {
    if (context.clearItemMetadataKeys.has(fieldKey)) {
      const fieldFlag = fieldKey.replaceAll("_", "-");
      const definition = context.runtimeFieldRegistry.definitions.find(
        (candidate) => candidate.metadata_key === fieldKey,
      );
      const updateFlag = definition?.cli_flag ?? fieldFlag;
      throw new PmCliError(
        `Cannot combine --unset ${fieldFlag} with --${updateFlag}`,
        EXIT_CODE.USAGE,
      );
    }
    if (fieldKey === "completed_at") admitCompletionField(fieldValue, context.runtimeFieldRegistry.definitions, context.options.runtimeFieldCommands ?? ["update"], status, context.statusRegistry);
    if (stableValueEquals(metadataRecord[fieldKey], fieldValue)) {
      continue;
    }
    metadataRecord[fieldKey] = fieldValue;
    changedFields.push(fieldKey);
  }

  const registeredItemFieldUpdates = parseRegisteredItemFieldAssignments(
    context.options.field,
    context.extensionRegistrations,
    resolveCoreFieldRecovery,
    createSchemaFieldRecoveryResolver(
      context.runtimeFieldRegistry,
      // A bulk row reports its refusal under update-many's own scope and surface.
      (context.options.runtimeFieldCommands ?? []).includes("update_many") ? "update_many" : "update",
      context.options as Record<string, unknown>,
    ),
  );
  for (const fieldKey of Object.keys(registeredItemFieldUpdates)) {
    if (context.clearItemMetadataKeys.has(fieldKey)) {
      throw new PmCliError(
        `Cannot combine --unset ${fieldKey.replaceAll("_", "-")} with --field ${fieldKey}=...`,
        EXIT_CODE.USAGE,
      );
    }
  }
  for (const [fieldKey, fieldValue] of Object.entries(
    registeredItemFieldUpdates,
  )) {
    if (!stableValueEquals(metadataRecord[fieldKey], fieldValue)) {
      metadataRecord[fieldKey] = fieldValue;
      changedFields.push(fieldKey);
    }
  }
}

function clearDynamicFields(
  metadataRecord: Record<string, unknown>,
  fieldKeys: readonly string[],
  clearItemMetadataKeys: ReadonlySet<string>,
  changedFields: string[],
): void {
  for (const fieldKey of fieldKeys) {
    if (
      !clearItemMetadataKeys.has(fieldKey) ||
      metadataRecord[fieldKey] === undefined
    ) {
      continue;
    }
    delete metadataRecord[fieldKey];
    changedFields.push(fieldKey);
  }
}

/** Reject edits to existing audit entries in a submitted full-item document. */
function assertPersistedAnnotationSnapshot(
  document: ItemDocument,
  snapshot: UpdateCommandOptions["documentAnnotationSnapshot"],
): void {
  if (snapshot === undefined) return;
  const current = toItemRecord(document.metadata);
  const key = (["comments", "notes", "learnings"] as const).find((field) => {
    const submitted = snapshot[field];
    return submitted !== undefined &&
      (!Array.isArray(submitted) ||
        !stableValueEquals(submitted, current[field] ?? []));
  });
  if (key === undefined) return;
  throw new PmCliError(
    `Full-item --stdin-json update changed persisted ${key}; no item fields were written.`,
    EXIT_CODE.USAGE,
    {
      code: "stdin_json_persisted_annotation_changed",
      reason: `${key}_requires_annotation_command`,
      required: `Use pm ${key} ${document.metadata.id} --edit <index> --add <text> to correct an existing entry.`,
      why: "Full-item update appends new annotations but cannot replace or remove existing audit entries.",
      nextSteps: [
        `Inspect the current ${key} with pm ${key} ${document.metadata.id}.`,
        `Apply the correction with pm ${key} ${document.metadata.id} --edit <index> --add <text>.`,
      ],
    },
  );
}

function mutateUpdateDocument(
  document: ItemDocument,
  context: UpdateMutationContext,
): { changedFields: string[]; warnings: string[] } {
  assertPersistedAnnotationSnapshot(document, context.options.documentAnnotationSnapshot);
  const beforeMetadata = structuredClone(toItemRecord(document.metadata));
  // Asking for the text that moves out of an older layout is a change as well.
  const beforeBodies = [document.body, storedItemOf(document).body];
  const changedFields: string[] = [];
  const warnings: string[] = [];
  const previousStatusNormalized = applySimpleItemMutations(
    document,
    context.options,
    context.statusRegistry,
    changedFields,
  );
  const metadataRecord = toItemRecord(document.metadata);
  const scalarMutationContext: UpdateScalarMutationContext = {
    metadataRecord,
    clearItemMetadataKeys: context.clearItemMetadataKeys,
    changedFields,
    nowValue: context.nowValue,
  };

  applyStatusAndCloseReasonMutations(
    document,
    context,
    previousStatusNormalized,
    changedFields,
  );
  applyPriorityTypeAndOptions(document, context, changedFields);
  applyDependencyMutations(document, context, changedFields);
  applyLogCollectionMutations(document, context, changedFields);
  applyEvidenceCollectionMutations(document, context, changedFields);
  applyTagsAndPlanningMutations(document, context, scalarMutationContext);
  applyAcceptanceCriteriaAdditiveMutation(
    document,
    context,
    scalarMutationContext,
  );
  applyOwnershipAndIssueMutations(
    document,
    context,
    scalarMutationContext,
    warnings,
  );
  if (
    context.options.dep !== undefined ||
    context.options.depRemove !== undefined ||
    context.options.blockedBy !== undefined ||
    context.clearItemMetadataKeys.has("dependencies") ||
    context.clearItemMetadataKeys.has("blocked_by")
  ) {
    assertDependencyEdgesAllowed(
      document.metadata.id,
      document.metadata.dependencies,
    );
  }
  applyScheduleMutations(document, context, changedFields);
  applyRuntimeAndRegisteredFieldMutations(
    metadataRecord,
    context,
    changedFields,
  );
  // A schema field can store the type.
  returnToActivePlan(document.metadata, context, previousStatusNormalized, changedFields);
  // After every field write, so a schema field storing the assignee cannot claim a canceled item again (pm-tjj008).
  if (
    normalizeStatusInput(document.metadata.status, context.statusRegistry) ===
      context.statusRegistry.canceled_status
  ) {
    // The claim is judged as this locked update found it, so an assignee the same update sets or unsets, in any
    // spelling, changes nothing about whose claim was released (GH-1851).
    const released = releasedClaimByOther(beforeMetadata, resolveClaimPrincipal(context.author));
    // An update that goes on to close the item leaves the receipt to the closure.
    if (released !== undefined && !context.closing) {
      context.onReleasedClaim(released);
      warnings.push(releasedClaimWarning(document.metadata.id, released));
    }
    for (const field of clearClaimOwnership(document.metadata)) {
      if (!changedFields.includes(field)) changedFields.push(field);
    }
  }
  applyRegisteredItemFieldDefaultsForWrite(
    metadataRecord,
    context.extensionRegistrations,
    { skipDefaultFields: context.clearItemMetadataKeys },
  );
  const afterMetadata = toItemRecord(document.metadata);
  const actualChangedFields = [...new Set(changedFields)].filter((field) =>
    field === "body"
      ? beforeBodies.some((text) => text !== document.body)
      : !stableValueEquals(beforeMetadata[field], afterMetadata[field]),
  );
  const removedDependencies = describeRemovedDependencies(
    beforeMetadata.dependencies,
    afterMetadata.dependencies,
  );
  if (removedDependencies !== undefined) {
    warnings.push(
      `dependencies_removed:${document.metadata.id}:${removedDependencies}`,
    );
  }
  if (
    context.options.acceptanceCriteria !== undefined &&
    actualChangedFields.includes("acceptance_criteria")
  ) {
    warnings.push(
      `acceptance_criteria_replaced:${splitAcceptanceCriteria(beforeMetadata.acceptance_criteria).length}:${splitAcceptanceCriteria(afterMetadata.acceptance_criteria).length}`,
    );
  }
  return { changedFields: actualChangedFields, warnings };
}

/** Implements run update for the public runtime surface of this module. */
async function runUpdateWithContext(
  id: string,
  input: UpdateOperationOptions,
  global: GlobalOptions,
  execution: UpdateExecutionContext = {},
): Promise<UpdateResult & { lifecycle_transition?: ReopenUpdateReceipt }> {
  assertMutationStringOperand(id, "update", "id");
  const suppliedOptions = await resolveUpdateTransportOptions(input);
  const pmRoot = resolvePmRoot(process.cwd(), global.path);
  await assertInitializedTracker(pmRoot);
  const settings = await readSettings(pmRoot);
  const statusRegistry = resolveRuntimeStatusRegistry(settings.schema);
  const runtimeFieldRegistry = resolveRuntimeFieldRegistry(settings.schema);
  const { options, runtimeFieldUpdates } = settleUpdateStatus(suppliedOptions, runtimeFieldRegistry, statusRegistry, execution.statusSettled === true);
  const extensionRegistrations = getActiveExtensionRegistrations();
  const extensionFieldNames = collectRegisteredItemFieldNames(
    extensionRegistrations,
  );
  const typeRegistry = resolveItemTypeRegistry(
    settings,
    extensionRegistrations,
  );
  // Per-type allowed-transition enforcement is read RAW (not preset-derived) so
  // existing projects are unaffected when unset; defaults to "off".
  const workflowEnforcement: GovernanceWorkflowEnforcement =
    settings.governance.workflow_enforcement ?? "off";
  const typeWorkflows =
    workflowEnforcement === "off" ? [] : resolveTypeWorkflows(settings.schema);
  const parentReferencePolicy = (
    [
      {
        strict_error: "strict_error",
        warn: "warn",
        off: "off",
      },
      {
        strict_error: "warn",
        warn: "warn",
        off: "off",
      },
    ] as const
  )[Number(options.allowMissingParent === true)]![
    settings.validation.parent_reference
  ];
  const unsetTargets = parseUpdateUnsetTargets(
    options.unset,
    runtimeFieldRegistry,
    extensionFieldNames,
    options.runtimeFieldCommands,
  );
  const clearOptionKeys = new Set<string>(unsetTargets.optionKeys);
  const clearItemMetadataKeys = new Set<string>(unsetTargets.metadataKeys);

  assertUpdateMutationOptionCombinations(options);
  applyClearCollectionDefinitions({
    definitions: buildClearCollectionDefinitions(options),
    options,
    clearOptionKeys,
    clearItemMetadataKeys,
  });
  enforceOwnershipBypassScope(id, options, clearItemMetadataKeys);

  rejectUnsetScalarConflicts(options, unsetTargets);
  rejectLegacyScalarTokens(options);

  const author = resolveAuthor(options.author, settings.author_default);
  const nowValue = new Date();
  const nowIso = nowValue.toISOString();
  const dependencyUpdates = parseDependencyAdditions(
    options.dep,
    settings.id_prefix,
    nowIso,
    author,
  );
  assertDependencyEdgesAllowed(id, dependencyUpdates.additions);
  const dependencyTargetWarnings = await assertDependencyTargetsResolvable({
    pmRoot,
    dependencies: dependencyUpdates.additions,
    idPrefix: settings.id_prefix,
    itemFormat: settings.item_format,
    typeToFolder: typeRegistry.type_to_folder,
    allowUnresolved: options.allowUnresolvedDeps,
    holders: [{ id }],
    schema: settings.schema,
  });
  const dependencyRemovals = parseDependencyRemovals(
    options.depRemove,
    settings.id_prefix,
  );
  const parsedCommentUpdates = parseLogSeed(
    "--comment",
    options.comment,
    nowIso,
    author,
  );
  const commentUpdates =
    options.ownershipMetadataBypass === true && parsedCommentUpdates.values
      ? {
          ...parsedCommentUpdates,
          values: parsedCommentUpdates.values.map((entry) => ({
            ...entry,
            author,
          })),
        }
      : parsedCommentUpdates;
  const noteUpdates = parseLogSeed("--note", options.note, nowIso, author);
  const learningUpdates = parseLogSeed(
    "--learning",
    options.learning,
    nowIso,
    author,
  );
  const fileUpdates = parseFiles(options.file);
  const testUpdates = parseTests(options.test);
  testUpdates.values = await attachLinkedTestMutationProvenance(
    testUpdates.values,
    author,
    nowIso,
  );
  const docUpdates = parseDocs(options.doc);
  const parentReference = await resolveParentReferenceForUpdate({
    id,
    options,
    unsetTargets,
    pmRoot,
    settings,
    typeRegistry,
    parentReferencePolicy,
  });

  // pm-kyd6: resolve the --blocked-by target up front (async) so the sync
  // mutate callback can mirror create.ts and add a `blocked_by` dependency edge.
  const blockedByResolution = await resolveBlockedByDependencyTarget(
    options.blockedBy,
    clearItemMetadataKeys.has("blocked_by"),
    pmRoot,
    settings.id_prefix,
    settings.item_format,
    typeRegistry.type_to_folder,
  );
  const resolvedBlockedByDependencyId = blockedByResolution.id;
  const parentReferenceWarnings = [
    ...parentReference.warnings,
    ...blockedByResolutionWarnings(blockedByResolution),
  ];

  const fieldFlags = buildUpdateFieldFlags(options, runtimeFieldUpdates);
  const changedFlags = Object.values(fieldFlags).some(Boolean);

  if (!changedFlags) {
    return buildNoopUpdateResult({ pmRoot, id, settings, typeRegistry });
  }

  const attributed = attributedReader();
  const admitTransition = resolveTransitionRule({ options, fieldFlags, workflowEnforcement, typeWorkflows, statusRegistry });
  const workflowTransitionWarnings = await collectWorkflowTransitionWarnings({ admitTransition, options, fieldType: runtimeFieldUpdates.type, statusRegistry, typeRegistry, pmRoot, id, settings });
  const routedClose = await routeCloseStatusUpdate({
    options,
    fieldCloseReason: runtimeFieldUpdates.close_reason,
    fieldFlags,
    statusRegistry,
    admitTransition,
    global,
    id,
    pmRoot,
    settings,
    typeRegistry,
  });
  if (routedClose) {
    return routedClose;
  }
  assertMatchingOrderRank(options);

  const relationshipRegistry = resolveWorkspaceRelationshipKindRegistry();
  const hierarchyMutationRequired =
    (fieldFlags.parent && !clearItemMetadataKeys.has("parent")) ||
    dependencyUpdates.additions.some(
      (dependency) => relationshipKindNeedsIntegrityLock(dependency.kind, relationshipRegistry),
    );
  const releaseHierarchyMutationLock = await acquireHierarchyMutationLock({
    pmRoot,
    author,
    ttlSeconds: settings.locks.ttl_seconds,
    waitMs: settings.locks.wait_ms,
    required: hierarchyMutationRequired,
  });
  try {
    let graphBeforeUpdate = await loadUpdateRelationshipGraph({
      fieldFlags,
      clearedMetadataKeys: clearItemMetadataKeys,
      pmRoot,
      settings,
      typeToFolder: typeRegistry.type_to_folder,
    });

    let lifecycleTransition: ReopenUpdateReceipt | undefined;
    // A retried mutate callback starts again from the locked read, so only its last decision is reported.
    let releasedClaim: ReleasedClaimReceipt | undefined;
    let recurrenceHistoryContext: RecurrenceHistoryContext | undefined;
    const edits: ClosingEdits = {
      extensionFieldNames,
      suppliedKeys: new Set([
        ...Object.keys(runtimeFieldUpdates),
        ...Object.entries({ resolution: options.resolution, expected_result: options.expectedResult, actual_result: options.actualResult }).flatMap(([key, value]) => (value === undefined ? [] : [key])),
      ]),
      async mutate(document, { storageId }) {
        releasedClaim = undefined;
        const fromStatus = document.metadata.status;
        const returningState = await readReturningState({ pmRoot, id: storageId, from: fromStatus, to: options.status, statusRegistry });
        const evidenceBefore = terminalEvidenceSnapshot(document.metadata);
        lifecycleTransition = prepareRecurrenceTransition({
          document,
          recurrenceReason: execution.recurrenceReason,
          requestedStatus: options.status,
          statusRegistry,
        });
        recurrenceHistoryContext = lifecycleTransition
          ? { recurrence: lifecycleTransition }
          : undefined;
        graphBeforeUpdate = graphBeforeUpdate?.map((item) =>
          item.id === document.metadata.id
            ? structuredClone(document.metadata)
            : item,
        );
        const mutation = mutateUpdateDocument(document, {
          options,
          settings,
          typeRegistry,
          statusRegistry,
          runtimeFieldRegistry,
          extensionRegistrations,
          extensionFieldNames,
          clearItemMetadataKeys,
          dependencyUpdates,
          dependencyRemovals,
          commentUpdates,
          noteUpdates,
          learningUpdates,
          fileUpdates,
          testUpdates,
          docUpdates,
          resolvedParentValue: parentReference.resolvedParentValue,
          resolvedBlockedByDependencyId,
          runtimeFieldUpdates,
          nowValue,
          nowIso,
          author,
          pmRoot,
          closing: execution.closeWith !== undefined,
          returningState,
          attributed,
          onReleasedClaim: (receipt) => {
            releasedClaim = receipt;
          },
        });
        assertUpdateHierarchyIntegrity({
          before: graphBeforeUpdate,
          document,
          statusRegistry,
        });
        execution.admit?.(document.metadata);
        // pm-urzubi: judged on the updated metadata, so a start that also drops its blocker is admitted.
        const startWarnings = await admitStartTransition({ pmRoot, settings, metadata: document.metadata, fromStatus, registry: statusRegistry, force: options.force === true });
        const evidenceWarnings = clearedTerminalEvidenceWarnings(document.metadata, evidenceBefore, fromStatus, statusRegistry, returningState?.results, lifecycleTransition !== undefined);
        return { ...mutation, warnings: [...mutation.warnings, ...startWarnings, ...evidenceWarnings] };
      },
    };
    const write = execution.closeWith ?? ((own: ClosingEdits) => mutateItemWithHistoryContextResolver({
      pmRoot,
      settings,
      typeToFolder: typeRegistry.type_to_folder,
      id,
      op: resolveUpdateHistoryOperation(options, execution),
      author,
      message: options.message,
      resolveHistoryContext: () => recurrenceHistoryContext,
      force: options.force,
      bypassAssigneeConflict:
        options.ownershipMetadataBypass === true ||
        options.ownershipDependencyBypass === true,
      skipNoop: true,
      ...own,
    }));
    const result = await write(edits);
    await releaseHierarchyMutationLock();
    const orderingCycleWarnings = graphBeforeUpdate
      ? collectNewOrderingCycleWarnings(
          graphBeforeUpdate,
          graphBeforeUpdate.map((item) =>
            item.id === result.item.id ? result.item : item,
          ),
          result.item.id,
        )
      : [];

    return {
      item: toItemRecord(result.item),
      changed_fields: result.changedFields,
      warnings: [
        ...literalSentinelAdvisories("update", options as Record<string, unknown>, mutationInputAudience(options) === "sdk", result.item as Record<string, unknown>),
        ...workflowTransitionWarnings,
        ...parentReferenceWarnings,
        ...dependencyTargetWarnings,
        ...orderingCycleWarnings,
        ...result.warnings,
      ],
      ...updateTransitionReceipts(releasedClaim, lifecycleTransition),
    };
  } finally {
    await releaseHierarchyMutationLock();
  }
}

/** The receipts an update result carries only when its transition produced them. */
function updateTransitionReceipts(
  releasedClaim: ReleasedClaimReceipt | undefined,
  lifecycleTransition: ReopenUpdateReceipt | undefined,
): { released_claim?: ReleasedClaimReceipt; lifecycle_transition?: ReopenUpdateReceipt } {
  return {
    ...(releasedClaim === undefined ? {} : { released_claim: releasedClaim }),
    ...(lifecycleTransition === undefined ? {} : { lifecycle_transition: lifecycleTransition }),
  };
}

/** Resolve the immutable operation name for ordinary, bypass, and recurrence updates. */
function resolveUpdateHistoryOperation(
  options: UpdateCommandOptions,
  execution: UpdateExecutionContext,
): string {
  if (
    options.ownershipMetadataBypass === true ||
    options.ownershipDependencyBypass === true
  ) {
    return "update_ownership_bypass";
  }
  return execution.recurrenceReason === undefined ? "update" : "reopen";
}

/** Validate and capture a terminal-to-active recurrence while the item lock is held. */
function prepareRecurrenceTransition(params: {
  document: ItemDocument;
  recurrenceReason: string | undefined;
  requestedStatus: string | undefined;
  statusRegistry: RuntimeStatusRegistry;
}): ReopenUpdateReceipt | undefined {
  if (params.recurrenceReason === undefined) {
    return undefined;
  }
  const fromStatus =
    normalizeStatusInput(
      params.document.metadata.status,
      params.statusRegistry,
    ) ?? params.document.metadata.status;
  if (!isTerminalStatus(fromStatus, params.statusRegistry)) {
    throw new PmCliError(
      `Item ${params.document.metadata.id} is already active with status ${fromStatus}; recurrence transitions require a terminal item.`,
      EXIT_CODE.CONFLICT,
      {
        code: "item_already_active",
        reason: "recurrence_requires_terminal_item",
        required:
          "Use item reopen only for a terminal item whose work has recurred.",
        why: "Appending a recurrence event to active work would corrupt lifecycle history.",
        recovery: {
          suggested_retry: `pm get ${params.document.metadata.id} --full`,
          suggested_retry_args: ["get", params.document.metadata.id, "--full"],
        },
        nextSteps: [
          `Inspect the active item with: pm get ${params.document.metadata.id} --full`,
          `Continue the existing work with: pm update ${params.document.metadata.id} ...`,
        ],
      },
    );
  }
  const requestedStatus =
    params.requestedStatus ?? params.statusRegistry.open_status;
  const toStatus =
    normalizeStatusInput(requestedStatus, params.statusRegistry) ??
    requestedStatus;
  const metadata = toItemRecord(params.document.metadata);
  const previousTerminal = Object.fromEntries(
    [
      "close_reason",
      "resolution",
      "expected_result",
      "actual_result",
      "fixed_version",
      "duplicate_of",
    ].flatMap((key) => {
      const value = metadata[key];
      return typeof value === "string" ? [[key, value]] : [];
    }),
  ) as PreviousTerminalEvidence;
  return {
    reason: params.recurrenceReason,
    from_status: fromStatus,
    to_status: toStatus,
    previous_terminal: previousTerminal,
  };
}

/** Implements run update for the public runtime surface of this module. */
export async function runUpdate(
  id: string,
  options: UpdateOperationOptions,
  global: GlobalOptions,
): Promise<UpdateResult> {
  return runUpdateWithContext(id, options, global);
}

/** Execute a recurrence transition through the exact atomic update pipeline. */
export async function runReopenUpdate(
  id: string,
  options: UpdateOperationOptions,
  global: GlobalOptions,
  recurrenceReason: string,
): Promise<ReopenUpdateResult> {
  assertMutationStringOperand(recurrenceReason, "reopen", "reason");
  const result = await runUpdateWithContext(id, options, global, {
    recurrenceReason,
  });
  if (result.lifecycle_transition === undefined) {
    throw new PmCliError(
      `Item ${id} did not produce the required recurrence receipt.`,
      EXIT_CODE.GENERIC_FAILURE,
      {
        code: "reopen_receipt_missing",
        reason: "recurrence_transition_not_recorded",
        required:
          "A successful reopen must return the terminal-to-active lifecycle transition recorded in immutable history.",
      },
    );
  }
  return { ...result, lifecycle_transition: result.lifecycle_transition };
}

/* c8 ignore stop */
/** Public contract for test only update command, shared by SDK and presentation-layer consumers. */
export const _testOnlyUpdateCommand = {
  applyStatusAndCloseReasonMutations,
  clearedTerminalEvidenceWarnings,
  collectProvidedUpdatePolicyOptions,
  buildOwnershipBypassRestrictedOptionsError,
  enforceOwnershipBypassScope,
  enforceTypeWorkflowTransition,
  normalizeLegacyNoneUpdateOptions,
  normalizeUpdatePolicyOptionKey,
  parseDependencyAdditions,
  parseDependencyRemovals,
  parseUpdateUnsetTargets,
  reconcileBlockedByDependency,
  resolveRuntimeUnsetDefinition: (
    token: string,
    registry: RuntimeFieldRegistry | undefined,
  ) => resolveRuntimeUnsetFieldDefinition(token, "update", registry),
};
