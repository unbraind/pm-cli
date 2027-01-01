/**
 * @module core/history/stream-summary
 *
 * Derived, rebuildable per-stream timestamp bounds that let bounded history
 * readers skip streams which cannot contribute to their window (GH-1664).
 *
 * The summary is never authoritative. A recorded entry is trusted only while
 * the stream's stat signature (device, inode, size, mtime, ctime) is the one
 * observed before the read that produced it, and only when that read began
 * more than the racy window after the stream's last change. Every append,
 * replacement, repair, redaction and compaction therefore invalidates the
 * entry without any writer cooperation, the same rule Git applies to racily
 * clean index entries. A missing, unreadable or foreign summary is rebuilt by
 * the next bounded read, and persistence failures never fail that read.
 */
import { hasActiveOnReadHooks } from "../extensions/index.js";
import type { HistoryEntry } from "../../types/index.js";
import type { IdentifiedHistoryStreamSnapshot } from "./read.js";
import {
  currentReader,
  isSettled,
  observationTimeNs,
  observeStreams,
  _testOnly as observationSeams,
  serializeStreamRecords,
  signatureOf,
  type StoredStreamRecords,
  StreamRecordsFile,
  type StreamRecordsFormat,
} from "./stream-observation.js";

/** Tracker-relative location of the derived summary, for cleanup registries. */
export const HISTORY_STREAM_SUMMARY_RELATIVE_PATH = "runtime/history-stream-summary.json";
const SUMMARY_VERSION = 1;

/**
 * Smallest stream count at which bounded readers consult the summary. Below it
 * a full read is already cheap, so no summary file is written; this mirrors
 * the metadata cache's derived-index minimum.
 */
export const HISTORY_STREAM_SUMMARY_MINIMUM_STREAMS = 500;

let minimumStreams = HISTORY_STREAM_SUMMARY_MINIMUM_STREAMS;

/** Timestamp bounds of every entry one history stream held when it was read. */
export interface HistoryStreamBounds {
  /** Number of parsed entries in the stream. */
  count: number;
  /** Oldest canonical entry timestamp; null when no entry has one. */
  oldest: string | null;
  /** Newest canonical entry timestamp; null when no entry has one. */
  newest: string | null;
  /**
   * True when any entry timestamp is not a canonical millisecond UTC string
   * (`YYYY-MM-DDTHH:mm:ss.sssZ`), so the bounds cannot prove the stream is
   * outside a window and readers must read it.
   */
  irregular: boolean;
}

/** Why a bounded read could not use trusted bounds for a stream population. */
export type HistoryStreamSummaryFallback =
  | "summary_missing"
  | "summary_invalid"
  | "summary_stale"
  | "irregular_timestamps"
  | "read_hooks_active";

/** One read's view of the persisted summary, bound to stats taken before any stream read. */
export interface HistoryStreamSummarySession {
  /** Whether trusted bounds may be used to skip streams. */
  readonly enabled: boolean;
  /**
   * Set when the summary could not serve most of this read: it is absent or
   * unreadable, more than half of the streams lack usable regular bounds, or
   * read hooks require every stream to be read.
   */
  readonly fallback: HistoryStreamSummaryFallback | undefined;
  /** Streams without current bounds when the session opened (stale or never recorded). */
  readonly staleAtOpen: number;
  /** Bounds recorded for the stream's unchanged signature, or undefined when it must be read. */
  trusted(file: string): HistoryStreamBounds | undefined;
  /**
   * Record the bounds of a stream this read parsed completely, under the
   * identity of the open file that supplied the bytes (`snapshot.source`, the
   * stat of that handle; null when the stream was absent). Bounds are kept
   * only when the bytes read are the whole of that file, so they always
   * describe the exact revision their signature names, whatever happened to
   * the path.
   */
  record(file: string, snapshot: Pick<IdentifiedHistoryStreamSnapshot, "entries" | "raw_bytes" | "source">): void;
  /**
   * Re-stat streams this read skipped on trusted bounds, just before the read
   * finishes, and return those whose signature changed since the session
   * opened (they are no longer trusted). Reading them keeps a change that
   * completed while the read ran from being dropped; a change after this
   * check is one a complete read could also have missed.
   */
  revalidate(files: readonly string[]): Promise<string[]>;
  /** Persist changed bounds best-effort; a failure leaves the next read to rebuild. */
  commit(): Promise<void>;
}

interface StoredStream {
  signature: string;
  bounds: HistoryStreamBounds;
}

const CANONICAL_TIMESTAMP =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

/** Days in a proleptic Gregorian month, as Date computes them. */
function daysInMonth(year: number, month: number): number {
  if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/**
 * Whether a value is a canonical millisecond UTC timestamp whose string order
 * is its time order: exactly what `new Date(Date.parse(v)).toISOString() === v`
 * accepts for the fixed `YYYY-MM-DDTHH:mm:ss.sssZ` shape, checked on the
 * calendar fields instead of a Date round trip, which dominated summary
 * rebuilds (about 256 ms per 200,000 entries).
 */
export function isCanonicalHistoryTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || !CANONICAL_TIMESTAMP.test(value)) {
    return false;
  }
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth(year, month) &&
    Number(value.slice(11, 13)) < 24 &&
    Number(value.slice(14, 16)) < 60 &&
    Number(value.slice(17, 19)) < 60
  );
}

/** Derive the bounds a full read of one stream observed. */
export function summarizeHistoryStreamBounds(
  entries: readonly HistoryEntry[],
): HistoryStreamBounds {
  let oldest: string | null = null;
  let newest: string | null = null;
  let irregular = false;
  for (const entry of entries) {
    // The decoder accepts any JSON value per line; a non-object entry has no
    // usable timestamp, so the stream is irregular and always read in full.
    const timestamp: unknown = typeof entry === "object" && entry !== null ? (entry as { ts?: unknown }).ts : undefined;
    if (!isCanonicalHistoryTimestamp(timestamp)) {
      irregular = true;
      continue;
    }
    if (oldest === null || timestamp < oldest) oldest = timestamp;
    if (newest === null || timestamp > newest) newest = timestamp;
  }
  return { count: entries.length, oldest, newest, irregular };
}

/** Lower the engagement threshold for specs that cannot afford 500 streams. */
function setMinimumStreams(value: number): () => void {
  const previous = minimumStreams;
  minimumStreams = value;
  return () => {
    minimumStreams = previous;
  };
}

function isNullableCanonical(value: unknown): value is string | null {
  return value === null || isCanonicalHistoryTimestamp(value);
}

/**
 * Whether bounds could have been produced by summarizeHistoryStreamBounds:
 * an empty stream has no timestamps and is regular, a regular non-empty
 * stream has both, timestamps appear together and in order. A record that
 * fails this is damaged, and trusting it could hide a non-empty stream.
 */
function areConsistentBounds(bounds: HistoryStreamBounds): boolean {
  if ((bounds.oldest === null) !== (bounds.newest === null)) return false;
  if (bounds.count === 0) return bounds.oldest === null && !bounds.irregular;
  if (bounds.oldest === null) return bounds.irregular;
  return bounds.oldest <= bounds.newest!;
}

function parseStoredStream(value: unknown): StoredStream | undefined {
  if (!Array.isArray(value) || value.length !== 5) return undefined;
  const [signature, count, oldest, newest, irregular] = value as unknown[];
  if (
    typeof signature !== "string" ||
    !Number.isSafeInteger(count) ||
    (count as number) < 0 ||
    !isNullableCanonical(oldest) ||
    !isNullableCanonical(newest) ||
    typeof irregular !== "boolean"
  ) {
    return undefined;
  }
  const bounds = { count: count as number, oldest, newest, irregular };
  return areConsistentBounds(bounds) ? { signature, bounds } : undefined;
}

/** The bounds of each stream, one short row a stream. */
const SUMMARY_FORMAT: StreamRecordsFormat<StoredStream> = {
  relativePath: HISTORY_STREAM_SUMMARY_RELATIVE_PATH,
  version: SUMMARY_VERSION,
  encode: ({ signature, bounds }) => [signature, bounds.count, bounds.oldest, bounds.newest, bounds.irregular],
  decode: parseStoredStream,
};

/**
 * Disclose a summary that cannot serve most of this read: absent or
 * unreadable, or more than half of the streams lack usable regular bounds,
 * because they changed since they were recorded (a checkout or bulk rewrite,
 * `summary_stale`) or hold irregular timestamps (`irregular_timestamps`),
 * whichever cause covers more streams.
 */
function summaryFallback(
  state: StoredStreamRecords<StoredStream>["state"],
  current: ReadonlyMap<string, StoredStream>,
  streamCount: number,
): HistoryStreamSummaryFallback | undefined {
  if (state === "missing") return "summary_missing";
  if (state === "invalid") return "summary_invalid";
  const stale = streamCount - current.size;
  let irregular = 0;
  for (const { bounds } of current.values()) if (bounds.irregular) irregular += 1;
  // Stale and irregular streams are both read in full, so they count together.
  if ((stale + irregular) * 2 <= streamCount) return undefined;
  return stale >= irregular ? "summary_stale" : "irregular_timestamps";
}

function disabledSession(fallback: HistoryStreamSummaryFallback | undefined): HistoryStreamSummarySession {
  return {
    enabled: false,
    staleAtOpen: 0,
    fallback,
    trusted: () => undefined,
    record: () => undefined,
    revalidate: async () => [],
    commit: async () => undefined,
  };
}

/**
 * Open the summary for one bounded read of `files` (stream file names in
 * `historyDir`). Stats are captured here, before the caller reads any stream,
 * so a stream changed after this call can never be recorded under its new
 * signature.
 */
export async function openHistoryStreamSummary(params: {
  pmRoot: string;
  historyDir: string;
  files: readonly string[];
}): Promise<HistoryStreamSummarySession> {
  if (params.files.length < minimumStreams) return disabledSession(undefined);
  // Read hooks observe every stream a command reads; skipping streams would
  // silence them, so extensions with read hooks keep the complete read.
  if (hasActiveOnReadHooks()) return disabledSession("read_hooks_active");
  // Bounds that may never be persisted are not worth computing: the read is
  // the complete read, without a stat pass or per-stream bounds work.
  const summaryFile = new StreamRecordsFile(params.pmRoot, SUMMARY_FORMAT);
  if (await summaryFile.isUnwritable()) return disabledSession("summary_invalid");
  const observedAtNs = observationTimeNs();
  const reader = currentReader();
  const [stored, observed] = await Promise.all([
    summaryFile.read(params.files.length),
    observeStreams(params.historyDir, params.files, reader),
  ]);
  // A read hook registered while the summary loaded is active before any
  // stream is read, so the read keeps the complete read and its file order.
  if (hasActiveOnReadHooks()) return disabledSession("read_hooks_active");
  const next = new Map<string, StoredStream>();
  for (const [file, stream] of stored.streams) {
    if (observed.get(file)?.signature === stream.signature) next.set(file, stream);
  }
  // Only newly recorded bounds are worth a rewrite: stale entries already
  // fail their signature check, and are dropped whenever the file is written.
  let dirty = false;
  return {
    enabled: true,
    staleAtOpen: params.files.length - next.size,
    fallback: summaryFallback(stored.state, next, params.files.length),
    trusted: (file) => next.get(file)?.bounds,
    record: (file, { entries, raw_bytes: rawBytes, source }) => {
      const observation = source === null || rawBytes === null ? undefined : signatureOf(source, reader);
      if (observation === undefined || BigInt(rawBytes!.length) !== observation.size) return;
      if (!isSettled(observation, observedAtNs)) return;
      const previous = next.get(file);
      if (previous?.signature === observation.signature) return;
      next.set(file, {
        signature: observation.signature,
        bounds: summarizeHistoryStreamBounds(entries),
      });
      dirty = true;
    },
    revalidate: async (files) => {
      const current = await observeStreams(params.historyDir, files, reader);
      const changed = files.filter((file) => current.get(file)?.signature !== next.get(file)?.signature);
      for (const file of changed) next.delete(file);
      return changed;
    },
    commit: async () => {
      if (!dirty) return;
      dirty = false;
      await summaryFile.write(next);
    },
  };
}

/** Test-only seams for the engagement threshold, the stored form and the trust rules it shares. */
export const _testOnly = {
  ...observationSeams,
  areConsistentBounds,
  isTrustedSummaryFile: observationSeams.isTrustedRecordsFile,
  summaryByteCap: observationSeams.recordsByteCap,
  setMinimumStreams,
  signatureOf,
  SUMMARY_VERSION,
  serializeSummary: (streams: ReadonlyMap<string, StoredStream>): string => serializeStreamRecords(SUMMARY_FORMAT, streams),
  parseStoredStream,
};
