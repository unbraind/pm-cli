/**
 * @module sdk/read-output-contracts
 *
 * Declares and applies one output-bounding vocabulary to every built-in read
 * surface without coupling package authors to command-specific option names.
 */
import {
  READ_OUTPUT_DIMENSION_FLAGS,
  READ_OUTPUT_COMPOSITION_FLAGS,
  PM_READ_OUTPUT_SURFACES,
} from "./read-output/options.js";
import { resolvePmHistoryOperation } from "./cli-contracts/command-aliases.js";
import { hasActiveResultReplacingHooks } from "../core/extensions/index.js";
import { isNativeExtensionOutputCommand } from "../core/extensions/read-output-contract.js";
import { resolveFilesActionRoute } from "./runtime/files-route.js";
import { carriesBudgetReceipt, declaredCursorValue, declaresReadOnlyCommand, isActiveImportExportCommand, nativeHandlerRuns, readOutputPageIsNative, resolveDeclaredContinuation, resolveExtensionCommandOwner, resolveExtensionOutputCommand, runsCustomExtensionPath, type DeclaredContinuation } from "./read-output/extension.js";
import {
  BEHAVIOR_PRESERVING_MIGRATION_HINTS,
  LEGACY_FLAGS_BY_COMMAND,
  VALUE_BEARING_INCLUDE_ALIASES,
  dispatchedReadOptions,
  flagSelector,
  optionKey,
  readOutputIncludeModeOptionsForSurface,
  resolveNativeReadOutputSurface,
} from "./read-output/surfaces.js";
import { EXIT_CODE } from "../core/shared/constants.js";
import { PmCliError } from "../core/shared/errors.js";
import {
  compactReadOutputToBudget,
  estimateReadOutputTokens,
  readOutputMeasurementFormat,
  projectReadOutputItemToBrief,
  preserveReadOutputRowContract,
  mirrorReadOutputReceiptEstimate,
  resolveReadOutputPassHooks,
  resolveReadOutputRecoveryBudget,
  updateReadOutputReceiptEstimate,
  withRowSizes,
  type PmReadOutputRecoveryBudget,
} from "./read-output-budget.js";
export { resolveReadOutputRecoveryBudget } from "./read-output-budget.js";
export type {
  PmReadOutputRecoveryBudget,
  PmReadOutputRecoveryBudgetInput,
} from "./read-output-budget.js";
import { resolvePmCommandOutputBudget } from "./cli-contracts/agent-output-contracts.js";
import {
  boundReadOutputRows,
  countReadOutputRows,
  mapReadOutputRows,
  readOutputBudgetCollections,
  type PmReadOutputRowCollection,
  readOutputContinuationRowCollections,
  readOutputContinuationRowPaths,
  readOutputRowPaths,
  readOutputRowCollections,
  reconcileReadRowContract,
  refreshReadOutputDeliveredCounts,
} from "./read-output-rows.js";
import {
  applyReadOutputContinuation,
  decodeReadOutputContinuationCursor,
  encodeReadOutputContinuationCursor,
  prioritizeAssuranceAssertions,
  readOutputCollectionFingerprint,
  refreshReadOutputDeliveredRowCounters,
} from "./read-output/continuation.js";
import {
  PM_READ_OUTPUT_TAIL_RETENTION_POLICIES,
  readOutputRetainsTail,
} from "./read-output/tail-retention.js";
export {
  decodeReadOutputContinuationCursor,
  encodeReadOutputContinuationCursor,
  PM_READ_OUTPUT_CONTINUATION_FINGERPRINT_POLICIES,
  readOutputCollectionFingerprint,
} from "./read-output/continuation.js";
export {
  PM_READ_OUTPUT_TAIL_RETENTION_POLICIES,
  readOutputRetainsTail,
} from "./read-output/tail-retention.js";
export type { PmReadOutputContinuationFingerprintPolicy } from "./read-output/continuation.js";
export type {
  PmReadOutputDeliveredRowCounter,
  PmReadOutputTailRetentionPolicy,
} from "./read-output/tail-retention.js";
import {
  applyReadOutputSessionReferences,
  attachReadOutputSessionReceipt,
  parseReadOutputSession,
  readOutputSessionRemainingTokens,
  type PmReadOutputSessionReceipt,
  type PmReadOutputSessionState,
} from "./read-output-session.js";
import { decodeQueryCursorEnvelope, encodeQueryCursor } from "./pagination.js";
import type { PmReadOutputProducerContinuation } from "./context-intent-contracts.js";
import type { PmReadOutputSessionResult } from "./read-output/session-result.js";
import type { OutputOmissionReceipt } from "./output-projection.js";
export type { PmReadOutputSessionResult } from "./read-output/session-result.js";
export type { PmReadOutputProducerContinuation } from "./context-intent-contracts.js";
import {
  CLI_HANDLER_READ_OPTIONS,
  READ_CALLED_BY_PROGRAM,
  READ_OUTPUT_INVOCATION_PROVENANCE,
  READ_OUTPUT_PAGE_REPLACED_BY_EXTENSION,
  readOutputProducerCursorSource,
  type PmReadOutputInvocationProvenance,
} from "./read-output/provenance.js";

/** Stable output dimensions shared by every read surface. */
export const PM_READ_OUTPUT_DIMENSIONS = [
  "include",
  "amount",
  "cost",
  "encoding",
] as const;

/** One member of the universal read-output dimension set. */
export type PmReadOutputDimension = (typeof PM_READ_OUTPUT_DIMENSIONS)[number];

export { PM_READ_OUTPUT_SURFACES } from "./read-output/options.js";

/** Native or package read identity supported by the universal output contract. */
export type PmReadOutputSurface = (typeof PM_READ_OUTPUT_SURFACES)[number] | `extension:${string}`;

/** Canonical output controls accepted by every built-in read action. */
export interface PmReadOutputOptions {
  /** Comma-separated fields or sections retained in the result. */
  outputInclude?: string | string[];
  /** Maximum rows retained, or `unbounded` to disable the shared row ceiling. */
  outputLimit?: string | number | "unbounded";
  /** Maximum estimated result tokens, or `unbounded` to disable the default ceiling. */
  outputBudget?: string | number | "unbounded";
  /** Requested static renderer encoding; streaming remains a command behavior. */
  outputFormat?: "json" | "toon";
  /** Caller-carried cross-call budget and served-fact state. */
  outputSession?: string | PmReadOutputSessionState;
  /** Opaque continuation returned after a budget-compacted declared row path. */
  outputCursor?: string;
  /** Include row selector and encoding discovery metadata. */
  outputRowContract?: boolean;
}

/** Compatibility spelling retained for a command-specific output control. */
export interface PmReadOutputLegacyAlias {
  /** Historical CLI spelling. */
  flag: string;
  /** Strength of the migration promise carried by this alias. */
  semantics?: "replacement" | "behavior_preserving";
  /** One-line migration instruction for agents and help generators. */
  migration_hint: string;
  /** Compatibility aliases are accepted but omitted from the canonical vocabulary. */
  visibility: "hidden_alias";
}

/** Contract for one output dimension on one read surface. */
export interface PmReadOutputDimensionContract {
  /** Stable dimension name. */
  dimension: PmReadOutputDimension;
  /** Canonical cross-command CLI option. */
  canonical_option: string;
  /** Whether the dimension has executable behavior on this surface. */
  applicable: boolean;
  /** Explanation used only when the dimension cannot apply. */
  inapplicable_reason: string | null;
  /** Historical command-local options mapped into this dimension. */
  legacy_aliases: PmReadOutputLegacyAlias[];
}

/** Complete four-dimension contract for one read surface. */
export interface PmReadOutputSurfaceContract {
  /** Canonical command root. */
  command: PmReadOutputSurface;
  /** Identical dimension keys shared by every read surface. */
  dimensions: Record<PmReadOutputDimension, PmReadOutputDimensionContract>;
  /** Deterministic precedence from strongest caller declaration to fallback. */
  precedence: readonly ["canonical", "legacy", "intent", "default"];
  /**
   * Stable policy used before budget compaction selects retained rows:
   * `ordered_suffix` surfaces keep their newest (last) rows and page backwards.
   */
  budget_retention_policy: "ordered_prefix" | "ordered_suffix" | "verdict_priority";
  /** Exact command-local whole-result modes accepted by `outputInclude`. */
  projection_modes?: readonly string[];
}

/** Source that selected an effective output dimension. */
export type PmReadOutputDimensionSource =
  | "canonical"
  | "legacy"
  | "intent"
  | "default";

/** Resolved value and provenance for one dimension. */
export interface PmResolvedReadOutputDimension<T> {
  /** Effective value after precedence resolution. */
  value: T;
  /** Layer that supplied the effective value. */
  source: PmReadOutputDimensionSource;
}

/** Fully resolved output controls for one invocation. */
export interface PmResolvedReadOutputDimensions {
  /** Canonical read surface. */
  command: PmReadOutputSurface;
  /** Requested field or section selectors. */
  include?: PmResolvedReadOutputDimension<string[]>;
  /** Requested row ceiling. */
  amount?: PmResolvedReadOutputDimension<number | "unbounded">;
  /** Requested estimated-token ceiling or explicit opt-out. */
  cost?: PmResolvedReadOutputDimension<number | "unbounded">;
  /** Requested static encoding or a retained legacy streaming behavior. */
  encoding?: PmResolvedReadOutputDimension<"json" | "toon" | "stream">;
  /** Canonical CLI options observed on the invocation. */
  canonical_options_used?: string[];
  /** Compatibility flags observed on the invocation. */
  legacy_aliases_used: string[];
  /** One-line migration instructions for observed compatibility flags. */
  migration_hints: string[];
  /** Deterministic precedence applied to every dimension. */
  precedence: readonly ["canonical", "legacy", "intent", "default"];
}

/** Machine-readable proof of output dimensions applied to one read. */
export interface PmReadOutputReceipt {
  /** Contract format version. */
  contract_version: 1;
  /** Canonical read surface. */
  command: PmReadOutputSurface;
  /** Dimensions explicitly or compatibly requested by the invocation. */
  requested_dimensions: PmReadOutputDimension[];
  /** Layer supplying a default ceiling or the context compatibility ceiling. */
  budget_source?: "default" | "legacy";
  /** Applied default or context compatibility ceiling; canonical/session budgets already disclose their value. */
  budget_tokens?: number;
  /** Deterministic precedence used during resolution. */
  precedence: readonly ["canonical", "legacy", "intent", "default"];
  /** Canonical CLI options observed on the invocation. */
  canonical_options_used?: string[];
  /** Compatibility options observed on the invocation. */
  legacy_aliases_used: string[];
  /** One-line migration instructions for compatibility options. */
  migration_hints: string[];
  /** Deterministic UTF-8 byte token estimate of the result and receipt in the selected JSON or TOON rendering; SDK calls without a format use compact JSON. */
  estimated_tokens: number;
  /** Whether the final result fits the requested cost ceiling. */
  within_budget: boolean;
  /** Whether long string values were shortened while satisfying the cost ceiling. */
  strings_compacted: boolean;
  /** Whether row collections were reduced while satisfying the cost ceiling. */
  rows_compacted: boolean;
  /** Declared or nested collection paths reduced by budget degradation. */
  compacted_row_paths?: string[];
  /** Whether the requested cost ceiling forced the useful result to be omitted. */
  result_omitted: boolean;
  /** Estimated tokens in the useful result immediately before whole-result omission. */
  omitted_result_estimated_tokens?: number;
  /** Detail depth selected before destructive string or row compaction. */
  applied_depth?: "brief";
  /** Binding constraint that selected the smaller detail projection. */
  degradation_reason?: "output_budget_reached";
}

/** Machine-readable explanation of budget-driven row degradation. */
export interface PmReadOutputTruncationDisclosure {
  /** Stable reason for dropping rows. */
  reason: "output_budget_reached";
  /** Layer that supplied the binding ceiling. */
  budget_source: PmReadOutputDimensionSource | "session";
  /** Binding estimated-token ceiling. */
  budget_tokens: number;
  /** Explicit dimensions whose unbounded request was overridden by the ceiling. */
  overridden_dimensions: PmReadOutputDimension[];
  /** Declared or nested collection paths reduced by budget degradation. */
  compacted_row_paths: string[];
  /** Whether next_cursor was moved back to the last row that survived compaction. */
  continuation_cursor_rebased: boolean;
  /** Whether at least one declared row collection can be resumed within the budget. */
  continuation_available: boolean;
  /** Maximum next-page useful-result budget relative to the current budget. */
  recovery_budget_multiplier: number | null;
  /** Bounded continuation instructions for every compacted declared row path. */
  continuations: PmReadOutputContinuation[];
  /** Retry guidance, or `recovery` to require the adjacent cursor and transport bindings. */
  restore_with: string;
  /** Transport-specific machine recovery options. */
  recovery:
    | {
        /** Opaque value supplied through each declared transport binding. */
        cursor: string;
        /** CLI option accepting cursor. */
        cli: "--output-cursor";
        /** SDK option field accepting cursor. */
        sdk: "outputCursor";
        /** MCP input field accepting cursor. */
        mcp: "outputCursor";
      }
    | {
        cli: string;
        /**
         * The budget to retry with. `outputLimit` is present when an output
         * limit on the same read cut rows the page cannot continue: replaying
         * the budget alone would cut them again, so the reissue carries both.
         */
        sdk: { outputBudget: number | "unbounded"; outputLimit?: number };
        mcp: { outputBudget: number | "unbounded"; outputLimit?: number };
      };
}

/** One resumable declared-row collection withheld by budget compaction. */
export interface PmReadOutputContinuation {
  /** Dot-delimited declared row path being resumed. */
  path: string;
  /** Opaque cursor accepted by CLI, SDK, and MCP outputCursor inputs. */
  cursor: string;
  /** Rows retained from this path in the current response. */
  retained_rows: number;
  /** Rows remaining after the current response. */
  remaining_rows: number;
  /** Total rows in the stable collection snapshot. */
  total_rows: number;
}

/** Versioned, command-bound cursor payload for one stable declared row collection. */
export interface PmReadOutputCursorEnvelope {
  /** Serialized cursor format version. */
  version: 1;
  /** Canonical read surface that produced the cursor. */
  command: PmReadOutputSurface;
  /** Dot-delimited declared row path being continued. */
  path: string;
  /**
   * Forward: zero-based index of the first withheld row. Backward: number of
   * older rows still withheld, so the next page ends just before this index.
   */
  offset: number;
  /** Stable pre-projection denominator for the row collection. */
  total_rows: number;
  /** Stable identity fingerprint used to refuse stale continuation. */
  fingerprint: string;
  /** `backward` for a newest-tail collection whose next page holds older rows; absent means forward. */
  direction?: "backward";
}

/** Result returned when the requested cost ceiling cannot fit useful content. */
export interface PmReadOutputBudgetExceeded {
  /** Stable omission marker and recovery instruction. */
  output_budget_exceeded: {
    /** Confirms that the useful result was deliberately omitted. */
    omitted_result: true;
    /** Stable reason for machine-readable recovery. */
    reason: "requested_budget_infeasible";
    /** Human- and agent-readable recovery instruction. */
    restore_with: string;
    /** Transport-specific machine recovery options. */
    recovery: { outputBudget: "unbounded" };
  };
  /** Exact receipt for the bounded omission envelope. */
  read_output: PmReadOutputReceipt;
}

/** Shared receipts on finalized first-page reads; raw query builders may not have attached them yet. */
export interface PmReadOutputMetadata {
  /** Field groups withheld by the active projection and how to restore them. */
  omission_receipt: OutputOmissionReceipt;
  /** Optional accounting when output shaping or a default ceiling requires a receipt. */
  read_output?: PmReadOutputReceipt;
  /** Optional caller-carried session accounting. */
  read_session?: PmReadOutputSessionReceipt;
  /** Optional recovery when a budget withholds rows. */
  output_budget_truncation?: PmReadOutputTruncationDisclosure;
  /** How a cut page continues: pass `next_cursor` as `after` for a producer cursor and as `outputCursor` for an output cursor. */
  continuation_kind?: "producer_cursor" | "output_cursor" | "none";
}

type ReadOutputEnvelope<Result> =
  | (Result & Partial<PmReadOutputMetadata>)
  | (PmReadOutputBudgetExceeded & {
      read_session?: PmReadOutputSessionReceipt;
    });

/** Read result admitting session reference rows and a discriminated budget omission. */
export type PmReadOutputResult<Result> = ReadOutputEnvelope<Result | PmReadOutputSessionResult<Result>>;

/**
 * Row ceiling an explicit output limit applied to a page.
 *
 * When the cut page carries no cursor that continues with the first withheld
 * row, `restore_with` is `"recovery"` and `recovery` names the reissue with an
 * output limit no collection of the page exceeds. It lifts only this limit: an
 * output budget on the same read still applies and discloses its own
 * truncation (pm-xrd38g).
 */
export interface PmReadOutputAppliedBound {
  /** The page was cut by an explicit output limit. */
  kind: "output_limit";
  /** Output limits apply only when a caller asks for them. */
  source: "explicit";
  /** Rows kept from each declared collection. */
  value: number;
  /**
   * Present when no cursor continues the cut page; the reissue is in
   * `recovery`. Absent too where no reissue is known to return the same rows:
   * `deps`, a bounded context-intent pass, a first `activity` page, whose
   * window a fresh clock would move, `context` and `next`, whose serving
   * ranks their next run, `health`, `graph`, `validate`, `assurance` and
   * `stats`, which can write as they read, and a page extension code
   * produced or reshaped.
   */
  restore_with?: "recovery";
  /** The same read with an output limit no collection of the page exceeds; a budget still applies. */
  recovery?: {
    cli: string;
    sdk: { outputLimit: number };
    mcp: { outputLimit: number };
  };
}

/**
 * Admit the output-limit receipt: a cut replaces the producer's own applied
 * bound, so a declared one widens to the union and keeps its optionality.
 */
type WithOutputLimitBound<Result> = Result extends unknown
  ? WithReplacedOutputLimitReceipts<Result> &
      ("applied_bound" extends keyof Result ? unknown : { applied_bound?: PmReadOutputAppliedBound })
  : never;

/** The receipts a cut may rewrite on a result that declares them. */
type OutputLimitRewrittenKey = "applied_bound" | "output_budget_truncation" | "continuation_kind";

/**
 * A cut replaces a producer's own applied bound and retires an inherited
 * budget continuation, rewriting its recovery and continuation kind, so each
 * declared receipt widens to what the cut writes. A string index signature
 * declares them too (Codex review rounds 6 and 7 of PR #1869), including a
 * receipt it alone supplies: a key widens by every receipt whose name it
 * admits (CodeRabbit review of PR #1869).
 */
type WithReplacedOutputLimitReceipts<Result> = [Extract<OutputLimitRewrittenKey, keyof Result>] extends [never]
  ? Result
  : { [Key in keyof Result]: Result[Key] | OutputLimitReceiptRewrite<Result[Key], Key> };

/** What a cut may write under a key, for each receipt whose name the key admits. */
type OutputLimitReceiptRewrite<Value, Key> =
  | ("applied_bound" extends Key ? PmReadOutputAppliedBound : never)
  | BudgetReceiptRewrite<Value, Key>;

/**
 * What a budget, with or without an output limit, may write under a key: a
 * continuation kind, and a truncation receipt whose recovery it re-derives
 * (Codex review rounds 13 and 14 of PR #1869). It rewrites only a truncation
 * receipt that is a record, so a declaration that cannot hold one (null)
 * keeps its own type (pm-y31m3j).
 */
type BudgetReceiptRewrite<Value, Key> =
  | ("output_budget_truncation" extends Key
      ? [Extract<Value, object>] extends [never]
        ? never
        : PmReadOutputTruncationDisclosure
      : never)
  | ("continuation_kind" extends Key ? "producer_cursor" | "output_cursor" | "none" : never);

/** The output limit a caller may pass, in either spelling the runtime reads (`outputLimit ?? output_limit`). */
type OutputLimitOption<Options> =
  | ("outputLimit" extends keyof Options ? Options["outputLimit"] : never)
  | ("output_limit" extends keyof Options ? Options["output_limit"] : never);

/** Whether a type is `any`, which every conditional would otherwise read as its narrowest case (CodeRabbit review of PR #1869). */
type IsAny<Value> = 0 extends 1 & Value ? true : false;

/** Whether options may carry an output limit that cuts rows: a literal `"unbounded"` one never does (CodeRabbit review of PR #1869). */
type MayCarryOutputLimit<Options> =
  IsAny<OutputLimitOption<Options>> extends true
    ? true
    : [OutputLimitOption<Options>] extends [never]
      ? false
      : [OutputLimitOption<Options>] extends ["unbounded" | undefined]
        ? false
        : true;

/**
 * A key's value where every options value carries it. One that may leave it
 * out, being optional or admitted only by an index signature, adds `undefined`
 * (Codex review round 30 of PR #1869).
 */
type CarriedOption<Options, Key extends string> = Key extends keyof Options
  ? Options extends Readonly<Record<Key, unknown>>
    ? Options[Key]
    : Options[Key] | undefined
  : never;

/**
 * The output budget or session a caller may pass, in either spelling the
 * helper reads. A session key, like a budget key, binds only where every
 * options value carries it (Codex review round 42 of PR #1869).
 */
type OutputBudgetOption<Options> =
  | CarriedOption<Options, "outputBudget">
  | CarriedOption<Options, "output_budget">
  | CarriedOption<Options, "outputSession">
  | CarriedOption<Options, "output_session">;

/** Whether every budget the options can carry is `"unbounded"`; none given means the default budget binds. */
type OutputBudgetAlwaysUnbounded<Options> =
  IsAny<OutputBudgetOption<Options>> extends true
    ? false
    : [OutputBudgetOption<Options>] extends [never]
      ? false
      : [OutputBudgetOption<Options>] extends ["unbounded"]
        ? true
        : false;

/**
 * Whether a page may lose or replace its producer cursor: an output limit may
 * cut it, and any budget but `"unbounded"` (the default included) may compact
 * it (pm-xrd38g).
 */
type MayWithholdCursor<Options> = MayCarryOutputLimit<Options> extends true
  ? true
  : OutputBudgetAlwaysUnbounded<Options> extends true
    ? false
    : true;

/** Expose the output-limit receipt only when a caller may have requested one. */
type OutputLimitResultFor<Result, Options> = MayCarryOutputLimit<Options> extends true
  ? WithOutputLimitBound<Result>
  : Result;

/** Preserve first-page results while admitting sparse pages for a possible producer cursor. */
type ProducerResultFor<Result, Options> = OutputLimitResultFor<
  "after" extends keyof Options
    ? [Options["after"]] extends [undefined]
      ? Result
      : Result | PmReadOutputProducerContinuation<Result>
    : Result,
  Options
>;

/** Distribute over option variants so every possible budget omission and sparse page remains visible. */
export type PmReadOutputResultFor<Result, Options> = Options extends unknown
  ? [("outputSession" | "output_session") & keyof Options] extends [never]
    ? [("outputBudget" | "output_budget" | "outputCursor" | "output_cursor") & keyof Options] extends [never]
      ? ProducerResultFor<Result, Options>
      : ReadOutputEnvelope<ProducerResultFor<Result, Options>>
    : IsSessionUnset<ReadOutputSessionOption<Options>> extends true
      ? ReadOutputEnvelope<ProducerResultFor<Result, Options>>
      : PmReadOutputResult<ProducerResultFor<Result, Options>>
  : never;

/** Whether a read certainly carries no session: a value nothing is known about can be one. */
type IsSessionUnset<Session> = IsAny<Session> extends true ? false : [Session] extends [undefined] ? true : false;

/** Infer possible session values from either spelling a read accepts. */
type ReadOutputSessionOption<Options> =
  | ("outputSession" extends keyof Options ? Options["outputSession"] : never)
  | ("output_session" extends keyof Options ? Options["output_session"] : never);

/** Keep universal budget omissions while adding references only for possible sessions. */
export type ReadOutputResultForSession<Result, Options> = Options extends unknown
  ? PmReadOutputResultFor<
      OutputLimitResultFor<OutputLimitedCursor<Result, Options>, Options>,
      { outputSession: ReadOutputSessionOption<Options> }
    >
  : never;

/**
 * Admit a withheld or replaced cursor on a page an output limit may cut or a
 * budget may compact: `list` reports a withheld cursor as `null` and other
 * commands omit it, and a budget may substitute its own output cursor
 * (pm-xrd38g). Typed client reads declare their commands' own spelling
 * already; this covers a caller's own result type. An index signature that
 * admits `next_cursor` widens the same way, so an indexed read sees the
 * withheld cursor, null or omitted (Codex review rounds 12 and 13 of PR
 * #1869). A declared `continuation_kind` or truncation receipt widens to
 * what a budget may write, with or without an output limit (rounds 13-14).
 * A declared `next_after`, `aggregate`'s producer cursor, admits the `null` a
 * cut writes over it (round 47).
 */
type OutputLimitedCursor<Result, Options> = MayWithholdCursor<Options> extends true
  ? Result extends unknown
    ? [Extract<BudgetRewrittenKey, keyof Result>] extends [never]
      ? Result
      : WithBudgetRewrittenKeys<Result> &
          ("next_cursor" extends keyof Result ? { next_cursor?: Result["next_cursor"] | string | null } : unknown)
    : never
  : Result;

/** The keys a bounded read may rewrite on any page: its cursors and the receipts beside them. */
type BudgetRewrittenKey = "next_cursor" | "next_after" | "continuation_kind" | "output_budget_truncation";

/** Every key but the named cursor, each widened by what a bounded read may write under it. */
type WithBudgetRewrittenKeys<Result> = {
  [Key in keyof Result as Key extends "next_cursor" ? never : Key]:
    | Result[Key]
    | ("next_cursor" extends Key ? string | null | undefined : never)
    | ("next_after" extends Key ? null : never)
    | BudgetReceiptRewrite<Result[Key], Key>;
};

const READ_OUTPUT_PRECEDENCE = [
  "canonical",
  "legacy",
  "intent",
  "default",
] as const;

const CANONICAL_OPTIONS: Record<PmReadOutputDimension, string> =
  READ_OUTPUT_DIMENSION_FLAGS;

type PmReadOutputOptionsWithProvenance = Record<string, unknown> & {
  [READ_OUTPUT_INVOCATION_PROVENANCE]?: PmReadOutputInvocationProvenance;
};

/** Canonical CLI flags that opt a read invocation into universal output shaping. */
export const PM_READ_OUTPUT_OPTION_FLAGS: readonly string[] = Object.freeze(
  PM_READ_OUTPUT_DIMENSIONS.map((dimension) => CANONICAL_OPTIONS[dimension]),
);

/** Canonical control that composes the four per-call dimensions across reads. */
export const PM_READ_OUTPUT_COMPOSITION_OPTION_FLAGS =
  READ_OUTPUT_COMPOSITION_FLAGS;

/** Describe a canonical replacement or preserve the distinct behavior of a legacy flag. */
function migrationHint(flag: string, dimension: PmReadOutputDimension): string {
  const behaviorHint = BEHAVIOR_PRESERVING_MIGRATION_HINTS[flag];
  if (behaviorHint !== undefined) return behaviorHint;
  const suffix =
    dimension === "include"
      ? VALUE_BEARING_INCLUDE_ALIASES.has(flag)
        ? "<csv>"
        : flagSelector(flag)
      : dimension === "amount"
        ? "<n>"
        : dimension === "cost"
          ? "<tokens>"
          : "<toon|json>";
  return `${flag} is a compatibility alias; prefer ${CANONICAL_OPTIONS[dimension]} ${suffix}.`;
}

/** Freeze one surface's shared dimensions, legacy migration hints, and retention policy. */
function buildSurfaceContract(
  command: PmReadOutputSurface,
): PmReadOutputSurfaceContract {
  const legacy = LEGACY_FLAGS_BY_COMMAND[command] ?? {};
  const dimensions = Object.freeze(
    Object.fromEntries(
      PM_READ_OUTPUT_DIMENSIONS.map((dimension) => [
        dimension,
        Object.freeze({
          dimension,
          canonical_option: CANONICAL_OPTIONS[dimension],
          applicable: true,
          inapplicable_reason: null,
          legacy_aliases: Object.freeze(
            (legacy[dimension] ?? []).map((flag) =>
              Object.freeze({
                flag,
                semantics:
                  BEHAVIOR_PRESERVING_MIGRATION_HINTS[flag] === undefined
                    ? ("replacement" as const)
                    : ("behavior_preserving" as const),
                migration_hint: migrationHint(flag, dimension),
                visibility: "hidden_alias" as const,
              }),
            ),
          ) as PmReadOutputLegacyAlias[],
        }),
      ]),
    ),
  ) as Record<PmReadOutputDimension, PmReadOutputDimensionContract>;
  return Object.freeze({
    command,
    dimensions,
    precedence: READ_OUTPUT_PRECEDENCE,
    budget_retention_policy:
      command === "assurance"
        ? "verdict_priority"
        : Object.hasOwn(PM_READ_OUTPUT_TAIL_RETENTION_POLICIES, command)
          ? "ordered_suffix"
          : "ordered_prefix",
    projection_modes: Object.freeze([
      ...readOutputIncludeModeOptionsForSurface(command).keys(),
    ]),
  });
}

/** Universal output contract for every built-in read surface. */
export const PM_READ_OUTPUT_SURFACE_CONTRACTS: readonly PmReadOutputSurfaceContract[] =
  Object.freeze(PM_READ_OUTPUT_SURFACES.map(buildSurfaceContract));

const SURFACE_CONTRACT_BY_COMMAND = new Map(
  PM_READ_OUTPUT_SURFACE_CONTRACTS.map((contract) => [
    contract.command,
    contract,
  ]),
);

/** Resolve a command or list/context alias to its canonical read-output surface. */
export function resolveReadOutputSurface(
  command: string,
  options: Record<string, unknown> = {},
): PmReadOutputSurface | undefined {
  const normalizedCommand = resolvePmHistoryOperation(
    command.trim().toLowerCase(),
  );
  const extension = resolveExtensionOutputCommand(normalizedCommand);
  if (extension !== undefined) return extension.read_output === undefined ? undefined : `extension:${extension.command}`;
  if (runsCustomExtensionPath(normalizedCommand, options)) return undefined;
  return resolveNativeReadOutputSurface(normalizedCommand, options);
}

const CANONICAL_OPTION_KEYS = [
  "outputInclude",
  "output_include",
  "outputLimit",
  "output_limit",
  "outputBudget",
  "output_budget",
  "outputFormat",
  "output_format",
  "outputSession",
  "output_session",
  "outputCursor",
  "output_cursor",
  "outputRowContract",
  "output_row_contract",
] as const;

/** Read surfaces whose command also mutates when given one of its mutation options. */
type HybridReadOutputSurface = "comments" | "notes" | "learnings" | "files" | "docs" | "package-catalog" | "package-manage";

const HYBRID_READ_MUTATION_KEYS: Readonly<
  Record<HybridReadOutputSurface, readonly string[]>
> = {
  // Text aliases are listed too, so the guard holds even for a caller whose
  // argv was not canonicalized to --add before parsing.
  comments: ["add", "body", "comment", "text", "stdin", "file", "edit", "delete"],
  notes: ["add", "note", "text", "addJson", "stdin", "file", "edit", "delete"],
  learnings: ["add", "learning", "text", "stdin", "file", "edit", "delete"],
  files: ["add", "addGlob", "remove", "migrate", "apply", "note"],
  docs: ["add", "addGlob", "remove", "migrate", "note"],
  "package-catalog": [
    "activate",
    "adopt",
    "adoptAll",
    "deactivate",
    "doctor",
    "init",
    "install",
    "manage",
    "migrate",
    "reload",
    "scaffold",
    "uninstall",
  ],
  // Adoption writes managed state before the result exists to shape (pm-bmov36).
  "package-manage": ["fixManagedState"],
};

/**
 * The mutation options a call to a hybrid read surface carries, which make the
 * call write instead of read. Admission refuses universal output controls
 * beside any of them, and finalization never pages such a call as a read (a
 * cursor from it could only be replayed with the option admission refuses), so
 * both read this one predicate (pm-bmov36). Empty for a plain read and for
 * every surface that never writes; an empty list value is a read, as the
 * linked-artifact handlers treat it, and a lifecycle flag writes only when it
 * is literally `true`, as the package handler selects it.
 */
export function hybridReadMutationOptions(surface: string, options: Record<string, unknown>): string[] {
  if (!Object.hasOwn(HYBRID_READ_MUTATION_KEYS, surface)) return [];
  if (surface === "files") return filesMutationOptions(options);
  if (ANNOTATION_SURFACES.has(surface)) {
    return NATIVE_ANNOTATION_MUTATION_KEYS[surface as keyof typeof NATIVE_ANNOTATION_MUTATION_KEYS].filter((key) => (ANNOTATION_TYPED_SOURCES[key] ?? requestsMutation)(options[key]));
  }
  // The package handler selects a lifecycle flag only when it is literally true; docs is a linked-artifact handler.
  const requests = LIFECYCLE_FLAG_SURFACES.has(surface) ? (value: unknown) => value === true : requestsLinkedArtifactMutation;
  return HYBRID_READ_MUTATION_KEYS[surface as HybridReadOutputSurface].filter((key) => requests(options[key]));
}

/**
 * The mutation options the native annotation handlers read, after their own
 * source resolution: the SDK handlers read `add` (input normalization folds
 * `text` into it), `stdin`, `file`, `edit` and `delete`, and notes also
 * `addJson`; the CLI handlers resolve their text aliases into the same `add`,
 * which the CLI read view does too ({@link CLI_ANNOTATION_TEXT_ALIASES}). An
 * alias neither reads (`learning`, or `body` on an SDK call) never counts for
 * a native handler; an extension handler is still judged by every alias it
 * receives (Codex review round 28 of PR #1815).
 */
const NATIVE_ANNOTATION_MUTATION_KEYS: Readonly<Record<"comments" | "notes" | "learnings", readonly string[]>> = {
  comments: ["add", "text", "stdin", "file", "edit", "delete"],
  notes: ["add", "text", "addJson", "stdin", "file", "edit", "delete"],
  learnings: ["add", "text", "stdin", "file", "edit", "delete"],
};

/**
 * The mutation options a call carries as the handler that runs it reads them.
 * The branch and type rules {@link hybridReadMutationOptions} applies (a lookup
 * writes nothing, only discovery consumes `apply`, `stdin` counts only when
 * literally true, a lifecycle flag only when literally `true`) describe the
 * native handlers. An extension handler that inherits a native read surface
 * reads its options its own way, so every mutation option it receives that asks
 * for a write counts (Codex review round 24 of PR #1815). Admission and
 * finalization both call this, so they judge one call alike.
 */
export function readOutputMutationOptions(surface: string, options: Record<string, unknown>, nativeHandler: boolean): string[] {
  if (nativeHandler) return hybridReadMutationOptions(surface, options);
  if (!Object.hasOwn(HYBRID_READ_MUTATION_KEYS, surface)) return [];
  return HYBRID_READ_MUTATION_KEYS[surface as HybridReadOutputSurface].filter((key) => requestsMutation(options[key]));
}

/** The linked-artifact surfaces whose native CLI handler reads its path lists through {@link readCliLinkedArtifactList}. */
const LINKED_ARTIFACT_SURFACES: ReadonlySet<string> = new Set(["files", "docs"]);

/** The linked-artifact options the CLI `files` and `docs` handlers read as path lists. */
const CLI_LINKED_ARTIFACT_LIST_KEYS = ["add", "addGlob", "remove", "migrate"] as const;

/**
 * A path list (`--add`, `--add-glob`, `--remove`, `--migrate`) as the CLI
 * `files` and `docs` handlers read it: a list as given, a single string as a
 * one-entry list, anything else as nothing. Those handlers and CLI read-output
 * admission and finalization call this, so a parser preset's `add: null` never
 * counts as a write (Codex review round 26 of PR #1815).
 */
export function readCliLinkedArtifactList(options: Readonly<Record<string, unknown>>, key: string): string[] | undefined {
  const value = options[key];
  if (Array.isArray(value)) return value as string[];
  return typeof value === "string" ? [value] : undefined;
}

/**
 * Linked-artifact sources as the native CLI `files` and `docs` handlers read
 * them: path lists through {@link readCliLinkedArtifactList} and `--note` only
 * as a string (their `readOptionString`). Applied only when the native handler
 * runs; an extension handler keeps presence semantics, and SDK callers keep the
 * SDK's own rules (Codex review round 26 of PR #1815).
 */
function cliNativeLinkedArtifactSources(received: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const note = received.note;
  return {
    ...Object.fromEntries(CLI_LINKED_ARTIFACT_LIST_KEYS.map((key) => [key, readCliLinkedArtifactList(received, key)])),
    note: typeof note === "string" ? note : undefined,
  };
}

/** The annotation text options CLI admission types: every text mutation option of the annotation surfaces. */
const CLI_ANNOTATION_TEXT_KEYS = ["add", "text", "body", "comment", "note", "learning", "addJson", "file"] as const;

/**
 * The text option aliases each native CLI annotation handler reads as its
 * `--add` text, in the order its source resolver passes them to its alias
 * check. The CLI `comments`, `notes` and `learnings` resolvers and CLI
 * read-output admission and finalization read this one table, so an alias a
 * handler never reads (a preset's `learning: null` on `learnings`) never
 * counts as a write (Codex review round 27 of PR #1815).
 */
export const CLI_ANNOTATION_TEXT_ALIASES: Readonly<Record<"comments" | "notes" | "learnings", readonly string[]>> = Object.freeze({
  comments: Object.freeze(["add", "text", "body", "comment"]),
  notes: Object.freeze(["add", "text", "note"]),
  learnings: Object.freeze(["add", "text"]),
});

/** Every text option one native CLI annotation handler reads: its aliases, `--file`, and for notes `--add-json`. */
function cliAnnotationTextSources(surface: keyof typeof CLI_ANNOTATION_TEXT_ALIASES): ReadonlySet<string> {
  return new Set([...CLI_ANNOTATION_TEXT_ALIASES[surface], "file", ...(surface === "notes" ? ["addJson"] : [])]);
}

/** The annotation options the CLI handlers read as one-based entry indexes. */
const CLI_ANNOTATION_INDEX_KEYS = ["edit", "delete"] as const;

/**
 * A text source (`--add` and its aliases, `--add-json`, `--file`) as the CLI
 * `comments`, `notes` and `learnings` handlers read it: a string, or nothing.
 * Their source resolvers and CLI read-output admission and finalization call
 * this, so a value the handler ignores never counts as a write.
 */
export function readCliAnnotationText(options: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = options[key];
  return typeof value === "string" ? value : undefined;
}

/**
 * A one-based entry index (`--edit`, `--delete`) as the CLI `comments`,
 * `notes` and `learnings` handlers read it: a number, or nothing. Their source
 * resolvers and CLI read-output admission and finalization call this, so a
 * parser preset's `edit: null` never counts as a write.
 */
export function readCliAnnotationIndex(options: Readonly<Record<string, unknown>>, key: string): number | undefined {
  const value = options[key];
  return typeof value === "number" ? value : undefined;
}

/**
 * Annotation sources as the native CLI comments, notes and learnings handlers
 * read them, through the same readers their source resolvers call: text
 * sources only as strings and entry indexes only as numbers, so a value the
 * handler ignores (a parser preset's `edit: null`) never counts as a write
 * (Codex review round 25 of PR #1815). An SDK caller's options keep the SDK's
 * own rules. A list value (only an extension-declared list flag produces one)
 * is a value those readers ignore, so it is absent like any other (CodeRabbit
 * review of PR #1815); a text option the surface's handler never reads is
 * absent too (round 27).
 */
function cliNativeAnnotationSources(surface: keyof typeof CLI_ANNOTATION_TEXT_ALIASES, received: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const sources = cliAnnotationTextSources(surface);
  // The handler resolves its text aliases into one add, as its alias check does.
  const aliases = CLI_ANNOTATION_TEXT_ALIASES[surface];
  const add = aliases.map((key) => readCliAnnotationText(received, key)).find((value) => value !== undefined);
  const text = CLI_ANNOTATION_TEXT_KEYS.map((key): [string, unknown] => [key, !sources.has(key) || aliases.includes(key) ? undefined : readCliAnnotationText(received, key)]);
  const index = CLI_ANNOTATION_INDEX_KEYS.map((key): [string, unknown] => [key, readCliAnnotationIndex(received, key)]);
  return { ...Object.fromEntries([...text, ...index]), add };
}

/** Hybrid surfaces whose handlers select a text source by the annotation input rules below. */
const ANNOTATION_SURFACES: ReadonlySet<string> = new Set(["comments", "notes", "learnings"]);

/**
 * Annotation text sources the native comments, notes and learnings handlers
 * select by type, not presence: `stdin` only when literally true and `file`
 * only as a path string. Any other value, a list included, leaves the call a
 * listing, so admission and finalization judge it a read (Codex review round 21
 * of PR #1815). A list comes only from an extension that declared the flag as
 * one, and only an extension handler can read it: that handler is judged by
 * presence (readOutputMutationOptions), never by these rules (CodeRabbit review
 * of PR #1815).
 */
const ANNOTATION_TYPED_SOURCES: Readonly<Record<string, (value: unknown) => boolean>> = {
  stdin: (value) => value === true,
  file: (value) => typeof value === "string",
};

/**
 * The mutation options a `files` call runs, by the branch the handler takes: a
 * lookup writes nothing, discovery writes only for a literal `apply: true`, and
 * the linked-file branch is judged by its keys. The CLI's `files discover`
 * subcommand reaches this with `discover: true` from dispatchedReadOptions.
 */
function filesMutationOptions(options: Record<string, unknown>): string[] {
  const route = resolveFilesActionRoute(options);
  if (route === "lookup") return [];
  if (route === "discover") return options.apply === true ? ["apply"] : [];
  // Only discovery consumes apply; the linked-file branch ignores it.
  return HYBRID_READ_MUTATION_KEYS.files.filter((key) => key !== "apply" && requestsLinkedArtifactMutation(options[key]));
}

/** Hybrid surfaces whose mutation options are lifecycle flags (`fixManagedState`, `install`), read as booleans. */
const LIFECYCLE_FLAG_SURFACES: ReadonlySet<string> = new Set(["package-catalog", "package-manage"]);

/**
 * Whether a mutation option's value asks for a write: anything but unset or
 * `false`. A handler that is not known to ignore a value, an extension handler
 * or a native annotation handler (which reads a defined `add` as its text), is
 * judged by presence, so admission refuses before it runs (Codex review round
 * 39 of PR #1815).
 */
function requestsMutation(value: unknown): boolean {
  return value !== undefined && value !== false;
}

/**
 * Whether a native linked-artifact list option asks for a write. The files and
 * docs handlers (`runLinkedArtifacts`) write only when a parsed list is
 * non-empty, so an empty list (`files --add` with nothing to add) lists.
 */
function requestsLinkedArtifactMutation(value: unknown): boolean {
  return requestsMutation(value) && !(Array.isArray(value) && value.length === 0);
}

/** Detect shaping controls separately from a renderer-only format selection. */
function hasCanonicalReadOutputOptions(
  options: Record<string, unknown>,
): boolean {
  return CANONICAL_OPTION_KEYS.some(
    (key) =>
      key !== "outputFormat" &&
      key !== "output_format" &&
      options[key] !== undefined,
  );
}

const READ_OUTPUT_VALUE_VALIDATORS = [
  {
    keys: ["outputInclude", "output_include"],
    valid: (value: unknown): boolean => stringList(value) !== undefined,
    message:
      "--output-include requires at least one comma-separated field or section.",
  },
  {
    keys: ["outputLimit", "output_limit"],
    valid: (value: unknown): boolean =>
      value === "unbounded" || positiveInteger(value) !== undefined,
    message: "--output-limit must be a positive integer or unbounded.",
  },
  {
    keys: ["outputBudget", "output_budget"],
    valid: (value: unknown): boolean =>
      value === "unbounded" || positiveInteger(value) !== undefined,
    message: "--output-budget must be a positive integer or unbounded.",
  },
  {
    keys: ["outputSession", "output_session"],
    valid: (value: unknown): boolean => {
      parseReadOutputSession(value);
      return true;
    },
    message: "--output-session must be a valid session-state object.",
  },
  {
    keys: ["outputCursor", "output_cursor"],
    valid: (value: unknown): boolean =>
      typeof value === "string" && value.trim().length > 0,
    message: "--output-cursor requires a non-empty continuation cursor.",
  },
] as const;

/** Stable code of the refusal for universal output controls given to a command that is not a read surface (pm-gh1769). */
export const READ_OUTPUT_SURFACE_UNSUPPORTED_CODE = "read_output_surface_unsupported";

/** Stable code of the refusal for a hybrid read-and-mutate command given universal output controls (pm-rrwh2o). */
export const READ_OUTPUT_MUTATION_CONFLICT_CODE = "read_output_mutation_conflict";

/** Universal output controls that shape a read, by flag, with every option key spelling that selects them. */
const READ_OUTPUT_SHAPING_CONTROLS: ReadonlyArray<{ flag: string; keys: readonly string[] }> = [
  { flag: "--output-include", keys: ["outputInclude", "output_include"] },
  { flag: "--output-limit", keys: ["outputLimit", "output_limit"] },
  { flag: "--output-budget", keys: ["outputBudget", "output_budget"] },
  { flag: "--output-session", keys: ["outputSession", "output_session"] },
  { flag: "--output-cursor", keys: ["outputCursor", "output_cursor"] },
  { flag: "--output-row-contract", keys: ["outputRowContract", "output_row_contract"] },
];

/** CLI flags of the universal output controls that shape a read, which a mutation retry must drop. */
export const READ_OUTPUT_SHAPING_CONTROL_FLAGS: readonly string[] = READ_OUTPUT_SHAPING_CONTROLS.map(({ flag }) => flag);

/**
 * Refuse a mutation given universal output controls with a typed code that
 * names the controls to drop, by CLI flag and by the option keys the caller
 * supplied, so CLI, SDK and MCP callers can retry the write without them and
 * read with them in a separate call. The CLI rewrites the retry from the
 * caller's own argv.
 */
function readOutputMutationConflict(
  surface: HybridReadOutputSurface,
  options: Record<string, unknown>,
  mutationOptions: readonly string[],
): PmCliError {
  const present = READ_OUTPUT_SHAPING_CONTROLS.filter(({ keys }) => keys.some((key) => options[key] !== undefined));
  const flags = present.map(({ flag }) => flag);
  const optionKeys = present.flatMap(({ keys }) => keys.filter((key) => options[key] !== undefined));
  const listed = flags.join(", ");
  return new PmCliError(
    `Universal output controls (${listed}) cannot be combined with a ${surface} mutation; nothing was written.`,
    EXIT_CODE.USAGE,
    {
      code: "read_output_mutation_conflict",
      field: flags[0],
      details: {
        surface,
        output_controls: flags,
        output_option_keys: optionKeys,
        mutation_options: [...mutationOptions],
      },
      required: `Retry the ${surface} mutation without ${listed}. To bound or page the result, read it with those controls in a separate call after the write.`,
      why: "Universal output controls shape a read. A mutation returns its own bounded receipt, so the controls have nothing to shape and the write is refused before it runs.",
      examples: [...READ_OUTPUT_MUTATION_RETRY_EXAMPLES[surface]],
    },
  );
}

/** Example write and separate bounded read for each hybrid surface the refusal names. */
const READ_OUTPUT_MUTATION_RETRY_EXAMPLES: Readonly<Record<HybridReadOutputSurface, readonly string[]>> = {
  comments: ['pm comments <id> --add "<text>"', "pm comments <id> --output-limit 5"],
  notes: ['pm notes <id> --add "<text>"', "pm notes <id> --output-limit 5"],
  learnings: ['pm learnings <id> --add "<text>"', "pm learnings <id> --output-limit 5"],
  files: ["pm files <id> --add path=<path>", "pm files <id> --output-limit 5"],
  docs: ["pm docs <id> --add path=<path>", "pm docs <id> --output-limit 5"],
  "package-catalog": ["pm package install <source> --project", "pm package catalog --output-limit 5"],
  "package-manage": ["pm package manage --fix-managed-state --project", "pm package manage --project --output-limit 5"],
};

/** Annotation commands whose second declared positional is the entry text. */
const ANNOTATION_TEXT_COMMANDS: ReadonlySet<string> = new Set(["comments", "notes", "learnings"]);

/**
 * Expose positional annotation text as the `add` mutation key that read-output
 * validation checks, so `pm learnings <id> "text" --output-budget 1` is refused
 * before it writes, as `--add` already is, instead of appending and then
 * failing the output budget. CLI dispatch and the extension test harness both
 * apply it (pm-gh1769), so a package that handles an annotation command sees
 * the native refusal in its tests.
 */
export function annotationPositionalMutationOptions(
  commandPath: string,
  processedArgs: readonly unknown[],
): { add?: string } {
  const text = processedArgs[1];
  // The path resolves as read-output validation resolves it, so a namespaced spelling such as item comments counts (pm-2nwcgg).
  return ANNOTATION_TEXT_COMMANDS.has(resolvePmHistoryOperation(commandPath.trim().toLowerCase())) && typeof text === "string"
    ? { add: text }
    : {};
}

/** The CLI command roots whose handlers read {@link CLI_LIFECYCLE_WRITE_FLAG_SPELLINGS}. */
const CLI_LIFECYCLE_ROOTS: ReadonlySet<string> = new Set(["package", "packages", "extension"]);

/**
 * The option spellings the CLI `package` and `extension` handlers read each
 * lifecycle write flag under; a literal `true` in any of them selects the
 * write. The handlers and {@link cliReadOutputOptions} read this one table.
 */
export const CLI_LIFECYCLE_WRITE_FLAG_SPELLINGS: Readonly<{ fixManagedState: readonly string[]; install: readonly string[] }> = Object.freeze({
  fixManagedState: Object.freeze(["fixManagedState", "fix_managed_state", "fix-managed-state"]),
  install: Object.freeze(["install"]),
});

/** Whether a CLI lifecycle handler selects a write flag: any accepted spelling holding a literal `true`. */
export function readCliLifecycleWriteFlag(options: Readonly<Record<string, unknown>>, flag: keyof typeof CLI_LIFECYCLE_WRITE_FLAG_SPELLINGS): boolean {
  return CLI_LIFECYCLE_WRITE_FLAG_SPELLINGS[flag].some((key) => options[key] === true);
}

/**
 * The option spellings the CLI `package` and `extension` handlers read each
 * aliased lifecycle selector under (`--list` selects explore; `adopt_all` and
 * `adopt-all` select adopt-all); a literal `true` in any of them selects the
 * action. The handlers and {@link cliReadOutputOptions} read this one table, so
 * a lifecycle call is classified by the action its handler runs (Codex review
 * round 31 of PR #1815).
 */
export const CLI_LIFECYCLE_SELECTOR_SPELLINGS: Readonly<{ explore: readonly string[]; adoptAll: readonly string[] }> = Object.freeze({
  explore: Object.freeze(["explore", "list"]),
  adoptAll: Object.freeze(["adoptAll", "adopt_all", "adopt-all"]),
});

/** Whether a CLI lifecycle handler selects an aliased action: any accepted spelling holding a literal `true`. */
export function readCliLifecycleSelector(options: Readonly<Record<string, unknown>>, selector: keyof typeof CLI_LIFECYCLE_SELECTOR_SPELLINGS): boolean {
  return CLI_LIFECYCLE_SELECTOR_SPELLINGS[selector].some((key) => options[key] === true);
}

/**
 * A CLI lifecycle invocation's write flags under their camelCase names. The
 * native handlers select a flag only when one of its spellings holds a literal
 * `true`; an extension handler on the path reads its options its own way, so
 * any spelling that asks for a write counts (Codex review round 24 of PR #1815).
 */
function cliLifecycleWriteFlags(received: Readonly<Record<string, unknown>>, nativeHandler: boolean): { fixManagedState: boolean; install: boolean } {
  const requested = (flag: keyof typeof CLI_LIFECYCLE_WRITE_FLAG_SPELLINGS): boolean =>
    nativeHandler ? readCliLifecycleWriteFlag(received, flag) : CLI_LIFECYCLE_WRITE_FLAG_SPELLINGS[flag].some((key) => requestsMutation(received[key]));
  return { fixManagedState: requested("fixManagedState"), install: requested("install") };
}

/** The universal output controls a CLI invocation types, by the option key Commander delivers them under. */
const CLI_TYPED_OUTPUT_CONTROL_KEYS = [
  "outputInclude",
  "outputLimit",
  "outputBudget",
  "outputFormat",
  "outputSession",
  "outputCursor",
  "outputRowContract",
] as const;

/**
 * The options CLI admission judges: the invocation as its handler reads it
 * ({@link cliReadOutputOptions}), paired with only the output controls the user
 * typed, taken from a snapshot of the parsed global options before any
 * extension override ran. A control an override placed in the command options,
 * in either spelling, is the override's own default, not a read control the
 * caller asked for, so it never turns the caller's write into a refusal (Codex
 * review round 22 of PR #1815).
 */
export function cliReadOutputAdmissionOptions(
  commandPath: string,
  options: Readonly<Record<string, unknown>>,
  positionalArgs: readonly unknown[],
  typedGlobalOptions: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const view = cliReadOutputOptions(commandPath, options, positionalArgs);
  for (const key of CANONICAL_OPTION_KEYS) delete view[key];
  return { ...view, ...Object.fromEntries(CLI_TYPED_OUTPUT_CONTROL_KEYS.map((key) => [key, typedGlobalOptions[key]])) };
}

/**
 * The options a CLI invocation is judged by for read output, as its handler
 * reads them: positional annotation text as `add`
 * ({@link annotationPositionalMutationOptions}), a lifecycle write flag in
 * every spelling the `package`/`extension` handlers accept, and the bare
 * `files` command's linked-file branch, since its handler never reads
 * `discover` or `lookupPath`. The options the CLI recorded as the handler's
 * post-synchronization view replace the caller's own: they keep a key an
 * override omitted (it stays in Commander), and a lifecycle handler reads an
 * ancestor command's value of a flag over the leaf's, as Commander's
 * `optsWithGlobals()` merges them. CLI admission (on the typed invocation and
 * after each parser-override pass) and CLI output finalization both call
 * this, so they judge one invocation alike, including options an extension
 * override supplied.
 */
export function cliReadOutputOptions(commandPath: string, options: Readonly<Record<string, unknown>>, positionalArgs: readonly unknown[]): Record<string, unknown> {
  const operation = resolvePmHistoryOperation(commandPath.trim().toLowerCase());
  // The options the handler reads after Commander synchronization, which is what dispatch runs with (Rule 1).
  const handler: unknown = Reflect.get(options, CLI_HANDLER_READ_OPTIONS);
  const received = { ...options, ...(isRecord(handler) ? handler : {}) };
  const nativeHandler = nativeHandlerRuns(operation, options);
  return {
    ...received,
    ...(CLI_LIFECYCLE_ROOTS.has(operation.split(" ")[0]!) ? cliLifecycleWriteFlags(received, nativeHandler) : {}),
    // The native lifecycle handlers fold their selector aliases (--list is explore) before choosing the action.
    ...(CLI_LIFECYCLE_ROOTS.has(operation.split(" ")[0]!) && nativeHandler
      ? { explore: readCliLifecycleSelector(received, "explore"), adoptAll: readCliLifecycleSelector(received, "adoptAll") }
      : {}),
    // The native lifecycle root handler takes its verb from the positional operand, never from an options.target an
    // override supplies, so the root is classified by that operand, absent included (Codex review round 24 of PR #1815).
    ...(CLI_LIFECYCLE_ROOTS.has(operation) && nativeHandler ? { target: typeof positionalArgs[0] === "string" ? positionalArgs[0] : undefined } : {}),
    // Bare files runs its linked-file branch only in the native handler; an extension handler on the path reads
    // discover and apply its own way, so they stay (Codex review round 22 of PR #1815).
    ...(operation === "files" && nativeHandler ? { discover: undefined, lookupPath: undefined } : {}),
    ...(ANNOTATION_SURFACES.has(operation) && nativeHandler ? cliNativeAnnotationSources(operation as keyof typeof CLI_ANNOTATION_TEXT_ALIASES, received) : {}),
    ...(LINKED_ARTIFACT_SURFACES.has(operation) && nativeHandler ? cliNativeLinkedArtifactSources(received) : {}),
    ...annotationPositionalMutationOptions(commandPath, positionalArgs),
  };
}

/** Where package authors find the `read_output` declaration, as a canonical URL because docs ship in the npm package. */
const READ_OUTPUT_DECLARATION_DOC = "https://github.com/unbraind/pm-cli/blob/main/docs/READ_OUTPUT_CONTRACTS.md";

/**
 * The refusal for universal output controls given to an extension command that
 * declares no `read_output` (GH-1814). The message stays as short as the core
 * refusal; `details` tells the agent the command belongs to a package and tells
 * the package author the one-line remedy, so neither has to guess whether the
 * command really mutates or only lacks its read declaration. An importer's or
 * exporter's command cannot declare `read_output` (registerImporter and
 * registerExporter accept none), so its remedy is to drop the controls or to
 * expose the rows through a separate registerCommand read command (Codex review
 * round 21 of PR #1815).
 */
function undeclaredExtensionReadSurface(
  extension: { command: string; name: string; source_package?: string; action?: string },
  present: readonly string[],
): PmCliError {
  const owner = extension.source_package ?? extension.name;
  const importExport = isActiveImportExportCommand(extension.command);
  const nativeAction = !importExport && extension.action !== undefined && isNativeExtensionOutputCommand(extension.action) ? extension.action : undefined;
  return new PmCliError(
    `Universal output controls apply only to read commands; extension command ${extension.command} (${owner}) declares no read_output.`,
    EXIT_CODE.USAGE,
    {
      code: "read_output_surface_unsupported",
      details: {
        command: extension.command,
        output_option_keys: [...present],
        extension: extension.name,
        extension_package: extension.source_package ?? null,
        declared_read_output: false,
        ...(importExport ? { import_export_command: true } : {}),
        ...(nativeAction === undefined ? {} : { native_action: nativeAction }),
        author_recovery: importExport
          ? `${extension.command} is an importer or exporter command, and registerImporter and registerExporter accept no read_output. To offer its rows to universal output controls, expose them through a separate registerCommand command that declares read_output. See ${READ_OUTPUT_DECLARATION_DOC}.`
          : nativeAction === undefined
            ? `If ${extension.command} only reads, declare read_output on its command registration, for example read_output: { row_keys: ["items"] } naming its row collections (an empty row_keys list declares a singleton result). See ${READ_OUTPUT_DECLARATION_DOC}.`
            : `${extension.command} is bound to the native action ${nativeAction}, and a registration bound to a native action cannot declare read_output. If it only reads, bind it to an action of its own and declare read_output there. See ${READ_OUTPUT_DECLARATION_DOC}.`,
      },
      required: importExport
        ? "Drop the universal output controls: an importer or exporter command cannot declare read_output."
        : nativeAction === undefined
          ? "Drop the universal output controls. If the command only reads, its package must declare read_output on the command registration."
          : "Drop the universal output controls: a command bound to a native action cannot declare read_output. If it only reads, its package must bind it to an action of its own before declaring read_output.",
      why: "Universal output controls shape a read's rows; an extension command becomes a read surface only by declaring read_output, so pm cannot tell a read from a write without it.",
    },
  );
}

/** Reject malformed or mutation-scoped universal output controls before command execution. */
export function validateReadOutputOptions(
  command: string,
  options: Record<string, unknown>,
): void {
  const encoding = options.outputFormat ?? options.output_format;
  if (encoding !== undefined && encoding !== "json" && encoding !== "toon") {
    throw new PmCliError(
      "--output-format must be toon or json.",
      EXIT_CODE.USAGE,
    );
  }
  if (!hasCanonicalReadOutputOptions(options)) return;
  const normalizedCommand = resolveReadOutputSurface(command, options);
  if (!normalizedCommand) {
    const present = CANONICAL_OPTION_KEYS.filter((key) => options[key] !== undefined);
    const extension = resolveExtensionCommandOwner(resolvePmHistoryOperation(command.trim().toLowerCase()));
    if (extension !== undefined) throw undeclaredExtensionReadSurface(extension, present);
    throw new PmCliError(
      `Universal output controls apply only to read commands; ${command || "this command"} is not a read surface.`,
      EXIT_CODE.USAGE,
      {
        code: "read_output_surface_unsupported",
        details: { command: command || null, output_option_keys: present },
        required: "Drop the universal output controls, or run a read command. An extension command accepts them only when it declares read_output.",
        why: "Universal output controls shape a read's rows; a command that is not a read surface has no rows for them to bound, page or project.",
      },
    );
  }
  // A dashed lifecycle alias is guarded with its verb applied, as the dispatched call is.
  const operation = resolvePmHistoryOperation(command.trim().toLowerCase());
  const nativeHandler = nativeHandlerRuns(operation, options);
  const mutationOptions = readOutputMutationOptions(normalizedCommand, dispatchedReadOptions(operation, options, nativeHandler), nativeHandler);
  if (mutationOptions.length > 0) {
    throw readOutputMutationConflict(normalizedCommand as HybridReadOutputSurface, options, mutationOptions);
  }
  for (const validator of READ_OUTPUT_VALUE_VALIDATORS) {
    const value = validator.keys
      .map((key) => options[key])
      .find((entry) => entry !== undefined);
    if (value !== undefined && !validator.valid(value)) {
      throw new PmCliError(validator.message, EXIT_CODE.USAGE);
    }
  }
}

/**
 * Map every canonical `--output-include` token that names a projection mode
 * rather than a row field onto the command-local option that mode already owns.
 *
 * The include dimension folds two kinds of legacy alias into one canonical
 * spelling: value-bearing selectors (`--fields`, `--section`) that name row
 * fields, and mode flags (`--brief`, `--full`, `--summary`, ...) that select a
 * whole declared projection. Only the first kind can be honoured by projecting
 * an already-computed result, so mode tokens have to reach the command itself.
 */
export function readOutputIncludeModeOptions(
  command: string,
): ReadonlyMap<string, string> {
  const surface = resolveReadOutputSurface(command);
  if (!surface) return new Map();
  return readOutputIncludeModeOptionsForSurface(surface);
}

/**
 * Translate canonical projection-mode tokens into the command-local options
 * they alias, so the spelling the migration hints recommend is behaviour
 * identical to the legacy flag it replaces, and return the field selectors that
 * remain for post-execution projection.
 */
export function applyReadOutputIncludeModes(
  command: string,
  includeValue: unknown,
  commandOptions: Record<string, unknown>,
): { selectors: string[]; modes: string[] } {
  const requested = stringList(includeValue) ?? [];
  const modeOptions = readOutputIncludeModeOptions(command);
  const selectors: string[] = [];
  const modes: string[] = [];
  const optionsWithProvenance =
    commandOptions as PmReadOutputOptionsWithProvenance;
  const existingProvenance =
    optionsWithProvenance[READ_OUTPUT_INVOCATION_PROVENANCE];
  const canonicalModes = new Set(
    existingProvenance?.canonical_include_modes ?? [],
  );
  const explicitLegacyAliases = new Set(
    existingProvenance?.explicit_legacy_aliases ?? [],
  );
  for (const token of requested) {
    const option = modeOptions.get(token);
    if (option === undefined) {
      selectors.push(token);
      continue;
    }
    const legacyFlag = `--${token.replaceAll("_", "-")}`;
    if (isRequestedOption(readOption(commandOptions, legacyFlag))) {
      explicitLegacyAliases.add(legacyFlag);
    }
    commandOptions[option] = true;
    modes.push(token);
    canonicalModes.add(token);
  }
  const forwardedGetFieldSelectors =
    resolveReadOutputSurface(command) === "get"
      ? selectors.filter((selector) => selector !== "item")
      : [];
  const forwardedGetFields = forwardedGetFieldSelectors.length > 0;
  if (forwardedGetFields) {
    commandOptions.fields = [
      ...new Set([
        ...(stringList(commandOptions.fields) ?? []),
        ...forwardedGetFieldSelectors,
      ]),
    ].join(",");
    canonicalModes.add("fields");
  }
  if (modes.length > 0 || forwardedGetFields) {
    optionsWithProvenance[READ_OUTPUT_INVOCATION_PROVENANCE] = {
      canonical_include_modes: [...canonicalModes],
      explicit_legacy_aliases: [...explicitLegacyAliases],
      ...(existingProvenance?.cli_invocation_observed === true
        ? { cli_invocation_observed: true }
        : {}),
    };
  }
  return { selectors, modes };
}

/**
 * Resolve canonical include modes against one combined options bag, rewriting
 * the include value in place to the selectors that remain.
 *
 * Used by dispatch paths that carry command options and universal output
 * controls in a single record, so an action honours a mode token exactly as the
 * CLI does.
 */
export function normalizeReadOutputIncludeModeOptions(
  command: string,
  options: Record<string, unknown>,
): void {
  const include = options.outputInclude ?? options.output_include;
  if (include === undefined) return;
  const { selectors, modes } = applyReadOutputIncludeModes(
    command,
    include,
    options,
  );
  if (modes.length === 0) return;
  const residual = selectors.length > 0 ? selectors.join(",") : undefined;
  options.outputInclude = residual;
  if (Object.hasOwn(options, "output_include")) {
    options.output_include = residual;
  }
}

/** Read camel-case, snake-case, and negated truncation compatibility spellings. */
function readOption(options: Record<string, unknown>, flag: string): unknown {
  const key = optionKey(flag);
  if (Object.hasOwn(options, key)) return options[key];
  const snakeKey = flag.slice(2).replaceAll("-", "_");
  if (Object.hasOwn(options, snakeKey)) return options[snakeKey];
  if (flag === "--no-truncate" && options.truncate === false) return true;
  return undefined;
}

/** Distinguish supplied option values from absent or explicitly disabled controls. */
function isRequestedOption(value: unknown): boolean {
  return value !== undefined && value !== false && value !== null;
}

/** Normalize CSV strings or string arrays into ordered, unique, nonempty selectors. */
function stringList(value: unknown): string[] | undefined {
  const values = Array.isArray(value) ? value : [value];
  const normalized = values
    .flatMap((entry) => (typeof entry === "string" ? entry.split(",") : []))
    .map((entry) => entry.trim())
    .filter(Boolean);
  return normalized.length > 0 ? [...new Set(normalized)] : undefined;
}

/** Accept only positive safe integers or their decimal-string representations. */
function positiveInteger(value: unknown): number | undefined {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+$/u.test(value.trim())
        ? Number(value)
        : Number.NaN;
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/** Select the first usable legacy alias after invocation provenance exclusions. */
function resolveLegacyDimension(
  contract: PmReadOutputDimensionContract,
  options: Record<string, unknown>,
  usable: (candidate: { value: unknown; flag: string }) => boolean,
  ignore: (flag: string) => boolean,
): { value: unknown; flag: string } | undefined {
  for (const alias of contract.legacy_aliases) {
    if (ignore(alias.flag)) continue;
    const value = readOption(options, alias.flag);
    const candidate = { value, flag: alias.flag };
    if (isRequestedOption(value) && usable(candidate)) return candidate;
  }
  return undefined;
}

/** Prefer canonical field selectors, falling back to a legacy selector or mode flag. */
function resolveIncludeValue(
  canonical: unknown,
  legacy: { value: unknown; flag: string } | undefined,
): PmResolvedReadOutputDimension<string[]> | undefined {
  const canonicalList = stringList(canonical);
  if (canonicalList) return { source: "canonical", value: canonicalList };
  if (!legacy) return undefined;
  return {
    source: "legacy",
    value: stringList(legacy.value) ?? [flagSelector(legacy.flag)],
  };
}

/** Resolve canonical row ceilings before compatible numeric or unbounded aliases. */
function resolveAmountValue(
  canonical: unknown,
  legacy: { value: unknown; flag: string } | undefined,
): PmResolvedReadOutputDimension<number | "unbounded"> | undefined {
  if (canonical === "unbounded") {
    return { source: "canonical", value: "unbounded" };
  }
  const canonicalLimit = positiveInteger(canonical);
  if (canonicalLimit !== undefined) {
    return { source: "canonical", value: canonicalLimit };
  }
  if (!legacy) return undefined;
  if (legacy.flag === "--no-truncate" || legacy.flag === "--unbounded") {
    return { source: "legacy", value: "unbounded" };
  }
  const legacyLimit = positiveInteger(legacy.value);
  return legacyLimit === undefined
    ? undefined
    : { source: "legacy", value: legacyLimit };
}

/** Resolve a canonical token ceiling before a valid legacy numeric budget. */
function resolveCostValue(
  canonical: unknown,
  legacy: { value: unknown; flag: string } | undefined,
): PmResolvedReadOutputDimension<number | "unbounded"> | undefined {
  if (canonical === "unbounded") {
    return { source: "canonical", value: "unbounded" };
  }
  const canonicalBudget = positiveInteger(canonical);
  if (canonicalBudget !== undefined) {
    return { source: "canonical", value: canonicalBudget };
  }
  if (!legacy) return undefined;
  const legacyBudget = positiveInteger(legacy.value);
  return legacyBudget === undefined
    ? undefined
    : { source: "legacy", value: legacyBudget };
}

/** Resolve static encodings while retaining legacy stream and follow behavior. */
function resolveEncodingValue(
  canonical: unknown,
  legacy: { value: unknown; flag: string } | undefined,
): PmResolvedReadOutputDimension<"json" | "toon" | "stream"> | undefined {
  if (canonical === "json" || canonical === "toon") {
    return { source: "canonical", value: canonical };
  }
  if (!legacy) return undefined;
  if (legacy.flag === "--stream" || legacy.flag === "--follow") {
    return { source: "legacy", value: "stream" };
  }
  return legacy.value === "json" || legacy.value === "toon"
    ? { source: "legacy", value: legacy.value }
    : undefined;
}

/** Exclude forwarded compatibility options that invocation provenance did not request. */
function shouldIgnoreReadOutputLegacyAlias(
  provenance: PmReadOutputInvocationProvenance | undefined,
  dimension: PmReadOutputDimension,
  flag: string,
): boolean {
  if (!provenance) return false;
  const explicitLegacyAliases = new Set(provenance.explicit_legacy_aliases);
  if (
    provenance.cli_invocation_observed === true ||
    provenance.sdk_invocation_observed === true
  ) {
    return !explicitLegacyAliases.has(flag);
  }
  const forwardedIncludeAliases = new Set(
    provenance.canonical_include_modes.map(
      (mode) => `--${mode.replaceAll("_", "-")}`,
    ),
  );
  return (
    dimension === "include" &&
    forwardedIncludeAliases.has(flag) &&
    !explicitLegacyAliases.has(flag)
  );
}

/** Recognize complete-read modes that opt out of the implicit default token ceiling. */
function hasCompleteReadOutputIntent(
  command: string,
  legacyByDimension: Record<
    PmReadOutputDimension,
    { value: unknown; flag: string } | undefined
  >,
  provenance: PmReadOutputInvocationProvenance | undefined,
  options: Record<string, unknown>,
): boolean {
  const root = command
    .trim()
    .toLowerCase()
    .replaceAll(/\s+/gu, " ")
    .split(" ")[0];
  return (
    root === "list-all" ||
    (isRequestedOption(readOption(options, "--no-truncate")) &&
      !shouldIgnoreReadOutputLegacyAlias(provenance, "amount", "--no-truncate")) ||
    legacyByDimension.amount?.flag === "--no-truncate" ||
    legacyByDimension.include?.flag === "--full" ||
    provenance?.canonical_include_modes.includes("full") === true
  );
}

/**
 * The ceiling of a read that names none: the command's declared budget for
 * command output and MCP answers, which an agent reads, and none for a program
 * that calls the SDK (GH-1916).
 */
function defaultReadOutputBudget(
  command: string,
  options: Readonly<Record<PropertyKey, unknown>>,
  encoding: "json" | "toon" | "stream" | undefined,
): number | "unbounded" {
  if (options[READ_CALLED_BY_PROGRAM] === true) return "unbounded";
  const format = encoding === "json" || options.resolvedOutputFormat === "json" ? "json" : "toon";
  return resolvePmCommandOutputBudget(command, { generateFallback: true }).default_max_estimated_tokens_by_format[format];
}

/** Report canonical dimensions, including include modes forwarded to command options. */
function canonicalReadOutputOptionsUsed(
  resolvedByDimension: Record<
    PmReadOutputDimension,
    PmResolvedReadOutputDimension<unknown> | undefined
  >,
  provenance: PmReadOutputInvocationProvenance | undefined,
): string[] {
  return PM_READ_OUTPUT_DIMENSIONS.flatMap((dimension) =>
    resolvedByDimension[dimension]?.source === "canonical" ||
    (dimension === "include" &&
      (provenance?.canonical_include_modes.length ?? 0) > 0)
      ? [CANONICAL_OPTIONS[dimension]]
      : [],
  );
}

/** Resolve canonical and compatibility controls into the universal dimension set. */
export function resolveReadOutputDimensions(
  command: string,
  options: Record<string, unknown>,
): PmResolvedReadOutputDimensions | undefined {
  const normalizedCommand = resolveReadOutputSurface(command, options);
  if (!normalizedCommand) return undefined;
  const contract = SURFACE_CONTRACT_BY_COMMAND.get(normalizedCommand) ?? buildSurfaceContract(normalizedCommand);
  const invocationProvenance = (options as PmReadOutputOptionsWithProvenance)[
    READ_OUTPUT_INVOCATION_PROVENANCE
  ];
  const legacyResolvers = {
    include: (candidate: { value: unknown; flag: string }) =>
      resolveIncludeValue(undefined, candidate),
    amount: (candidate: { value: unknown; flag: string }) =>
      resolveAmountValue(undefined, candidate),
    cost: (candidate: { value: unknown; flag: string }) =>
      resolveCostValue(undefined, candidate),
    encoding: (candidate: { value: unknown; flag: string }) =>
      resolveEncodingValue(undefined, candidate),
  } satisfies Record<
    PmReadOutputDimension,
    (candidate: { value: unknown; flag: string }) => unknown
  >;
  const legacyByDimension = Object.fromEntries(
    PM_READ_OUTPUT_DIMENSIONS.map((dimension) => [
      dimension,
      resolveLegacyDimension(
        contract.dimensions[dimension],
        options,
        (candidate) => legacyResolvers[dimension](candidate) !== undefined,
        (flag) =>
          shouldIgnoreReadOutputLegacyAlias(
            invocationProvenance,
            dimension,
            flag,
          ),
      ),
    ]),
  ) as Record<
    PmReadOutputDimension,
    { value: unknown; flag: string } | undefined
  >;
  const legacyAliasesUsed = PM_READ_OUTPUT_DIMENSIONS.flatMap((dimension) => {
    const resolved = legacyByDimension[dimension];
    return resolved ? [resolved.flag] : [];
  });
  const migrationHints = PM_READ_OUTPUT_DIMENSIONS.flatMap((dimension) => {
    const resolved = legacyByDimension[dimension];
    if (!resolved) return [];
    const alias = contract.dimensions[dimension].legacy_aliases.find(
      (entry) => entry.flag === resolved.flag,
    )!;
    return [alias.migration_hint];
  });
  const encoding = resolveEncodingValue(
    options.outputFormat ?? options.output_format,
    legacyByDimension.encoding,
  );
  const include = resolveIncludeValue(
    options.outputInclude ?? options.output_include,
    legacyByDimension.include,
  );
  const amount = resolveAmountValue(
    options.outputLimit ?? options.output_limit,
    legacyByDimension.amount,
  );
  const explicitCost = resolveCostValue(
    options.outputBudget ?? options.output_budget,
    legacyByDimension.cost,
  );
  const completeResultIntent = hasCompleteReadOutputIntent(
    command,
    legacyByDimension,
    invocationProvenance,
    options,
  );
  const cost =
    explicitCost ??
    (completeResultIntent
      ? { source: "intent" as const, value: "unbounded" as const }
      : { source: "default" as const, value: defaultReadOutputBudget(command, options, encoding?.value) });
  const resolvedByDimension = { include, amount, cost, encoding };
  return {
    command: normalizedCommand,
    include,
    amount,
    cost,
    encoding,
    canonical_options_used: canonicalReadOutputOptionsUsed(
      resolvedByDimension,
      invocationProvenance,
    ),
    legacy_aliases_used: legacyAliasesUsed,
    migration_hints: migrationHints,
    precedence: READ_OUTPUT_PRECEDENCE,
  };
}

/** Recognize non-null object records for envelope and row projection. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const ENVELOPE_KEYS = new Set([
  "applied_bound",
  "applied_limit",
  "completeness",
  "continuation_kind",
  "continuation_path",
  "continuation_contract",
  "count",
  "filters",
  "has_more",
  "next_cursor",
  "now",
  "omission_receipt",
  "projection",
  "budget_retention_policy",
  "row_contract",
  "sorting",
  "total",
  "truncated",
]);

const GET_STABLE_DERIVED_ITEM_SELECTORS = [
  "collection_counts",
  "notes_count",
  "tests_count",
] as const;

/** Retain the top-level fields named by plain or qualified selectors. */
function projectRecordFields(
  value: Record<string, unknown>,
  selectors: readonly string[],
): Record<string, unknown> {
  const selected = new Set(selectors.map((selector) => selector.split(".")[0]));
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => selected.has(key)),
  );
}

/** Enumerate get item fields and sections while excluding transport envelope keys. */
function getProjectionVocabulary(result: Record<string, unknown>): {
  item: Record<string, unknown>;
  itemFields: string[];
  sections: string[];
  valid: string[];
} {
  const item = isRecord(result.item) ? result.item : {};
  const itemFields = [
    ...new Set([
      ...Object.keys(item),
      ...GET_STABLE_DERIVED_ITEM_SELECTORS.filter((key) =>
        Object.hasOwn(item, key),
      ),
    ]),
  ].sort((left, right) => left.localeCompare(right));
  const sections = Object.keys(result)
    .filter(
      (key) =>
        key !== "item" && key !== "read_output" && !ENVELOPE_KEYS.has(key),
    )
    .sort((left, right) => left.localeCompare(right));
  return {
    item,
    itemFields,
    sections,
    valid: [
      ...itemFields,
      "item",
      ...itemFields.map((field) => `item.${field}`),
      ...sections,
    ],
  };
}

/** Validate get selectors and publish recovery instructions for every omitted field or section. */
function applyGetIncludeProjection(
  result: Record<string, unknown>,
  selectors: readonly string[],
): Record<string, unknown> {
  const vocabulary = getProjectionVocabulary(result);
  const unknown = selectors.filter(
    (selector) => !vocabulary.valid.includes(selector),
  );
  if (unknown.length > 0) {
    throw new PmCliError(
      `Unknown --output-include selector(s) for get: ${unknown.join(", ")}. Valid selectors: ${vocabulary.valid.join(", ")}.`,
      EXIT_CODE.USAGE,
    );
  }
  const fullItem = selectors.includes("item");
  const itemSelectors = selectors
    .flatMap((selector) =>
      selector.startsWith("item.")
        ? [selector.slice("item.".length)]
        : vocabulary.itemFields.includes(selector)
          ? [selector]
          : [],
    )
    .filter((selector, index, values) => values.indexOf(selector) === index);
  if (fullItem && itemSelectors.length > 0) {
    throw new PmCliError(
      "--output-include cannot mix a full item with projected item fields; use item or item.<field>, not both.",
      EXIT_CODE.USAGE,
    );
  }
  const selectedSections = new Set(
    selectors.filter((selector) => vocabulary.sections.includes(selector)),
  );
  const projected = Object.fromEntries(
    Object.entries(result).filter(
      ([key]) => ENVELOPE_KEYS.has(key) || selectedSections.has(key),
    ),
  );
  if (fullItem) {
    projected.item = vocabulary.item;
  } else if (itemSelectors.length > 0) {
    projected.item = projectRecordFields(vocabulary.item, itemSelectors);
  }
  const omittedFieldGroups = [
    ...(fullItem
      ? []
      : itemSelectors.length > 0
        ? vocabulary.itemFields
            .filter((field) => !itemSelectors.includes(field))
            .map((field) => ({
              name: `item.${field}`,
              restore_with: `--output-include item.${field}`,
            }))
        : [{ name: "item", restore_with: "--output-include item" }]),
    ...vocabulary.sections
      .filter((section) => !selectedSections.has(section))
      .map((section) => ({
        name: section,
        restore_with: `--output-include ${section}`,
      })),
  ];
  const inheritedOmittedFieldGroups =
    isRecord(projected.omission_receipt) &&
    Array.isArray(projected.omission_receipt.omitted_field_groups)
      ? projected.omission_receipt.omitted_field_groups
      : [];
  const combinedOmittedFieldGroups = [
    ...inheritedOmittedFieldGroups,
    ...omittedFieldGroups,
  ];
  projected.omission_receipt = {
    has_omissions: combinedOmittedFieldGroups.length > 0,
    omitted_field_group_count: combinedOmittedFieldGroups.length,
    omitted_field_groups: combinedOmittedFieldGroups,
  };
  // An unselected children section leaves; the row contract then stops declaring it (pm-obaoqg).
  return reconcileReadRowContract(projected);
}

/** Count row objects that still carry at least one field. */
function countPopulatedRows(result: Record<string, unknown>): number {
  let populated = 0;
  mapReadOutputRows({ ...result }, (entry) => {
    if (isRecord(entry) && Object.keys(entry).length > 0) populated += 1;
    return entry;
  });
  return populated;
}

/**
 * Refuse an include projection that strips every field from every row.
 *
 * Selectors that match no field are not a narrower answer, they are no answer:
 * without this the surface returns the requested row count as empty objects and
 * exits 0, so a mistyped or mode-shaped selector is indistinguishable from a
 * workspace that genuinely holds nothing.
 */
function rejectEmptyIncludeProjection(
  command: PmReadOutputSurface,
  original: Record<string, unknown>,
  shaped: Record<string, unknown>,
  selectors: readonly string[],
): void {
  if (countPopulatedRows(original) === 0 || countPopulatedRows(shaped) > 0) {
    return;
  }
  const modes = [...readOutputIncludeModeOptions(command).keys()];
  const domain =
    modes.length > 0
      ? ` Declared ${command} projection modes: ${modes.join(", ")}.`
      : ` The ${command} surface declares no projection modes; name row fields instead.`;
  throw new PmCliError(
    `Unknown --output-include selector(s) for ${command}: ${selectors.join(", ")}. No selector matched any returned row field.${domain}`,
    EXIT_CODE.USAGE,
  );
}

/** A copy of the result whose rows hold only the selected fields. A row that is no object stays as it is. */
function projectRowFields(result: Record<string, unknown>, selectors: readonly string[]): Record<string, unknown> {
  return mapReadOutputRows({ ...result }, (entry) => isRecord(entry) ? projectRecordFields(entry, selectors) : entry);
}

/**
 * The row collections that a selection such as `id,total` keeps beside the
 * result fields it names, with rows narrowed to its row fields. Empty when it
 * names a whole collection, or no field that a row has. Without any row the
 * field cannot be checked, so the empty collections stay. A collection inside
 * a section stays out, because its section holds more than rows.
 */
function collectionsOfMixedSelection(
  result: Record<string, unknown>,
  rows: readonly string[],
  selectors: readonly string[],
): Record<string, unknown> {
  const owners = rows.map((rowPath) => rowPath.split(".")[0]!);
  const rowFields = selectors.filter((selector) => !Object.hasOwn(result, selector.split(".")[0]!));
  if (rowFields.length === 0 || selectors.some((selector) => owners.includes(selector.split(".")[0]!))) return {};
  const shaped = projectRowFields(result, rowFields);
  if (countPopulatedRows(result) > 0 && countPopulatedRows(shaped) === 0) return {};
  return Object.fromEntries(Object.entries(shaped).filter(([key]) => rows.includes(key)));
}

/** Project declared rows or envelope sections while refusing selectors that empty every row. */
function applyIncludeProjection(
  command: PmReadOutputSurface,
  result: Record<string, unknown>,
  selectors: readonly string[],
): Record<string, unknown> {
  if (command === "get") {
    return applyGetIncludeProjection(result, selectors);
  }
  const rows = readOutputRowPaths(result);
  const qualifiedRowSelectors = selectors.flatMap((selector) =>
    rows.flatMap((rowPath) =>
      selector.startsWith(`${rowPath}.`)
        ? [selector.slice(rowPath.length + 1)]
        : [],
    ),
  );
  const selectedRoot = selectors.some(
    (selector) =>
      Object.hasOwn(result, selector.split(".")[0]!) &&
      !rows.some((rowPath) => selector.startsWith(`${rowPath}.`)),
  );
  if (rows.length > 0 && (!selectedRoot || qualifiedRowSelectors.length > 0)) {
    const rowSelectors =
      qualifiedRowSelectors.length > 0 ? qualifiedRowSelectors : selectors;
    const shaped = projectRowFields(result, rowSelectors);
    rejectEmptyIncludeProjection(command, result, shaped, rowSelectors);
    // Row-field shaping can drop the owners of nested continuation paths (checks.0.details.rows).
    return reconcileReadRowContract(shaped);
  }
  const collections = collectionsOfMixedSelection(result, rows, selectors);
  // A root selection can drop declared row collections; the row contract then
  // declares only what the delivered envelope still carries (pm-obaoqg).
  return reconcileReadRowContract(
    Object.fromEntries(
      Object.entries({ ...result, ...collections }).filter(
        ([key]) =>
          selectors.some((selector) => selector.split(".")[0] === key) ||
          ENVELOPE_KEYS.has(key) ||
          Object.hasOwn(collections, key),
      ),
    ),
  );
}

/** Cap declared row collections and refresh delivered counts and truncation evidence. */
function applyAmountBound(
  result: Record<string, unknown>,
  amount: number | "unbounded",
  command: PmReadOutputSurface,
  collectionsBeforeBound: ReadonlyMap<string, ReadOutputCollectionBeforeBudget>,
): Record<string, unknown> {
  if (amount === "unbounded") return result;
  const { result: bounded, truncated } = boundReadOutputRows(
    result,
    amount,
    (path) => readOutputRetainsTail(command, path),
  );
  if (!truncated) return bounded;
  bounded.has_more = true;
  bounded.truncated = true;
  // Totals come from the captured snapshot, so a replayed slice still reports
  // the complete collection rather than the slice it was cut from.
  attachTailRetentionTotal(
    bounded,
    command,
    [...collectionsBeforeBound.entries()].flatMap(([path, before]) =>
      before.rows > amount ? [{ path, total_rows: before.totalRows }] : [],
    ),
  );
  if (typeof bounded.count === "number") {
    const activeRowKey = isRecord(bounded.projection)
      ? bounded.projection.row_key
      : undefined;
    bounded.count =
      typeof activeRowKey === "string" && Array.isArray(bounded[activeRowKey])
        ? bounded[activeRowKey].length
        : countReadOutputRows(bounded);
  }
  // A producer page counter (annotation includeMeta, aggregate groups) must
  // describe the rows actually delivered, as count does.
  if (typeof bounded.returned_count === "number") {
    bounded.returned_count = countReadOutputRows(bounded);
  }
  bounded.applied_bound = {
    kind: "output_limit",
    source: "explicit",
    value: amount,
  };
  // The bound can remove a row that owns a declared continuation path (checks.1.details.* when one check stays), so
  // the paths it removed leave the contract (CodeRabbit review of PR #1815).
  return reconcileReadRowContract(bounded, result);
}

/** List caller-selected dimensions without presenting implicit defaults as requests. */
function requestedDimensions(
  resolved: PmResolvedReadOutputDimensions,
): PmReadOutputDimension[] {
  return PM_READ_OUTPUT_DIMENSIONS.filter(
    (dimension) =>
      (resolved[dimension] !== undefined &&
        resolved[dimension]?.source !== "default") ||
      resolved.canonical_options_used!.includes(CANONICAL_OPTIONS[dimension]),
  );
}

/** Stabilize the per-call and cross-call receipts in one complete envelope. */
function attachReadOutputSessionContracts(
  result: Record<string, unknown>,
  state: PmReadOutputSessionState,
  receipt: PmReadOutputReceipt,
  format?: "json" | "toon",
): Record<string, unknown> {
  let withSession = attachReadOutputSessionReceipt(result, state, format);
  preserveReadOutputRowContract(result, withSession);
  for (let iteration = 0; iteration < 8; iteration += 1) {
    const previousReadEstimate = receipt.estimated_tokens;
    const previousSessionEstimate = (
      withSession.read_session as PmReadOutputSessionReceipt
    ).spent_this_call_tokens;
    updateReadOutputReceiptEstimate(withSession, receipt, format);
    const previous = withSession;
    withSession = attachReadOutputSessionReceipt(withSession, state, format);
    preserveReadOutputRowContract(previous, withSession);
    const sessionEstimate = (
      withSession.read_session as PmReadOutputSessionReceipt
    ).spent_this_call_tokens;
    if (
      receipt.estimated_tokens === previousReadEstimate &&
      sessionEstimate === previousSessionEstimate
    ) {
      return withSession;
    }
  }
  return withSession;
}

/** Recompute read and optional session receipts after a final envelope projection. */
export function stabilizeReadOutputReceiptEstimates(
  result: Record<string, unknown>,
  options: Record<string, unknown>,
): Record<string, unknown> {
  if (!isRecord(result.read_output)) return result;
  const format = readOutputMeasurementFormat(options);
  const receipt = result.read_output as unknown as PmReadOutputReceipt;
  const session = parseReadOutputSession(
    options.outputSession ?? options.output_session,
  );
  if (session === undefined) {
    updateReadOutputReceiptEstimate(result, receipt, format);
    return result;
  }
  return attachReadOutputSessionContracts(result, session, receipt, format);
}

/** Declare independently resumable validate diagnostic arrays on rich results. */
function attachValidateDiagnosticRowContract(
  command: PmReadOutputSurface,
  result: Record<string, unknown>,
): Record<string, unknown> {
  if (command !== "validate") return result;
  const projection = isRecord(result.projection)
    ? result.projection
    : undefined;
  const declaredFieldGroups = Array.isArray(projection?.declared_field_groups)
    ? projection.declared_field_groups
    : [];
  if (
    !declaredFieldGroups.some(
      (group) => isRecord(group) && group.name === "diagnostic_rows",
    )
  ) {
    return result;
  }
  const diagnosticCollectionPaths = [
    ...new Set(
      readOutputBudgetCollections(result)
        .map(({ path }) => path)
        .filter((path) => /^checks\.\d+\.details\./u.test(path)),
    ),
  ];
  const diagnosticRowKeys = diagnosticCollectionPaths.filter(
    (path) =>
      !diagnosticCollectionPaths.some(
        (candidate) => candidate !== path && path.startsWith(`${candidate}.`),
      ),
  );
  if (diagnosticRowKeys.length === 0) return result;
  const existingContract = isRecord(result.row_contract)
    ? result.row_contract
    : {};
  const existingRowKeys = Array.isArray(existingContract.row_keys)
    ? existingContract.row_keys.filter(
        (entry): entry is string => typeof entry === "string",
      )
    : [];
  const existingContinuationRowKeys = Array.isArray(
    existingContract.continuation_row_keys,
  )
    ? existingContract.continuation_row_keys.filter(
        (entry): entry is string => typeof entry === "string",
      )
    : [];
  const rowKeys =
    existingRowKeys.length > 0 ? existingRowKeys : diagnosticRowKeys;
  const continuationRowKeys = [...new Set(diagnosticRowKeys)];
  return JSON.stringify(rowKeys) === JSON.stringify(existingRowKeys) &&
    JSON.stringify(continuationRowKeys) ===
      JSON.stringify(existingContinuationRowKeys)
    ? result
    : {
        ...result,
        row_contract: {
          ...existingContract,
          row_keys: rowKeys,
          continuation_row_keys: continuationRowKeys,
          jq_selector:
            typeof existingContract.jq_selector === "string"
              ? existingContract.jq_selector
              : ".checks[].details",
        },
      };
}

/**
 * Whether a canonical include projection shapes this result. A budget omission
 * is a refusal, not a result to shape: selecting sections from it would drop
 * the refusal and report success (GH-1662).
 */
function includeProjectionApplies(
  resolved: PmResolvedReadOutputDimensions,
  result: Record<string, unknown>,
): boolean {
  return resolved.include?.source === "canonical" && !isReadResultOmittedForBudget(result);
}

/** Apply the projections that shape continuation rows before any cursor slices them. */
function prepareReadOutputContinuationSource(
  result: Record<string, unknown>,
  resolved: PmResolvedReadOutputDimensions,
): Record<string, unknown> {
  let projected = { ...result };
  if (includeProjectionApplies(resolved, result)) {
    projected = applyIncludeProjection(
      resolved.command,
      projected,
      resolved.include!.value,
    );
  }
  return resolved.command === "assurance"
    ? prioritizeAssuranceAssertions(projected)
    : projected;
}

/**
 * Resolve the forward collections that bind this pass's output cursors when
 * the intent layer registered the projection a replay reproduces (GH-1753).
 * The bound result is shaped exactly like the delivered one, so its rows and
 * fingerprint are the ones a replay's first pass computes.
 */
function resolveReadOutputContinuationBindings(
  resolved: PmResolvedReadOutputDimensions,
  options: Record<string, unknown>,
): ReadonlyMap<string, PmReadOutputRowCollection> | undefined {
  const binding = resolveReadOutputPassHooks(options)?.continuationBinding;
  if (binding === undefined) return undefined;
  const source = prepareReadOutputContinuationSource(
    attachValidateDiagnosticRowContract(resolved.command, binding),
    resolved,
  );
  return new Map(
    readOutputContinuationRowCollections(source)
      .filter((collection) => !readOutputRetainsTail(resolved.command, collection.path))
      .map((collection) => [collection.path, collection]),
  );
}

/**
 * The collections a `history` replay serves: it delivers the one its cursor
 * names and drops the others, so only these root collections can continue.
 */
const HISTORY_REPLAY_ROW_KEYS: ReadonlySet<string> = new Set(["compact_history", "provenance_history", "history", "diff"]);

/** Capture continuation coordinates before amount bounds, then apply row and repeat projections. */
function projectReadOutputRows(
  result: Record<string, unknown>,
  resolved: PmResolvedReadOutputDimensions,
  session: PmReadOutputSessionState | undefined,
  cursor: PmReadOutputCursorEnvelope | undefined,
  options: Record<string, unknown>,
): {
  projected: Record<string, unknown>;
  continuationState: ReadOutputContinuationState;
} {
  let projected = prepareReadOutputContinuationSource(result, resolved);
  refreshReadOutputDeliveredCounts(projected, result);
  const bindings = resolveReadOutputContinuationBindings(resolved, options);
  projected = applyReadOutputContinuation(projected, resolved.command, cursor, bindings);
  if (resolved.command === "history" && cursor) {
    projected = Object.fromEntries(
      Object.entries(projected).filter(
        ([key]) => !HISTORY_REPLAY_ROW_KEYS.has(key) || key === cursor.path,
      ),
    );
    if (isRecord(projected.projection)) {
      projected.projection = { ...projected.projection, row_key: cursor.path };
    }
    if (isRecord(projected.row_contract)) {
      const rowContract = projected.row_contract;
      projected.row_contract = {
        ...rowContract,
        row_keys: [cursor.path],
        ...(Array.isArray(rowContract.continuation_row_keys)
          ? { continuation_row_keys: [cursor.path] }
          : {}),
      };
    }
    projected.count = Object.keys(projected[cursor.path] as object).length;
  }
  const continuationSource =
    result.count_only === true
      ? { ...projected, count_only: true, count: result.count }
      : projected;
  const continuationState = captureReadOutputContinuationState(
    projected,
    result,
    resolved.command,
    cursor,
    options,
    bindings,
  );
  if (resolved.amount?.source === "canonical") {
    const beforeBound = projected;
    projected = applyAmountBound(
      projected,
      resolved.amount.value,
      resolved.command,
      continuationState.collectionsBeforeBudget,
    );
    adoptOutputLimitCensus(continuationState, beforeBound, projected);
    // Explicit terminal caps remain deliberate partial reads. An advertised
    // producer cursor, however, must never jump past rows removed here.
    const reissueLimit = settleOutputLimitedProducerCursor(
      projected,
      beforeBound,
      continuationState,
      resolved.command,
      options,
    );
    if (reissueLimit !== undefined) {
      // A copy of the cut page as the limit left it: later stages attach receipts to `projected`.
      continuationState.outputLimitReissue = { limit: reissueLimit, before: beforeBound, after: { ...projected } };
    }
  }
  refreshReadOutputDeliveredCounts(projected, continuationSource);
  refreshTailRetentionRowCounters(projected, resolved.command, continuationState);
  return {
    projected:
      session === undefined
        ? projected
        : applyReadOutputSessionReferences(projected, session),
    continuationState,
  };
}

/** Resolve the smallest binding per-call or remaining cross-call ceiling. */
function resolveBindingReadOutputBudget(
  resolved: PmResolvedReadOutputDimensions,
  session: PmReadOutputSessionState | undefined,
):
  | {
      source: PmReadOutputDimensionSource | "session";
      tokens: number;
    }
  | undefined {
  const budgets: Array<{
    source: PmReadOutputDimensionSource | "session";
    tokens: number;
  }> = [
    ...(resolved.cost !== undefined &&
    resolved.cost.value !== "unbounded" &&
    (resolved.cost.source === "canonical" ||
      resolved.cost.source === "default" ||
      (resolved.command === "context" && resolved.cost.source === "legacy"))
      ? [{ source: resolved.cost.source, tokens: resolved.cost.value }]
      : []),
    ...(session === undefined
      ? []
      : [
          {
            source: "session" as const,
            tokens: readOutputSessionRemainingTokens(session),
          },
        ]),
  ];
  return budgets.sort((left, right) => left.tokens - right.tokens)[0];
}

/** Attach canonical option provenance only when the invocation used it. */
function canonicalReadOutputReceiptFields(
  resolved: PmResolvedReadOutputDimensions,
): Pick<PmReadOutputReceipt, "canonical_options_used"> {
  const canonicalOptions = resolved.canonical_options_used;
  return canonicalOptions && canonicalOptions.length > 0
    ? { canonical_options_used: canonicalOptions }
    : {};
}

/** Recognize an enforced context ceiling already disclosed by its intent receipt. */
function hasContextIntentBudgetReceipt(
  result: Record<string, unknown>,
  tokens: number | "unbounded" | undefined,
): boolean {
  return (
    isRecord(result.context_intent) &&
    result.context_intent.command === "context" &&
    result.context_intent.token_budget === tokens &&
    result.context_intent.within_budget === true
  );
}

/**
 * A `next` selection budget (`--token-budget`) bounds only the recommended and
 * ready rows, so the complete envelope is audited under the universal ceiling
 * whenever one is requested. An enforced intent receipt already discloses the
 * whole-response cost and suppresses the duplicate audit (GH-1627).
 */
function requiresNextSelectionBudgetAudit(
  resolved: PmResolvedReadOutputDimensions,
  options: Record<string, unknown>,
  result: Record<string, unknown>,
): boolean {
  if (resolved.command !== "next") return false;
  if ((options.tokenBudget ?? options.token_budget) === undefined) return false;
  return !(
    isRecord(result.context_intent) &&
    result.context_intent.command === "next" &&
    result.context_intent.within_budget === true
  );
}

/** Disclose ceilings not otherwise carried by a canonical, intent, or session control. */
function readOutputBudgetReceiptFields(
  budget:
    | { source: PmReadOutputDimensionSource | "session"; tokens: number }
    | undefined,
  result: Record<string, unknown> = {},
): Pick<PmReadOutputReceipt, "budget_source" | "budget_tokens"> {
  return budget?.source === "default" ||
    (budget?.source === "legacy" &&
      !hasContextIntentBudgetReceipt(result, budget.tokens))
    ? { budget_source: budget.source, budget_tokens: budget.tokens }
    : {};
}

/** Build the smallest truthful omission envelope or reject an exhausted session. */
function omitReadOutputForBudget(
  resolved: PmResolvedReadOutputDimensions,
  requested: PmReadOutputDimension[],
  session: PmReadOutputSessionState | undefined,
  bindingBudget: {
    source: PmReadOutputDimensionSource | "session";
    tokens: number;
  },
  omittedResultEstimatedTokens: number,
  format?: "json" | "toon",
): Record<string, unknown> {
  const minimalReceipt: PmReadOutputReceipt = {
    contract_version: 1,
    command: resolved.command,
    requested_dimensions: requested,
    ...readOutputBudgetReceiptFields(bindingBudget),
    precedence: resolved.precedence,
    ...canonicalReadOutputReceiptFields(resolved),
    legacy_aliases_used: [],
    migration_hints: [],
    estimated_tokens: 0,
    within_budget: false,
    strings_compacted: false,
    rows_compacted: false,
    result_omitted: true,
    ...(session === undefined
      ? { omitted_result_estimated_tokens: omittedResultEstimatedTokens }
      : {}),
  };
  const omitted: PmReadOutputBudgetExceeded = {
    output_budget_exceeded: {
      omitted_result: true,
      reason: "requested_budget_infeasible",
      restore_with: "Unbounded",
      recovery: { outputBudget: "unbounded" },
    },
    read_output: minimalReceipt,
  };
  const boundedOmission =
    session === undefined
      ? (omitted as unknown as Record<string, unknown>)
      : attachReadOutputSessionContracts(
          omitted as unknown as Record<string, unknown>,
          session,
          minimalReceipt,
          format,
        );
  if (session === undefined) {
    updateReadOutputReceiptEstimate(boundedOmission, minimalReceipt, format);
  }
  if (
    session !== undefined &&
    minimalReceipt.estimated_tokens > bindingBudget.tokens
  ) {
    throw new PmCliError(
      "The remaining output-session budget cannot fit its mandatory receipts; start a new session with a larger token_budget.",
      EXIT_CODE.USAGE,
    );
  }
  return boundedOmission;
}

/** Preserve receipts explicitly requested for audit or complete-list certification. */
function requiresReadOutputAudit(
  resolved: PmResolvedReadOutputDimensions,
  options: Record<string, unknown>,
  result: Record<string, unknown>,
): boolean {
  return (
    (resolved.command === "context" &&
      resolved.cost?.source === "legacy" &&
      !hasContextIntentBudgetReceipt(result, resolved.cost.value)) ||
    requiresNextSelectionBudgetAudit(resolved, options, result) ||
    options.outputRowContract === true ||
    options.output_row_contract === true ||
    resolved.canonical_options_used!.includes("--output-include") ||
    (resolved.command === "list" &&
      resolved.canonical_options_used!.length > 0 &&
      resolved.include?.value.includes("full") === true)
  );
}

/** Decide whether shaping would add no value to an already-bounded result. */
function canReturnReadOutputUnchanged(
  resolved: PmResolvedReadOutputDimensions,
  session: PmReadOutputSessionState | undefined,
  result: Record<string, unknown>,
  format: "json" | "toon" | undefined,
  options: Record<string, unknown>,
): boolean {
  // A budget omission always carries its read-output receipt: callers that
  // detect the refusal read read_output from it (GH-1662).
  if (
    session !== undefined ||
    isReadResultOmittedForBudget(result) ||
    requiresReadOutputAudit(resolved, options, result)
  )
    return false;
  if (
    resolved.amount?.source === "canonical" &&
    resolved.amount.value !== "unbounded"
  ) {
    const limit = resolved.amount.value;
    if (
      readOutputRowCollections(result).some(
        ({ value }) =>
          (Array.isArray(value) ? value.length : Object.keys(value).length) >
          limit,
      )
    )
      return false;
  }
  return (
    resolved.cost === undefined ||
    resolved.cost.value === "unbounded" ||
    (resolved.cost.source === "legacy" && resolved.command !== "context") ||
    estimateReadOutputTokens(
      options.outputRowContract === false
        ? Object.fromEntries(
            Object.entries(result).filter(([key]) => key !== "row_contract"),
          )
        : result,
      format,
    ) <= resolved.cost.value
  );
}

/**
 * Report the complete size of a withheld newest-tail collection beside its
 * page `count` (pm-hka7ep), so a caller never mistakes the page for the set.
 * An existing producer total is kept, because it counts the whole collection.
 */
function attachTailRetentionTotal(
  projected: Record<string, unknown>,
  command: PmReadOutputSurface,
  continuations: readonly { path: string; total_rows: number }[],
): void {
  const policy = Object.hasOwn(PM_READ_OUTPUT_TAIL_RETENTION_POLICIES, command)
    ? PM_READ_OUTPUT_TAIL_RETENTION_POLICIES[command]
    : undefined;
  const withheld = continuations.find((entry) => policy?.paths.includes(entry.path));
  // A producer total already counts the complete collection; a continuation
  // total may describe only the producer's own page (MCP lists 20 by default).
  if (policy !== undefined && withheld !== undefined && typeof projected[policy.total_key] !== "number") {
    projected[policy.total_key] = withheld.total_rows;
  }
}

/**
 * Recount delivered-row counters against the unprojected producer rows. The
 * captured pre-budget row count is where the delivered newest tail ends: the
 * full collection, or the older slice a backward cursor replays.
 */
function refreshTailRetentionRowCounters(
  delivered: Record<string, unknown>,
  command: PmReadOutputSurface,
  continuationState: ReadOutputContinuationState,
): void {
  const path = PM_READ_OUTPUT_TAIL_RETENTION_POLICIES[command]?.paths[0];
  if (path === undefined) return;
  refreshReadOutputDeliveredRowCounters(
    delivered,
    command,
    continuationState.producer,
    continuationState.collectionsBeforeBudget.get(path)?.rows,
  );
}

/** Pre-budget coordinates of one declared row collection, used to resume what compaction withholds. */
interface ReadOutputCollectionBeforeBudget {
  /** Rows present before budget compaction (a replay counts only its slice). */
  rows: number;
  /** Rows in the complete stable snapshot. */
  totalRows: number;
  /** Absolute index of the first present row on a forward replay; zero otherwise. */
  baseOffset: number;
  /** Snapshot fingerprint the continuation is bound to. */
  fingerprint: string;
  /** Whether the collection keeps its newest tail and pages backwards. */
  backward: boolean;
}

/**
 * Build the resumable continuation for one compacted collection. A newest-tail
 * page withholds the rows before it, so its cursor counts the older rows still
 * to read; a forward page withholds the rows after it.
 */
function buildReadOutputContinuation(
  command: PmReadOutputSurface,
  path: string,
  before: ReadOutputCollectionBeforeBudget,
  retainedRows: number,
): PmReadOutputContinuation {
  const offset = before.backward
    ? before.rows - retainedRows
    : before.baseOffset + retainedRows;
  return {
    path,
    cursor: encodeReadOutputContinuationCursor({
      command,
      path,
      offset,
      total_rows: before.totalRows,
      fingerprint: before.fingerprint,
      ...(before.backward ? { direction: "backward" as const } : {}),
    }),
    retained_rows: retainedRows,
    remaining_rows: before.backward ? offset : before.totalRows - offset,
    total_rows: before.totalRows,
  };
}

/**
 * Whether a budget-compacted page's `next_cursor` must become the output cursor.
 *
 * A producer cursor survives only where the rows it pages were all kept or it
 * was rebased onto the first withheld row; one positioned after withheld rows
 * would skip them, so the output cursor that replays them takes its place
 * (pm-xrd38g). A page with no producer cursor, or one already carrying an
 * output cursor from an earlier pass, takes the output cursor as well.
 */
function outputCursorReplacesProducerCursor(
  projected: Record<string, unknown>,
  continuationCursor: ProducerCursorRebase,
): boolean {
  if (continuationCursor === "rebased") return false;
  return (
    typeof projected.next_cursor !== "string" ||
    projected.continuation_kind === "output_cursor" ||
    continuationCursor === "impossible"
  );
}

/**
 * Give a budget-compacted page the cursor that continues it: the output cursor
 * that replays withheld rows, or none where the producer cursor would skip
 * them and nothing replays them, leaving the budget reissue as the recovery.
 */
function settleBudgetNextCursor(
  projected: Record<string, unknown>,
  command: PmReadOutputSurface,
  outputCursor: string | undefined,
  continuationCursor: ProducerCursorRebase,
): void {
  if (outputCursor === undefined) {
    if (continuationCursor === "impossible") withholdProducerCursor(projected, command);
    return;
  }
  if (continuationCursor === "impossible") withholdGroupCursor(projected, command);
  if (outputCursorReplacesProducerCursor(projected, continuationCursor)) {
    projected.next_cursor = outputCursor;
  }
}

/**
 * Disclose a budget-driven row drop in the envelope that carries it.
 *
 * `has_more` and `truncated` say that rows were withheld but not why, by what,
 * or how to get them: the row-compaction path emits no continuation cursor, so
 * without this an explicitly requested unbounded read is silently downgraded and
 * the only working recovery is never named.
 */
function attachReadOutputTruncationDisclosure(
  projected: Record<string, unknown>,
  resolved: PmResolvedReadOutputDimensions,
  receipt: PmReadOutputReceipt,
  bindingBudget: {
    source: PmReadOutputDimensionSource | "session";
    tokens: number;
  },
  continuationCursor: ProducerCursorRebase,
  measuredResultTokens: number,
  collectionsBeforeBudget: ReadonlyMap<
    string,
    ReadOutputCollectionBeforeBudget
  >,
  cutCensus: () => ReadOutputCutCensus,
  continuationState: Pick<ReadOutputContinuationState, "continuedPath" | "outputLimitReissue" | "declaredPaths" | "inheritedCompanionPaths">,
  format: "json" | "toon" | undefined,
  shortened: ReadonlySet<object>,
): void {
  if (!receipt.rows_compacted) return;
  // Counted only once rows were cut: a strings-only pass reads no declaration (Codex review round 26 of PR #1869).
  const cut = cutCensus();
  const overridden =
    resolved.amount?.value === "unbounded" ? (["amount"] as const) : [];
  const { continuations, settledCursor } = settleBudgetContinuations(
    buildBudgetContinuations(projected, resolved.command, collectionsBeforeBudget, cut.paths, continuationState),
    cut,
    continuationCursor,
    continuationState.outputLimitReissue !== undefined,
    [...collectionsBeforeBudget.keys(), ...continuationState.declaredPaths],
    continuationState.continuedPath,
    replayRowsHoldShortened(projected, continuationState.continuedPath, shortened),
  );
  const continuationCursorRebased = settledCursor === "rebased";
  const primary = continuations[0];
  // A withheld tail reports its total whether or not a cursor may continue it (Greptile review of PR #1869).
  attachTailRetentionTotal(projected, resolved.command, budgetShortenedCollections(projected, collectionsBeforeBudget));
  const continuationHint = primary ? "; page --output-cursor" : "";
  const budgetHint =
    bindingBudget.source === "session"
      ? `Truncated by the remaining ${bindingBudget.tokens}-token session budget; start a new output session with a larger token_budget${continuationHint}.`
      : `${bindingBudget.tokens}-token: raise --output-budget${continuationHint}`;
  receipt.migration_hints = [budgetHint, ...resolved.migration_hints];
  const sizedReissue = primary
    ? undefined
    : sizeOutputLimitReissue(continuationState.outputLimitReissue, bindingBudget.tokens, measuredResultTokens, format);
  // A combined retry reports the multiplier its own budget came from (Codex review round 10 of PR #1869).
  const recoveryBudget =
    sizedReissue?.recovery ??
    resolveReadOutputRecoveryBudget({
      effective_budget_tokens: bindingBudget.tokens,
      measured_result_tokens: measuredResultTokens,
    });
  settleBudgetNextCursor(projected, resolved.command, primary?.cursor, settledCursor);
  projected.continuation_kind = continuationCursorRebased
    ? "producer_cursor"
    : primary
      ? "output_cursor"
      : "none";
  projected.output_budget_truncation = {
    reason: "output_budget_reached",
    budget_source: bindingBudget.source,
    budget_tokens: bindingBudget.tokens,
    overridden_dimensions: overridden,
    compacted_row_paths: receipt.compacted_row_paths!,
    continuation_cursor_rebased: continuationCursorRebased,
    continuation_available: continuations.length > 0,
    recovery_budget_multiplier: primary
      ? 1
      : recoveryBudget.recovery_budget_multiplier,
    continuations,
    ...(primary
      ? {
          restore_with: "recovery",
          recovery: {
            cursor: primary.cursor,
            cli: "--output-cursor",
            sdk: "outputCursor",
            mcp: "outputCursor",
          },
        }
      : budgetReissue(
          recoveryBudget.output_budget,
          `Retry with --output-budget ${recoveryBudget.output_budget} because no declared row collection can be continued.`,
          sizedReissue && { limit: sizedReissue.limit, budget: sizedReissue.recovery.output_budget },
        )),
  };
}

/**
 * The continuations and producer cursor a budget page keeps. A cursor
 * continues one collection: where a cut withheld rows of a collection that
 * nothing resumes, only the budget retry restores them, so the page keeps no
 * cursor of either kind (CodeRabbit review of PR #1869). `items` is resumed by
 * its own continuation, by a rebased producer cursor, or by the output limit's
 * reissue, which a loop takes first; a nested continuation never resumes it
 * (Codex review round 18). A nested collection that left the page with its
 * row, which a declared owner withheld, returns whole when that owner's chain
 * delivers the row; one the page
 * still holds, shortened, is resumed only by its own continuation (Codex
 * review round 22 of PR #1869). A collection under a plain object
 * (`details.extras`) has no owner row (Greptile review of PR #1869). On a page
 * an output cursor served, only the sliced collection is read, with the
 * collections its kept rows hold, and only its own continuation is offered,
 * so `next_cursor` and the recovery continue it.
 */
function settleBudgetContinuations(
  offered: PmReadOutputContinuation[],
  cut: ReadOutputCutCensus,
  continuationCursor: ProducerCursorRebase,
  limitReissued: boolean,
  collectionPaths: readonly string[],
  continuedPath: string | undefined,
  keptRowsShortened: boolean,
): { continuations: PmReadOutputContinuation[]; settledCursor: ProducerCursorRebase } {
  // Paths are looked up in sets, owners by a path's own prefixes, so a page
  // with thousands of collections settles in linear time (CodeRabbit review
  // of PR #1869).
  const offeredPaths = new Set(offered.map((entry) => entry.path));
  const owners = new Set(collectionPaths);
  const resumed = (path: string): boolean =>
    offeredPaths.has(path) || (path === "items" && (continuationCursor === "rebased" || limitReissued));
  // Only a declared owner that lost the row returns it: an undeclared
  // collection a cut shortened under a kept row has no chain of its own
  // (Codex review round 24 of PR #1869).
  const leftWithItsRow = (path: string): boolean =>
    !cut.retained.has(path) && pathOwners(path).some(([owner, row]) => owners.has(owner) && !collectionHoldsRow(cut.kept.get(owner), row));
  // A page an output cursor served is read for its sliced collection alone,
  // nested or not: its siblings repeat rows their own chains deliver (Greptile
  // review of PR #1869, Codex review round 21).
  const mustResume = (path: string): boolean => (continuedPath === undefined ? !leftWithItsRow(path) : path === continuedPath);
  // What its kept rows hold counts too: a collection the budget shortened
  // under a row the page delivers, declared or not, has no continuation on a
  // replay page, whatever position its declaration names (Codex review rounds
  // 23 and 25 of PR #1869). One whose row the budget then dropped left with
  // that row, which the sliced collection's continuation delivers whole
  // (Greptile review). A cut an output limit made there is restored by the
  // reissue its receipt names.
  const stranded = keptRowsShortened || cut.paths.some((path) => mustResume(path) && !resumed(path));
  if (stranded) return { continuations: [], settledCursor: "impossible" };
  // A replay page continues its sliced collection alone. A sibling's cursor
  // would restart the sliced rows, and the sibling's own page offers this
  // collection's cursor again, so following next_cursor could cycle; the
  // sibling's rows arrive through its own chain (CodeRabbit review of PR #1869).
  const continuations = continuedPath === undefined ? offered : offered.filter((entry) => entry.path === continuedPath);
  return { continuations, settledCursor: continuationCursor };
}

/**
 * The budget retry a page without a continuation offers. Where an output
 * limit's reissue stands, the retry carries that limit too: the budget alone
 * would cut the same rows again (Greptile review round 9 of PR #1869).
 */
function budgetReissue(
  budget: number | "unbounded",
  budgetOnly: string,
  reissue: { limit: number; budget: number | "unbounded" } | undefined,
): Pick<PmReadOutputTruncationDisclosure, "restore_with" | "recovery"> {
  if (reissue === undefined) {
    return {
      restore_with: budgetOnly,
      recovery: { cli: `--output-budget ${budget}`, sdk: { outputBudget: budget }, mcp: { outputBudget: budget } },
    };
  }
  const { limit: outputLimit, budget: outputBudget } = reissue;
  return {
    restore_with: `Reissue with --output-limit ${outputLimit} and --output-budget ${outputBudget}: the output limit cut rows this page cannot continue.`,
    recovery: {
      cli: `--output-limit ${outputLimit} --output-budget ${outputBudget}`,
      sdk: { outputLimit, outputBudget },
      mcp: { outputLimit, outputBudget },
    },
  };
}

/**
 * The reissue this read's own output limit named, with a budget estimated for
 * the page it restores: the measured page plus the rows the limit withheld
 * (Codex review round 9 of PR #1869). It is an estimate: a replay it does not
 * fit carries its own receipt, so it costs another step, never a row. A
 * receipt a producer supplied names no reissue here (Greptile review round 10).
 */
function sizeOutputLimitReissue(
  reissue: OutputLimitReissue | undefined,
  budgetTokens: number,
  measuredResultTokens: number,
  format: "json" | "toon" | undefined,
): { limit: number; recovery: PmReadOutputRecoveryBudget } | undefined {
  if (reissue === undefined) return undefined;
  let restored = 0;
  try {
    restored = Math.max(0, estimateReadOutputTokens(reissue.before, format) - estimateReadOutputTokens(reissue.after, format));
  } catch {
    // Rows the page withheld may not render at all (a structure nested past the
    // stack); the estimate then counts only the page, and the replay's own
    // receipt names any further step (Codex review round 11 of PR #1869).
  }
  return {
    limit: reissue.limit,
    recovery: resolveReadOutputRecoveryBudget({
      effective_budget_tokens: budgetTokens,
      measured_result_tokens: measuredResultTokens + restored,
    }),
  };
}

/**
 * The output-cursor continuations a budget pass can offer: one per declared
 * collection it shortened, unless a row the page keeps there lost nested rows
 * to either cut. A cursor resuming after the kept rows would skip those, so
 * the page names the reissue instead (CodeRabbit review round 8 of PR #1869).
 * An output limit may already have removed a nested collection with its row:
 * that cut's own reissue covers it, and no cursor can replay a missing path.
 */
function buildBudgetContinuations(
  projected: Record<string, unknown>,
  command: PmReadOutputSurface,
  collectionsBeforeBudget: ReadonlyMap<string, ReadOutputCollectionBeforeBudget>,
  cutPaths: readonly string[],
  state: Pick<ReadOutputContinuationState, "continuedPath" | "declaredPaths" | "inheritedCompanionPaths">,
): PmReadOutputContinuation[] {
  // A replay of this page never holds the rows its input already withheld.
  if (inheritedCompanionCut(projected, state)) return [];
  const kept = new Map(readOutputContinuationRowCollections(projected).map((collection) => [collection.path, collection.value]));
  const cutRowKeys = indexCutRowKeys(cutPaths);
  return [...collectionsBeforeBudget.entries()].flatMap(([path, before]) => {
    const rows = kept.get(path);
    const retainedRows = rows === undefined ? before.rows : rowCount(rows);
    return retainedRows >= before.rows ||
      keptRowLostNestedRows(path, rows, cutRowKeys) ||
      positionalNestingUnverifiable(path, command, state) ||
      overlapsContinuedPath(path, state.continuedPath) ||
      // A history replay serves its root collections only (Greptile review of PR #1869).
      (command === "history" && !HISTORY_REPLAY_ROW_KEYS.has(path))
      ? []
      : decodableContinuation(buildReadOutputContinuation(command, path, before, retainedRows));
  });
}

/**
 * A continuation whose cursor the replay decoder accepts, else none. A long
 * declared path can encode past the decoder's ceiling; the cut is then left
 * unresumed, so the page names its budget retry (CodeRabbit review of PR #1869).
 */
function decodableContinuation(continuation: PmReadOutputContinuation): PmReadOutputContinuation[] {
  try {
    decodeReadOutputContinuationCursor(continuation.cursor);
    return [continuation];
  } catch {
    return [];
  }
}

/**
 * Whether a nested declaration may name a different row than the one the page
 * holds there. A nested declaration names its row by position. A collection
 * that keeps its newest tail moves every kept row, and so does the slice an
 * output cursor served, so neither census can say which kept row lost nested
 * rows. Such a collection, and every collection below a tail-keeping one,
 * offers no continuation: the page names its budget retry (Codex review rounds
 * 10 and 11 of PR #1869).
 */
function positionalNestingUnverifiable(
  path: string,
  command: PmReadOutputSurface,
  state: Pick<ReadOutputContinuationState, "continuedPath" | "declaredPaths">,
): boolean {
  const segments = path.split(".");
  for (let end = 1; end < segments.length; end += 1) {
    if (readOutputRetainsTail(command, segments.slice(0, end).join("."))) return true;
  }
  const moved = readOutputRetainsTail(command, path) || path === state.continuedPath;
  return moved && state.declaredPaths.some((declared) => declared.startsWith(`${path}.`));
}

/** The collections a budget pass shortened, each with the complete row count it was captured with. */
function budgetShortenedCollections(
  projected: Record<string, unknown>,
  collectionsBeforeBudget: ReadonlyMap<string, ReadOutputCollectionBeforeBudget>,
): { path: string; total_rows: number }[] {
  const kept = new Map(readOutputContinuationRowCollections(projected).map((collection) => [collection.path, rowCount(collection.value)]));
  return [...collectionsBeforeBudget.entries()].flatMap(([path, before]) =>
    (kept.get(path) ?? before.rows) < before.rows ? [{ path, total_rows: before.totalRows }] : [],
  );
}

/**
 * Whether a collection contains, or lies inside, the one the output cursor
 * that served this page sliced. Its rows on this page are not the rows a
 * replay of the original request holds at that path, so a cursor fingerprinted
 * here would be refused as stale, or resume at the wrong rows (Codex review
 * round 9 of PR #1869). The sliced collection itself continues by offset.
 */
function overlapsContinuedPath(path: string, continuedPath: string | undefined): boolean {
  return continuedPath !== undefined && (continuedPath.startsWith(`${path}.`) || path.startsWith(`${continuedPath}.`));
}

/** Each proper prefix of a dotted path, with the segment that follows it: `a.0.b` gives `a` with `0` and `a.0` with `b`. */
function pathOwners(path: string): [owner: string, row: string][] {
  const segments = path.split(".");
  const owners: [string, string][] = [];
  for (let end = 1; end < segments.length; end += 1) owners.push([segments.slice(0, end).join("."), segments[end]!]);
  return owners;
}

/** The row keys under which each owner path holds a cut collection, indexed once per settlement (CodeRabbit review of PR #1869). */
function indexCutRowKeys(cutPaths: readonly string[]): ReadonlyMap<string, readonly string[]> {
  const index = new Map<string, string[]>();
  for (const cut of cutPaths) {
    for (const [owner, row] of pathOwners(cut)) {
      const rows = index.get(owner);
      if (rows === undefined) index.set(owner, [row]);
      else rows.push(row);
    }
  }
  return index;
}

/** Whether a cut path lies under a row the page keeps in the collection at `path`. */
function keptRowLostNestedRows(path: string, rows: unknown, cutRowKeys: ReadonlyMap<string, readonly string[]>): boolean {
  return (cutRowKeys.get(path) ?? []).some((row) => collectionHoldsRow(rows, row));
}

/** Whether a collection on the page still holds the row a nested path names by position or key. */
function collectionHoldsRow(rows: unknown, row: string): boolean {
  return Array.isArray(rows) ? Number(row) < rows.length : isRecord(rows) && Object.hasOwn(rows, row);
}

/**
 * Whether a row a replay page delivers from its sliced collection holds a
 * collection this budget pass shortened, compared by identity: the pass cuts
 * rows in place, so one whose row it later dropped is no longer reachable
 * from the rows it delivers.
 */
function replayRowsHoldShortened(
  projected: Record<string, unknown>,
  continuedPath: string | undefined,
  shortened: ReadonlySet<object>,
): boolean {
  if (continuedPath === undefined) return false;
  const collection = readOutputDeclaredRowCollections(projected).find((entry) => entry.path === continuedPath)?.value;
  // A pass that shortened only the sliced collection shortened nothing under its rows.
  if ([...shortened].every((value) => value === collection)) return false;
  const pending: unknown[] = [collection];
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value !== "object" || value === null) continue;
    if (value !== collection && shortened.has(value)) return true;
    // Queued one at a time: a wide collection would overflow an argument list (Codex review round 27 of PR #1869).
    for (const entry of Array.isArray(value) ? value : Object.values(value)) pending.push(entry);
  }
  return false;
}

/**
 * The producer cursor a budget pass leaves: rebased onto its delivered rows
 * where it withheld rows of its own, else as an output limit settled it.
 */
function settleBudgetPassProducerCursor(
  compacted: Record<string, unknown>,
  state: ReadOutputContinuationState,
  rowsCompacted: boolean,
  cutCensus: () => ReadOutputCutCensus,
): ProducerCursorRebase {
  // This read's own output limit settled the cursor where it withheld one,
  // with a reissue or without (a read that selects by its bounded delivery). A
  // budget pass that only shortens strings leaves that decision as it is; one
  // that withholds rows of its own owns the cursor again only on a page whose
  // only cut collection is `items`: a cursor rebuilt over a nested collection
  // either pass cut would skip that collection's rows (GH-1371). Read from this
  // read's state, never from a page's `applied_bound`, which may be a
  // producer's (CodeRabbit reviews of PR #1869).
  if (state.outputLimitWithheldCursor === true && !(rowsCompacted && cutCensus().paths.every((path) => path === "items"))) {
    return "impossible";
  }
  return rebaseCompactedProducerCursor(compacted, state, state.cursorContinuesExistingPage, cutCensus().paths);
}

/**
 * A row's own `id`, the identity a native list or search cursor is keyed by
 * whenever its rows carry one. A rebase reads no other field: a full search
 * hit, a `--fields item.id` row, or a custom field that happens to be called
 * `item` may carry an id-shaped value that is not that identity, so those
 * pages name the reissue instead (PR #1869 review round 4). A row whose
 * element or `id` getter throws has no identity a cursor can be keyed by, so
 * its page names the reissue rather than failing the read (Codex review round
 * 15 of PR #1869).
 */
function readOutputOwnRowId(rows: readonly unknown[], index: number): unknown {
  try {
    // An indexed read: a payload array may carry its own `at` (Codex review round 10 of PR #1869).
    // Only the row's own field names it: an inherited one does not serialize
    // (CodeRabbit review of PR #1869).
    const row = rows[index];
    return isRecord(row) && Object.hasOwn(row, "id") ? row.id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether a producer cursor after the kept `items` would skip or repeat rows.
 * It could skip nested rows withheld from the kept rows, as an output cursor
 * would (Codex review round 9 of PR #1869), including where no census can tell
 * which rows those are because the kept rows moved (round 11). On a page an
 * output cursor served for any collection but `items` itself, `items` holds
 * the producer's rows cut again from the first, not the rows after those an
 * earlier page delivered, so a cursor after them would repeat rows (Codex
 * review rounds 14 and 16).
 */
function producerCursorWouldStrandRows(
  projected: Record<string, unknown>,
  state: ReadOutputContinuationState,
  cutPaths: readonly string[],
): boolean {
  return (
    keptRowLostNestedRows("items", projected.items, indexCutRowKeys(cutPaths)) ||
    positionalNestingUnverifiable("items", state.command, state) ||
    (state.continuedPath !== undefined && state.continuedPath !== "items") ||
    inheritedCompanionCut(projected, state)
  );
}

function rebaseCompactedProducerCursor(
  projected: Record<string, unknown>,
  state: ReadOutputContinuationState,
  cursorContinuesExistingPage: boolean,
  cutPaths: readonly string[],
): ProducerCursorRebase {
  if (cutPaths.length === 0) return "not_needed";
  if (producerCursorWouldStrandRows(projected, state, cutPaths)) return "impossible";
  // Native producers page `items`. An extension may page another collection
  // and return `items` beside it, a replacing handler pages its own rows, and
  // an output_format service may reorder the producer's: none of their
  // cursors is rebased from the rows delivered, on either pass (Codex review
  // round 6 of PR #1869).
  if (!state.nativeHandler) return "impossible";
  const { originalItems, cursorSource, originalItemOffset } = state;
  const kept = projected.items;
  const originalItemCount = originalItems.length;
  // A cut keeps at least one row and drops at least one, else no rebase applies.
  if (typeof cursorSource !== "string" || !Array.isArray(kept) || kept.length === 0 || kept.length >= originalItemCount) {
    return "impossible";
  }
  const retainedCount = kept.length;
  let cursor;
  try {
    cursor = decodeQueryCursorEnvelope(cursorSource);
  } catch {
    return "impossible";
  }
  const sourceIndex = cursor.after_index;
  if (sourceIndex === undefined) return "impossible";
  // A producer cursor names its page's last row; a row that does not read as
  // that id is not the row the cursor was keyed by. A budget-compacted last
  // page has only the incoming cursor, whose row is not on the page (pm-2lx2fs).
  if (cursorContinuesExistingPage && readOutputOwnRowId(originalItems, originalItems.length - 1) !== cursor.after_id) {
    return "impossible";
  }
  const lastId = readOutputOwnRowId(originalItems, retainedCount - 1);
  if (typeof lastId !== "string" || lastId.length === 0) return "impossible";
  const afterIndex = cursorContinuesExistingPage
    ? sourceIndex - (originalItemCount - retainedCount)
    : sourceIndex + originalItemOffset + retainedCount;
  const rebased = decodableQueryCursor(cursor.fingerprint, lastId, afterIndex, cursor.snapshot);
  if (rebased === undefined) return "impossible";
  projected.next_cursor = rebased;
  return "rebased";
}

/**
 * The query cursor at a position, where the decoder every replay runs accepts
 * it. One it refuses, such as one a longer row id pushed past its length
 * ceiling, is no route, so the page names its reissue instead (Codex review
 * round 35 of PR #1869).
 */
function decodableQueryCursor(fingerprint: string, afterId: string, afterIndex: number, snapshot: string | undefined): string | undefined {
  if (afterIndex < 0) return undefined;
  const encoded = encodeQueryCursor(fingerprint, afterId, afterIndex, snapshot);
  try {
    decodeQueryCursorEnvelope(encoded);
    return encoded;
  } catch {
    return undefined;
  }
}

/**
 * The declared collections a row ceiling cut, as producer rows or for
 * output-cursor replay: a producer cursor positioned after the whole producer
 * page would skip their withheld rows.
 */
function readOutputCutPaths(
  projected: Record<string, unknown>,
  rowsBefore: ReadonlyMap<string, number>,
): readonly string[] {
  return readOutputCutCensus(projected, rowsBefore).paths;
}

/** The collections a cut shortened, the row counts of every collection the page still holds, and which rows each holds. */
interface ReadOutputCutCensus {
  readonly paths: readonly string[];
  readonly retained: ReadonlyMap<string, number>;
  /** Each collection the page still holds, by path. */
  readonly kept: ReadonlyMap<string, unknown>;
}

function readOutputCutCensus(
  projected: Record<string, unknown>,
  rowsBefore: ReadonlyMap<string, number>,
): ReadOutputCutCensus {
  // Nothing counted before is nothing cut: a budget pass that has not cut rows
  // yet reads no declaration (Codex review round 26 of PR #1869). Retained
  // and kept collections are only ever consulted for a cut path.
  if (rowsBefore.size === 0) return { paths: [], retained: new Map(), kept: new Map() };
  // A nested collection under a row the cut removed leaves the page: absent
  // from the census, it counts as cut.
  const kept = new Map<string, unknown>(readOutputDeclaredRowCollections(projected).map((collection) => [collection.path, collection.value]));
  if (!kept.has("items") && Array.isArray(projected.items)) kept.set("items", projected.items);
  const retained = new Map([...kept].map(([path, value]) => [path, rowCount(value as unknown[] | Record<string, unknown>)]));
  return {
    paths: [...rowsBefore].flatMap(([path, before]) => ((retained.get(path) ?? 0) < before ? [path] : [])),
    retained,
    kept,
  };
}

/** Every collection a page declares: its producer rows and its replayable collections. */
function readOutputDeclaredRowCollections(
  result: Record<string, unknown>,
): PmReadOutputRowCollection[] {
  return [
    ...readOutputRowCollections(result),
    ...readOutputContinuationRowCollections(result),
  ];
}

/**
 * Whether the page still delivers a collection beside `items` that an earlier
 * budget pass shortened. A cut on this read retires that collection's
 * continuation, a producer cursor continues `items` alone, and a replay of
 * this page never holds the rows its input withheld, so neither pass rebases
 * the cursor or offers a budget continuation here: only the reissue or the
 * retry still restores those rows (Codex review rounds 17 to 19 of PR #1869).
 * A collection under a top-level field an include selection dropped is not
 * delivered at all. One under a field the page keeps counts whatever the
 * selection removed below it: a nested path names its row by position, which
 * the earlier cut may have moved, so only the owner field is judged (Greptile
 * review of PR #1869).
 */
function inheritedCompanionCut(
  projected: Record<string, unknown>,
  state: Pick<ReadOutputContinuationState, "inheritedCompanionPaths">,
): boolean {
  return state.inheritedCompanionPaths().some((path) => Object.hasOwn(projected, path.split(".", 1)[0]!));
}

/**
 * Retire an output-cursor continuation an earlier budget pass attached: its
 * offsets count the rows that pass delivered, which this cut has reduced, so
 * replaying it would skip them. The page continues with the producer cursor
 * this cut rebased, or with the reissue `applied_bound.recovery` names; the
 * budget recovery keeps the earlier budget. `reissueLimit` null: the cut named
 * no reissue, as none is vouched for, so the retry repeats the read and names
 * neither. A page whose continuation_kind
 * names a cursor has one to retire even where a lean rendering dropped the
 * `continuations` array; only the receipt rewrite needs a usable budget.
 */
function invalidateInheritedOutputContinuation(
  projected: Record<string, unknown>,
  continuation: "producer_cursor" | "none",
  reissueLimit?: number | null,
): void {
  const receipt = readInheritedBudgetReceipt(projected.output_budget_truncation);
  // The guidance to retire: an output continuation, or a cursor an earlier cut
  // named, which this cut may have rebased again or withheld. A projection that
  // dropped the receipt can still carry its continuation_kind.
  const continues =
    receipt.continues || projected.continuation_kind === "producer_cursor" || projected.continuation_kind === "output_cursor";
  if (!continues) return;
  projected.continuation_kind = continuation;
  // A receipt without a positive whole budget names no recovery that could run.
  const tokens = receipt.tokens;
  if (tokens === undefined) return;
  projected.output_budget_truncation = {
    ...receipt.fields,
    // The budget the retry below carries, as read once (CodeRabbit review of PR #1869).
    budget_tokens: tokens,
    continuation_available: false,
    continuation_cursor_rebased: continuation === "producer_cursor",
    continuations: [],
    // The retry keeps the earlier budget, so its multiplier is 1 (Codex review round 17 of PR #1869).
    recovery_budget_multiplier: 1,
    ...budgetReissue(
      tokens,
      // `null`: the cut named no reissue, so the retry names no cursor either and only repeats this read.
      reissueLimit === null
        ? `A later output limit cut this page, and no reissue is known to restore the rows it withheld; --output-budget ${String(tokens)} repeats this read.`
        : `A later output limit cut this page: continue with next_cursor, with --output-budget ${String(tokens)}.`,
      reissueLimit === undefined || reissueLimit === null ? undefined : { limit: reissueLimit, budget: tokens },
    ),
  };
}

/**
 * The inherited budget receipt's fields a later cut reads, each read once. The
 * receipt is payload: one whose fields throw when read offers no continuation
 * and no usable budget, and is left as it was (Codex review round 20 of PR #1869).
 */
function readInheritedBudgetReceipt(value: unknown): { continues: boolean; tokens?: number; fields: Record<string, unknown> } {
  try {
    if (!isRecord(value)) return { continues: false, fields: {} };
    const continuations: unknown = value.continuations;
    const tokens: unknown = value.budget_tokens;
    // Every own enumerable field, symbols included, is copied in its place as
    // a data property, as a spread copies it, with one read: these two from
    // the values just read, so no getter is read twice (CodeRabbit and
    // Greptile reviews of PR #1869).
    const captured = new Map<PropertyKey, unknown>([
      ["continuations", continuations],
      ["budget_tokens", tokens],
    ]);
    const source = value as Record<PropertyKey, unknown>;
    const fields: Record<string, unknown> = Object.fromEntries(
      Reflect.ownKeys(value)
        .filter((key) => Object.prototype.propertyIsEnumerable.call(value, key))
        .map((key) => [key, captured.has(key) ? captured.get(key) : source[key]]),
    );
    return {
      continues: Array.isArray(continuations) && continuations.length > 0,
      ...(typeof tokens === "number" && Number.isSafeInteger(tokens) && tokens > 0 ? { tokens } : {}),
      fields,
    };
  } catch {
    return { continues: false, fields: {} };
  }
}

/**
 * The read surfaces a reissue with a larger output limit reruns as the same
 * read: each selects its rows from tracker state its own run leaves as it
 * found it. `list`, `search` and `events` write only caches that never change
 * a result, and `get` records a usage event for the item it serves, which it
 * selects by id. Hybrid surfaces count because admission refuses output
 * controls beside their writes (`HYBRID_READ_MUTATION_KEYS`). Every other
 * surface names no reissue:
 * - `context` and `next` record what they serve as usage feedback, which
 *   ranks their next run;
 * - `deps` measures its own token budget on the bounded delivery;
 * - `health`, `graph`, `validate`, `assurance` and `stats` can write as they
 *   read (refreshed vectors and created history streams, a saved audit
 *   baseline, auto-fixes, applied presets and recorded verdicts, recorded
 *   observations), so a rerun reports the state the first run left;
 * - `comments-audit` is served by a package's handler;
 * - a first `activity` page evaluates a fresh clock, and only its own cursor
 *   pins one (see {@link readReissueIsVouched}).
 * The default withholds, so a surface joins only once it is known to read:
 * a writer this list misses costs a reissue, never a lost row (Codex review
 * rounds 48 to 55 of PR #1869).
 */
const REISSUE_REPRODUCIBLE_READ_SURFACES: ReadonlySet<PmReadOutputSurface> = new Set<PmReadOutputSurface>([
  "list",
  "search",
  "get",
  "history",
  "events",
  "contracts",
  "comments",
  "notes",
  "learnings",
  "files",
  "docs",
  "aggregate",
  "duplicates",
  "package-catalog",
  "package-manage",
]);

/**
 * Whether a reissue with a larger output limit is known to return the cut
 * page's rows again. Only when all of these hold:
 * - the native handler produced the page, or an extension command that declares
 *   `read_only: true` beside `read_output`: any other extension handler may
 *   write as it reads, and the host cannot tell;
 * - no result-replacing hook (a command-result override or an `output_format`
 *   service) is active: a hook may return other rows on the rerun, and
 *   comparing identities can only judge the rows of this run (CodeRabbit
 *   review of PR #1869);
 * - the surface is a reproducible read, or an `activity` page read with
 *   `--after`, which replays the cursor's clock;
 * - no bounded context-intent pass charged the delivered envelope before it
 *   settled its rows (the intent layer says so for the pass it ran).
 * A relative filter a producer re-resolves on every call moves its own
 * cursor's window the same way; that producer defect is pm-983tyj.
 */
function readReissueIsVouched(
  command: PmReadOutputSurface,
  options: Readonly<Record<string, unknown>>,
  nativeHandler: boolean,
): boolean {
  if (hasActiveResultReplacingHooks() || !(nativeHandler || declaresReadOnlyCommand(command))) return false;
  const reproducible = !nativeHandler || REISSUE_REPRODUCIBLE_READ_SURFACES.has(command) || (command === "activity" && typeof options.after === "string");
  return reproducible && resolveReadOutputPassHooks(options)?.selectsByBoundedDelivery !== true;
}

/** Commands whose page reports an absent continuation as `next_cursor: null` rather than omitting it. */
const NULL_NEXT_CURSOR_READ_SURFACES = new Set<PmReadOutputSurface>(["list"]);

/** Remove a producer cursor that would continue past withheld rows, in the command's own no-cursor spelling. */
function withholdProducerCursor(
  projected: Record<string, unknown>,
  command: PmReadOutputSurface,
): void {
  if (NULL_NEXT_CURSOR_READ_SURFACES.has(command)) projected.next_cursor = null;
  else delete projected.next_cursor;
  withholdGroupCursor(projected, command);
}

/**
 * `aggregate` names its producer cursor `next_after`, the key of the last
 * group it delivered, which nothing rebases (Codex review round 46 of PR
 * #1869). Wherever a cut leaves no producer cursor that continues the page,
 * it goes too, whether or not an output cursor takes `next_cursor` (round 48).
 */
function withholdGroupCursor(projected: Record<string, unknown>, command: PmReadOutputSurface): void {
  if (command === "aggregate" && typeof projected.next_after === "string") projected.next_after = null;
}

/** Whether the page offers a producer cursor: `next_cursor`, or `aggregate`'s `next_after`. */
function offersProducerCursor(projected: Record<string, unknown>, command: PmReadOutputSurface): boolean {
  return (projected.next_cursor !== undefined && projected.next_cursor !== null) || (command === "aggregate" && typeof projected.next_after === "string");
}

/**
 * An --output-limit that cut a page keeps its cursor only when the cursor
 * continues with the first withheld row. Otherwise the page carries no cursor
 * and names the reissue that delivers those rows: the same request with an
 * output limit no collection of this page exceeds (pm-xrd38g).
 */
function settleOutputLimitedProducerCursor(
  projected: Record<string, unknown>,
  beforeBound: Record<string, unknown>,
  state: ReadOutputContinuationState,
  command: PmReadOutputSurface,
  options: Readonly<Record<string, unknown>>,
): number | undefined {
  const bound = projected.applied_bound;
  // Only a receipt this pass wrote settles: a result projected again keeps the one it already carries.
  // Identity first: a receipt the producer supplied is payload, which this pass never inspects, not even its
  // type (Codex review rounds 20 and 41).
  if (bound === beforeBound.applied_bound || !isRecord(bound) || bound.kind !== "output_limit") return undefined;
  // Only a page whose own producer cursor fixes the rows' positions is rebased.
  // On a last page they would be a guess from the incoming cursor: the producer
  // starts after its row, or at its index once that row is deleted. The reissue
  // repeats that cursor and lets the producer place it, so it stays exact.
  // This pass cut a declared collection, so a cursor that is not rebased
  // would skip the rows it withheld. Only a native page whose single cut
  // collection is the `items` its cursor pages can be rebased: a cut to any
  // other collection has no cursor of its own on this path.
  if (state.cursorContinuesExistingPage && state.nativeHandler) {
    const cutPaths = readOutputCutPaths(projected, state.rowsBefore);
    if (cutPaths.every((path) => path === "items") && rebaseCompactedProducerCursor(projected, state, true, cutPaths) === "rebased") {
      invalidateInheritedOutputContinuation(projected, "producer_cursor");
      return undefined;
    }
  }
  if (rebaseDeclaredCursor(projected, state)) {
    invalidateInheritedOutputContinuation(projected, "producer_cursor");
    return undefined;
  }
  // Any cursor the page still offers, whatever its representation (an
  // extension's own offset token, `aggregate`'s group key), would skip the
  // rows this cut withheld. The budget pass reads this decision from the state.
  state.outputLimitWithheldCursor = true;
  if (offersProducerCursor(projected, command)) withholdProducerCursor(projected, command);
  // A page the host cannot vouch a reissue for names none the replacement
  // rule would trust (Codex review rounds 48 to 52 of PR #1869). Asked only
  // here, once this pass cut rows (round 50). An inherited budget continuation
  // is retired all the same: its offsets count rows this cut no longer
  // delivers (Greptile and CodeRabbit reviews).
  if (!readReissueIsVouched(command, options, state.nativeHandler)) {
    invalidateInheritedOutputContinuation(projected, "none", null);
    return undefined;
  }
  // The bound's own census of the uncut page: no collection exceeds this limit.
  // A fold, not a spread: a caller's contract may declare more collections
  // than an engine accepts as arguments.
  const reissueLimit = readOutputRowCollections(beforeBound).reduce(
    (largest, collection) => Math.max(largest, rowCount(collection.value)),
    0,
  );
  projected.applied_bound = {
    ...bound,
    restore_with: "recovery",
    recovery: {
      cli: `--output-limit ${String(reissueLimit)}`,
      sdk: { outputLimit: reissueLimit },
      mcp: { outputLimit: reissueLimit },
    },
  };
  // After the reissue is named, so a retired budget continuation's retry carries it.
  invalidateInheritedOutputContinuation(projected, "none", reissueLimit);
  return reissueLimit;
}

/**
 * Continue a cut page of a command that declares how it continues: the cursor after a
 * row is the declared field of that row, so the last row the page keeps names it, on any
 * page and without the producer's own cursor. The row is read from the page before
 * projection, which may leave the field out. A row without a usable value leaves the
 * page as an undeclared one (GH-1913).
 */
function rebaseDeclaredCursor(projected: Record<string, unknown>, state: ReadOutputContinuationState): boolean {
  const { declaredContinuation: declared, continuedPath, producer } = state;
  if (declared === undefined || (continuedPath !== undefined && continuedPath !== declared.path)) return false;
  if (carriesBudgetReceipt(producer)) return false;
  // The cursor continues this collection alone, so a cut anywhere else has to name its own way on.
  const cut = readOutputCutPaths(projected, state.rowsBefore);
  if (cut.length !== 1 || cut[0] !== declared.path) return false;
  const kept = declaredRows(projected, declared.path);
  if (kept.length === 0) return false;
  const cursor = ownRowCursor(declaredRows(producer, declared.path), state.continuedOffset + kept.length - 1, declared.rowField);
  if (cursor === undefined) return false;
  projected.next_cursor = cursor;
  return true;
}

/**
 * The cursor in a row's own field. A position behind a getter was read by the limit already
 * and can hold another row now, so it is not read again. A field that is not enumerable is
 * no part of the delivered data, and one that throws holds no cursor, as the page can still
 * render.
 */
function ownRowCursor(rows: readonly unknown[], index: number, field: string): string | undefined {
  try {
    const row: unknown = Object.getOwnPropertyDescriptor(rows, index)?.value;
    return isRecord(row) && Object.prototype.propertyIsEnumerable.call(row, field) ? declaredCursorValue(row[field]) : undefined;
  } catch {
    return undefined;
  }
}

/** The rows of the collection a declaration names; an object map has no order a cursor could follow. */
function declaredRows(page: Record<string, unknown>, path: string): readonly unknown[] {
  const value = readOutputRowCollections(page).find((collection) => collection.path === path)?.value;
  return Array.isArray(value) ? value : [];
}

/** How a row ceiling left the producer cursor: still exact, rebased onto the withheld rows, or unable to continue there. */
type ProducerCursorRebase = "not_needed" | "rebased" | "impossible";

/** Producer coordinates and complete selected snapshots, captured before row ceilings. */
interface ReadOutputContinuationState {
  /** Per-collection identity and suffix offset for output-cursor replay. */
  collectionsBeforeBudget: ReadonlyMap<
    string,
    ReadOutputCollectionBeforeBudget
  >;
  /** Unprojected rows in this replay suffix, retaining identities privately through field and row projection. */
  originalItems: readonly unknown[];
  /** Rows already delivered from a terminal producer page before this output-cursor replay. */
  originalItemOffset: number;
  /** Whether the source cursor points to the original page's final row. */
  cursorContinuesExistingPage: boolean;
  /** Original producer cursor, or incoming boundary for a terminal page. */
  cursorSource: unknown;
  /** The unprojected producer result, whose rows keep fields a projection drops. */
  producer: Record<string, unknown>;
  /** Read surface the page belongs to; only native producers page `items`. */
  command: PmReadOutputSurface;
  /** Rows in every declared collection, and in the `items` a producer cursor pages, before row ceilings, by path. */
  rowsBefore: ReadonlyMap<string, number>;
  /** Whether the census still waits for the copy a budget's row compaction cuts, because no output limit cut the page. */
  censusFromBudgetCopy: boolean;
  /** Whether the native handler produced the page and no service replaced it, so its cursor pages these `items`. */
  nativeHandler: boolean;
  /** The collection the output cursor that served this page sliced, if one did. */
  continuedPath: string | undefined;
  /** Rows of that collection that earlier pages delivered; zero on a page no cursor served. */
  continuedOffset: number;
  /** How the command says it continues after a row, unless a hook changed the rows. */
  declaredContinuation: DeclaredContinuation | undefined;
  /** Every collection path the row contract declared before any ceiling, resolved or not. */
  declaredPaths: readonly string[];
  /**
   * Collections beside `items` that an earlier budget pass shortened, read
   * from the receipt the unprojected producer page carried, so no projection
   * can drop it (Codex review round 18 of PR #1869). Read once, and only when
   * a cut needs the answer: a page nothing cuts never reads the receipt
   * (Codex review round 32).
   */
  inheritedCompanionPaths: () => readonly string[];
  /**
   * The reissue this read's own output limit named, with the page before and
   * after its cut: a budget retry carries it, sized for the rows it restores.
   * Never read from a receipt the producer supplied.
   */
  outputLimitReissue?: OutputLimitReissue;
  /** Set where this read's own output limit cut rows and left no rebased producer cursor, with a reissue or without. */
  outputLimitWithheldCursor?: true;
}

/** A reissue an output limit named on this read, and the pages that size its budget. */
interface OutputLimitReissue {
  readonly limit: number;
  readonly before: Record<string, unknown>;
  readonly after: Record<string, unknown>;
}

/** Count array entries or object-map values in one row collection. */
function rowCount(value: unknown[] | Record<string, unknown>): number {
  return Array.isArray(value) ? value.length : Object.keys(value).length;
}

/** Bind replay fingerprints and positional fallback to the uncapped selected producer page. */
function captureReadOutputContinuationState(
  projected: Record<string, unknown>,
  source: Record<string, unknown>,
  command: PmReadOutputSurface,
  cursor: PmReadOutputCursorEnvelope | undefined,
  options: Record<string, unknown>,
  bindings: ReadonlyMap<string, PmReadOutputRowCollection> | undefined,
): ReadOutputContinuationState {
  // The census and declared paths are taken only once a row ceiling cuts:
  // after an output limit cut the page (adoptOutputLimitCensus), else from
  // the copy a budget's compaction is about to cut rows from, with the reader
  // that counts what it kept. A page nothing cuts, one that fits after string
  // compaction, or a collection or declaration the copy does not hold, is
  // never read for them (Codex review rounds 21 to 26, 30 and 31 of PR #1869).
  let companionPaths: string[] | undefined;
  const collectionsBeforeBudget = new Map(
    readOutputContinuationRowCollections(projected).map((collection) => {
      const rows = rowCount(collection.value);
      const continued = cursor?.path === collection.path;
      const backward = readOutputRetainsTail(command, collection.path);
      // An intent read issues cursors against the uncompacted rows its first
      // pass keeps, which a replay rebuilds (GH-1753).
      const bound = bindings?.get(collection.path) ?? collection;
      let fingerprint: string | undefined;
      return [
        collection.path,
        {
          rows,
          totalRows: continued ? cursor.total_rows : rowCount(bound.value),
          baseOffset: continued && !backward ? cursor.offset : 0,
          backward,
          // Hashing waits for a continuation that needs it: most reads fit and issue none.
          get fingerprint(): string {
            fingerprint ??= continued
              ? cursor.fingerprint
              : readOutputCollectionFingerprint(collection.path, bound.value, command);
            return fingerprint;
          },
        },
      ];
    }),
  );
  const cursorContinuesExistingPage = typeof projected.next_cursor === "string";
  const originalItemOffset = cursor?.path === "items" ? cursor.offset : 0;
  return {
    collectionsBeforeBudget,
    originalItems: Array.isArray(source.items)
      ? originalItemOffset > 0
        ? source.items.slice(originalItemOffset)
        : source.items
      : [],
    originalItemOffset,
    cursorContinuesExistingPage,
    cursorSource: readOutputProducerCursorSource(projected, options),
    producer: source,
    command,
    rowsBefore: new Map(),
    censusFromBudgetCopy: true,
    nativeHandler: readOutputPageIsNative(command, options),
    continuedPath: cursor?.path,
    continuedOffset: cursor?.offset ?? 0,
    declaredContinuation: Reflect.get(options, READ_OUTPUT_PAGE_REPLACED_BY_EXTENSION) === true ? undefined : resolveDeclaredContinuation(command),
    declaredPaths: [],
    inheritedCompanionPaths: () => (companionPaths ??= inheritedCompanionPaths(source)),
  };
}

/**
 * The collections beside `items` an incoming budget receipt names as
 * shortened. Indexed reads into a host-owned array: the receipt is payload,
 * and its array may carry its own `some` (Codex review round 18 of PR #1869).
 * A receipt that throws when read names none, as the read did before it was
 * consulted here (Codex review round 19).
 */
function inheritedCompanionPaths(source: Record<string, unknown>): string[] {
  const paths: string[] = [];
  try {
    const truncation = source.output_budget_truncation;
    const listed: unknown = isRecord(truncation) ? truncation.compacted_row_paths : undefined;
    if (!Array.isArray(listed)) return paths;
    for (let index = 0; index < listed.length; index += 1) {
      const path: unknown = listed[index];
      if (typeof path === "string" && path !== "items" && !path.startsWith("items.")) paths.push(path);
    }
    return paths;
  } catch {
    return [];
  }
}

/**
 * Rows in every collection a ceiling may cut, by path: each declared
 * collection, and the `items` a producer cursor pages whether or not the
 * contract declares them, since budget compaction cuts undeclared arrays too
 * (Codex review round 9 of PR #1869).
 */
function readOutputRowCensus(projected: Record<string, unknown>): Map<string, number> {
  const census = new Map(readOutputDeclaredRowCollections(projected).map((collection) => [collection.path, rowCount(collection.value)]));
  if (!census.has("items") && Array.isArray(projected.items)) census.set("items", projected.items.length);
  return census;
}

/** Every collection path a page's row contract declares, resolved or not. */
function readOutputDeclaredRowPaths(page: Record<string, unknown>): string[] {
  return [...new Set([...readOutputRowPaths(page), ...readOutputContinuationRowPaths(page)])];
}

/** Count the copy a budget's row compaction is about to cut, once, before its first cut, where no output limit counted the page already. */
/**
 * Take the census and declared paths where an output limit cut the page. A
 * page it left whole is the page the budget pass copies, so that copy's census
 * stands for it, and no collection or declaration is read again for a cut that
 * never happened (Codex review rounds 30 and 31 of PR #1869).
 */
function adoptOutputLimitCensus(
  state: ReadOutputContinuationState,
  beforeBound: Record<string, unknown>,
  bounded: Record<string, unknown>,
): void {
  if (bounded === beforeBound) return;
  state.rowsBefore = readOutputRowCensus(beforeBound);
  state.declaredPaths = readOutputDeclaredRowPaths(beforeBound);
  state.censusFromBudgetCopy = false;
}

function adoptBudgetCopyCensus(state: ReadOutputContinuationState, copy: Record<string, unknown>): void {
  if (!state.censusFromBudgetCopy) return;
  state.censusFromBudgetCopy = false;
  state.rowsBefore = readOutputRowCensus(copy);
  state.declaredPaths = readOutputDeclaredRowPaths(copy);
}

/** Recompact the rendered envelope after attaching disclosure, cursor, and session metadata while retaining nonpassing assurance rows. */
function compactReadOutputProjection(
  projected: Record<string, unknown>,
  source: Record<string, unknown>,
  countOnly: boolean,
  resolved: PmResolvedReadOutputDimensions,
  receipt: PmReadOutputReceipt,
  bindingBudget: {
    source: PmReadOutputDimensionSource | "session";
    tokens: number;
  },
  session: PmReadOutputSessionState | undefined,
  continuationState: ReadOutputContinuationState,
  measuredResultTokens: number,
  format: "json" | "toon" | undefined,
  deferredPath: (path: string) => boolean,
): Record<string, unknown> {
  const deliveredSource = { ...source, count_only: countOnly };
  const assuranceMinimumRows =
    resolved.command === "assurance" && Array.isArray(projected.assertions)
      ? projected.assertions.filter(
          (row) => isRecord(row) && row.verdict !== "pass",
        ).length
      : 0;
  const minimumRowsByPath = new Map<string, number>();
  if (assuranceMinimumRows > 0) {
    minimumRowsByPath.set("assertions", assuranceMinimumRows);
  }
  if (resolved.command === "history" && Array.isArray(projected.diff)) {
    for (const collection of readOutputBudgetCollections(projected)) {
      if (!collection.path.startsWith("diff.")) continue;
      minimumRowsByPath.set(
        collection.path,
        Object.keys(collection.value).length,
      );
    }
  }
  return compactReadOutputToBudget(
    projected,
    receipt,
    bindingBudget.tokens,
    minimumRowsByPath,
    format,
    (compacted, shortened) => {
      refreshReadOutputDeliveredCounts(compacted, deliveredSource);
      refreshTailRetentionRowCounters(compacted, resolved.command, continuationState);
      // One census per trial: the cursor settles and the disclosure read the
      // same rows, which neither rewrites (CodeRabbit review of PR #1869).
      let census: ReadOutputCutCensus | undefined;
      const cutCensus = (): ReadOutputCutCensus => (census ??= readOutputCutCensus(compacted, continuationState.rowsBefore));
      const continuationCursor = settleBudgetPassProducerCursor(
        compacted,
        continuationState,
        receipt.rows_compacted,
        cutCensus,
      );
      attachReadOutputTruncationDisclosure(
        compacted,
        resolved,
        receipt,
        bindingBudget,
        continuationCursor,
        measuredResultTokens,
        continuationState.collectionsBeforeBudget,
        cutCensus,
        continuationState,
        format,
        shortened,
      );
      if (resolved.command === "history" && isRecord(compacted.projection)) {
        compacted.has_more =
          typeof compacted.next_cursor === "string" ||
          (compacted.applied_bound as { kind?: unknown } | undefined)?.kind ===
            "output_limit";
        const rowKey = compacted.projection.row_key;
        if (typeof rowKey === "string" && Array.isArray(compacted[rowKey])) {
          compacted.count = compacted[rowKey].length;
        }
      }
      if (session !== undefined) {
        Object.assign(
          compacted,
          attachReadOutputSessionContracts(compacted, session, receipt, format),
        );
      }
    },
    resolved.command === "history" && Array.isArray(projected.diff),
    (path) => readOutputRetainsTail(resolved.command, path),
    resolved.command,
    deferredPath,
    (copy) => adoptBudgetCopyCensus(continuationState, copy),
  );
}

/** A command's declared flag rows, inside a command-scoped `pm contracts` result. */
const SCOPED_DECLARED_FLAGS_PATH = /^command_flags\.\d+\.flags$/u;

/**
 * In a command-scoped `pm contracts` result, the command's declared flags are
 * the rows a caller asked for, so the budget sheds per-flag invocation detail
 * and inherited host rows before it trims them (pm-6vk110). An unscoped
 * catalog keeps the default order, which drops whole commands first. Callers
 * pass the unprojected result, so an --output-include that drops `selected`
 * keeps the scope.
 */
function contractsDeclaredFlagsDeferred(
  command: string,
  source: Record<string, unknown>,
): (path: string) => boolean {
  const scoped =
    command === "contracts" &&
    isRecord(source.selected) &&
    source.selected.command_scoped === true;
  return (path) => scoped && SCOPED_DECLARED_FLAGS_PATH.test(path);
}

/** Apply universal field, row, and token bounds and attach an exact receipt. */
export function applyReadOutputDimensions<
  Result extends Record<string, unknown>,
  Options extends Record<string, unknown> = Record<string, unknown>,
>(
  command: string,
  options: Options,
  result: Result,
): ReadOutputResultForSession<Result, Options> {
  const resolved = resolveReadOutputDimensions(command, options);
  if (!resolved) return result as ReadOutputResultForSession<Result, Options>;
  return withRowSizes(() => fitReadOutput(command, options, result, resolved));
}

/** Project, bound and measure a read whose dimensions are resolved. */
function fitReadOutput<
  Result extends Record<string, unknown>,
  Options extends Record<string, unknown>,
>(
  command: string,
  options: Options,
  result: Result,
  resolved: PmResolvedReadOutputDimensions,
): ReadOutputResultForSession<Result, Options> {
  const format = readOutputMeasurementFormat(options);
  const session = parseReadOutputSession(
    options.outputSession ?? options.output_session,
  );
  const rawCursor = options.outputCursor ?? options.output_cursor;
  const cursor =
    typeof rawCursor === "string"
      ? decodeReadOutputContinuationCursor(rawCursor)
      : undefined;
  const requested = requestedDimensions(resolved);
  const continuationReadyResult = attachValidateDiagnosticRowContract(
    resolved.command,
    result,
  );
  if (
    cursor === undefined &&
    canReturnReadOutputUnchanged(
      resolved,
      session,
      continuationReadyResult,
      format,
      options,
    )
  ) {
    return continuationReadyResult as ReadOutputResultForSession<Result, Options>;
  }
  const bindingBudget = resolveBindingReadOutputBudget(resolved, session);
  const projection = projectReadOutputRows(
    continuationReadyResult,
    resolved,
    session,
    cursor,
    options,
  );
  let projected = projection.projected;
  preserveReadOutputRowContract(
    projected,
    projected,
    options.outputRowContract === false,
  );
  // An intent layer that already omitted the result makes the whole envelope
  // unsuccessful; the shared receipt must agree with it (GH-1662).
  const intentOmitted = isReadResultOmittedForBudget(projected);
  const receipt: PmReadOutputReceipt = {
    contract_version: 1,
    command: resolved.command,
    requested_dimensions: requested,
    ...readOutputBudgetReceiptFields(bindingBudget, projected),
    precedence: resolved.precedence,
    ...canonicalReadOutputReceiptFields(resolved),
    legacy_aliases_used: resolved.legacy_aliases_used,
    migration_hints: resolved.migration_hints,
    estimated_tokens: 0,
    within_budget: !intentOmitted,
    strings_compacted: false,
    rows_compacted: false,
    result_omitted: intentOmitted,
  };
  projected.read_output = receipt;
  const estimateMirror = resolveReadOutputPassHooks(options)?.mirrorEstimate;
  if (estimateMirror !== undefined) mirrorReadOutputReceiptEstimate(receipt, estimateMirror);
  projected =
    session === undefined
      ? projected
      : attachReadOutputSessionContracts(projected, session, receipt, format);
  updateReadOutputReceiptEstimate(projected, receipt, format);
  if (
    bindingBudget !== undefined &&
    receipt.estimated_tokens > bindingBudget.tokens
  ) {
    const brief = projectReadOutputItemToBrief(
      resolved.command,
      options,
      projected,
    );
    if (brief !== undefined) {
      receipt.applied_depth = "brief";
      receipt.degradation_reason = "output_budget_reached";
      preserveReadOutputRowContract(projected, brief);
      projected = stabilizeReadOutputReceiptEstimates(brief, options);
    }
    if (receipt.estimated_tokens > bindingBudget.tokens) {
      projected = compactReadOutputProjection(
        projected,
        projected,
        continuationReadyResult.count_only === true,
        resolved,
        receipt,
        bindingBudget,
        session,
        projection.continuationState,
        receipt.estimated_tokens,
        format,
        // The scope is read from the unprojected result, so an --output-include that drops selected keeps it.
        contractsDeclaredFlagsDeferred(resolved.command, continuationReadyResult),
      );
    }
  }
  if (
    bindingBudget !== undefined &&
    receipt.estimated_tokens > bindingBudget.tokens
  ) {
    return omitReadOutputForBudget(
      resolved,
      requested,
      session,
      bindingBudget,
      receipt.estimated_tokens,
      format,
    ) as ReadOutputResultForSession<Result, Options>;
  }
  return projected as ReadOutputResultForSession<Result, Options>;
}

/**
 * Whether a built-in read intent (`--for <intent>`) omitted its result because
 * even its most compact projection exceeds the intent token budget.
 */
function isContextIntentResultOmitted(result: unknown): boolean {
  return (
    isRecord(result) &&
    isRecord(result.context_intent) &&
    result.context_intent.result_omitted === true
  );
}

/**
 * Whether a read envelope withheld its requested result for a budget: the
 * shared `output_budget_exceeded` branch or an omitted read-intent result.
 * Transports treat both as unsuccessful (CLI exit 2).
 */
export function isReadResultOmittedForBudget(result: unknown): boolean {
  return isReadOutputBudgetExceeded(result) || isContextIntentResultOmitted(result);
}

/** Narrow a universal read result to its budget-omission branch. */
export function isReadOutputBudgetExceeded(
  result: unknown,
): result is PmReadOutputBudgetExceeded {
  return (
    isRecord(result) &&
    isRecord(result.output_budget_exceeded) &&
    result.output_budget_exceeded.omitted_result === true &&
    result.output_budget_exceeded.reason === "requested_budget_infeasible"
  );
}

/** Resolve only the canonical renderer override for shared CLI output code. */
export function resolveReadOutputEncoding(
  command: string,
  options: Record<string, unknown>,
): "json" | "toon" | undefined {
  const canonical = options.outputFormat ?? options.output_format;
  if (canonical === "json" || canonical === "toon") return canonical;
  const encoding = resolveReadOutputDimensions(command, options)?.encoding;
  return encoding?.value === "json" || encoding?.value === "toon"
    ? encoding.value
    : undefined;
}
