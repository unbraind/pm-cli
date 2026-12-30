/**
 * @module sdk/query/bulk-filters
 *
 * Translates the `filter*` parameters of update-many and close-many into the list
 * options that select their items, the same for the CLI and for SDK callers.
 */
import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import type { ListOptions } from "./list.js";

/** Content filters: the list option each parameter sets and the parameter that contradicts it. */
const CONTENT_FILTERS = [
  ["filterHasNotes", "hasNotes", "filterNoNotes", "noNotes"],
  ["filterHasLearnings", "hasLearnings", "filterNoLearnings", "noLearnings"],
  ["filterHasFiles", "hasFiles", "filterNoFiles", "noFiles"],
  ["filterHasDocs", "hasDocs", "filterNoDocs", "noDocs"],
  ["filterHasTests", "hasTests", "filterNoTests", "noTests"],
  ["filterHasComments", "hasComments", "filterNoComments", "noComments"],
  ["filterHasDeps", "hasDeps", "filterNoDeps", "noDeps"],
  ["filterHasBody", "hasBody", "filterEmptyBody", "emptyBody"],
  ["filterHasLinkedCommand", "hasLinkedCommand", "filterNoLinkedCommand", "noLinkedCommand"],
] as const;
/** Governance filters, which the list options spell the same; the CLI knows a second spelling for the estimate. */
const MISSING_FILTERS = [
  "filterAcMissing", "filterEstimatesMissing", "filterResolutionMissing", "filterMetadataMissing", "filterReviewerMissing",
  "filterRiskMissing", "filterConfidenceMissing", "filterSprintMissing", "filterReleaseMissing",
] as const;
const ESTIMATE_SYNONYM = "filterEstimateMissing";
/** Filters and bounds that hold a value, read by the callers of this module. */
const VALUE_FILTERS = [
  "filterStatus", "filterType", "filterTag", "filterPriority", "filterDeadlineBefore", "filterDeadlineAfter", "filterUpdatedAfter",
  "filterUpdatedBefore", "filterCreatedAfter", "filterCreatedBefore", "filterAssignee", "filterAssigneeFilter", "filterAssignee_filter",
  "filterParent", "filterSprint", "filterRelease", "limit", "offset",
];
/** Filters that are on or off. */
export const BULK_FLAG_FILTERS: readonly string[] = [...CONTENT_FILTERS.flatMap(([has, , no]) => [has, no]), ...MISSING_FILTERS];

const flagOf = (key: string) => `--${key.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`)}`;

/** Whether a flag filter is on; the option types of the SDK allow it as text. */
export function isActiveFlag(value: unknown): boolean {
  return value === true || value === "true";
}

/** Read the content and governance filters. */
export function bulkContentFilters(options: Record<string, unknown>): Partial<ListOptions> {
  const isSet = (key: string): true | undefined => (isActiveFlag(options[key]) ? true : undefined);
  const result: Partial<ListOptions> = {};
  for (const [has, hasOption, no, noOption] of CONTENT_FILTERS) {
    if (isSet(has) && isSet(no)) throw new PmCliError(`Cannot combine ${flagOf(has)} with ${flagOf(no)} for the same field.`, EXIT_CODE.USAGE);
    result[hasOption] = isSet(has);
    result[noOption] = isSet(no);
  }
  for (const key of MISSING_FILTERS) result[key] = isSet(key);
  result.filterEstimatesMissing ??= isSet(ESTIMATE_SYNONYM);
  return result;
}

/** Refuse a selection before anything is written. */
function refuseSelection(field: string, message: string, required: string, reason: string): never {
  throw new PmCliError(`${message} No changes were made.`, EXIT_CODE.USAGE, { code: "invalid_argument_value", reason, field, required });
}

const isBulkFilter = (key: string): boolean => BULK_FLAG_FILTERS.includes(key) || VALUE_FILTERS.includes(key);
const givenKeys = (source: Readonly<Record<string, unknown>>): string[] => Object.keys(source).filter((key) => source[key] !== undefined && source[key] !== null);

/** Refuse a value the filter would drop. */
function assertReadableFilter(key: string, value: unknown): void {
  if (BULK_FLAG_FILTERS.includes(key)) {
    if (typeof value !== "boolean" && value !== "true" && value !== "false") refuseSelection(key, `The value of "${key}" cannot be read.`, `Pass ${key} as true, or leave it out.`, "bulk_filter_unreadable");
  } else if (typeof value !== "string" && typeof value !== "number") {
    refuseSelection(key, `The value of "${key}" cannot be read.`, `Pass ${key} as one text.`, "bulk_filter_unreadable");
  }
}

/**
 * Refuse a bulk call whose selection would be wider than the caller asked for,
 * because a filter in it narrows nothing: one beside `options`, one beside a
 * complete `list`, one whose value cannot be read, or, for close-many, an unknown
 * one. update-many leaves unknown names to its own check, since a field of the
 * workspace can start with "filter" too. Dropped silently, such a filter closed or
 * changed every other match as well (pm-flat-preview-writes).
 */
export function assertBulkSelection(action: "close-many" | "update-many", args: Readonly<Record<string, unknown>>, options: Readonly<Record<string, unknown>>): void {
  const selects = (key: string) => isBulkFilter(key) || (action === "close-many" && /^filter[A-Z_]/u.test(key));
  const beside = givenKeys(args).find((key) => selects(key) || key === "ids" || key === "list");
  if (beside !== undefined) refuseSelection(beside, `${action} does not read "${beside}" beside its options.`, `Pass it as options.${beside}.`, "bulk_filter_outside_options");
  for (const key of givenKeys(options).filter(selects)) {
    if (!isBulkFilter(key)) refuseSelection(key, `${action} has no filter "${key}".`, `Use one of: ${[...VALUE_FILTERS, ...BULK_FLAG_FILTERS].join(", ")}.`, "bulk_filter_unknown");
    assertReadableFilter(key, options[key]);
    // The status is read beside a list; a flag that is off narrows nothing anywhere.
    const isInert = key === "filterStatus" || (BULK_FLAG_FILTERS.includes(key) && !isActiveFlag(options[key]));
    if (!isInert && options.list !== undefined) refuseSelection(key, `"${key}" has no effect beside list.`, "Give the whole selection in one place.", "bulk_filter_displaced");
    if (!isInert && options.rollback !== undefined && BULK_FLAG_FILTERS.includes(key)) refuseSelection(key, `"${key}" has no effect beside rollback.`, "A rollback restores every item of its checkpoint.", "bulk_filter_displaced");
  }
}
