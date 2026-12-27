/**
 * @module core/shared/errors
 *
 * Provides shared primitives and utilities for Errors.
 */
/** Shared request identity for each canonical retry evidence state. */
interface PmTokenBudgetRecoveryBase {
  /** Estimated tokens requested by the failed query. */
  requested_tokens: number;
  /** The emitted retry preserves selection and makes its encoding explicit. */
  basis: "canonical_retry";
}

/** Verified budget advice, narrowed by the evidence established for the preserved retry. */
export type PmTokenBudgetRecovery = PmTokenBudgetRecoveryBase & (
  | {
      /** Every smaller positive budget was checked before proving this minimum. */
      minimum_status: "exact";
      /** Verified working budget; runtime validation also requires equality with the minimum. */
      feasible_tokens: number;
      /** Proved global minimum for the canonical retry. */
      minimum_feasible_tokens: number;
      /** A successful verification has no unavailable cause. */
      reason?: undefined;
    }
  | {
      /** A working budget is verified, while a global minimum remains unproved. */
      minimum_status: "feasible_only";
      /** Verified working budget for the canonical retry. */
      feasible_tokens: number;
      /** No exact minimum is claimed for a partial search. */
      minimum_feasible_tokens: null;
      /** A successful verification has no unavailable cause. */
      reason?: undefined;
    }
  | {
      /** Bounded recovery could not establish a working budget. */
      minimum_status: "unavailable";
      /** No working budget was verified. */
      feasible_tokens: null;
      /** No minimum can be claimed without a working budget. */
      minimum_feasible_tokens: null;
      /** Why recovery could not establish a working budget within its work limits. */
      reason: "query_cost_limit" | "search_limit" | "output_constraints";
    }
);

/** Carries structured recovery guidance attached to expected pm CLI errors. */
export interface PmCliErrorRecoveryPayload {
  /** Strategy used to control recovery behavior. */
  recovery_mode?: "compact";
  /** Value that configures or reports attempted command for this contract. */
  attempted_command?: string;
  /** Value that configures or reports normalized args for this contract. */
  normalized_args?: string[];
  /** Positional tokens paired with their parser roles for unambiguous recovery. */
  parsed_positionals?: Array<{ role: string; value: string }>;
  /** Value that configures or reports provided fields for this contract. */
  provided_fields?: string[];
  /** Value that configures or reports missing for this contract. */
  missing?: string[];
  /** Value that configures or reports missing required fields for this contract. */
  missing_required_fields?: string[];
  /** Value that configures or reports suggested flags for this contract. */
  suggested_flags?: string[];
  /** Complete allowed value set for a refused positional or enum token. */
  allowed_values?: string[];
  /** Ranked command paths that accept an option rejected on the attempted path. */
  candidate_commands?: string[];
  /** Complete number of accepting command paths before the recovery ceiling. */
  candidate_commands_total?: number;
  /** Whether additional accepting command paths were omitted from this payload. */
  candidate_commands_truncated?: boolean;
  /** Declared lexicon membership of an option rejected by the attempted path. */
  option_scope?: "declared_on_path" | "declared_elsewhere" | "declared_nowhere";
  /** Value that configures or reports suggested retry for this contract. */
  suggested_retry?: string;
  /** Tokenized retry arguments for direct execution without reparsing display text. */
  suggested_retry_args?: string[];
  /** Bounded, verified token-budget guidance for an executable context retry. */
  token_budget?: PmTokenBudgetRecovery;
  /** Elapsed time in milliseconds for retry after. */
  retry_after_ms?: number;
  /** Milliseconds a refused lock acquisition waited before giving up. */
  waited_ms?: number;
  /** Lock generations observed to change hands while the refused acquisition waited. */
  owner_handoffs?: number;
  /** Value that configures or reports fallback candidates for this contract. */
  fallback_candidates?: Array<{
    source: string;
    command: string;
    reason: string;
  }>;
  /** Value that configures or reports next best command for this contract. */
  next_best_command?: string;
}

/** One JSON value inside producer-owned error diagnostics. */
export type PmCliErrorDetailValue =
  | null
  | boolean
  | number
  | string
  | PmCliErrorDetailValue[]
  | { [key: string]: PmCliErrorDetailValue };

/**
 * Producer-owned structured diagnostics for an expected error (GH-1631). The
 * host renders them as-is in structured error output, bounded by
 * `PM_CLI_ERROR_DETAILS_LIMITS`, and never sends them to telemetry or crash
 * reporting.
 */
export type PmCliErrorDetails = { [key: string]: PmCliErrorDetailValue };

/** Why a producer's diagnostics could not be rendered. */
export type PmCliErrorDetailsRejection =
  | "not_plain_object"
  | "unsupported_value"
  | "non_finite_number"
  | "malformed_unicode"
  | "reserved_key"
  | "depth_limit"
  | "byte_limit"
  | "diagnostic_budget";

/** Host-set receipt that replaces diagnostics the host could not render. */
export interface PmCliErrorDetailsOmission {
  /** Stable reason the diagnostics were withheld. */
  reason: PmCliErrorDetailsRejection;
  /** Bounded JSON path of the first offending value, when the shape was refused. */
  path?: string;
  /** Byte ceiling that applied. */
  byte_limit: number;
}

/** Documents the pm cli error context payload exchanged by command, SDK, and package integrations. */
export interface PmCliErrorContext {
  /** Durable writes completed before refusal; paths are relative to the selected tracker. */
  side_effects?: Array<{
    /** Tracker-relative audit stream that was appended. */
    path: string;
    /** Immutable operation written to that stream. */
    op: string;
    /** Sealed record identity when supplied by the history writer. */
    record_hash?: string;
  }>;
  /** Admission completed before any mutation; omitted when writes may have occurred. */
  changed?: false;
  /** Value that configures or reports code for this contract. */
  code?: string;
  /** Original typed diagnostic retained when recovery also fails. */
  original_code?: string;
  /** Canonical existing item identity returned by a refused create operation. */
  id?: string;
  /** Actual persisted existing-item path returned by a refused create operation. */
  path?: string;
  /** Item whose document could not be decoded or parsed. */
  item_id?: string;
  /** Unfinished transactions that a refused operation would have cut off from what they still need. */
  transaction_ids?: string[];
  /** Ordered mutation that failed semantic preview validation. */
  transaction_operation?: {
    /** Zero-based position in the resolved batch. */
    index: number;
    /** Mutation kind from the resolved batch. */
    op: string;
    /** Resolved target identity. */
    id: string;
  };
  /** Bounded storage coordinate for a refused preview entry; never an absolute path or link target. */
  preview_storage?: {
    /** Fixed storage category, available even when the entry name must be hidden. */
    storage_area: string;
    /** Safe tracker-relative path with portable slash separators, when available. */
    relative_entry?: string;
    /** Whether the coordinate was withheld because it was unsafe, absent, or overlong. */
    entry_redacted: boolean;
  };
  /** Verified retained deletion and the latest recoverable durable address. */
  tombstone?: {
    /** The retained stream proves the item is currently deleted. */
    deleted: true;
    /** Timestamp of the most recent recorded deletion. */
    deleted_at: string;
    /** Whether a retained materialized state has an unambiguous recovery address. */
    recoverable: boolean;
    /** Durable version before deletion, or null when compaction lost the mapping. */
    last_materialized_version: number | null;
  };
  /** Bounded policy violations explaining a refused mutation without item values. */
  policy_violations?: Array<{
    /** Stable declaration that refused the mutation. */
    policy_id: string;
    /** Requirement kind evaluated by the policy engine. */
    rule: string;
    /** Workspace-authored rationale, when declared. */
    description?: string;
    /** Required metadata paths absent from the proposed record. */
    missing_fields: string[];
  }>;
  /** Total violations before the diagnostic's three-policy ceiling. */
  policy_violation_count?: number;
  /** Exact filesystem path of the unreadable item document. */
  item_path?: string;
  /** Tracker-relative documents claiming the same item identity. */
  paths?: string[];
  /** Original document size before decoding or parsing. */
  byte_length?: number;
  /** Whether the original item document contained no bytes. */
  empty?: boolean;
  /** Stable failure class within the operation-specific error code. */
  reason?: string;
  /** Metadata field responsible for a validation failure, when known. */
  field?: string;
  /** Accepted scalar spellings from the active validation domain, without parsing diagnostic prose. */
  allowed?: string[];
  /** Original branch coordinates of a scalar patch that cannot safely join a history union. */
  history_merge?: {
    /** Side supplying the original event. */
    branch: "ours" | "theirs";
    /** One-based history entry position in that branch. */
    line: number;
    /** Original history operation name. */
    op: string;
    /** Zero-based operation index within the normalized scalar patch. */
    patch_index: number;
    /** JSON pointer of the operation that refused replay. */
    patch_path: string;
  };
  /** Assurance gate whose evaluation was refused, when known. */
  gate_id?: string;
  /** Assurance assertion whose evaluation was refused, when known. */
  assertion_id?: string;
  /** Assurance measurement whose source could not resolve, when known. */
  measurement_id?: string;
  /** Assurance measurement source kind involved in a refusal, when known. */
  source_kind?: string;
  /** Source item whose endpoint metadata violated a relationship contract. */
  source_id?: string;
  /** Source item creation time used to evaluate a temporal relationship contract. */
  source_created_at?: string;
  /** Target item whose endpoint metadata violated a relationship contract. */
  target_id?: string;
  /** Target item creation time used to evaluate a temporal relationship contract. */
  target_created_at?: string;
  /** Temporal relationship rule evaluated for the source and target. */
  temporal_order?: string;
  /** Active one-edge relationship constraint violated by a prospective mutation. */
  relationship_cardinality?: {
    /** Canonical registered relationship kind. */
    kind: string;
    /** Endpoint orientation whose multiplicity is constrained. */
    direction: "outgoing" | "incoming";
    /** Node whose one-edge constraint would be exceeded. */
    node_id: string;
    /** Distinct conflicting logical endpoints in deterministic order. */
    endpoint_ids: string[];
  };
  /** Validate or health check selected by an assurance source, when known. */
  check?: string;
  /** Serialization format involved in a parse failure. */
  format?: string;
  /** CLI flag whose supplied value violated a shared mutation grammar. */
  flag?: string;
  /** Supplied scalar value that violated a shared mutation grammar. */
  value?: string;
  /** Item format version involved in a compatibility failure. */
  format_version?: number;
  /** Schema type that determines the shape and validation rules for this value. */
  type?: string;
  /** Value that configures or reports required for this contract. */
  required?: string;
  /** Value that configures or reports why for this contract. */
  why?: string;
  /** Filesystem path selected by target resolution, when relevant. */
  resolved_path?: string;
  /** Filesystem path from which target resolution began, when relevant. */
  requested_path?: string;
  /** Safer explicit filesystem target suggested for recovery. */
  suggested_path?: string;
  /** Value that configures or reports examples for this contract. */
  examples?: string[];
  /** Value that configures or reports next steps for this contract. */
  nextSteps?: string[];
  /**
   * The refusal rejects the URL credentials carried by `source` (an option,
   * environment variable or field name), such as an identity with userinfo,
   * so recovery never advises restoring those redacted credentials: replaying
   * with them reproduces this refusal (GH-1757). `source` is a code-defined
   * label, never caller input: guidance prints it unredacted.
   */
  url_credentials_rejected?: { source: string };
  /** Exact selectors that could not be matched by a lossless removal. */
  unmatched?: string[];
  /** Dependency selectors that matched no stored edge. */
  unmatched_selectors?: Array<{
    id: string;
    kind?: string;
    source_kind?: string;
    author?: string;
    created_at?: string;
  }>;
  /** Compact stored dependency identities available when a removal failed. */
  available_dependencies?: Array<{
    id: string;
    kind: string;
    source_kind?: string;
    author?: string;
    created_at?: string;
  }>;
  /** Exact verifier findings that caused an integrity-sensitive operation to refuse. */
  verification_errors?: string[];
  /** Local dependency targets that could not be resolved before mutation. */
  unresolved_targets?: string[];
  /** Available history bounds for a failed point-in-time read or restore target. */
  valid_range?: {
    /** Earliest available one-based version, or null for an empty stream. */
    first_version: number | null;
    /** Latest available one-based version, or null for an empty stream. */
    last_version: number | null;
    /** Earliest available history timestamp, or null for an empty stream. */
    first_timestamp: string | null;
    /** Latest available history timestamp, or null for an empty stream. */
    last_timestamp: string | null;
  };
  /** Principal that currently holds the item behind an `already_claimed_by` refusal. */
  claimed_by?: string;
  /** When that holder took the item, from the latest assignee change in history; null when history is unavailable. */
  claimed_at?: string | null;
  /** Whether the holder arrived through an explicit claim or a metadata assignment; `unknown` when history cannot say. */
  claim_source?: "claim" | "assignment" | "unknown";
  /** Holder activity and stale-claim policy behind an `already_claimed_by` or `stale_claim_takeover_refused` refusal (GH-1336). */
  claim_activity?: {
    /** Most recent valid item `updated_at` or history timestamp, or null when neither parses. */
    last_activity_at: string | null;
    /** Present when the history stream exists but could not be read: idleness cannot be established, so the claim is never judged stale. */
    history_unreadable?: true;
    /** Present when the readable stream cannot prove the holder's idleness: no original record sets the holder, or after it a salvage discarded, a repair, redaction or merge reconcile rewrote, or a workspace restore replaced records. The claim is then never judged stale. */
    unproven_activity?: "claim_record_unavailable" | "discarded_history_tail" | "rewritten_history" | "workspace_restored";
    /**
     * Holder activity under the stale-work policy: `stale` when idleness is
     * proven past the threshold, `active` when recorded activity is recent,
     * and `unknown` when the history is unreadable, cannot prove idleness, or
     * no valid activity time is recorded (GH-1774). pm always sets it;
     * evidence built by an older producer may omit it, and readers then
     * derive it from the other fields.
     */
    state?: "active" | "stale" | "unknown";
    /** Whole hours since `claimed_at`, or null when the claim time is unknown. */
    claim_age_hours: number | null;
    /** Whole hours since `last_activity_at`, or null when the activity time is unknown. */
    idle_hours: number | null;
    /** The stale-work policy the claim was judged against. */
    stale_policy: {
      /** Setting that owns the inactivity threshold. */
      setting: "mutation_guard.stale_in_progress_hours";
      /** Configured threshold in whole hours. */
      threshold_hours: number;
      /** Whether the claim's idle time meets the threshold, so `--takeover-stale` may take it. */
      stale: boolean;
      /** When the claim becomes eligible for `--takeover-stale` if nothing else is recorded; null when unknown or beyond the Date range. */
      eligible_at: string | null;
    };
  };
  /** Lease a refused `lock_lost` commit held when it tried to commit. */
  lease?: {
    /** Principal recorded as the lease owner. */
    owner: string;
    /** When the lease's lock generation was published. */
    acquired_at: string;
    /** Stale-lock lifetime the lease was acquired under. */
    ttl_seconds: number;
    /** When the lease became reclaimable by TTL. */
    expires_at: string;
  };
  /** Lock generation observed at a refused `lock_lost` commit, or null when no lock exists. */
  current_owner?: {
    /** Principal recorded as the current lock owner. */
    owner: string;
    /** Process that published the current lock generation. */
    pid: number;
    /** When the current lock generation was published. */
    created_at: string;
    /** Stale-lock lifetime of the current lock generation. */
    ttl_seconds: number;
  } | null;
  /** Tracker-relative lock path component that a refused `lock_path_unsafe` acquisition could not prove confined. */
  lock_component?: string;
  /** Revision a refused compare-and-set write expected, or null when it required absence. */
  expected_revision?: string | null;
  /** Revision found at a refused compare-and-set write, or null when the target was absent. */
  current_revision?: string | null;
  /** Value that configures or reports recovery for this contract. */
  recovery?: PmCliErrorRecoveryPayload;
  /**
   * Producer-owned structured diagnostics: plain JSON the host renders whole
   * in `--json`, text and MCP error output when it fits the declared ceiling,
   * and otherwise replaces with a `details_omitted` receipt. Never sent to
   * telemetry or crash reporting.
   */
  details?: PmCliErrorDetails;
  /**
   * Host-set receipt recorded instead of `details` when they could not be
   * admitted (for example oversized at construction). Producers set `details`;
   * the host owns this field and never sends it to telemetry or crash reporting.
   */
  details_omitted?: PmCliErrorDetailsOmission;
}

/** Implements the exported pm cli error runtime abstraction for core/shared/errors.ts. */
export class PmCliError extends Error {
  /** Value that configures or reports exit code for this contract. */
  public readonly exitCode: number;
  /** Stable machine-readable code mirrored from context for direct SDK consumption. */
  public readonly code?: string;
  /** Value that configures or reports context for this contract. */
  public readonly context: PmCliErrorContext;

  /** Value that configures or reports constructor for this contract. */
  constructor(
    message: string,
    exitCode: number,
    context: PmCliErrorContext = {},
  ) {
    super(message);
    this.name = "PmCliError";
    this.exitCode = exitCode;
    this.context = context;
    this.code = context.code;
  }
}
