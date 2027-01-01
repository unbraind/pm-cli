/**
 * @module sdk/read-output-budget
 *
 * Implements deterministic, bounded result compaction for the universal
 * read-output contract without expanding its public declaration module.
 */
import { JsonRowSizes } from "../core/output/json-row-sizes.js";
import { formatBuiltInOutput, measureBuiltInJson } from "../core/output/output.js";
import {
  COMPACTED_STRING_LENGTH,
  compactExplanatoryString,
  isContinuationTokenKey,
  isTrackerItemDocumentKey,
} from "../core/shared/text-normalization.js";
import type { PmReadOutputReceipt } from "./read-output-contracts.js";
import {
  countReadOutputRows,
  readOutputBudgetCollections,
} from "./read-output-rows.js";

interface StringCompactionState {
  /** Whether at least one string was shortened. */
  compacted: boolean;
}

/** Fixpoint bound for receipts whose estimate is part of the rendering it measures. */
export const MAX_ESTIMATE_ITERATIONS = 8;
const MAX_COMPACTION_ITERATIONS = 64;
const RECOVERY_MARGIN_NUMERATOR = 5;
const RECOVERY_MARGIN_DENOMINATOR = 4;
const RECOVERY_ROUNDING_TOKENS = 100;

/** Hooks the trusted intent layer registers for one read-output pass. */
export interface ReadOutputPassHooks {
  /**
   * Result whose continuation collections bind this pass's output cursors
   * (GH-1753): an intent read's uncompacted producer rows, cut to the prefix
   * its first pass kept. The delivered rows may be string-compacted, and a
   * settled intent read over its budget is projected again with the envelope
   * overhead charged, keeping a shorter prefix; binding either would let
   * compaction hide an edit or leave a cursor that a replay, whose first pass
   * keeps the uncharged prefix, could never accept.
   */
  continuationBinding?: Record<string, unknown>;
  /**
   * Copy each candidate estimate into a companion receipt that reports the
   * same delivered envelope, so compaction measures the digits and fit flag
   * that receipt will finally carry instead of a stale earlier estimate.
   */
  mirrorEstimate?: (result: Record<string, unknown>, estimate: number) => void;
  /**
   * Set when this pass delivers a context intent's bounded pass, which selects
   * its rows against a token budget that charges the delivered envelope, so a
   * larger output limit may select other rows (Codex review round 49 and
   * Greptile review of PR #1869). An unbounded intent read and an extension's
   * own `--for` filter never set it.
   */
  selectsByBoundedDelivery?: true;
}

/** Pass hooks keyed by the exact options object the intent layer hands to that pass. */
const readOutputPassHooks = new WeakMap<object, ReadOutputPassHooks>();

/** Estimate mirrors keyed by the read-output receipt whose fixpoint settles them. */
const readOutputEstimateMirrors = new WeakMap<object, NonNullable<ReadOutputPassHooks["mirrorEstimate"]>>();

/** Register the hooks of the read-output pass invoked with exactly `options`. */
export function registerReadOutputPassHooks(
  options: Record<string, unknown>,
  hooks: ReadOutputPassHooks,
): void {
  readOutputPassHooks.set(options, hooks);
}

/** The hooks the intent layer registered for the pass invoked with `options`. */
export function resolveReadOutputPassHooks(
  options: Record<string, unknown>,
): ReadOutputPassHooks | undefined {
  return readOutputPassHooks.get(options);
}

/** Settle `mirror` inside every estimate fixpoint of `receipt`. */
export function mirrorReadOutputReceiptEstimate(
  receipt: PmReadOutputReceipt,
  mirror: NonNullable<ReadOutputPassHooks["mirrorEstimate"]>,
): void {
  readOutputEstimateMirrors.set(receipt, mirror);
}

/** Project a standard item read to brief depth, preserving metadata and disclosing every removed section. */
export function projectReadOutputItemToBrief(
  command: string,
  options: Record<string, unknown>,
  result: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (
    command !== "get" ||
    !isRecord(result.item) ||
    [
      "fields",
      "outputInclude",
      "output_include",
      "outputCursor",
      "output_cursor",
    ].some((key) => options[key] !== undefined) ||
    options.full === true ||
    options.tree === true ||
    (options.depth !== undefined && options.depth !== "standard")
  )
    return undefined;
  const item = result.item;
  const sections = ["linked", "claim_state", "schedule", "results_before_close"];
  const omitted = sections.filter((key) => Object.hasOwn(result, key));
  const projected = Object.fromEntries(
    Object.entries(result).filter(([key]) => !sections.includes(key)),
  );
  projected.item = Object.fromEntries(
    Object.entries(item).filter(([key]) => key !== "body"),
  );
  if (Object.hasOwn(item, "body")) omitted.push("body");
  const previous =
    isRecord(result.omission_receipt) &&
    Array.isArray(result.omission_receipt.omitted_field_groups)
      ? result.omission_receipt.omitted_field_groups
      : [];
  const groups = [
    ...previous,
    ...omitted.map((name) => ({
      name,
      restore_with: `--fields ${name}`,
    })),
  ];
  projected.omission_receipt = {
    has_omissions: groups.length > 0,
    omitted_field_group_count: groups.length,
    omitted_field_groups: groups,
  };
  return projected;
}

/** Input to the deterministic finite-retry recommendation contract. */
export interface PmReadOutputRecoveryBudgetInput {
  /** Ceiling that already bound and truncated the response. */
  effective_budget_tokens: number;
  /** Measured cost of the useful result before row compaction. */
  measured_result_tokens: number;
}

/** Executable next-budget recommendation shared by CLI, SDK, and MCP. */
export interface PmReadOutputRecoveryBudget {
  /** Rounded finite retry ceiling, or the only truthful safe fallback. */
  output_budget: number | "unbounded";
  /** Ratio to the binding request, absent when finite arithmetic is unsafe. */
  recovery_budget_multiplier: number | null;
  /** Stable algorithm revision for consumers and fixtures. */
  rule_version: "v1";
}

/**
 * Recommend a retry that is strictly larger than both the binding request and
 * the pre-compaction result, with a 25% envelope margin rounded to 100 tokens.
 */
export function resolveReadOutputRecoveryBudget(
  input: PmReadOutputRecoveryBudgetInput,
): PmReadOutputRecoveryBudget {
  const binding = Math.trunc(input.effective_budget_tokens);
  const measured = Math.trunc(input.measured_result_tokens);
  if (
    !Number.isSafeInteger(binding) ||
    binding <= 0 ||
    !Number.isSafeInteger(measured) ||
    measured <= 0
  ) {
    return {
      output_budget: "unbounded",
      recovery_budget_multiplier: null,
      rule_version: "v1",
    };
  }
  const baseline = Math.max(binding + 1, measured);
  const withMargin = Math.ceil(
    (baseline * RECOVERY_MARGIN_NUMERATOR) / RECOVERY_MARGIN_DENOMINATOR,
  );
  const rounded =
    Math.ceil(withMargin / RECOVERY_ROUNDING_TOKENS) * RECOVERY_ROUNDING_TOKENS;
  if (!Number.isSafeInteger(rounded)) {
    return {
      output_budget: "unbounded",
      recovery_budget_multiplier: null,
      rule_version: "v1",
    };
  }
  return {
    output_budget: rounded,
    recovery_budget_multiplier: rounded / binding,
    rule_version: "v1",
  };
}

/** Preserve an internal row declaration across clones without charging it as emitted metadata. */
export function preserveReadOutputRowContract(
  source: Record<string, unknown>,
  target: Record<string, unknown>,
  suppress = false,
): void {
  const descriptor = Object.getOwnPropertyDescriptor(source, "row_contract");
  if (descriptor && (suppress || descriptor.enumerable === false)) {
    Object.defineProperty(target, "row_contract", { ...descriptor, enumerable: false });
  }
}

/** Resolve host, canonical, then legacy renderer selection for consistent per-call and session measurement. */
export function readOutputMeasurementFormat(
  options: Record<string, unknown>,
): "json" | "toon" | undefined {
  const format =
    options.resolvedOutputFormat ??
    options.outputFormat ??
    options.output_format ??
    options.format;
  return format === "json" || format === "toon" ? format : undefined;
}

/** The renderer and encoding the host is delivering inside {@link withDeliveredOutputRenderer}. */
let activeDeliveredOutput:
  | { format: "json" | "toon"; render: (result: unknown) => string; writesBuiltInJson: () => boolean }
  | undefined;

/** Sizes of the rows of the result that is fitted to a budget right now. */
let activeRowSizes: JsonRowSizes | undefined;

/**
 * Write each row of a large JSON result once while `run` fits it to a budget (pm-gh1966). Rows may be dropped
 * there and the envelope may change, but whatever cuts something inside a row has to forget the sizes.
 */
export function withRowSizes<T>(run: () => T): T {
  const previous = activeRowSizes;
  activeRowSizes = new JsonRowSizes();
  try {
    return run();
  } finally {
    activeRowSizes = previous;
  }
}

/** Length of a result in bytes from the sizes of its rows; undefined when it is no built-in JSON, or has to be written in full. */
function measureByRows(result: unknown, format: "json" | "toon" | undefined): number | undefined {
  // A result that converts itself is written as a whole.
  if (activeRowSizes === undefined || format === "toon" || !isRecord(result) || Object.getPrototypeOf(result) !== Object.prototype || typeof result.toJSON === "function") return undefined;
  if (format === "json" && activeDeliveredOutput?.format === "json" && !activeDeliveredOutput.writesBuiltInJson()) return undefined;
  try {
    return format === "json" ? measureBuiltInJson(result, activeRowSizes) : activeRowSizes.measure(result, "compact");
  } catch {
    // Text that cannot be written is refused with its place in the whole result.
    return undefined;
  }
}

/**
 * Measure every read-output estimate in `format` inside `run` with the
 * renderer the host will deliver (a scoped extension renderer, a service
 * override's string, a markdown default or lean JSON), so receipts,
 * compaction and omission describe the delivered bytes (GH-1678). The scope is
 * synchronous: rendering never awaits, so another invocation cannot observe it.
 * `writesBuiltInJson` says that `render` gives the built-in JSON right now, whose
 * length is then the sum of its rows (pm-gh1966).
 */
export function withDeliveredOutputRenderer<T>(
  format: "json" | "toon",
  render: (result: unknown) => string,
  run: () => T,
  writesBuiltInJson: () => boolean = () => false,
): T {
  const previous = activeDeliveredOutput;
  activeDeliveredOutput = { format, render, writesBuiltInJson };
  try {
    return run();
  } finally {
    activeDeliveredOutput = previous;
  }
}

/** Estimate UTF-8 token cost using the delivered JSON/TOON renderer, or compact JSON for structured SDK calls without a renderer. */
export function estimateReadOutputTokens(
  result: unknown,
  format?: "json" | "toon",
): number {
  const measured = measureByRows(result, format);
  if (measured !== undefined) return Math.ceil(measured / 4);
  const rendered =
    format === undefined
      ? JSON.stringify(result)
      : activeDeliveredOutput !== undefined &&
          activeDeliveredOutput.format === format
        ? renderOutsideDeliveredScope(activeDeliveredOutput, result)
        : formatBuiltInOutput(result, format);
  return Math.ceil(Buffer.byteLength(rendered, "utf8") / 4);
}

/**
 * Run the delivered renderer with the measurement scope suspended. An
 * extension renderer may compute its own SDK read-output contracts; those
 * nested calls measure their own representation, as they do when the renderer
 * runs for final delivery after the scope is restored.
 */
function renderOutsideDeliveredScope(
  delivered: NonNullable<typeof activeDeliveredOutput>,
  result: unknown,
): string {
  activeDeliveredOutput = undefined;
  try {
    return delivered.render(result);
  } finally {
    activeDeliveredOutput = delivered;
  }
}

/** Return whether a value is a non-array object record. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Recursively shorten explanatory strings while preserving the selected row
 * collection. A continuation token is machine input for the next call, so it
 * is never shortened (GH-1710); a shortened string ends with the compaction
 * marker that write paths recognise (pm-n98pir). Envelope focus-row state
 * strings stay whole too. Inside a tracker item document every string is
 * content, whatever its key (GH-1754).
 */
function compactStrings(
  value: unknown,
  state: StringCompactionState,
  preserveStrings = false,
  exemptTokens = true,
): unknown {
  if (typeof value === "string") {
    if (preserveStrings) return value;
    // Longer than the cutoff means shown compacted, including a string an
    // earlier budget stage already compacted (its marker keeps it long).
    if (value.length > COMPACTED_STRING_LENGTH) state.compacted = true;
    return compactExplanatoryString(value);
  }
  if (Array.isArray(value)) {
    return value.map((entry) => compactStrings(entry, state, preserveStrings, exemptTokens));
  }
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      compactStrings(
        entry,
        state,
        preserveStrings ||
          (exemptTokens && (key === "focus_row_states" || (typeof entry === "string" && isContinuationTokenKey(key)))),
        exemptTokens,
      ),
    ]),
  );
}

/**
 * Update a receipt to the fixed-point estimate of the result containing it,
 * returning whether it converged. A renderer whose layout depends on the
 * estimate need not converge; the bounded result is then no proof of fit.
 */
export function updateReadOutputReceiptEstimate(
  result: Record<string, unknown>,
  receipt: PmReadOutputReceipt,
  format?: "json" | "toon",
): boolean {
  let estimate = receipt.estimated_tokens;
  for (let iteration = 0; iteration < MAX_ESTIMATE_ITERATIONS; iteration += 1) {
    setReadOutputEstimate(result, receipt, estimate);
    const measured = estimateReadOutputTokens(result, format);
    if (measured === estimate) return true;
    estimate = measured;
  }
  setReadOutputEstimate(result, receipt, estimate);
  return false;
}

/** Set a receipt's estimate and every companion receipt that mirrors it. */
function setReadOutputEstimate(
  result: Record<string, unknown>,
  receipt: PmReadOutputReceipt,
  estimate: number,
): void {
  receipt.estimated_tokens = estimate;
  readOutputEstimateMirrors.get(receipt)?.(result, estimate);
}

/** Tokens a page can shed when every estimate it prints loses a digit. */
const DIGIT_BOUNDARY_SLACK_TOKENS = 4;

/**
 * Settle a compaction candidate's estimate for a fit decision. The
 * measurement grows with the digits of the estimates the page prints, so a
 * page just above a power of ten can also be consistent one digit shorter
 * (1000 and 999). Only when the settled estimate misses the budget there is
 * the candidate settled again from zero, which rises to that smaller
 * estimate; a candidate that fits, or misses by more than a digit can explain,
 * keeps its estimate and costs no further rendering. Only a converged retry
 * that fits is kept; any other restores the first estimate.
 */
function settleCandidateEstimate(
  result: Record<string, unknown>,
  receipt: PmReadOutputReceipt,
  budget: number,
  format: "json" | "toon" | undefined,
): void {
  updateReadOutputReceiptEstimate(result, receipt, format);
  const estimate = receipt.estimated_tokens;
  if (estimate <= budget || estimate - 10 ** (String(estimate).length - 1) >= DIGIT_BOUNDARY_SLACK_TOKENS) return;
  receipt.estimated_tokens = 0;
  if (updateReadOutputReceiptEstimate(result, receipt, format) && receipt.estimated_tokens <= budget) return;
  // The retry missed, or did not converge (a renderer whose layout depends on
  // the estimate). Restore the first estimate and its mirror as they were, so
  // the next, smaller candidate starts from the same seed.
  setReadOutputEstimate(result, receipt, estimate);
}

/** Internal hooks for estimate-settlement tests; not part of any public surface. */
export const _testOnly = { settleCandidateEstimate };

/**
 * Select the largest reducible declared row collection, breaking ties by path.
 * A deferred collection is reduced only when no other collection can move, so
 * a surface can keep its primary rows whole while secondary detail sheds first.
 */
function selectCompactionCollection(
  result: Record<string, unknown>,
  minimumRowsByPath: ReadonlyMap<string, number>,
  deferredPath: (path: string) => boolean,
): ReturnType<typeof readOutputBudgetCollections>[number] | undefined {
  return readOutputBudgetCollections(result)
    .filter((collection) => {
      const length = Array.isArray(collection.value)
        ? collection.value.length
        : Object.keys(collection.value).length;
      return (
        length > Math.max(1, minimumRowsByPath.get(collection.path) ?? 0)
      );
    })
    .map((collection) => ({
      collection,
      length: Array.isArray(collection.value)
        ? collection.value.length
        : Object.keys(collection.value).length,
    }))
    .sort(
      (left, right) =>
        Number(deferredPath(left.collection.path)) - Number(deferredPath(right.collection.path)) ||
        right.length - left.length ||
        left.collection.path.localeCompare(right.collection.path),
    )[0]?.collection;
}

/** Reduce the largest row collection until the budget fits or no rows can move. */
function compactRowsToBudget(
  result: Record<string, unknown>,
  receipt: PmReadOutputReceipt,
  budget: number,
  minimumRowsByPath: ReadonlyMap<string, number>,
  format: "json" | "toon" | undefined,
  finalize: ((result: Record<string, unknown>, shortened: ReadonlySet<object>) => void) | undefined,
  retainsTail: (path: string) => boolean,
  deferredPath: (path: string) => boolean,
  beforeRows: (copy: Record<string, unknown>) => void,
): void {
  // Each collection this pass shortened, by identity: rows are cut in place,
  // so one whose owner row a later cut drops leaves the page with that row.
  const shortened = new Set<object>();
  for (
    let iteration = 0;
    iteration < MAX_COMPACTION_ITERATIONS;
    iteration += 1
  ) {
    finalize?.(result, shortened);
    settleCandidateEstimate(result, receipt, budget, format);
    if (receipt.estimated_tokens <= budget) return;
    const candidate = selectCompactionCollection(result, minimumRowsByPath, deferredPath);
    if (!candidate) return;
    // The copy rows are about to be cut from, for a caller that counts them
    // once, before the first cut. A pass that finds nothing to cut counts
    // nothing (CodeRabbit review of PR #1869).
    beforeRows(result);
    const minimumRows = Math.max(1, minimumRowsByPath.get(candidate.path) ?? 0);
    const values = Array.isArray(candidate.value)
      ? [...candidate.value]
      : Object.entries(candidate.value);
    // A newest-tail collection keeps its last rows; every other keeps its first.
    const tail = retainsTail(candidate.path);
    const retainRows = (length: number): void => {
      // A nested collection is part of a row, whose size changes with it.
      if (candidate.path.includes(".")) activeRowSizes?.forget();
      const start = tail ? values.length - length : 0;
      if (Array.isArray(candidate.value)) {
        candidate.value.length = length;
        for (let index = 0; index < length; index += 1) candidate.value[index] = values[start + index];
      } else {
        for (const key of Object.keys(candidate.value)) delete candidate.value[key];
        Object.defineProperties(candidate.value, Object.getOwnPropertyDescriptors(
          Object.fromEntries(values.slice(start, start + length) as [string, unknown][]),
        ));
      }
      if (typeof result.count === "number") result.count = countReadOutputRows(result);
      if (typeof result.returned_count === "number") result.returned_count = countReadOutputRows(result);
      if (candidate.path === "items") result.applied_limit = length;
      finalize?.(result, shortened);
      settleCandidateEstimate(result, receipt, budget, format);
    };
    receipt.rows_compacted = true;
    shortened.add(candidate.value);
    receipt.compacted_row_paths = [
      ...new Set([...(receipt.compacted_row_paths ?? []), candidate.path]),
    ].sort((left, right) => left.localeCompare(right));
    result.has_more = true;
    result.truncated = true;
    // Measure the complete envelope at each candidate, including rebased
    // cursors and session charges. Halving without backtracking wastes rows.
    let low = minimumRows;
    let high = values.length - 1;
    let retained = minimumRows;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      retainRows(middle);
      if (receipt.estimated_tokens <= budget) {
        retained = middle;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    retainRows(retained);
  }
}

/** Compact strings and rows in place, then return the final exact estimate. */
export function compactReadOutputToBudget(
  result: Record<string, unknown>,
  receipt: PmReadOutputReceipt,
  budget: number,
  minimumRowsByPath: ReadonlyMap<string, number> = new Map(),
  format?: "json" | "toon",
  finalize?: (result: Record<string, unknown>, shortened: ReadonlySet<object>) => void,
  preserveStrings = false,
  retainsTail: (path: string) => boolean = () => false,
  surface?: string,
  deferredPath: (path: string) => boolean = () => false,
  beforeRows: (copy: Record<string, unknown>) => void = () => {},
): Record<string, unknown> {
  const stringCompactionState: StringCompactionState = { compacted: false };
  const compacted = Object.fromEntries(
    Object.entries(result).map(([key, value]) => [
      key,
      compactStrings(
        value,
        stringCompactionState,
        // A row contract's strings are paths, which the census and every
        // replay match exactly: the string pass never shortens a declaration
        // (Codex review round 42 of PR #1869).
        (preserveStrings && key === "diff") || key === "row_contract" || (typeof value === "string" && isContinuationTokenKey(key)),
        !isTrackerItemDocumentKey(surface, key),
      ),
    ]),
  );
  preserveReadOutputRowContract(result, compacted);
  receipt.strings_compacted = stringCompactionState.compacted;
  compacted.read_output = receipt;
  compactRowsToBudget(compacted, receipt, budget, minimumRowsByPath, format, finalize, retainsTail, deferredPath, beforeRows);
  updateReadOutputReceiptEstimate(compacted, receipt, format);
  return compacted;
}
