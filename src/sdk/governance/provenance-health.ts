/**
 * @module sdk/governance/provenance-health
 *
 * Reads bounded, privacy-safe provenance resolver outcomes for health checks.
 */
import { isUtf8 } from "node:buffer";
import fs from "node:fs/promises";
import path from "node:path";
import {
  resealHistoryRewrite,
  verifyHistoryRecordHash,
} from "../../core/history/history.js";
import { isMillisecondPrecisionRfc3339DateTime } from "../../core/shared/time.js";
import type { HistoryEntry } from "../../types/index.js";

/** Aggregated resolver attempts for one harness provenance dimension. */
export interface ProvenanceResolverHealthOutcome {
  /** Detected harness namespace. */
  harness: string;
  /** Provenance dimension resolved by the bounded resolver. */
  dimension: string;
  /** Built-in resolver name. */
  resolver: string;
  /** Events on which the resolver was actually attempted. */
  attempts: number;
  /** Attempted events that produced a bounded value. */
  successes: number;
}

/** Aggregate for legacy provenance values that violate the bounded domain. */
export interface ProvenanceValueHealthFinding {
  /** Detected harness namespace. */
  harness: string;
  /** Provenance dimension containing the invalid value. */
  dimension: string;
  /** Privacy-safe invalid-value class. */
  kind: "boolean" | "single_digit";
  /** Events containing this invalid value class. */
  count: number;
}

/** A scan ceiling: a count, or `"unbounded"` to remove that ceiling (both must be, for a complete scan). */
export type ProvenanceScanLimit = number | "unbounded";

/** Optional scan ceilings beyond the positional event limit. */
export interface ProvenanceResolverHealthScanOptions {
  /** Maximum bytes read across all streams; defaults to {@link DEFAULT_PROVENANCE_HISTORY_BYTE_LIMIT}. */
  byteLimit?: ProvenanceScanLimit;
}

/** Declares exactly which immutable input supports the resolver counters. */
export interface ProvenanceHealthSample {
  /** Sorted file order, then append order; this is not a recent-time window. */
  scope: "history_prefix";
  /** Maximum nonblank events inspected, or `"unbounded"`. */
  event_limit: ProvenanceScanLimit;
  /** Maximum bytes read across all streams, or `"unbounded"`. */
  byte_limit: ProvenanceScanLimit;
  /** Bytes consumed, including a possible incomplete final line. */
  bytes_read: number;
  /** Nonblank events inspected, including malformed rows. */
  events_read: number;
  /** Whether an event or byte ceiling stopped this scan. */
  truncated: boolean;
  /** Unreadable files or history directories omitted from the scan. */
  unreadable_sources: number;
  /** Nonblank rows that could not be decoded as event objects. */
  malformed_events: number;
  /** Earliest valid event timestamp in the sample, normalized to UTC. */
  earliest_event_at: string | null;
  /** Latest valid event timestamp in the sample, normalized to UTC. */
  latest_event_at: string | null;
  /** False if any byte/event bound, unreadable source, or malformed row omitted input. */
  complete: boolean;
}

/** Bounded provenance health result suitable for `pm health` adapters. */
export interface ProvenanceResolverHealthScan {
  /** Stable resolver outcome aggregates. */
  outcomes: ProvenanceResolverHealthOutcome[];
  /** Bounds, observed time range, and completeness of the input population. */
  sample: ProvenanceHealthSample;
  /** Aggregated invalid legacy values without retaining the values themselves. */
  invalid_values: ProvenanceValueHealthFinding[];
  /**
   * Advisory warnings: a scan ceiling or unreadable input that cut the sample
   * short, attempted resolvers with no success (complete samples only), and
   * invalid values, whose counts are marked `lower_bound` on an incomplete sample.
   */
  warnings: string[];
  /** Number of nonblank history events inspected. */
  events_read: number;
  /** Whether an event or byte ceiling omitted history input. */
  truncated: boolean;
}

/** Default byte ceiling for one `pm health` provenance scan (8 MiB). */
export const DEFAULT_PROVENANCE_HISTORY_BYTE_LIMIT = 8_388_608;
/** Default nonblank-event ceiling for one `pm health` provenance scan. */
export const DEFAULT_PROVENANCE_HISTORY_EVENT_LIMIT = 10_000;
const ATTEMPTED_PROVENANCE_OUTCOME_STATUSES = new Set(["resolved", "failed"]);
const INVALID_PROVENANCE_VALUE_CLASSIFIERS: ReadonlyArray<{
  kind: ProvenanceValueHealthFinding["kind"];
  matches: (value: unknown) => boolean;
}> = [
  {
    kind: "boolean",
    matches: (value) =>
      typeof value === "boolean" ||
      (typeof value === "string" && /^(?:true|false)$/iu.test(value.trim())),
  },
  {
    kind: "single_digit",
    matches: (value) =>
      (typeof value === "number" &&
        Number.isInteger(value) &&
        value >= 0 &&
        value <= 9) ||
      (typeof value === "string" && /^\d$/u.test(value.trim())),
  },
];

/** Privacy-safe receipt for an explicit provenance normalization pass. */
export interface ProvenanceNormalizationReceipt {
  /** Whether at least one immutable event required normalization. */
  changed: boolean;
  /** Immutable events whose invalid provenance observations were removed. */
  events_changed: number;
  /** Total invalid observations removed without retaining their values. */
  observations_removed: number;
  /** Aggregate invalid-value classes removed by the pass. */
  invalid_values: ProvenanceValueHealthFinding[];
}

/** Normalized entries plus the privacy-safe mutation receipt. */
export interface ProvenanceNormalizationResult {
  /** History entries with invalid bounded observations removed. */
  entries: HistoryEntry[];
  /** Aggregate mutation receipt; never includes an observed value. */
  receipt: ProvenanceNormalizationReceipt;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalidProvenanceValueKind(
  value: unknown,
): ProvenanceValueHealthFinding["kind"] | undefined {
  return INVALID_PROVENANCE_VALUE_CLASSIFIERS.find((classifier) =>
    classifier.matches(value),
  )?.kind;
}

/**
 * Remove only provenance observations whose values violate the bounded domain.
 * History operations, patches, timestamps, authors, and hashes are retained;
 * the receipt exposes aggregate classes and counts but never the removed value.
 */
export function normalizeInvalidHistoryProvenance(
  entries: HistoryEntry[],
): ProvenanceNormalizationResult {
  const invalidValues = new Map<string, ProvenanceValueHealthFinding>();
  let eventsChanged = 0;
  let observationsRemoved = 0;
  const normalized = entries.map((entry) => {
    const provenance = isRecord(entry.agent_provenance)
      ? entry.agent_provenance
      : undefined;
    if (provenance === undefined) return entry;
    if (!verifyHistoryRecordHash(entry).ok) return entry;
    const retained: Record<string, unknown> = {};
    let eventChanged = false;
    for (const [dimension, observation] of Object.entries(provenance)) {
      const kind = isRecord(observation)
        ? invalidProvenanceValueKind(observation.value)
        : undefined;
      if (kind === undefined) {
        retained[dimension] = observation;
        continue;
      }
      eventChanged = true;
      observationsRemoved += 1;
      const harness = entry.agent_harness ?? "unknown";
      const key = `${harness}\0${dimension}\0${kind}`;
      const aggregate = invalidValues.get(key) ?? {
        harness,
        dimension,
        kind,
        count: 0,
      };
      aggregate.count += 1;
      invalidValues.set(key, aggregate);
    }
    if (!eventChanged) return entry;
    eventsChanged += 1;
    const next = { ...entry } as HistoryEntry;
    if (Object.keys(retained).length === 0) {
      delete next.agent_provenance;
    } else {
      next.agent_provenance = retained as HistoryEntry["agent_provenance"];
    }
    return resealHistoryRewrite(entry, next, {
      retainPriorRecord: true,
      retainPriorRecordHash: false,
    });
  });
  return {
    entries: normalized,
    receipt: {
      changed: eventsChanged > 0,
      events_changed: eventsChanged,
      observations_removed: observationsRemoved,
      invalid_values: [...invalidValues.values()].sort(
        (left, right) =>
          left.harness.localeCompare(right.harness) ||
          left.dimension.localeCompare(right.dimension) ||
          left.kind.localeCompare(right.kind),
      ),
    },
  };
}

/** Find every history stream requiring provenance normalization without returning raw values. */
export async function listInvalidProvenanceHistoryStreamIds(
  pmRoot: string,
): Promise<string[]> {
  const ids: string[] = [];
  for (const file of (await listHistoryFiles(pmRoot)) ?? []) {
    try {
      const content = await fs.readFile(
        path.join(pmRoot, "history", file),
        "utf8",
      );
      for (const line of content.split("\n")) {
        if (line.trim().length === 0) continue;
        const entry = parseHistoryEntry(line);
        if (entry === null || !isRecord(entry.agent_provenance)) continue;
        const invalid = Object.values(entry.agent_provenance).some(
          (observation) =>
            isRecord(observation) &&
            invalidProvenanceValueKind(observation.value) !== undefined,
        );
        if (invalid) {
          ids.push(file.slice(0, -".jsonl".length));
          break;
        }
      }
    } catch {
      // Integrity diagnostics own unreadable or malformed streams. This census
      // only selects safely parseable streams for the explicit normalizer.
    }
  }
  return ids;
}

async function listHistoryFiles(pmRoot: string): Promise<string[] | null> {
  try {
    return (await fs.readdir(path.join(pmRoot, "history")))
      .filter((file) => file.endsWith(".jsonl"))
      .sort();
  } catch {
    return null;
  }
}

/** One history stream read up to a byte allowance; `failed` marks a read that broke off after consuming bytes. */
interface HistoryFileRead {
  content: string;
  bytesRead: number;
  complete: boolean;
  failed: boolean;
  /** The allowance, not the end of the file, stopped the read. */
  capped: boolean;
}

async function readHistoryFile(
  pmRoot: string,
  file: string,
  byteLimit: number,
): Promise<HistoryFileRead | null> {
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  let buffer = Buffer.alloc(0);
  let bytesRead = 0;
  let size = 0;
  let length = 0;
  let endOfFile = false;
  let failed = false;
  try {
    handle = await fs.open(path.join(pmRoot, "history", file), "r");
    size = (await handle.stat()).size;
    length = Math.min(size, Math.max(0, byteLimit));
    buffer = Buffer.alloc(length);
    // One read may return fewer bytes than asked, so read until the requested
    // length or the end of the file: only the ceiling may leave a file unread.
    while (!endOfFile && bytesRead < length) {
      const chunk = await handle.read(buffer, bytesRead, length - bytesRead, bytesRead);
      bytesRead += chunk.bytesRead;
      endOfFile = chunk.bytesRead === 0;
    }
  } catch {
    failed = true;
  } finally {
    await handle?.close();
  }
  // Bytes already consumed count against the ceiling, and the complete lines
  // among them are still judged; a stream that broke off is reported unreadable.
  if (failed && bytesRead === 0) return null;
  const capped = length < size && bytesRead >= length;
  // A file that ends before its stat size (it shrank) was still read whole.
  const complete = !failed && (endOfFile || bytesRead >= size);
  const prefix = buffer.subarray(0, bytesRead);
  // A stream read in part is judged by its complete lines alone: the line the
  // ceiling or a failed read cut off may end inside a character.
  const judged = complete ? prefix : prefix.subarray(0, prefix.lastIndexOf(0x0a) + 1);
  const decoded = decodeHistoryPrefix(judged);
  // Judged bytes too many to decode are charged and reported unreadable, never retried.
  if (decoded === null) return { content: "", bytesRead, complete: false, failed: true, capped };
  return { content: decoded, bytesRead, complete, failed, capped };
}

/** Strict UTF-8 that keeps a byte-order mark, as the lines were written. */
const HISTORY_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Stands in for a line that is not UTF-8: a NUL never parses, so the line counts as a malformed event. */
const UNDECODABLE_HISTORY_LINE = 0x00;

/**
 * Decode the judged bytes, or null when they cannot become one string (past
 * V8's string limit). A line that is not UTF-8 becomes a malformed event in
 * its place, never replacement characters judged as if whole, so only a scan
 * that reaches it counts it and the lines before it are still judged (Codex
 * review rounds 7 and 8 of PR #1869).
 */
function decodeHistoryPrefix(bytes: Uint8Array): string | null {
  try {
    return HISTORY_DECODER.decode(bytes);
  } catch (error) {
    if (!(error instanceof TypeError)) return null;
  }
  try {
    return HISTORY_DECODER.decode(markUndecodableHistoryLines(bytes));
  } catch {
    return null;
  }
}

/**
 * The bytes with each line that is not UTF-8 replaced by the stand-in, its
 * newline kept. Lines are copied into one buffer no larger than the input, so
 * a newline-dense stream holds no per-line objects (Greptile review round 9
 * of PR #1869). Each line is classified without throwing, so a stream of
 * corrupt lines costs no exception per line (CodeRabbit review of PR #1869);
 * the strict decode that follows still judges the marked bytes.
 */
function markUndecodableHistoryLines(bytes: Uint8Array): Uint8Array {
  const marked = new Uint8Array(bytes.length);
  let length = 0;
  for (let start = 0; start < bytes.length; ) {
    const newline = bytes.indexOf(0x0a, start);
    const contentEnd = newline === -1 ? bytes.length : newline;
    if (isUtf8(bytes.subarray(start, contentEnd))) {
      marked.set(bytes.subarray(start, contentEnd), length);
      length += contentEnd - start;
    } else {
      marked[length++] = UNDECODABLE_HISTORY_LINE;
    }
    if (newline !== -1) marked[length++] = 0x0a;
    start = contentEnd + 1;
  }
  return marked.subarray(0, length);
}

function parseHistoryEntry(line: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(line) as unknown;
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function collectResolverOutcomes(
  entry: Record<string, unknown>,
  aggregates: Map<string, ProvenanceResolverHealthOutcome>,
  invalidValues: Map<string, ProvenanceValueHealthFinding>,
): void {
  const harness =
    typeof entry.agent_harness === "string" ? entry.agent_harness : undefined;
  if (harness === undefined) return;
  const provenance = isRecord(entry.agent_provenance)
    ? entry.agent_provenance
    : {};
  Object.entries(provenance).forEach(([dimension, observation]) => {
    if (!isRecord(observation)) return;
    const kind = invalidProvenanceValueKind(observation.value);
    if (!kind) return;
    const key = `${harness}\0${dimension}\0${kind}`;
    const aggregate = invalidValues.get(key) ?? {
      harness,
      dimension,
      kind,
      count: 0,
    };
    aggregate.count += 1;
    invalidValues.set(key, aggregate);
  });
  if (!isRecord(entry.context)) return;
  const outcomes = entry.context.agent_provenance_outcomes;
  if (!isRecord(outcomes)) return;
  Object.entries(outcomes).forEach(([dimension, rawOutcome]) => {
    if (!isRecord(rawOutcome) || typeof rawOutcome.resolver !== "string") {
      return;
    }
    // Only a string status is classified: coercing another value (an array, an
    // object whose toString is not callable) misclassifies or throws.
    if (
      typeof rawOutcome.status !== "string" ||
      !ATTEMPTED_PROVENANCE_OUTCOME_STATUSES.has(rawOutcome.status)
    ) {
      return;
    }
    const key = `${harness}\0${dimension}\0${rawOutcome.resolver}`;
    const aggregate = aggregates.get(key) ?? {
      harness,
      dimension,
      resolver: rawOutcome.resolver,
      attempts: 0,
      successes: 0,
    };
    aggregate.attempts += 1;
    if (rawOutcome.status === "resolved") aggregate.successes += 1;
    aggregates.set(key, aggregate);
  });
}

function collectHistoryContent(
  content: string,
  aggregates: Map<string, ProvenanceResolverHealthOutcome>,
  invalidValues: Map<string, ProvenanceValueHealthFinding>,
  eventLimit: number,
  initialEventsRead: number,
  sample: ProvenanceHealthSample,
): { eventsRead: number; truncated: boolean } {
  let eventsRead = initialEventsRead;
  for (const line of content.split("\n")) {
    if (line.trim().length === 0) continue;
    if (eventsRead >= eventLimit) return { eventsRead, truncated: true };
    eventsRead += 1;
    const entry = parseHistoryEntry(line);
    if (entry === null) {
      sample.malformed_events += 1;
      continue;
    }
    if (
      typeof entry.ts === "string" &&
      isMillisecondPrecisionRfc3339DateTime(entry.ts)
    ) {
      const timestamp = new Date(entry.ts).toISOString();
      if (
        sample.earliest_event_at === null ||
        timestamp < sample.earliest_event_at
      ) {
        sample.earliest_event_at = timestamp;
      }
      if (
        sample.latest_event_at === null ||
        timestamp > sample.latest_event_at
      ) {
        sample.latest_event_at = timestamp;
      }
    }
    collectResolverOutcomes(entry, aggregates, invalidValues);
  }
  return { eventsRead, truncated: false };
}

/** Which ceiling stopped a truncated scan; `undefined` when none did. */
type ProvenanceScanStop = "byte_limit" | "event_limit" | undefined;

/**
 * Which ceiling, if any, ended the scan in one stream: the event ceiling, or
 * the byte allowance when it ran out before the stream ended. A stream that
 * broke off is not a ceiling unless the allowance also ran out in it.
 */
function historyScanStop(history: HistoryFileRead, eventCeilingReached: boolean): ProvenanceScanStop {
  if (eventCeilingReached) return "event_limit";
  if (history.failed && !history.capped) return undefined;
  return history.complete ? undefined : "byte_limit";
}

/** Name the input a scan left out, so an incomplete sample is never mistaken for a clean one. */
function buildProvenanceSampleWarnings(
  sample: ProvenanceHealthSample,
  stoppedBy: ProvenanceScanStop,
): string[] {
  const warnings: string[] = [];
  if (stoppedBy === "byte_limit") {
    warnings.push(
      `provenance_scan_truncated:byte_limit:${String(sample.bytes_read)}/${String(sample.byte_limit)}`,
    );
  } else if (stoppedBy === "event_limit") {
    warnings.push(
      `provenance_scan_truncated:event_limit:${String(sample.events_read)}/${String(sample.event_limit)}`,
    );
  }
  if (sample.unreadable_sources > 0 || sample.malformed_events > 0) {
    warnings.push(
      `provenance_scan_incomplete:unreadable_sources:${String(sample.unreadable_sources)}:malformed_events:${String(sample.malformed_events)}`,
    );
  }
  return warnings;
}

/**
 * Population-wide zero-success verdicts need the complete input, so an
 * incomplete sample withholds them. Invalid values the sample did observe stay
 * reported, as a lower bound when input was left out (GH-1868).
 */
function buildProvenanceWarnings(
  outcomes: ProvenanceResolverHealthOutcome[],
  invalidValueFindings: ProvenanceValueHealthFinding[],
  sample: ProvenanceHealthSample,
  stoppedBy: ProvenanceScanStop,
): string[] {
  const countSuffix = sample.complete ? "" : ":lower_bound";
  return [
    ...buildProvenanceSampleWarnings(sample, stoppedBy),
    ...(sample.complete
      ? outcomes
          .filter((outcome) => outcome.attempts > 0 && outcome.successes === 0)
          .map(
            (outcome) =>
              `provenance_resolver_zero_success:${outcome.harness}:${outcome.dimension}:${outcome.resolver}:${String(outcome.attempts)}`,
          )
      : []),
    ...invalidValueFindings.map(
      (finding) =>
        `provenance_value_domain_invalid:${finding.harness}:${finding.dimension}:${finding.kind}:${String(finding.count)}${countSuffix}`,
    ),
  ];
}

/** Reject a ceiling that is neither a non-negative safe integer nor `"unbounded"`. */
function resolveProvenanceScanLimit(
  value: ProvenanceScanLimit,
  label: "event" | "byte",
): number {
  if (value === "unbounded") return Number.POSITIVE_INFINITY;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(
      `Provenance ${label} limit must be a non-negative safe integer or "unbounded".`,
    );
  }
  return value;
}

/**
 * Scan immutable history without failing over malformed streams owned by integrity checks.
 *
 * Both ceilings default to a bounded prefix (10,000 events, 8 MiB). Each
 * `"unbounded"` removes only its own ceiling: pass it for both to read every
 * stream completely.
 */
export async function scanProvenanceResolverHealth(
  pmRoot: string,
  eventLimit: ProvenanceScanLimit = DEFAULT_PROVENANCE_HISTORY_EVENT_LIMIT,
  options: ProvenanceResolverHealthScanOptions = {},
): Promise<ProvenanceResolverHealthScan> {
  const maxEvents = resolveProvenanceScanLimit(eventLimit, "event");
  // Only an omitted limit takes the default: null is refused like any other invalid limit.
  const byteLimit =
    options.byteLimit === undefined ? DEFAULT_PROVENANCE_HISTORY_BYTE_LIMIT : options.byteLimit;
  const maxBytes = resolveProvenanceScanLimit(byteLimit, "byte");
  const sample: ProvenanceHealthSample = {
    scope: "history_prefix",
    event_limit: eventLimit,
    byte_limit: byteLimit,
    bytes_read: 0,
    events_read: 0,
    truncated: false,
    unreadable_sources: 0,
    malformed_events: 0,
    earliest_event_at: null,
    latest_event_at: null,
    complete: false,
  };
  const aggregates = new Map<string, ProvenanceResolverHealthOutcome>();
  const invalidValues = new Map<string, ProvenanceValueHealthFinding>();
  let eventsRead = 0;
  let bytesRead = 0;
  let stoppedBy: ProvenanceScanStop;
  const files = await listHistoryFiles(pmRoot);
  if (files === null) sample.unreadable_sources += 1;
  for (const file of files ?? []) {
    const history = await readHistoryFile(
      pmRoot,
      file,
      Math.max(0, maxBytes - bytesRead),
    );
    if (history === null) {
      sample.unreadable_sources += 1;
      continue;
    }
    bytesRead += history.bytesRead;
    // A stream that broke off is counted before any ceiling ends the scan.
    if (history.failed) sample.unreadable_sources += 1;
    const collected = collectHistoryContent(
      history.content,
      aggregates,
      invalidValues,
      maxEvents,
      eventsRead,
      sample,
    );
    eventsRead = collected.eventsRead;
    stoppedBy = historyScanStop(history, collected.truncated);
    if (stoppedBy !== undefined) break;
  }
  const truncated = stoppedBy !== undefined;
  const outcomes = [...aggregates.values()].sort(
    (left, right) =>
      left.harness.localeCompare(right.harness) ||
      left.dimension.localeCompare(right.dimension) ||
      left.resolver.localeCompare(right.resolver),
  );
  const invalidValueFindings = [...invalidValues.values()].sort(
    (left, right) =>
      left.harness.localeCompare(right.harness) ||
      left.dimension.localeCompare(right.dimension) ||
      left.kind.localeCompare(right.kind),
  );
  sample.bytes_read = bytesRead;
  sample.events_read = eventsRead;
  sample.truncated = truncated;
  sample.complete =
    !truncated &&
    sample.unreadable_sources === 0 &&
    sample.malformed_events === 0;
  return {
    outcomes,
    sample,
    invalid_values: invalidValueFindings,
    warnings: buildProvenanceWarnings(
      outcomes,
      invalidValueFindings,
      sample,
      stoppedBy,
    ),
    events_read: eventsRead,
    truncated,
  };
}
