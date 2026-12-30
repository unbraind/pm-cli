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
export const BULK_VALUE_FILTERS: readonly string[] = [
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
