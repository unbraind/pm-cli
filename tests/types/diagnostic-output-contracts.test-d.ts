/**
 * @module tests/types/diagnostic-output-contracts.test-d
 *
 * Compile-time proof for the public diagnostic budget contract and projectors.
 */
import {
  PM_DIAGNOSTIC_OUTPUT_BUDGET_CONTRACTS,
  projectPmDiagnosticOutput,
  projectPmDiagnosticText,
  resolvePmDiagnosticOutputBudget,
  type PmDiagnosticOutputClass,
  type PmDiagnosticOutputReceipt,
} from "@unbrained/pm-cli/sdk/contracts";
import { isPmTokenBudgetRecovery, resolveTelemetrySourceAttribution, type PmTokenBudgetRecovery } from "@unbrained/pm-cli/sdk";
import { isPmTokenBudgetRecovery as coreBudgetGuard, type PmTokenBudgetRecovery as CoreBudgetRecovery } from "@unbrained/pm-cli/sdk/core";
import type { JsonErrorEnvelope } from "../../src/cli/error-guidance.js";
import { attachPreflightWarnings } from "../../src/cli/preflight-warnings.js";

const attribution = resolveTelemetrySourceAttribution({}, { PM_TELEMETRY_SOURCE_CONTEXT: "dogfood" }, false);
const sourceContext: "user" | "automation" | "test" | "dogfood" = attribution.source_context;
const sourceOrigin: "env_override" | "inferred" | "env_override_rejected" = attribution.source_context_source;
// @ts-expect-error source attribution must not widen to arbitrary private text
const invalidContext: typeof sourceContext = "private-path";
void sourceContext;
void sourceOrigin;
void invalidContext;

const withPreflight = attachPreflightWarnings({ code: "command_failed" });
const preflightCode: string = withPreflight.code;
const preflightWarnings: JsonErrorEnvelope["warnings"] = withPreflight.warnings;
const preflightDetails: JsonErrorEnvelope["warning_details"] = withPreflight.warning_details;
const preflightMessage: string | undefined = withPreflight.warning_details?.[0]?.message;
// @ts-expect-error advisory codes must remain machine-readable strings
const invalidWarningCode: JsonErrorEnvelope["warnings"] = [123];
void preflightCode;
void preflightWarnings;
void preflightDetails;
void preflightMessage;
void invalidWarningCode;

const budgetRecovery: PmTokenBudgetRecovery = {
  requested_tokens: 1, feasible_tokens: 500, minimum_feasible_tokens: null,
  minimum_status: "feasible_only", basis: "canonical_retry",
};
const unknownRecovery: unknown = budgetRecovery;
if (isPmTokenBudgetRecovery(unknownRecovery)) {
  const requested: number = unknownRecovery.requested_tokens;
  void requested;
  if (unknownRecovery.minimum_status === "unavailable") {
    const feasible: null = unknownRecovery.feasible_tokens;
    const reason: "query_cost_limit" | "search_limit" | "output_constraints" = unknownRecovery.reason;
    void feasible;
    void reason;
  } else {
    const feasible: number = unknownRecovery.feasible_tokens;
    void feasible;
  }
}
void coreBudgetGuard(budgetRecovery);
const exactRecovery: CoreBudgetRecovery = { ...budgetRecovery, minimum_status: "exact", minimum_feasible_tokens: 500 };
const unavailableRecovery: PmTokenBudgetRecovery = { ...budgetRecovery, minimum_status: "unavailable", feasible_tokens: null, reason: "search_limit" };
void exactRecovery;
void unavailableRecovery;
// @ts-expect-error exact evidence needs a verified feasible budget
const exactWithoutFeasible: PmTokenBudgetRecovery = { ...exactRecovery, feasible_tokens: null };
// @ts-expect-error exact evidence needs a proved minimum
const exactWithoutMinimum: PmTokenBudgetRecovery = { ...exactRecovery, minimum_feasible_tokens: null };
// @ts-expect-error exact evidence cannot carry an unavailable reason
const exactWithReason: PmTokenBudgetRecovery = { ...exactRecovery, reason: "search_limit" };
// @ts-expect-error feasible-only advice cannot claim an exact minimum
const feasibleWithMinimum: PmTokenBudgetRecovery = { ...budgetRecovery, minimum_feasible_tokens: 500 };
// @ts-expect-error feasible-only advice needs a verified feasible budget
const feasibleWithoutBudget: PmTokenBudgetRecovery = { ...budgetRecovery, feasible_tokens: null };
// @ts-expect-error feasible-only advice cannot carry an unavailable reason
const feasibleWithReason: PmTokenBudgetRecovery = { ...budgetRecovery, reason: "query_cost_limit" };
// @ts-expect-error unavailable advice requires its explicit cause
const unavailableWithoutReason: PmTokenBudgetRecovery = { ...budgetRecovery, minimum_status: "unavailable", feasible_tokens: null };
// @ts-expect-error unavailable advice cannot advertise a feasible budget
const unavailableWithBudget: PmTokenBudgetRecovery = { ...unavailableRecovery, feasible_tokens: 500 };
// @ts-expect-error unavailable advice cannot claim a minimum
const unavailableWithMinimum: PmTokenBudgetRecovery = { ...unavailableRecovery, minimum_feasible_tokens: 500 };
void exactWithoutFeasible;
void exactWithoutMinimum;
void exactWithReason;
void feasibleWithMinimum;
void feasibleWithoutBudget;
void feasibleWithReason;
void unavailableWithoutReason;
void unavailableWithBudget;
void unavailableWithMinimum;
// @ts-expect-error the evidence vocabulary is closed
const invalidMinimumStatus: PmTokenBudgetRecovery["minimum_status"] = "guessed";
void invalidMinimumStatus;

const diagnosticClass: PmDiagnosticOutputClass = "error";
const contract = resolvePmDiagnosticOutputBudget(diagnosticClass);
const projected = projectPmDiagnosticOutput(
  {
    code: "invalid_argument_value",
    required: "Use --status open and retry.",
    recovery: { suggested_retry: "pm list --status open" },
  },
  { maxEstimatedTokens: contract.minimum_max_estimated_tokens },
);
const receipt: PmDiagnosticOutputReceipt | undefined =
  projected.diagnostic_output;
const projectedCode: string = projected.code;
const projectedRequired: string = projected.required;
const projectedRecovery: { suggested_retry: string } | undefined =
  projected.recovery;
const text = projectPmDiagnosticText("Diagnostic", "Retry.");
const textReceipt: PmDiagnosticOutputReceipt = text.diagnostic_output;
const declaredCount: number = PM_DIAGNOSTIC_OUTPUT_BUDGET_CONTRACTS.length;

// @ts-expect-error diagnostic classes are a closed contract vocabulary
const invalidClass: PmDiagnosticOutputClass = "notice";

void receipt;
void projectedCode;
void projectedRequired;
void projectedRecovery;
void text;
void textReceipt;
void declaredCount;
void invalidClass;

// Every value a projection keeps is the diagnostic's own, a details receipt included, so the type is the
// releases' Partial view and every consumer the releases accepted still compiles (Codex review round 42 on
// PR #1848, after rounds 37 to 41 found a compact receipt's widening broke one consumer shape after another).
const projectedReceipt = projectPmDiagnosticOutput({
  code: "probe",
  required: "Retry.",
  detail: "x".repeat(9000),
  details_omitted: { reason: "unsupported_value", path: "$.example", byte_limit: 4096 },
});
void projectedReceipt.details_omitted?.path.toUpperCase();
const indexedProjection = projectPmDiagnosticOutput<{ code: string; [key: string]: unknown }>({ code: "x" });
void indexedProjection.code?.toUpperCase();
type VariantDiagnostic = { code: "a"; extra: string } | { code: "b" };
const variantProjection = projectPmDiagnosticOutput<VariantDiagnostic>({ code: "a", extra: "kept" });
if (variantProjection.code === "a") {
  const variantExtra: string | undefined = variantProjection.extra;
  void variantExtra;
}
function projectedReason<T extends { code: string; details_omitted: { reason: string } }>(diagnostic: T): string | undefined {
  return projectPmDiagnosticOutput(diagnostic).details_omitted?.reason;
}
void projectedReason;
const dictionaryProjection = projectPmDiagnosticOutput<Record<string, { reason: string; path: string }>>({
  details_omitted: { reason: "byte_limit", path: "x".repeat(9000) },
});
void dictionaryProjection.details_omitted?.path.toUpperCase();
const dynamicKey: string = "details_omitted";
void dictionaryProjection[dynamicKey]?.path.toUpperCase();
export function genericKeyPath<T extends Record<string, { reason: string; path: string }>>(diagnostic: T, key: keyof T): string | undefined {
  return projectPmDiagnosticOutput(diagnostic)[key]?.path.toUpperCase();
}
void projectPmDiagnosticOutput<Record<string, string>>({ code: "x" }).code?.toUpperCase();
export function constrainedPrimitiveCode<T extends Record<string, string>>(diagnostic: T): string | undefined {
  return projectPmDiagnosticOutput(diagnostic).code?.toUpperCase();
}
export function constrainedPrimitiveSubtype<V extends string>(diagnostic: Record<string, V>): V | undefined {
  return projectPmDiagnosticOutput(diagnostic).tag;
}
export function numericReason(diagnostic: Record<string, { reason: number }>): number | undefined {
  return projectPmDiagnosticOutput(diagnostic).failure?.reason;
}
export function receiptFreePartial<T extends { code: string; details_omitted?: never }>(diagnostic: T): Partial<T> {
  return projectPmDiagnosticOutput(diagnostic);
}
