/**
 * @module core/history/stream-digests
 *
 * Remembers which digest the bytes of a history stream have, so that whoever
 * compares streams with a projection of them hashes only the ones that changed
 * (GH-1967). A digest is trusted under the rules of stream-observation: while
 * the stat signature of the stream is the one it was taken under, and only when
 * it was taken long enough after the last change. A strict check never asks
 * here; it reads every byte.
 */
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { isFileMissingError } from "../fs/fs-utils.js";
import { mayWriteCaches } from "../store/cache-write-scope.js";
import { currentReader, isSettled, observationTimeNs, signatureOf, StreamRecordsFile, type StreamRecordsFormat } from "./stream-observation.js";

/** Tracker-relative location of the digests, for cleanup registries. */
export const HISTORY_STREAM_DIGESTS_RELATIVE_PATH = "runtime/history-stream-digests.json";

/** Full-stream byte identity, independent of filesystem timestamps. */
export interface HistoryStreamContentReceipt {
  /** Number of bytes in the stream. */
  byte_size: number;
  /** SHA-256 of those bytes. */
  content_hash: string;
}

interface StoredDigest extends HistoryStreamContentReceipt {
  signature: string;
}

const SHA256_HEX = /^[0-9a-f]{64}$/u;

/** One short row a stream: under which signature its bytes had which digest. */
const DIGESTS_FORMAT: StreamRecordsFormat<StoredDigest> = {
  relativePath: HISTORY_STREAM_DIGESTS_RELATIVE_PATH,
  version: 1,
  encode: ({ signature, byte_size: byteSize, content_hash: contentHash }) => [signature, byteSize, contentHash],
  decode: (stored) => {
    if (!Array.isArray(stored) || stored.length !== 3) return undefined;
    const [signature, byteSize, contentHash] = stored as unknown[];
    const isDigest = typeof signature === "string" && Number.isSafeInteger(byteSize) && (byteSize as number) >= 0 && typeof contentHash === "string" && SHA256_HEX.test(contentHash);
    return isDigest ? { signature, byte_size: byteSize as number, content_hash: contentHash } : undefined;
  },
};

/** Some streams of a tracker, fewer than these, are hashed in less time than the digests of all take to load. */
const MINIMUM_SELECTED_STREAMS_TO_LOAD = 64;
/** Hashing less than this again costs a later process less than storing the digests costs this one. */
const DEFAULT_BYTES_WORTH_STORING = 4 * 1024 * 1024;
let bytesWorthStoring = DEFAULT_BYTES_WORTH_STORING;

/** Trackers whose digests one process keeps; a server can read many. */
const TRACKER_LIMIT = 8;

interface TrackerDigests {
  streams: Map<string, StoredDigest>;
  /** Set once the stored digests were read, or were not worth reading again. */
  isLoaded: boolean;
  /** Bytes hashed since the digests were stored. */
  unstoredBytes: number;
}

const trackers = new Map<string, TrackerDigests>();

/** The digests this process knows for a tracker, the most recently used tracker last. */
function digestsOf(pmRoot: string): TrackerDigests {
  const known = trackers.get(pmRoot) ?? { streams: new Map<string, StoredDigest>(), isLoaded: false, unstoredBytes: 0 };
  trackers.delete(pmRoot);
  trackers.set(pmRoot, known);
  if (trackers.size > TRACKER_LIMIT) trackers.delete(trackers.keys().next().value as string);
  return known;
}

const digestOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** Asks for the digests of the streams of one tracker during one read. */
export class HistoryStreamDigests {
  readonly #pmRoot: string;
  readonly #known: TrackerDigests;
  readonly #reader = currentReader();

  private constructor(pmRoot: string, known: TrackerDigests) {
    this.#pmRoot = pmRoot;
    this.#known = known;
  }

  /** Open the digests for a read of this many streams, which are all there are or a selection. */
  static async open(pmRoot: string, streamCount: number, isSelection: boolean): Promise<HistoryStreamDigests> {
    const known = digestsOf(pmRoot);
    if (!known.isLoaded && (!isSelection || streamCount >= MINIMUM_SELECTED_STREAMS_TO_LOAD)) {
      known.isLoaded = true;
      // The file describes the whole tracker, however few of its streams this read is about, and its size is judged by that.
      const allStreams = isSelection ? await fs.readdir(path.join(pmRoot, "history")).catch(() => []) : [];
      const allCount = allStreams.filter((name) => name.endsWith(".jsonl")).length;
      const { streams } = await new StreamRecordsFile(pmRoot, DIGESTS_FORMAT).read(Math.max(streamCount, allCount));
      // What this process hashed itself is newer.
      for (const [stream, digest] of streams) if (!known.streams.has(stream)) known.streams.set(stream, digest);
    }
    return new HistoryStreamDigests(pmRoot, known);
  }

  /**
   * The digest of the bytes a stream holds now. They are read only when the stream changed since its digest was taken.
   * An absent stream counts as empty; null stands for a name that is no stream and for one that changed meanwhile.
   */
  async read(streamId: string): Promise<HistoryStreamContentReceipt | null> {
    if (path.basename(streamId) !== streamId) return null;
    try {
      const historyPath = path.join(this.#pmRoot, "history", `${streamId}.jsonl`);
      const current = signatureOf(await fs.stat(historyPath, { bigint: true }), this.#reader);
      const known = this.#known.streams.get(streamId);
      if (current !== undefined && known?.signature === current.signature) return known;
      return await this.#hash(streamId, historyPath);
    } catch (error: unknown) {
      if (isFileMissingError(error)) return { byte_size: 0, content_hash: digestOf(Buffer.alloc(0)) };
      throw error;
    }
  }

  /** Hash a stream through one open file, so that the signature belongs to the bytes whatever happens to the path meanwhile. */
  async #hash(streamId: string, historyPath: string): Promise<HistoryStreamContentReceipt | null> {
    const observedAtNs = observationTimeNs();
    const handle = await fs.open(historyPath, "r");
    try {
      const source = await handle.stat({ bigint: true });
      const raw = await handle.readFile();
      if (Number(source.size) !== raw.length) return null;
      const receipt = { byte_size: raw.length, content_hash: digestOf(raw) };
      const observed = signatureOf(source, this.#reader);
      if (observed !== undefined && isSettled(observed, observedAtNs)) {
        this.#known.streams.set(streamId, { ...receipt, signature: observed.signature });
        this.#known.unstoredBytes += raw.length;
      }
      return receipt;
    } finally {
      await handle.close();
    }
  }

  /** Store the digests for the next process when they save it more than they cost. `existing` names every stream there is. */
  async commit(existing: readonly string[]): Promise<void> {
    if (this.#known.unstoredBytes < bytesWorthStoring || !mayWriteCaches()) return;
    this.#known.unstoredBytes = 0;
    const present = new Set(existing);
    for (const stream of this.#known.streams.keys()) if (!present.has(stream)) this.#known.streams.delete(stream);
    await new StreamRecordsFile(this.#pmRoot, DIGESTS_FORMAT).write(this.#known.streams);
  }
}

/** Test-only seams: a new process, and a tracker too small to be worth storing. */
export const _testOnly = {
  DIGESTS_FORMAT,
  forgetTrackers: (): void => trackers.clear(),
  setBytesWorthStoring(bytes: number): () => void {
    const previous = bytesWorthStoring;
    bytesWorthStoring = bytes;
    return () => {
      bytesWorthStoring = previous;
    };
  },
};
