/**
 * @module cli/commands/update-many
 *
 * Implements the pm update many command surface and its agent-facing runtime behavior.
 */
import { readEarlierDuplicateMark } from "./duplicate-mark.js";
import { settleRequestedStatus, settleUpdateStatus } from "./requested-status.js";
import { itemRevisionConflictRowFields, type ItemRevisionConflictRowFields } from "./item-revision.js";
import { assertInitializedTracker } from "../environment/tracker-preflight.js";
import { withCheckpointMutation } from "../../core/checkpoint/mutation-context.js";
import { resolveCheckpointRollbackId } from "../../core/checkpoint/mutation-checkpoint.js";
import { rollbackMutationCheckpoint } from "./checkpoint-rollback.js";
import { committedCloseDependentConflict, type DependentRevisionConflict } from "./close.js";
import { requireTerminalReasonWithRecovery, type ReleasedClaimReceipt } from "../lifecycle-policy.js";
import { assertRoutedCloseKeepsRequiredReason, companionUpdateOptions, describesCurrentTerminalState } from "./repeated-terminal-state.js";
import {
  createCheckpointId,
  loadMutationCheckpoint,
  writeMutationCheckpoint,
  type MutationCheckpointItem,
  toItemRecord,
  applyAcceptanceCriteriaMutations,
  applyTagRemovals,
  mergeAdditiveTags,
  parseOptionalNonNegativeInteger,
  parseTags,
  splitAcceptanceCriteria,
  resolvePriority,
  normalizeStatusInput,
  resolveItemTypeRegistry,
  resolveTypeName,
  collectRuntimeUpdateFieldValues,
  buildInvalidTypeError,
  resolveItemTypesFilePath,
  resolveRuntimeFieldRegistry,
  resolveRuntimeStatusRegistry,
  type RuntimeFieldRegistry,
  type RuntimeStatusRegistry,
  EXIT_CODE,
  type GlobalOptions,
  PmCliError,
  toErrorMessage,
  stableValueEquals,
  nowIso,
  preserveMutationStdinTokenLiterals,
  transferMutationStdinTokenPolicy,
  resolveIsoOrRelative,
  getActiveExtensionRegistrations,
  collectRegisteredItemFieldNames,
  resolvePmRoot,
  readSettings,
  resolveAuthor,
} from "../runtime-primitives.js";
import { assertDependencyTargetsResolvable } from "../dependency-flag-validation.js";
import type { ItemMetadata, ItemStatus, PmSettings } from "../../types/index.js";
import { parseStatusFilterCsv } from "../../core/item/status-filter.js";
import { hasListFilters } from "../query/list-filter-shared.js";
import {
  runList,
  type ListFullResult,
  type ListOptions,
  type ListedItem,
} from "../query/list.js";
import {
  assertUpdateMutationOptionCombinations,
  assertUpdateUnsetFieldsSupported,
  parseDependencyAdditions,
  resolveUpdateTransportOptions,
  runUpdate,
  type UpdateCommandOptions,
} from "./update.js";
import {
  derivePmBulkMutationEffect,
  type PmCommandEffectReceipt,
} from "../cli-contracts/command-exit-contracts.js";

const UPDATE_MANY_CHECKPOINT_SCHEMA_VERSION = 2;
const UPDATE_MANY_CHECKPOINT_SUBDIR = "update-many";

const NON_MUTATION_UPDATE_OPTION_KEYS = new Set<PropertyKey>([
  "author",
  "message",
  "force",
  "ownershipMetadataBypass",
  "ownershipDependencyBypass",
  "allowUnresolvedDeps",
]);

const UPDATE_MANY_MUTATION_FLAG_GUIDANCE = [
  "--status",
  "--priority",
  "--type",
  "--tags",
  "--description",
  "--body",
  "--deadline",
  "--estimate",
  "--assignee",
  "--dep",
  "--dep-remove",
  "--comment",
  "--note",
  "--learning",
  "--file",
  "--test",
  "--doc",
  "--replace-deps",
  "--replace-tests",
  "--replace-files",
  "--replace-docs",
  "--unset",
  "--clear-*",
].join(", ");

const UPDATE_OPTION_TO_ITEM_KEY: Partial<
  Record<keyof UpdateCommandOptions, string>
> = {
  title: "title",
  description: "description",
  body: "body",
  status: "status",
  closeReason: "close_reason",
  priority: "priority",
  type: "type",
  deadline: "deadline",
  estimatedMinutes: "estimated_minutes",
  acceptanceCriteria: "acceptance_criteria",
  definitionOfReady: "definition_of_ready",
  order: "order",
  goal: "goal",
  objective: "objective",
  value: "value",
  impact: "impact",
  outcome: "outcome",
  whyNow: "why_now",
  assignee: "assignee",
  parent: "parent",
  reviewer: "reviewer",
  risk: "risk",
  confidence: "confidence",
  sprint: "sprint",
  release: "release",
  blockedBy: "blocked_by",
  blockedReason: "blocked_reason",
  unblockNote: "unblock_note",
  reporter: "reporter",
  severity: "severity",
  environment: "environment",
  reproSteps: "repro_steps",
  resolution: "resolution",
  expectedResult: "expected_result",
  actualResult: "actual_result",
  affectedVersion: "affected_version",
  fixedVersion: "fixed_version",
  component: "component",
  regression: "regression",
  customerImpact: "customer_impact",
};

interface CollectionMutationPlanDefinition {
  field: string;
  addKey: keyof UpdateCommandOptions;
  removeKey?: keyof UpdateCommandOptions;
  clearKey: keyof UpdateCommandOptions;
  replaceKey?: keyof UpdateCommandOptions;
}

const COLLECTION_MUTATION_PLAN_DEFINITIONS: CollectionMutationPlanDefinition[] =
  [
    {
      field: "dependencies",
      addKey: "dep",
      removeKey: "depRemove",
      clearKey: "clearDeps",
      replaceKey: "replaceDeps",
    },
    {
      field: "comments",
      addKey: "comment",
      clearKey: "clearComments",
    },
    {
      field: "notes",
      addKey: "note",
      clearKey: "clearNotes",
    },
    {
      field: "learnings",
      addKey: "learning",
      clearKey: "clearLearnings",
    },
    {
      field: "files",
      addKey: "file",
      clearKey: "clearFiles",
      replaceKey: "replaceFiles",
    },
    {
      field: "tests",
      addKey: "test",
      clearKey: "clearTests",
      replaceKey: "replaceTests",
    },
    {
      field: "docs",
      addKey: "doc",
      clearKey: "clearDocs",
      replaceKey: "replaceDocs",
    },
    {
      field: "reminders",
      addKey: "reminder",
      clearKey: "clearReminders",
    },
    {
      field: "events",
      addKey: "event",
      clearKey: "clearEvents",
    },
    {
      field: "type_options",
      addKey: "typeOption",
      clearKey: "clearTypeOptions",
    },
  ];

interface UpdateManyCheckpoint {
  schema_version: number;
  rollback_strategy: "guarded_inverse";
  id: string;
  created_at: string;
  author: string;
  status_filter: string | null;
  list_filters: Record<string, unknown>;
  update_options: Record<string, unknown>;
  items: MutationCheckpointItem[];
}

/** Documents the update many command options payload exchanged by command, SDK, and package integrations. */
export interface UpdateManyCommandOptions {
  /** Lifecycle state reported for status. */
  status?: string;
  /** Value that configures or reports list for this contract. */
  list: ListOptions;
  /** Value that configures or reports update for this contract. */
  update: UpdateCommandOptions;
  /** Value that configures or reports dry run for this contract. */
  dryRun?: boolean;
  /** Value that configures or reports rollback for this contract. */
  rollback?: string;
  /** Value that configures or reports checkpoint for this contract. */
  checkpoint?: boolean;
}

/** Presentation-neutral input accepted by the SDK-owned bulk update operation. */
export type UpdateManyOperationOptions = UpdateManyCommandOptions;

interface PlannedChange {
  field: string;
  before: unknown;
  after: unknown;
}

interface PlannedItemDiff {
  id: string;
  changes: PlannedChange[];
  warnings?: string[];
}

interface UpdateManyApplyResultRow extends ItemRevisionConflictRowFields {
  id: string;
  status: "updated" | "failed" | "skipped";
  changed_fields?: string[];
  warnings?: string[];
  error?: string;
  /** A guarded dependent whose auto-unblock refused after this row's close committed. */
  dependent_revision_conflict?: DependentRevisionConflict;
  /** The claim this row's close or cancel cleared from another principal (GH-1851). */
  released_claim?: ReleasedClaimReceipt;
}

interface UpdateManyRollbackResultRow extends ItemRevisionConflictRowFields {
  id: string;
  status: "restored" | "failed" | "skipped";
  changed_fields?: string[];
  warnings?: string[];
  error?: string;
}

/** Documents the update many result payload exchanged by command, SDK, and package integrations. */
export interface UpdateManyResult extends PmCommandEffectReceipt {
  /** Value that configures or reports mode for this contract. */
  mode: "dry_run" | "apply" | "rollback";
  /** Number of matched entries represented by this result. */
  matched_count: number;
  /** Value that configures or reports dry run for this contract. */
  dry_run: boolean;
  /** Value that configures or reports filters for this contract. */
  filters?: Record<string, unknown>;
  /** Inputs that customize the planned update operation. */
  planned_update_options?: Record<string, unknown>;
  /** Value that configures or reports item plans for this contract. */
  item_plans?: PlannedItemDiff[];
  /** Value that configures or reports checkpoint for this contract. */
  checkpoint?: {
    id: string;
    created_at: string;
    path: string;
    rollback_command: string;
  };
  /** Number of updated entries represented by this result. */
  updated_count?: number;
  /** Number of skipped entries represented by this result. */
  skipped_count?: number;
  /** Number of failed entries represented by this result. */
  failed_count?: number;
  /** Number of restored entries represented by this result. */
  restored_count?: number;
  /** Value that configures or reports rollback checkpoint id for this contract. */
  rollback_checkpoint_id?: string;
  /** Value that configures or reports rows for this contract. */
  rows?: UpdateManyApplyResultRow[] | UpdateManyRollbackResultRow[];
  /** Value that configures or reports ids for this contract. */
  ids: string[];
  /** Explicitly requested --ids values that matched no tracked item. */
  unmatched_ids?: string[];
  /** Number of explicitly requested --ids values that matched no tracked item. */
  unmatched_count?: number;
}

/** Removes execution-only options from the mutation summary persisted in checkpoints. */
const sanitizeUpdateOptionsForSummary = (
  options: UpdateCommandOptions,
): Record<string, unknown> => {
  const summary: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options) as Array<
    [keyof UpdateCommandOptions, unknown]
  >) {
    if (NON_MUTATION_UPDATE_OPTION_KEYS.has(key)) {
      continue;
    }
    if (value === undefined) {
      continue;
    }
    summary[key] = value;
  }
  return summary;
};

/** Reports whether an update-many request contains at least one mutation input. */
const hasAnyUpdateMutationInput = (options: UpdateCommandOptions): boolean => {
  return Object.keys(sanitizeUpdateOptionsForSummary(options)).length > 0;
};

type PreviewValueNormalizer = (value: unknown) => unknown;

/** Trims string preview values while preserving non-string inputs. */
const trimPreviewValue: PreviewValueNormalizer = (value) =>
  typeof value === "string" ? value.trim() : value;
/** Converts integer-like preview values to their storage representation. */
const normalizeIntegerPreviewValue: PreviewValueNormalizer = (value) => {
  const trimmed = String(value).trim();
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) ? parsed : trimmed;
};
/** Converts finite numeric preview values to their storage representation. */
const normalizeNumericPreviewValue: PreviewValueNormalizer = (value) => {
  const trimmed = String(value).trim();
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : trimmed;
};
/** Converts supported regression tokens to their boolean storage representation. */
const normalizeRegressionPreviewValue: PreviewValueNormalizer = (value) => {
  const normalized = String(value).trim().toLowerCase();
  const parsed = new Map<string, boolean>([
    ["true", true],
    ["1", true],
    ["false", false],
    ["0", false],
  ]).get(normalized);
  return parsed ?? trimPreviewValue(value);
};

const PREVIEW_VALUE_NORMALIZERS: Partial<
  Record<keyof UpdateCommandOptions, PreviewValueNormalizer>
> = {
  priority: normalizeIntegerPreviewValue,
  estimatedMinutes: normalizeNumericPreviewValue,
  order: normalizeNumericPreviewValue,
  rank: normalizeNumericPreviewValue,
  regression: normalizeRegressionPreviewValue,
};

/** Normalizes a CLI mutation value to the storage-shaped value used by previews. */
const toComparablePreviewValue = (
  optionKey: keyof UpdateCommandOptions,
  value: unknown,
): unknown => {
  if (value === undefined) {
    return undefined;
  }
  return (PREVIEW_VALUE_NORMALIZERS[optionKey] ?? trimPreviewValue)(value);
};

/** Compares preview values using the canonical stable serialization contract. */
const areValuesEqual = (left: unknown, right: unknown): boolean => {
  return stableValueEquals(left, right);
};

/** Supplies the storage-shaped empty value for an absent collection field. */
const normalizeCollectionBeforeValue = (
  field: string,
  value: unknown,
): unknown => {
  if (value !== undefined) {
    return value;
  }
  if (field === "type_options") {
    return {};
  }
  return [];
};

/** Counts entries in list and type-option collection values. */
const collectionValueCount = (field: string, value: unknown): number => {
  if (Array.isArray(value)) {
    return value.length;
  }
  if (field === "type_options" && value && typeof value === "object") {
    return Object.keys(value as Record<string, unknown>).length;
  }
  return 0;
};

/** Resolves the dominant collection mutation using apply-path precedence. */
const resolveCollectionMutationOperation = (params: {
  replace: boolean;
  clear: boolean;
  removeCount: number;
}): string => {
  if (params.replace) {
    return "replace";
  }
  if (params.clear) {
    return "clear_or_reset";
  }
  return params.removeCount > 0 ? "merge_remove" : "append";
};

/** Reads an optional definition key without indexing through undefined. */
const readOptionalUpdateValue = (
  update: UpdateCommandOptions,
  key: keyof UpdateCommandOptions | undefined,
): unknown => (key === undefined ? undefined : update[key]);

/** Counts array-shaped mutation inputs while treating other shapes as empty. */
const updateArrayValueCount = (value: unknown): number =>
  Array.isArray(value) ? value.length : 0;

/** Builds one collection plan when its definition has an active mutation. */
const buildCollectionMutationPlan = (
  definition: CollectionMutationPlanDefinition,
  row: Record<string, unknown>,
  update: UpdateCommandOptions,
): PlannedChange | undefined => {
  const addValues = update[definition.addKey];
  const removeValues = readOptionalUpdateValue(update, definition.removeKey);
  const addCount = updateArrayValueCount(addValues);
  const removeCount = updateArrayValueCount(removeValues);
  const clear = update[definition.clearKey] === true;
  const replace =
    readOptionalUpdateValue(update, definition.replaceKey) === true;
  if (![clear, replace, addCount > 0, removeCount > 0].includes(true)) {
    return undefined;
  }
  const before = normalizeCollectionBeforeValue(
    definition.field,
    row[definition.field],
  );
  return {
    field: definition.field,
    before,
    after: {
      operation: resolveCollectionMutationOperation({
        replace,
        clear,
        removeCount,
      }),
      clear,
      replace,
      add_count: addCount,
      remove_count: removeCount,
      before_count: collectionValueCount(definition.field, before),
    },
  };
};

/** Builds collection mutation previews for every active collection option. */
const buildCollectionMutationPlans = (
  row: Record<string, unknown>,
  update: UpdateCommandOptions,
): PlannedChange[] => {
  const changes: PlannedChange[] = [];
  for (const definition of COLLECTION_MUTATION_PLAN_DEFINITIONS) {
    const plan = buildCollectionMutationPlan(definition, row, update);
    if (plan !== undefined) {
      changes.push(plan);
    }
  }
  return changes;
};

/** Keeps only string tags from an existing storage value. */
const normalizeExistingTags = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((tag): tag is string => typeof tag === "string");
};

// Tags support three mutation modes that compose: --tags replaces, --add-tags
// extends, --remove-tags prunes. Replicate runUpdate's resolution order so the
// dry-run preview and the apply-mode actionable detection both account for
// additive/subtractive tag mutations (a --add-tags-only update must NOT be
// treated as a no-op skip).
const buildTagMutationPlan = (
  row: Record<string, unknown>,
  update: UpdateCommandOptions,
): PlannedChange | undefined => {
  if (
    ![
      update.tags !== undefined,
      updateArrayValueCount(update.addTags) > 0,
      updateArrayValueCount(update.removeTags) > 0,
    ].includes(true)
  ) {
    return undefined;
  }
  const existing = normalizeExistingTags(row.tags);
  const baseTags =
    update.tags === undefined ? existing : parseTags(update.tags);
  const withAdditions = mergeAdditiveTags(baseTags, update.addTags);
  const after = applyTagRemovals(withAdditions, update.removeTags)
    .slice()
    .sort((a, b) => a.localeCompare(b));
  const before = existing.slice().sort((a, b) => a.localeCompare(b));
  if (areValuesEqual(before, after)) {
    return undefined;
  }
  return { field: "tags", before: existing, after };
};

// Acceptance criteria support replace (--ac) plus additive --add-ac/--remove-ac
// (GH-612). Replicate runUpdate's resolution order so dry-run previews and
// apply-mode actionable detection account for additive criterion mutations (an
// --add-ac-only bulk update must NOT be treated as a no-op skip).
const buildAcceptanceCriteriaMutationPlan = (
  row: Record<string, unknown>,
  update: UpdateCommandOptions,
): PlannedChange | undefined => {
  const before = row.acceptance_criteria;
  const mutation = applyAcceptanceCriteriaMutations(
    splitAcceptanceCriteria(before),
    update.addAc,
    update.removeAc,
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
      },
    );
  }
  const after = mutation.criteria.join("; ");
  if (areValuesEqual(typeof before === "string" ? before : "", after)) {
    return undefined;
  }
  return { field: "acceptance_criteria", before, after };
};

/** Adds changed scalar options to a planned item diff. */
const appendScalarMutationPlans = (
  changes: PlannedChange[],
  row: Record<string, unknown>,
  update: UpdateCommandOptions,
): void => {
  for (const [optionKey, itemKey] of Object.entries(
    UPDATE_OPTION_TO_ITEM_KEY,
  ) as Array<[keyof UpdateCommandOptions, string]>) {
    const candidate = update[optionKey];
    if (candidate === undefined) {
      continue;
    }
    const before = row[itemKey];
    const after = toComparablePreviewValue(optionKey, candidate);
    if (!areValuesEqual(before, after)) {
      changes.push({ field: itemKey, before, after });
    }
  }
};

/** Adds changed runtime-schema fields to a planned item diff. */
const appendRuntimeFieldMutationPlans = (
  changes: PlannedChange[],
  row: Record<string, unknown>,
  update: UpdateCommandOptions,
  runtimeFieldRegistry: RuntimeFieldRegistry,
): void => {
  const runtimeFieldUpdates = collectRuntimeUpdateFieldValues(
    update as Record<string, unknown>,
    runtimeFieldRegistry,
    ["update_many"],
  );
  for (const [field, after] of Object.entries(runtimeFieldUpdates)) {
    // The settled status is planned once, as the status option.
    if (field === "status") continue;
    const before = row[field];
    if (!areValuesEqual(before, after)) {
      changes.push({ field, before, after });
    }
  }
};

/**
 * Adds present fields requested through unset options to a planned item diff.
 * Tokens resolve through the same validated update resolver under the
 * `update_many` runtime scope, independent of the row's current values, so an
 * alias such as `gh-url` targets its stored `github_url` key even when the row
 * has no value under the alias spelling.
 */
const appendUnsetMutationPlans = (
  changes: PlannedChange[],
  row: Record<string, unknown>,
  unset: string[] | undefined,
  runtimeFieldRegistry: RuntimeFieldRegistry,
): void => {
  if (unset === undefined || unset.length === 0) {
    return;
  }
  const fields = assertUpdateUnsetFieldsSupported(
    unset,
    runtimeFieldRegistry,
    collectRegisteredItemFieldNames(getActiveExtensionRegistrations()),
    ["update_many"],
  );
  // What pm wrote for a duplicate mark goes with it, unless the update stores something else there.
  const written = [...fields].includes("duplicate_of") ? Object.keys(readEarlierDuplicateMark(row as unknown as ItemMetadata)) : [];
  for (const field of new Set([...fields, ...written])) {
    const before = row[field];
    if (before !== undefined && !changes.some((change) => change.field === field)) {
      changes.push({ field, before, after: null });
    }
  }
};

/** The status every row stores, from the status option or a schema field storing status, refusing two different ones (pm-tjj008). */
const settledBulkStatus = (update: UpdateCommandOptions, runtimeFieldRegistry: RuntimeFieldRegistry, statusRegistry: RuntimeStatusRegistry): string | undefined =>
  settleRequestedStatus(update.status, collectRuntimeUpdateFieldValues(update as Record<string, unknown>, runtimeFieldRegistry, ["update_many"]), statusRegistry);

/**
 * The status a bulk plan shows for one row: the option, which update keeps beside an equal field, else the value a field
 * storing status supplies. Both are judged as spelled, so a row either one differs from is updated, with its other edits.
 */
const plannedBulkStatus = (row: Record<string, unknown>, update: UpdateCommandOptions, runtimeFieldRegistry: RuntimeFieldRegistry): string | undefined => {
  const { status } = collectRuntimeUpdateFieldValues(update as Record<string, unknown>, runtimeFieldRegistry, ["update_many"]);
  if (status === undefined || (update.status !== undefined && toComparablePreviewValue("status", update.status) !== row.status)) return update.status;
  return String(status);
};

/** Builds the complete storage-shaped mutation preview for one item. */
const buildPlannedItemDiff = (
  item: ListedItem,
  runtimeFieldRegistry: RuntimeFieldRegistry,
  update: UpdateCommandOptions = {},
): PlannedItemDiff => {
  const row = toItemRecord(item);
  const changes: PlannedChange[] = [];
  const tagPlan = buildTagMutationPlan(row, update);
  if (tagPlan) {
    changes.push(tagPlan);
  }
  // Only the scalar plan sees a status a field supplied: another field may read an option of that name.
  appendScalarMutationPlans(changes, row, { ...update, status: plannedBulkStatus(row, update, runtimeFieldRegistry) });
  if (
    updateArrayValueCount(update.addAc) > 0 ||
    updateArrayValueCount(update.removeAc) > 0
  ) {
    const acceptanceCriteriaChange = buildAcceptanceCriteriaMutationPlan(
      row,
      update,
    );
    if (acceptanceCriteriaChange !== undefined) {
      changes.push(acceptanceCriteriaChange);
    }
  }
  changes.push(...buildCollectionMutationPlans(row, update));
  appendRuntimeFieldMutationPlans(changes, row, update, runtimeFieldRegistry);
  appendUnsetMutationPlans(changes, row, update.unset, runtimeFieldRegistry);

  return {
    id: item.id,
    changes,
  };
};

/** Normalizes an optional list status against the runtime schema. */
const normalizeStatusFilter = (
  value: string | undefined,
  statusRegistry: RuntimeStatusRegistry,
): ItemStatus[] | undefined => {
  return parseStatusFilterCsv(value, statusRegistry, {
    strict: true,
    flagLabel: "--filter-status",
  });
};

/** Rejects an explicitly blank bulk ID filter before loading the corpus. */
const rejectBlankIdsFilter = (list: ListOptions | undefined): void => {
  if (list?.ids != null && String(list.ids).trim().length === 0) {
    throw new PmCliError(
      "--ids requires at least one non-empty item ID",
      EXIT_CODE.USAGE,
    );
  }
};

// GH-256: validate planned scalar enum/format fields up front so a `--dry-run`
// preview rejects globally-invalid values exactly as apply would (true
// preview==apply parity), and so apply itself fails fast before creating an
// orphan checkpoint. Only VALUE/ENUM/FORMAT correctness is checked here — these
// are invalid regardless of the matched item. Per-item governance and
// workflow-transition rules stay in the apply path (runUpdate). Each field is
// validated only when the caller actually provided it, reusing the exact same
// resolvers and error messages runUpdate raises so single/bulk/dry-run stay
// consistent.
interface PlannedUpdateValidationContext {
  update: UpdateCommandOptions;
  settings: PmSettings;
  statusRegistry: RuntimeStatusRegistry;
  pmRoot: string;
}

type PlannedUpdateValidator = (context: PlannedUpdateValidationContext) => void;

const PLANNED_UPDATE_VALIDATORS: PlannedUpdateValidator[] = [
  ({ update }) => {
    if (update.priority !== undefined) {
      resolvePriority(update.priority);
    }
  },
  ({ update, settings }) => {
    if (update.unset !== undefined && update.unset.length > 0) {
      assertUpdateUnsetFieldsSupported(
        update.unset,
        resolveRuntimeFieldRegistry(settings.schema),
        collectRegisteredItemFieldNames(getActiveExtensionRegistrations()),
        ["update_many"],
      );
    }
  },
  ({ update, settings, pmRoot }) => {
    if (update.type === undefined) {
      return;
    }
    const typeRegistry = resolveItemTypeRegistry(
      settings,
      getActiveExtensionRegistrations(),
    );
    if (!resolveTypeName(update.type, typeRegistry)) {
      throw new PmCliError(
        buildInvalidTypeError(
          update.type,
          typeRegistry.types,
          resolveItemTypesFilePath(pmRoot, settings.schema),
        ),
        EXIT_CODE.USAGE,
      );
    }
  },
  ({ update, settings, statusRegistry }) => {
    // Each row applies the settled status, so a preview refuses the same contradiction before any row is written (pm-tjj008).
    const status = settledBulkStatus(update, resolveRuntimeFieldRegistry(settings.schema), statusRegistry);
    if (
      status !== undefined &&
      !normalizeStatusInput(status, statusRegistry)
    ) {
      const allowedStatuses = statusRegistry.definitions.map(
        (definition) => definition.id,
      );
      throw new PmCliError(
        `Invalid status value "${status}". Allowed: ${allowedStatuses.join(", ")}`,
        EXIT_CODE.USAGE,
        { code: "invalid_argument_value", field: "status", value: status, allowed: allowedStatuses },
      );
    }
  },
  ({ update }) => {
    if (update.deadline !== undefined) {
      resolveIsoOrRelative(update.deadline, new Date(), "deadline");
    }
  },
  ({ update }) => {
    if (update.estimatedMinutes !== undefined) {
      parseOptionalNonNegativeInteger(
        update.estimatedMinutes,
        "estimated-minutes",
      );
    }
  },
];

/** Validates globally invalid mutation values before preview or checkpoint work. */
const assertPlannedUpdateValuesValid = (
  update: UpdateCommandOptions,
  settings: PmSettings,
  statusRegistry: RuntimeStatusRegistry,
  pmRoot: string,
): void => {
  const context = { update, settings, statusRegistry, pmRoot };
  for (const validate of PLANNED_UPDATE_VALIDATORS) {
    validate(context);
  }
};

/** Restores every item captured by an update-many checkpoint. */
const runUpdateManyRollback = async (params: {
  pmRoot: string;
  rollbackId: string;
  options: UpdateManyCommandOptions;
  global: GlobalOptions;
}): Promise<UpdateManyResult> => {
  const checkpoint = await loadMutationCheckpoint(
    params.pmRoot,
    UPDATE_MANY_CHECKPOINT_SUBDIR,
    params.rollbackId,
    UPDATE_MANY_CHECKPOINT_SCHEMA_VERSION,
  );
  const restoreMessage =
    params.options.update?.message ??
    `Rollback update-many checkpoint ${checkpoint.id}`;
  const rollback = await rollbackMutationCheckpoint(params.pmRoot, checkpoint, {
    author: params.options.update?.author,
    message: restoreMessage,
    force: params.options.update?.force,
  });
  const skipped = rollback.rows.filter((row) => row.status === "skipped").length;
  return {
    ...derivePmBulkMutationEffect({
      applied: rollback.restored_ids.length,
      skipped,
      failed: rollback.failed_count,
      unmatched: 0,
    }),
    mode: "rollback",
    matched_count: checkpoint.items.length,
    dry_run: false,
    rollback_checkpoint_id: checkpoint.id,
    checkpoint: {
      id: checkpoint.id,
      created_at: checkpoint.created_at,
      path: checkpoint.path,
      rollback_command: `pm update-many --rollback ${checkpoint.id}`,
    },
    restored_count: rollback.restored_ids.length,
    skipped_count: skipped,
    failed_count: rollback.failed_count,
    rows: rollback.rows,
    ids: rollback.restored_ids,
  };
};

/** Persists an apply checkpoint and returns its user-facing descriptor. */
const writeUpdateManyCheckpoint = async (params: {
  pmRoot: string;
  checkpointId: string;
  nowValue: string;
  options: UpdateManyCommandOptions;
  statusFilter: string | undefined;
  filters: Record<string, unknown>;
  updateSummary: Record<string, unknown>;
  checkpointItems: MutationCheckpointItem[];
}): Promise<UpdateManyResult["checkpoint"]> => {
  const checkpointPayload: UpdateManyCheckpoint = {
    schema_version: UPDATE_MANY_CHECKPOINT_SCHEMA_VERSION,
    rollback_strategy: "guarded_inverse",
    id: params.checkpointId,
    created_at: params.nowValue,
    author: resolveAuthor(params.options.update?.author, "unknown"),
    status_filter: params.statusFilter ?? null,
    list_filters: params.filters,
    update_options: params.updateSummary,
    items: params.checkpointItems,
  };
  const checkpointPath = await writeMutationCheckpoint(
    params.pmRoot,
    UPDATE_MANY_CHECKPOINT_SUBDIR,
    params.checkpointId,
    checkpointPayload,
  );
  return {
    id: params.checkpointId,
    created_at: params.nowValue,
    path: checkpointPath,
    rollback_command: `pm update-many --rollback ${params.checkpointId}`,
  };
};

interface UpdateManyRuntimeContext {
  pmRoot: string;
  settings: PmSettings;
  statusRegistry: RuntimeStatusRegistry;
  runtimeFieldRegistry: RuntimeFieldRegistry;
}

interface UpdateManyPlan {
  listed: ListFullResult;
  planned: PlannedItemDiff[];
  actionable: PlannedItemDiff[];
  updateSummary: Record<string, unknown>;
  unmatchedIds: string[] | undefined;
}

// GH-596: an explicit --ids request naming IDs that do not exist must stay
// machine-detectable without client-side set differencing. The requested list
// is re-derived here (same CSV split as the list filter) and compared against
// the unfiltered storage corpus so pagination and additional query filters do
// not misclassify existing items as nonexistent.
const collectUnmatchedRequestedIds = (
  rawIds: unknown,
  existingItems: ReadonlyArray<{ id: string }>,
): string[] | undefined => {
  if (rawIds == null) {
    return undefined;
  }
  const requested = [
    ...new Set(
      String(rawIds)
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0),
    ),
  ];
  const existing = new Set(existingItems.map((item) => item.id));
  return requested.filter((id) => !existing.has(id));
};

/** Builds the shared unmatched-id envelope fields for one prepared plan. */
const buildUnmatchedIdFields = (
  plan: UpdateManyPlan,
): Pick<UpdateManyResult, "unmatched_ids" | "unmatched_count"> =>
  plan.unmatchedIds === undefined
    ? {}
    : {
        unmatched_ids: plan.unmatchedIds,
        unmatched_count: plan.unmatchedIds.length,
      };

/** Loads tracker settings and runtime registries for update-many execution. */
const loadUpdateManyRuntimeContext = async (
  global: GlobalOptions,
): Promise<UpdateManyRuntimeContext> => {
  const pmRoot = resolvePmRoot(process.cwd(), global.path);
  await assertInitializedTracker(pmRoot);
  const settings = await readSettings(pmRoot);
  return {
    pmRoot,
    settings,
    statusRegistry: resolveRuntimeStatusRegistry(settings.schema),
    runtimeFieldRegistry: resolveRuntimeFieldRegistry(settings.schema),
  };
};

/** Validates rollback exclusivity before restoring a checkpoint. */
const runRequestedUpdateManyRollback = (params: {
  runtime: UpdateManyRuntimeContext;
  rollbackId: string;
  options: UpdateManyCommandOptions;
  global: GlobalOptions;
  updateSummary: Record<string, unknown>;
}): Promise<UpdateManyResult> => {
  if (params.options.dryRun === true) {
    throw new PmCliError(
      "--dry-run cannot be combined with --rollback",
      EXIT_CODE.USAGE,
    );
  }
  if (hasListFilters(params.options.list, params.options.status)) {
    throw new PmCliError(
      "Rollback mode does not accept filter options",
      EXIT_CODE.USAGE,
    );
  }
  if (Object.keys(params.updateSummary).length > 0) {
    throw new PmCliError(
      "Rollback mode does not accept update mutation flags",
      EXIT_CODE.USAGE,
    );
  }
  return runUpdateManyRollback({
    pmRoot: params.runtime.pmRoot,
    rollbackId: params.rollbackId,
    options: params.options,
    global: params.global,
  });
};

/** Loads complete matching rows and derives their mutation previews. */
const buildUpdateManyPlan = async (params: {
  options: UpdateManyCommandOptions;
  global: GlobalOptions;
  runtime: UpdateManyRuntimeContext;
  updateSummary: Record<string, unknown>;
  dependencyWarnings: string[];
}): Promise<UpdateManyPlan> => {
  normalizeStatusFilter(params.options.status, params.runtime.statusRegistry);
  const listed = await runList(
    undefined,
    {
      ...params.options.list,
      status: params.options.status,
      compact: undefined,
      brief: undefined,
      fields: undefined,
      includeBody: true,
      full: true,
    },
    params.global,
  );
  const planned = listed.items.map((item) => {
    const diff = buildPlannedItemDiff(
      item,
      params.runtime.runtimeFieldRegistry,
      params.options.update,
    );
    return params.dependencyWarnings.length === 0
      ? diff
      : {
          ...diff,
          warnings: [...params.dependencyWarnings],
        };
  });
  const existenceItems =
    params.options.list?.ids == null
      ? []
      : (
          await runList(
            undefined,
            {
              ids: params.options.list.ids,
              noTruncate: true,
              full: true,
            },
            params.global,
          )
        ).items;
  return {
    listed,
    planned,
    actionable: planned.filter((row) => row.changes.length > 0),
    updateSummary: params.updateSummary,
    unmatchedIds: collectUnmatchedRequestedIds(
      params.options.list?.ids,
      existenceItems,
    ),
  };
};

/** Builds the non-mutating preview response for a prepared update-many plan. */
const buildUpdateManyDryRunResult = (
  plan: UpdateManyPlan,
): UpdateManyResult => ({
  outcome: "effect",
  exit_code: EXIT_CODE.SUCCESS,
  mode: "dry_run",
  matched_count: plan.listed.items.length,
  dry_run: true,
  filters: plan.listed.filters,
  planned_update_options: plan.updateSummary,
  item_plans: plan.planned,
  ids: [],
  ...buildUnmatchedIdFields(plan),
});

/** Builds the apply response for a plan whose rows are all already current. */
const buildUpdateManyNoopResult = (plan: UpdateManyPlan): UpdateManyResult => ({
  ...derivePmBulkMutationEffect({
    applied: 0,
    skipped: plan.listed.items.length,
    failed: 0,
    unmatched: plan.unmatchedIds?.length ?? 0,
  }),
  mode: "apply",
  matched_count: plan.listed.items.length,
  dry_run: false,
  filters: plan.listed.filters,
  planned_update_options: plan.updateSummary,
  updated_count: 0,
  skipped_count: plan.listed.items.length,
  failed_count: 0,
  rows: plan.planned.map((row) => ({
    id: row.id,
    status: "skipped" as const,
  })),
  ids: [],
  ...buildUnmatchedIdFields(plan),
});

/** Applies planned item updates independently while preserving per-row failures. */
const applyUpdateManyRows = async (params: {
  pmRoot: string;
  items: ListedItem[];
  plans: PlannedItemDiff[];
  options: UpdateManyCommandOptions;
  global: GlobalOptions;
  checkpointId: string;
}): Promise<{ rows: UpdateManyApplyResultRow[]; updatedIds: string[] }> => {
  const rows: UpdateManyApplyResultRow[] = [];
  const updatedIds: string[] = [];
  const actionableById = new Set(
    params.plans.filter((row) => row.changes.length > 0).map((row) => row.id),
  );
  for (const item of params.items) {
    if (!actionableById.has(item.id)) {
      rows.push({
        id: item.id,
        status: "skipped",
      });
      continue;
    }
    try {
      const rowUpdateOptions = preserveMutationStdinTokenLiterals(transferMutationStdinTokenPolicy(params.options.update, {
        ...params.options.update,
        runtimeFieldCommands: ["update_many" as const],
      }));
      const result = await withCheckpointMutation({
        pmRoot: params.pmRoot, itemId: item.id, checkpointId: params.checkpointId, historyMessage: `update-many apply ${params.checkpointId}`,
      }, () => runUpdate(item.id, rowUpdateOptions, params.global));
      // A collection is planned from the request, so only the write tells that the item already held it.
      const isUnchanged = result.changed_fields.length === 0;
      rows.push({
        id: item.id,
        status: isUnchanged ? "skipped" : "updated",
        changed_fields: result.changed_fields,
        warnings: result.warnings,
        ...(result.released_claim === undefined ? {} : { released_claim: result.released_claim }),
      });
      if (!isUnchanged) updatedIds.push(item.id);
    } catch (error: unknown) {
      // A status update that closed the row committed; only a guarded dependent's auto-unblock refused (pm-gh1576).
      const committed = await committedCloseDependentConflict(error, item.id, params.pmRoot);
      if (committed !== undefined) {
        rows.push({ id: item.id, status: "updated", ...committed });
        updatedIds.push(item.id);
        continue;
      }
      rows.push({
        id: item.id,
        status: "failed",
        error: toErrorMessage(error),
        ...(await itemRevisionConflictRowFields(error, params.pmRoot)),
      });
    }
  }
  return { rows, updatedIds };
};

/** Refuse a plan that closes a row without the reason the governance requires, in a preview as in an apply (pm-zm2q04). */
const assertBulkCloseReason = (plan: UpdateManyPlan, update: UpdateCommandOptions, { settings, statusRegistry, runtimeFieldRegistry }: UpdateManyRuntimeContext): void => {
  const requested = settledBulkStatus(update, runtimeFieldRegistry, statusRegistry);
  if (requested === undefined || normalizeStatusInput(requested, statusRegistry) !== statusRegistry.close_status) return;
  // The reason the update gives serves every row, whether that closes it or not.
  if (update.closeReason?.trim()) return;
  const runtimeFieldCommands = ["update_many" as const];
  const acted = new Map(plan.actionable.map((row) => [row.id, row.changes]));
  const describes = (state: ItemMetadata): boolean => describesCurrentTerminalState(state, update, { statusRegistry, settings });
  // The update's own rule: a row needs no reason while the request repeats its closed state, before the fields beside
  // it are written and after. Another completion time is a new closure. Neither that nor a bare repeat writes any.
  const repeats = (item: ListedItem, changes: readonly PlannedChange[]): boolean =>
    describes(item) &&
    (changes.every(({ field }) => field === "status" || field === "close_reason") || describes({ ...item, ...settleUpdateStatus({ ...companionUpdateOptions(update), runtimeFieldCommands }, runtimeFieldRegistry, statusRegistry, true).runtimeFieldUpdates }));
  if (acted.size > 0) assertRoutedCloseKeepsRequiredReason({ options: update, settings });
  const needsReason = plan.listed.items.some((item) => {
    const changes = acted.get(item.id);
    return changes !== undefined && !repeats(item, changes);
  });
  if (!needsReason) return;
  const { close_reason: fieldCloseReason } = collectRuntimeUpdateFieldValues(update as Record<string, unknown>, runtimeFieldRegistry, runtimeFieldCommands);
  requireTerminalReasonWithRecovery({ explicit: typeof fieldCloseReason === "string" && fieldCloseReason.trim().length > 0 ? fieldCloseReason : update.closeReason, message: update.message }, settings.governance.require_close_reason, { operation: "update", status: statusRegistry.close_status });
};

/** Applies a prepared plan, checkpointing actionable rows when requested. */
const applyUpdateManyPlan = async (params: {
  runtime: UpdateManyRuntimeContext;
  options: UpdateManyCommandOptions;
  global: GlobalOptions;
  plan: UpdateManyPlan;
}): Promise<UpdateManyResult> => {
  if (params.plan.actionable.length === 0) {
    return buildUpdateManyNoopResult(params.plan);
  }
  const nowValue = nowIso();
  const checkpointId = createCheckpointId(
    UPDATE_MANY_CHECKPOINT_SUBDIR,
    nowValue,
  );
  const actionableById = new Set(params.plan.actionable.map((row) => row.id));
  const checkpointItems = params.plan.listed.items
    .filter((item) => actionableById.has(item.id))
    .map((item) => ({ id: item.id, target_updated_at: item.updated_at }));
  const checkpointInfo =
    params.options.checkpoint === false
      ? undefined
      : await writeUpdateManyCheckpoint({
          pmRoot: params.runtime.pmRoot,
          checkpointId,
          nowValue,
          options: params.options,
          statusFilter: params.options.status,
          filters: params.plan.listed.filters,
          updateSummary: params.plan.updateSummary,
          checkpointItems,
        });
  const applied = await applyUpdateManyRows({
    pmRoot: params.runtime.pmRoot,
    items: params.plan.listed.items,
    plans: params.plan.planned,
    options: params.options,
    global: params.global,
    checkpointId,
  });
  /** Counts apply rows with one terminal status. */
  const countStatus = (status: UpdateManyApplyResultRow["status"]): number =>
    applied.rows.filter((row) => row.status === status).length;
  const updatedCount = countStatus("updated");
  const skippedCount = countStatus("skipped");
  const failedCount = countStatus("failed");
  return {
    ...derivePmBulkMutationEffect({
      applied: updatedCount,
      skipped: skippedCount,
      failed: failedCount,
      unmatched: params.plan.unmatchedIds?.length ?? 0,
    }),
    mode: "apply",
    matched_count: params.plan.listed.items.length,
    dry_run: false,
    filters: params.plan.listed.filters,
    planned_update_options: params.plan.updateSummary,
    ...(checkpointInfo ? { checkpoint: checkpointInfo } : {}),
    updated_count: updatedCount,
    skipped_count: skippedCount,
    failed_count: failedCount,
    rows: applied.rows,
    ids: applied.updatedIds,
    ...buildUnmatchedIdFields(params.plan),
  };
};

/** Implements run update many for the public runtime surface of this module. */
export const runUpdateMany = async (
  options: UpdateManyCommandOptions,
  global: GlobalOptions,
): Promise<UpdateManyResult> => {
  const rollbackId = resolveCheckpointRollbackId(options.rollback);
  const runtime = await loadUpdateManyRuntimeContext(global);
  if (rollbackId === undefined) {
    options = {
      ...options,
      update: preserveMutationStdinTokenLiterals(
        await resolveUpdateTransportOptions(options.update),
      ),
    };
  }
  const updateSummary = sanitizeUpdateOptionsForSummary(options.update);
  rejectBlankIdsFilter(options.list);
  if (rollbackId !== undefined) {
    return runRequestedUpdateManyRollback({
      runtime,
      rollbackId,
      options,
      global,
      updateSummary,
    });
  }
  if (!hasAnyUpdateMutationInput(options.update) && options.dryRun !== true) {
    throw new PmCliError(
      `No update-many mutation flags provided. Add at least one mutation flag (for example: ${UPDATE_MANY_MUTATION_FLAG_GUIDANCE}), or pass --dry-run for a filter-only preview.`,
      EXIT_CODE.USAGE,
    );
  }
  assertPlannedUpdateValuesValid(
    options.update,
    runtime.settings,
    runtime.statusRegistry,
    runtime.pmRoot,
  );
  assertUpdateMutationOptionCombinations(options.update);
  const dependencyWarnings = await assertDependencyTargetsResolvable({
    pmRoot: runtime.pmRoot,
    dependencies: parseDependencyAdditions(
      options.update.dep,
      runtime.settings.id_prefix,
      nowIso(),
      resolveAuthor(options.update.author, runtime.settings.author_default),
    ).additions,
    idPrefix: runtime.settings.id_prefix,
    itemFormat: runtime.settings.item_format,
    typeToFolder: resolveItemTypeRegistry(
      runtime.settings,
      getActiveExtensionRegistrations(),
    ).type_to_folder,
    allowUnresolved: options.update.allowUnresolvedDeps,
  });
  const plan = await buildUpdateManyPlan({
    options,
    global,
    runtime,
    updateSummary,
    dependencyWarnings,
  });
  await assertDependencyTargetsResolvable({
    pmRoot: runtime.pmRoot,
    dependencies: parseDependencyAdditions(
      options.update.dep,
      runtime.settings.id_prefix,
      nowIso(),
      resolveAuthor(options.update.author, runtime.settings.author_default),
    ).additions,
    idPrefix: runtime.settings.id_prefix,
    itemFormat: runtime.settings.item_format,
    typeToFolder: resolveItemTypeRegistry(
      runtime.settings,
      getActiveExtensionRegistrations(),
    ).type_to_folder,
    allowUnresolved: options.update.allowUnresolvedDeps,
    holders: plan.listed.items.map((item) => ({
      id: item.id,
      createdAt: item.created_at,
    })),
    schema: runtime.settings.schema,
  });
  assertBulkCloseReason(plan, options.update, runtime);
  return options.dryRun === true
    ? buildUpdateManyDryRunResult(plan)
    : applyUpdateManyPlan({ runtime, options, global, plan });
};

/** Public contract for test only update many command, shared by SDK and presentation-layer consumers. */
export const _testOnlyUpdateManyCommand = {
  assertPlannedUpdateValuesValid,
  buildCollectionMutationPlans,
  buildPlannedItemDiff,
  buildTagMutationPlan,
  collectionValueCount,
  hasAnyUpdateMutationInput,
  hasListFilters,
  normalizeStatusFilter,
  normalizeCollectionBeforeValue,
  normalizeExistingTags,
  rejectBlankIdsFilter,
  sanitizeUpdateOptionsForSummary,
  toComparablePreviewValue,
};
