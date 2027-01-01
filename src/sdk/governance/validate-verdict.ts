/**
 * @module sdk/governance/validate-verdict
 *
 * Answers a plain `pm validate` with the verdict of each check (pm-gh1836). The rows
 * behind it come with the check that is asked for, so nobody pays for all of them first.
 */
import type { ValidateCheck, ValidateCommandOptions, ValidateCountsResult, ValidateResult } from "./validate.js";

/** Options that ask for rows: a check by its name, more rows, or a fix. */
const ROW_OPTIONS = [
  "full", "checkMetadata", "checkResolution", "checkCompleteness", "checkLifecycle", "checkStaleBlockers", "checkFiles", "checkCommandReferences", "checkHistoryDrift", "checkStorageIntegrity",
  "verboseFileLists", "verboseDiagnostics", "allAffectedIds", "fixHints", "autoFix", "pruneMissing",
] as const satisfies ReadonlyArray<keyof ValidateCommandOptions>;

/** The option that runs a check alone, where its name does not say it. */
const CHECK_OPTIONS: Readonly<Record<string, string>> = { dependency_references: "--check-lifecycle", format_version: "--full" };

/** One check of a plain `pm validate`. */
export interface ValidateVerdictCheck extends Omit<ValidateCheck, "details"> {
  /** Option that shows what the check found; absent for a check that found nothing. */
  details_with?: string;
}

/** Result of a plain `pm validate`: the verdict of each check and the counted warnings, without rows. */
export interface ValidateVerdictResult extends Omit<ValidateResult, "checks" | "fixes"> {
  /** Verdict of each check. */
  checks: ValidateVerdictCheck[];
}

/** Whether the caller asked for the rows behind the verdicts. */
export function asksForValidateRows(options: ValidateCommandOptions): boolean {
  return ROW_OPTIONS.some((key) => options[key] === true);
}

/** How a result with rows names its projection: `default` where nobody asked for them. */
export function resolveValidateRowMode(options: ValidateCommandOptions): "default" | "full" {
  return asksForValidateRows(options) ? "full" : "default";
}

/**
 * Leave the rows out of a result nobody asked them for; any other result comes back as it is.
 *
 * @param include - Parts of the answer the caller named. Whoever names them gets them, rows included.
 */
export function projectValidateVerdict(result: ValidateResult | ValidateCountsResult, include?: unknown): ValidateResult | ValidateCountsResult | ValidateVerdictResult {
  if (result.projection.mode !== "default" || include !== undefined) return result;
  return {
    ...result,
    checks: result.checks.map(({ details: _details, ...check }) => ({ ...check, ...(check.ok ? {} : { details_with: CHECK_OPTIONS[check.name] ?? `--check-${check.name.replaceAll("_", "-")}` }) })),
    projection: { ...result.projection, included_field_groups: [] },
  };
}
