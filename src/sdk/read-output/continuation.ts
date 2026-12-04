/**
 * @module sdk/read-output/continuation
 *
 * Encodes, validates, and applies stable continuations for declared read-output
 * row collections while keeping cursor mechanics separate from dimension
 * resolution and budget policy.
 */
import { createHash } from "node:crypto";

import { EXIT_CODE } from "../../core/shared/constants.js";
import { PmCliError } from "../../core/shared/errors.js";
import { stableStringify } from "../../core/shared/serialization.js";
import { isCompactedCursorArgument } from "../../core/shared/text-normalization.js";
import type {
  PmReadOutputCursorEnvelope,
  PmReadOutputSurface,
} from "../read-output-contracts.js";
import { resolveReadOutputSurface } from "../read-output-contracts.js";
import {
  type PmReadOutputRowCollection,
  readOutputContinuationRowCollections,
  sliceReadOutputRowCollection,
} from "../read-output-rows.js";

import {
  PM_READ_OUTPUT_TAIL_RETENTION_POLICIES,
  readOutputRetainsTail,
} from "./tail-retention.js";

const MAX_READ_OUTPUT_CURSOR_LENGTH = 4096;

const HEALTH_TELEMETRY_VOLATILE_DETAIL_FIELDS = Object.freeze([
  "queue_draining",
  "queue_entries",
  "queue_exists",
  "queue_high_retry_entries",
  "queue_invalid_rows",
  "queue_max_attempts",
  "queue_rows_total",
  "queue_size_bytes",
  "pending_otel_spans",
  "last_attempted_flush_at",
  "last_failed_flush_at",
  "last_otel_attempt_at",
  "last_otel_failure_at",
  "last_otel_success_at",
  "last_successful_flush_at",
] as const);

/** Stable snapshot policy for a read surface whose probes refresh observation metadata. */
export interface PmReadOutputContinuationFingerprintPolicy {
  /** Version included in fingerprints so policy changes invalidate older cursors. */
  version: 3;
  /** Declared continuation row paths governed by this policy. */
  paths: readonly string[];
  /** Exact direct detail fields excluded for each named dynamic row. */
  ignored_detail_field_names_by_row: Readonly<
    Record<string, readonly string[]>
  >;
  /** Exact top-level fields excluded from every row: observation timestamps a repeated read refreshes. */
  ignored_row_field_names?: readonly string[];
  /** Promise that verdicts, stable configuration, and nonvolatile evidence remain bound. */
  guarantee: "nonvolatile_snapshot_and_stable_configuration";
}

/** Command-specific exceptions to complete-row continuation fingerprinting. */
export const PM_READ_OUTPUT_CONTINUATION_FINGERPRINT_POLICIES: Readonly<
  Partial<
    Record<PmReadOutputSurface, PmReadOutputContinuationFingerprintPolicy>
  >
> = Object.freeze({
  health: Object.freeze({
    version: 3,
    paths: Object.freeze(["checks"]),
    ignored_detail_field_names_by_row: Object.freeze({
      telemetry: HEALTH_TELEMETRY_VOLATILE_DETAIL_FIELDS,
    }),
    guarantee: "nonvolatile_snapshot_and_stable_configuration",
  }),
  // An online manage read refreshes each package's update-check timestamp even when nothing changed;
  // versions, commits and update verdicts stay bound (pm-bmov36).
  "package-manage": Object.freeze({
    version: 3,
    paths: Object.freeze(["details.extensions"]),
    ignored_detail_field_names_by_row: Object.freeze({}),
    ignored_row_field_names: Object.freeze(["last_update_check_at"]),
    guarantee: "nonvolatile_snapshot_and_stable_configuration",
  }),
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Recount a tail-retention surface's declared delivered-row counters from the
 * rows actually delivered (notes report structured_event_count for the
 * returned projection). Delivered rows are a contiguous newest tail ending at
 * `end` of the producer's rows, so the unprojected producer rows are counted:
 * they keep the classification fields that a field projection may drop.
 */
export function refreshReadOutputDeliveredRowCounters(
  result: Record<string, unknown>,
  command: PmReadOutputSurface,
  producer: Record<string, unknown> = result,
  end?: number,
): void {
  const policy = Object.hasOwn(PM_READ_OUTPUT_TAIL_RETENTION_POLICIES, command)
    ? PM_READ_OUTPUT_TAIL_RETENTION_POLICIES[command]
    : undefined;
  if (policy?.delivered_row_counters === undefined) return;
  const path = policy.paths[0]!;
  const rows = result[path];
  const producerRows = producer[path];
  if (!Array.isArray(rows) || !Array.isArray(producerRows)) return;
  const stop = end ?? producerRows.length;
  const delivered = producerRows.slice(Math.max(0, stop - rows.length), stop);
  for (const counter of policy.delivered_row_counters) {
    if (typeof result[counter.key] !== "number") continue;
    result[counter.key] = delivered.filter(
      (row) => isRecord(row) && row[counter.field] === counter.equals,
    ).length;
  }
}

function normalizeReadOutputFingerprintValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(normalizeReadOutputFingerprintValue);
  }
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      normalizeReadOutputFingerprintValue(entry),
    ]),
  );
}

function normalizeReadOutputFingerprintRow(
  value: unknown,
  policy: PmReadOutputContinuationFingerprintPolicy,
): unknown {
  if (!isRecord(value)) return normalizeReadOutputFingerprintValue(value);
  const rowName = typeof value.name === "string" ? value.name : undefined;
  const ignoredDetailFields =
    rowName !== undefined &&
    Object.hasOwn(policy.ignored_detail_field_names_by_row, rowName)
      ? policy.ignored_detail_field_names_by_row[rowName]
      : undefined;
  const ignoredRowFields = policy.ignored_row_field_names ?? [];
  // A policy never empties a row: when a projection delivers only ignored fields, the row is fingerprinted whole.
  const kept = Object.entries(value).filter(([key]) => !ignoredRowFields.includes(key));
  return Object.fromEntries(
    (kept.length > 0 ? kept : Object.entries(value))
      .map(([key, entry]) => {
        if (key !== "details" || !ignoredDetailFields || !isRecord(entry)) {
          return [key, normalizeReadOutputFingerprintValue(entry)];
        }
        return [
          key,
          Object.fromEntries(
            Object.entries(entry)
              .filter(([detailKey]) => !ignoredDetailFields.includes(detailKey))
              .map(([detailKey, detailValue]) => [
                detailKey,
                normalizeReadOutputFingerprintValue(detailValue),
              ]),
          ),
        ];
      }),
  );
}

function normalizeReadOutputFingerprintSnapshot(
  value: unknown[] | Record<string, unknown>,
  policy: PmReadOutputContinuationFingerprintPolicy,
): unknown[] | Record<string, unknown> {
  // A keyed collection (an object map an output_format service returns) holds one row per key, as an array holds
  // one per element, so the policy normalizes each entry under its key (Codex review round 35 of PR #1815).
  return Array.isArray(value)
    ? value.map((row) => normalizeReadOutputFingerprintRow(row, policy))
    : Object.fromEntries(
        Object.entries(value).map(([key, row]) => [key, normalizeReadOutputFingerprintRow(row, policy)]),
      );
}

/** Fingerprint the policy-normalized row snapshot so stable evidence changes fail closed. */
export function readOutputCollectionFingerprint(
  path: string,
  value: unknown[] | Record<string, unknown>,
  command?: PmReadOutputSurface,
): string {
  const policy = command
    ? PM_READ_OUTPUT_CONTINUATION_FINGERPRINT_POLICIES[command]
    : undefined;
  const policyApplies = policy?.paths.includes(path) === true;
  const rows = policyApplies ? normalizeReadOutputFingerprintSnapshot(value, policy) : value;
  return createHash("sha256")
    .update(
      stableStringify({
        path,
        // stableStringify sorts object keys, but pagination slices a keyed collection in its entry order, so the
        // fingerprint binds that order as [key, row] pairs (Codex review round 36 of PR #1815), tagged so a keyed
        // collection never matches an array that holds the same pairs (round 37). Array hashes are unchanged.
        value: Array.isArray(rows) ? rows : { keyed_entries: Object.entries(rows) },
        ...(policyApplies
          ? { fingerprint_policy_version: policy.version }
          : {}),
      }),
    )
    .digest("base64url")
    .slice(0, 16);
}

/** Encode one stable declared-row continuation for CLI, SDK, and MCP callers. */
export function encodeReadOutputContinuationCursor(
  cursor: Omit<PmReadOutputCursorEnvelope, "version">,
): string {
  return Buffer.from(
    JSON.stringify({
      v: 1,
      c: cursor.command,
      p: cursor.path,
      o: cursor.offset,
      n: cursor.total_rows,
      f: cursor.fingerprint,
      ...(cursor.direction === "backward" ? { d: "b" } : {}),
    }),
    "utf8",
  ).toString("base64url");
}

/** Validate command identities without requiring an extension to be activated merely to decode a cursor. */
function isReadOutputCursorCommand(value: unknown): boolean {
  return typeof value === "string" && (resolveReadOutputSurface(value) === value || /^extension:\S(?:[^\r\n]*\S)?$/u.test(value));
}

/** A cursor is forward when it carries no direction, and backward only as `b`. */
function isReadOutputCursorDirection(value: unknown): boolean {
  return value === undefined || value === "b";
}

/** Explain an output cursor that a compacted read shortened (GH-1710). */
function assertReadOutputCursorNotCompacted(raw: string): void {
  if (isCompactedCursorArgument(raw)) {
    throw new PmCliError(
      "The read-output continuation cursor was shortened by output compaction: it contains an ellipsis, which no cursor encoder emits.",
      EXIT_CODE.USAGE,
      {
        code: "read_output_cursor_invalid",
        reason: "cursor_compacted",
        required: "Pass the whole cursor the previous page emitted; a shortened cursor cannot resume the read.",
        nextSteps: [
          "Re-read the previous page with a larger --output-budget (or --output-budget unbounded) and pass its whole output_cursor to --output-cursor.",
        ],
      },
    );
  }
}

/** Decode and validate one universal declared-row continuation cursor. */
export function decodeReadOutputContinuationCursor(
  raw: string,
): PmReadOutputCursorEnvelope {
  assertReadOutputCursorNotCompacted(raw);
  if (raw.length > MAX_READ_OUTPUT_CURSOR_LENGTH) {
    throw new PmCliError(
      "The read-output continuation cursor is malformed or unsupported.",
      EXIT_CODE.USAGE,
      { code: "read_output_cursor_invalid" },
    );
  }
  let candidate: unknown;
  try {
    candidate = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    candidate = null;
  }
  if (
    !isRecord(candidate) ||
    candidate.v !== 1 ||
    !isReadOutputCursorCommand(candidate.c) ||
    typeof candidate.p !== "string" ||
    candidate.p.length === 0 ||
    !Number.isSafeInteger(candidate.o) ||
    (candidate.o as number) < 0 ||
    !Number.isSafeInteger(candidate.n) ||
    (candidate.n as number) < 1 ||
    typeof candidate.f !== "string" ||
    candidate.f.length === 0 ||
    !isReadOutputCursorDirection(candidate.d)
  ) {
    throw new PmCliError(
      "The read-output continuation cursor is malformed or unsupported.",
      EXIT_CODE.USAGE,
      { code: "read_output_cursor_invalid" },
    );
  }
  return {
    version: 1,
    command: candidate.c as PmReadOutputSurface,
    path: candidate.p as string,
    offset: candidate.o as number,
    total_rows: candidate.n as number,
    fingerprint: candidate.f as string,
    ...(candidate.d === "b" ? { direction: "backward" as const } : {}),
  };
}

/** Place every non-passing assurance assertion before passing evidence. */
export function prioritizeAssuranceAssertions(
  result: Record<string, unknown>,
): Record<string, unknown> {
  if (!Array.isArray(result.assertions)) return result;
  const priority = (row: unknown): number => {
    if (!isRecord(row) || row.verdict === "pass") return 4;
    if (row.verdict === "retired") return 3;
    return row.enforcement === "block" ? 0 : row.enforcement === "warn" ? 1 : 2;
  };
  return {
    ...result,
    assertions: result.assertions
      .map((row, index) => ({ row, index }))
      .sort(
        (left, right) =>
          priority(left.row) - priority(right.row) || left.index - right.index,
      )
      .map(({ row }) => row),
    budget_retention_policy: "verdict_priority",
  };
}

/**
 * Whether a cursor still matches the rows it was issued against: the bound
 * collection when the intent layer registered one, else the result's own.
 * A cursor an earlier release issued over a string-compacted intent page
 * fingerprinted the compacted rows, so it fails closed here and the caller
 * restarts the bounded read: accepting that fingerprint as well would let an
 * edit that compacts to the same text replay a current cursor (GH-1753).
 */
function continuationMatches(
  result: Record<string, unknown>,
  command: PmReadOutputSurface,
  cursor: PmReadOutputCursorEnvelope,
  bindings: ReadonlyMap<string, PmReadOutputRowCollection> | undefined,
): boolean {
  const own = readOutputContinuationRowCollections(result).find((entry) => entry.path === cursor.path);
  if (!own) return false;
  const bound = bindings?.get(cursor.path) ?? own;
  const totalRows = Array.isArray(bound.value) ? bound.value.length : Object.keys(bound.value).length;
  // A cursor issued under the other retention direction would page the wrong
  // end of the collection, so it is as stale as a changed snapshot.
  const backward = readOutputRetainsTail(command, cursor.path);
  if (totalRows !== cursor.total_rows || cursor.offset > totalRows || backward !== (cursor.direction === "backward")) return false;
  return readOutputCollectionFingerprint(cursor.path, bound.value, command) === cursor.fingerprint;
}

/**
 * Validate and apply a continuation suffix to its declared row collection.
 * `bindings` names the collections the cursor was issued against when they
 * differ from the result's own: an intent read's charged second pass keeps a
 * prefix of the rows its first pass kept, so the cursor validates against the
 * first pass's collection and slices the delivered one (GH-1753).
 */
export function applyReadOutputContinuation(
  result: Record<string, unknown>,
  command: PmReadOutputSurface,
  cursor: PmReadOutputCursorEnvelope | undefined,
  bindings?: ReadonlyMap<string, PmReadOutputRowCollection>,
): Record<string, unknown> {
  if (!cursor) return result;
  if (cursor.command !== command) {
    throw new PmCliError(
      `The read-output cursor belongs to ${cursor.command}, not ${command}.`,
      EXIT_CODE.USAGE,
      { code: "read_output_cursor_command_mismatch" },
    );
  }
  if (!continuationMatches(result, command, cursor, bindings)) {
    throw new PmCliError(
      "The read-output continuation no longer matches the declared row collection; restart the bounded read.",
      EXIT_CODE.USAGE,
      { code: "read_output_cursor_stale" },
    );
  }
  if (!readOutputRetainsTail(command, cursor.path)) return sliceReadOutputRowCollection(result, cursor.path, cursor.offset);
  // A replayed annotation page reports the rows it delivers even when no
  // further compaction runs to recount them.
  const sliced = sliceReadOutputRowCollection(result, cursor.path, 0, cursor.offset);
  for (const key of ["count", "returned_count"] as const) {
    if (typeof sliced[key] === "number") sliced[key] = cursor.offset;
  }
  // An older page still reports the complete collection beside its count; a
  // producer total already counts it, otherwise the cursor's snapshot does.
  const totalKey = PM_READ_OUTPUT_TAIL_RETENTION_POLICIES[command]!.total_key;
  if (typeof sliced[totalKey] !== "number") sliced[totalKey] = cursor.total_rows;
  return sliced;
}
