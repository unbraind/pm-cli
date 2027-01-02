/**
 * @module core/history/stream-observation
 *
 * The rules by which state derived from history streams is trusted without
 * reading them again. A record is bound to the stat signature of a stream
 * (device, inode, size, mtime, ctime) and to the reader, and is kept only when
 * the read that produced it began more than the racy window after the last
 * change of the stream. Every append, replacement, repair, redaction and
 * compaction therefore invalidates it without any writer cooperation, the rule
 * Git applies to racily clean index entries. The files that hold such records
 * are read and written here as well, under the same suspicion.
 */
import { createHash } from "node:crypto";
import fs, { type FileHandle } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { BigIntStats, Stats } from "node:fs";
import { isFileMissingError, writeFileAtomic } from "../fs/fs-utils.js";
import { mayWriteCaches } from "../store/cache-write-scope.js";

const STAT_CONCURRENCY = 64;
/**
 * A change inside this window of the read that recorded an entry could leave
 * the same signature (coarse filesystem clocks, FAT's two-second mtime), so
 * such entries are not kept and the stream is read again next time.
 */
const RACY_WINDOW_NS = 2_000_000_000n;

let wallClockMs: () => number = () => Date.now();
// Read once per session, never cached for the process: a long-lived
// SDK host can change its effective credentials between reads.
let readerIdentity: () => string | undefined = () => readerDigest(readerIdentityOf(process, os.userInfo));

/**
 * A fixed-length digest of the reader identity, so every record stays small
 * however many supplementary groups the account has.
 */
function readerDigest(identity: string | undefined): string | undefined {
  return identity === undefined ? undefined : createHash("sha256").update(identity).digest("hex").slice(0, 16);
}

/** The credential sources readerIdentityOf consults; process and os in production. */
export interface ReaderCredentials {
  /** Effective user id, on POSIX. */
  geteuid?: () => number;
  /** Effective group id, on POSIX. */
  getegid?: () => number;
  /** Supplementary group ids, on POSIX. */
  getgroups?: () => number[];
}

/**
 * The credentials this process opens files with: on POSIX the effective user
 * id, effective group id and sorted supplementary groups (sessions of one
 * user can differ in groups), elsewhere (Windows) the account name.
 * Undefined when the platform reports neither, and then no stream earns
 * trust.
 */
function readerIdentityOf(
  credentials: ReaderCredentials,
  userInfo: () => { username: string },
): string | undefined {
  try {
    if (credentials.geteuid && credentials.getegid && credentials.getgroups) {
      const groups = [...new Set(credentials.getgroups())].sort((left, right) => left - right);
      return `uid:${credentials.geteuid()}:gid:${credentials.getegid()}:groups:${groups.join(",")}`;
    }
    const { username } = userInfo();
    return username.length > 0 ? `user:${username}` : undefined;
  } catch {
    return undefined;
  }
}

/** Who reads now, as a signature holds it. */
export function currentReader(): string | undefined {
  return readerIdentity();
}

/** The time now in nanoseconds, to compare with the times of a file. */
export function observationTimeNs(): bigint {
  return BigInt(Math.floor(wallClockMs())) * 1_000_000n;
}

/** Replace the reader identity so specs can model another user on a shared tracker. */
function setReaderIdentity(identity: () => string | undefined): () => void {
  const previous = readerIdentity;
  readerIdentity = identity;
  return () => {
    readerIdentity = previous;
  };
}

/** Move the racy-window clock so specs can treat just-written streams as settled. */
function setWallClock(clock: () => number): () => void {
  const previous = wallClockMs;
  wallClockMs = clock;
  return () => {
    wallClockMs = previous;
  };
}

/** What one stat says about a stream. */
export interface ObservedStream {
  /** Names the revision of the file this reader saw. */
  signature: string;
  /** Byte size the stat reported; bytes of any other length are not recorded. */
  size: bigint;
  /** Latest of mtime and ctime, in nanoseconds since the epoch. */
  changedAtNs: bigint;
}

/** Name the revision of a file for a reader, or undefined where nothing identifies it. */
export function signatureOf(stats: BigIntStats, reader: string | undefined): ObservedStream | undefined {
  // Without a stable file identity a replaced stream could reuse the old size
  // and timestamps, so filesystems that report inode 0 never earn trust.
  if (!stats.isFile() || stats.ino === 0n || reader === undefined) return undefined;
  return {
    size: stats.size,
    // The reader is part of the signature: on a shared tracker another user
    // may be able to stat a stream it cannot read, and a skipped stream must
    // not hide the complete read's permission error.
    signature: [stats.dev, stats.ino, stats.size, stats.mtimeNs, stats.ctimeNs, reader].join(":"),
    changedAtNs: stats.mtimeNs > stats.ctimeNs ? stats.mtimeNs : stats.ctimeNs,
  };
}

/** Whether what a read that began at this time derived from a stream can be kept under its signature. */
export function isSettled(observed: ObservedStream, observedAtNs: bigint): boolean {
  // A change this close to the read could recur with the same signature.
  return observed.changedAtNs + RACY_WINDOW_NS < observedAtNs;
}

/** Stat many streams of one folder, a bounded number at a time. */
export async function observeStreams(
  historyDir: string,
  files: readonly string[],
  reader: string | undefined,
): Promise<Map<string, ObservedStream>> {
  const observed = new Map<string, ObservedStream>();
  for (let start = 0; start < files.length; start += STAT_CONCURRENCY) {
    const chunk = files.slice(start, start + STAT_CONCURRENCY);
    const stats = await Promise.all(
      chunk.map((file) =>
        fs.stat(path.join(historyDir, file), { bigint: true }).catch(() => undefined),
      ),
    );
    stats.forEach((stat, index) => {
      const signature = stat === undefined ? undefined : signatureOf(stat, reader);
      if (signature !== undefined) observed.set(chunk[index]!, signature);
    });
  }
  return observed;
}

/** Hash the canonical serialization the writer produced; JSON round-trips it exactly. */
function checksumOf(streams: unknown): string {
  return createHash("sha256").update(JSON.stringify(streams)).digest("hex");
}

/** Generous per-record allowance plus envelope; a larger file does not describe these streams. */
function recordsByteCap(streamCount: number): number {
  return 4096 + streamCount * 1024;
}

/**
 * Whether an opened file can be evidence for this reader: an unshared
 * regular file of plausible size and, on POSIX, owned by the effective user
 * and writable by no one else, so another account that can write runtime/
 * cannot author records that hide history it may not alter.
 */
function isTrustedRecordsFile(stats: Stats, streamCount: number, euid: number | undefined): boolean {
  if (!stats.isFile() || stats.nlink !== 1 || stats.size > recordsByteCap(streamCount)) return false;
  return euid === undefined || (stats.uid === euid && (stats.mode & 0o022) === 0);
}

/** Read the whole file, refusing one that grew past the cap after its stat. The buffer starts at the stat'ed size (plus one byte to notice growth) and doubles only while the file keeps growing, never past the cap, so a warm read allocates what the file holds rather than the whole allowance. */
async function readAtMost(handle: FileHandle, cap: number, expectedSize: number): Promise<string> {
  let buffer = Buffer.alloc(Math.min(Math.max(expectedSize, 0), cap) + 1);
  let length = 0;
  for (;;) {
    if (length === buffer.length) {
      // Within the cap here, since a longer read already refused the file.
      const grown = Buffer.alloc(Math.min(buffer.length * 2, cap + 1));
      buffer.copy(grown, 0, 0, length);
      buffer = grown;
    }
    const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
    if (bytesRead === 0) break;
    length += bytesRead;
    if (length > cap) throw new Error("derived history file grew past its size cap");
  }
  return buffer.subarray(0, length).toString("utf8");
}

/** How one kind of record is stored. */
export interface StreamRecordsFormat<Entry> {
  /** File below the tracker root, with forward slashes. */
  relativePath: string;
  /** Raised when records of an earlier build must not be used. */
  version: number;
  /** The stored form of a record. */
  encode: (record: Entry) => unknown;
  /** Read a stored form back, or undefined when no writer produced it. */
  decode: (stored: unknown) => Entry | undefined;
}

/** The records a file held, or why it held none this build can use. */
export interface StoredStreamRecords<Entry> {
  /** Whether the file was read, is not there, or holds nothing this build can use. */
  state: "loaded" | "missing" | "invalid";
  /** The records by stream; none unless they were loaded. */
  streams: Map<string, Entry>;
}

/** Serialize records by stream in one order, sealed with a checksum: a damaged value can stay well formed. */
export function serializeStreamRecords<Entry>(format: StreamRecordsFormat<Entry>, streams: ReadonlyMap<string, Entry>): string {
  // Map keys are unique, so a two-way comparison is a total order here.
  const ordered = [...streams].sort(([left], [right]) => (left < right ? -1 : 1));
  const encoded = Object.fromEntries(ordered.map(([stream, record]) => [stream, format.encode(record)]));
  return `${JSON.stringify({ version: format.version, checksum: checksumOf(encoded), streams: encoded })}\n`;
}

/** Decode the text of a records file. One record that no writer produced discredits all of them. */
function parseStreamRecords<Entry>(format: StreamRecordsFormat<Entry>, raw: string): StoredStreamRecords<Entry> {
  const invalid: StoredStreamRecords<Entry> = { state: "invalid", streams: new Map() };
  try {
    const parsed = JSON.parse(raw) as { version?: unknown; checksum?: unknown; streams?: unknown };
    const { streams: stored } = parsed;
    if (parsed.version !== format.version || typeof stored !== "object" || stored === null || Array.isArray(stored) || parsed.checksum !== checksumOf(stored)) return invalid;
    const streams = new Map<string, Entry>();
    for (const [stream, value] of Object.entries(stored)) {
      const record = format.decode(value);
      if (record === undefined) return invalid;
      streams.set(stream, record);
    }
    return { state: "loaded", streams };
  } catch {
    return invalid;
  }
}

/** One file below `runtime/` that holds records about the history streams of a tracker. */
export class StreamRecordsFile<Entry> {
  readonly #pmRoot: string;
  readonly #file: string;
  readonly #format: StreamRecordsFormat<Entry>;

  /** Open the file of one kind of record in a tracker; nothing is read yet. */
  constructor(pmRoot: string, format: StreamRecordsFormat<Entry>) {
    this.#pmRoot = pmRoot;
    this.#format = format;
    this.#file = path.join(pmRoot, ...format.relativePath.split("/"));
  }

  /** Whether runtime/ is a real directory, never a symbolic link or junction out of the tracker. */
  async #hasRealRuntimeDirectory(): Promise<boolean> {
    return (await fs.lstat(path.join(this.#pmRoot, "runtime"))).isDirectory();
  }

  /**
   * Whether an entry other than a regular file (a link, directory, FIFO, socket
   * or device) occupies the path. The records are never read through such
   * an entry and never replace it. A missing or uninspectable entry is not one;
   * the read and write paths handle those themselves.
   */
  async #hasNonRegularEntry(): Promise<boolean> {
    try {
      return !(await fs.lstat(this.#file)).isFile();
    } catch {
      return false;
    }
  }

  /**
   * Whether no write may ever store the records here: runtime/ exists but is
   * not a real directory (a link, junction or file), or a non-regular entry
   * occupies the path. A missing runtime/ is left to the write.
   */
  async isUnwritable(): Promise<boolean> {
    try {
      if (!(await this.#hasRealRuntimeDirectory())) return true;
    } catch {
      return false;
    }
    return this.#hasNonRegularEntry();
  }

  /**
   * Read the records only from a trusted file inside a real runtime directory,
   * opened without following links and non-blocking, so a FIFO, device,
   * redirected directory or oversized file cannot stall or mislead a read.
   */
  async #readText(streamCount: number): Promise<string> {
    if (!(await this.#hasRealRuntimeDirectory())) throw new Error("runtime directory is redirected");
    // Windows has no O_NOFOLLOW, so the entry itself is checked before opening.
    if ((await fs.lstat(this.#file)).isSymbolicLink()) throw new Error("derived history file is a link");
    const handle = await fs.open(this.#file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const stats = await handle.stat();
      if (!isTrustedRecordsFile(stats, streamCount, process.geteuid?.())) {
        throw new Error("derived history file is not a trusted file");
      }
      return await readAtMost(handle, recordsByteCap(streamCount), stats.size);
    } finally {
      await handle.close();
    }
  }

  /** Read the records about a population of this size. */
  async read(streamCount: number): Promise<StoredStreamRecords<Entry>> {
    let raw: string;
    try {
      raw = await this.#readText(streamCount);
    } catch (error: unknown) {
      return { state: isFileMissingError(error) ? "missing" : "invalid", streams: new Map() };
    }
    return parseStreamRecords(this.#format, raw);
  }

  /** Write the records best-effort; any failure leaves the next read to rebuild them. */
  async write(streams: ReadonlyMap<string, Entry>): Promise<void> {
    if (!mayWriteCaches()) return;
    try {
      // Only beneath an existing tracker: a tracker moved or removed during
      // the read must not be recreated as a cache-only directory tree.
      await fs.mkdir(path.join(this.#pmRoot, "runtime")).catch((error: unknown) => {
        if (!isFileExistsError(error)) throw error;
      });
      // Never write through a redirected runtime directory, and replace only
      // a regular file: an entry that became a link, directory, FIFO or
      // socket since the read began is left alone.
      if (!(await this.#hasRealRuntimeDirectory())) return;
      if (await this.#hasNonRegularEntry()) return;
      // Owner-only on POSIX: the records describe streams other accounts may
      // not be allowed to read. Windows ignores the mode, and the file
      // inherits the runtime directory's ACL.
      await writeFileAtomic(this.#file, serializeStreamRecords(this.#format, streams), { createParentDirectories: false, mode: 0o600 });
    } catch {
      // Derived records are an optimization: a read-only or contended runtime
      // directory leaves the next read to rebuild them.
    }
  }
}

function isFileExistsError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST";
}

/** Test-only seams for the racy window, the reader and the trust in a file. */
export const _testOnly = {
  RACY_WINDOW_NS,
  checksumOf,
  isTrustedRecordsFile,
  readAtMost,
  readerDigest,
  readerIdentityOf,
  recordsByteCap,
  setReaderIdentity,
  setWallClock,
};
