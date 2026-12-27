/**
 * @module sdk/transactions/journal-store
 *
 * Stores a workspace-transaction journal as one snapshot, followed in the same
 * file by a record for every step since (GH-1893). The snapshot holds the whole
 * journal, the retained plan included, so writing it for every step made a batch
 * write bytes that grew with the square of its size. A step now appends one line
 * that holds only that step.
 *
 * A snapshot replaces the file atomically and records are only appended, so a
 * reader without a lock always sees a state the journal had. Each record starts
 * with a digest over the one before it, and the first over the snapshot, so a
 * file edited after its first record is refused instead of read as progress.
 * A record that cannot continue the file as the last write left it, because the
 * file is gone or has another size, is stored as a new snapshot instead. A
 * version that does not know the records refuses such a file as invalid JSON; a
 * snapshot alone, which every finished journal is, reads the same everywhere.
 */
import { createHash } from "node:crypto";
import { constants, open, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { isFileMissingError, writeFileAtomic } from "../../core/fs/fs-utils.js";
import { acquireLockLease, type LockLease } from "../../core/lock/lock.js";
import { nowIso } from "../../core/shared/time.js";
import type { WorkspaceTransactionJournal, WorkspaceTransactionJsonValue } from "../workspace-transaction.js";

/** Lock that every coordinator holds while it reads or writes a journal, so that no two of them work on one. */
export const WORKSPACE_TRANSACTION_LOCK_ID = "sdk-workspace-transaction";
/** Lease of the coordinator lock unless a caller chooses another. */
export const DEFAULT_LOCK_TTL_SECONDS = 30;
/** How long a caller waits for the coordinator lock unless it chooses otherwise. */
export const DEFAULT_LOCK_WAIT_MS = 3_000;

/**
 * Take the coordinator lock for work that writes to the tracker as a whole. A
 * holder keeps it for the time it asked for itself, so a caller that needs
 * less cannot take it from a longer one that still runs (pm-wisa26). A holder
 * on this host that is proven dead is replaced at once.
 */
export function acquireCoordinatorLease(pmRoot: string, ttlSeconds: number, author: string, waitMs: number): Promise<LockLease> {
  return acquireLockLease(pmRoot, WORKSPACE_TRANSACTION_LOCK_ID, ttlSeconds, author, false, false, waitMs, { respectOwner: "lease" });
}

/** The end of a snapshot: indented JSON closes at the first column once, and escapes the line breaks in its texts. */
const SNAPSHOT_END = "\n}\n";
const LINE_FEED = 0x0a;
const LENGTH_WIDTH = 10;
const HEADER_LENGTH = 64 + 1 + LENGTH_WIDTH + 1;
const RECORD_HEADER = /^[0-9a-f]{64} (\d{10}) $/u;

/** One step transition, recorded without the rest of the journal. */
export interface JournalStepRecord {
  /** Step the transition belongs to. */
  step: string;
  /** `started` before the step applies, `completed` once it applied, `compensated` once its effects are undone. */
  state: "started" | "completed" | "compensated";
  /** Compensation data of a started step, or the result of a completed one. */
  value?: WorkspaceTransactionJsonValue;
}

/** A stored journal in the shape a snapshot alone always had, not yet validated, or why its file is damaged. */
export type StoredJournal = { journal: Record<string, unknown>; damage?: undefined } | { damage: string };

/** A record as stored, with the time it was written. */
type StoredStepRecord = JournalStepRecord & { at: string };

/** The file a write left behind: which one it is, its size, and the digest its next record follows. */
interface WrittenJournal {
  file: string;
  ino: bigint | undefined;
  size: number;
  digest: string;
}

/** What the last write of each journal in this process left behind. */
const written = new WeakMap<WorkspaceTransactionJournal, WrittenJournal>();

/** File of one transaction's journal. */
export function journalPath(pmRoot: string, transactionId: string): string {
  return path.join(pmRoot, "transactions", "sdk", `${transactionId}.json`);
}

/** Digest over stored bytes rather than text, which would hide an invalid character. */
const digestOf = (bytes: Uint8Array | string, previous = ""): string => createHash("sha256").update(previous).update(bytes).digest("hex");

/** Replace the file with the whole journal. */
export async function writeJournal(pmRoot: string, journal: WorkspaceTransactionJournal): Promise<void> {
  journal.updatedAt = nowIso();
  written.set(journal, await writeSnapshot(journalPath(pmRoot, journal.transactionId), journal));
}

async function writeSnapshot(file: string, journal: WorkspaceTransactionJournal): Promise<WrittenJournal> {
  const snapshot = `${JSON.stringify(journal, null, 2)}\n`;
  await writeFileAtomic(file, snapshot);
  return { file, ino: await inodeOf(file), size: Buffer.byteLength(snapshot), digest: digestOf(snapshot) };
}

/** What each record starts with: its digest, and the length of its text in bytes, at a fixed width. */
const recordHeader = (digest: string, length: number): string => `${digest} ${String(length).padStart(LENGTH_WIDTH, "0")} `;
const EMPTY_HEADER = recordHeader("0".repeat(64), 0);

/** Durably record one step transition of the journal last written by {@link writeJournal}. */
export async function recordJournalStep(journal: WorkspaceTransactionJournal, record: JournalStepRecord): Promise<void> {
  journal.updatedAt = nowIso();
  const stored = { at: journal.updatedAt, ...record };
  const last = written.get(journal)!;
  // A file this writer did not leave this way cannot be continued, so it is replaced, as every step once replaced it.
  written.set(journal, (await appendRecord(last, stored)) ?? (await writeSnapshot(last.file, replaySteps(journal, [stored]))));
}

/** Append one record, or answer undefined when the journal's name does not hold the file the last write left, before or after. */
async function appendRecord(last: WrittenJournal, record: StoredStepRecord): Promise<WrittenJournal | undefined> {
  const text = Buffer.from(JSON.stringify(record));
  const digest = digestOf(text, last.digest);
  const line = Buffer.concat([Buffer.from(recordHeader(digest, text.length)), text, Buffer.from("\n")]);
  // Also a file that may only be replaced, as a umask can leave it.
  const handle = await open(last.file, constants.O_WRONLY | constants.O_APPEND).catch(() => undefined);
  if (handle === undefined) return undefined;
  try {
    const opened = await handle.stat({ bigint: true });
    if (opened.ino !== last.ino || opened.size !== BigInt(last.size)) return undefined;
    await handle.appendFile(line);
    return (await inodeOf(last.file)) === last.ino ? { ...last, size: last.size + line.length, digest } : undefined;
  } finally {
    await handle.close();
  }
}

/** The file the journal's name holds now, undefined when there is none. Its identity can exceed a safe number on Windows. */
const inodeOf = async (file: string): Promise<bigint | undefined> => (await stat(file, { bigint: true }).catch(() => undefined))?.ino;

/** Read a journal with the steps recorded since its snapshot, without a lock; undefined when none is stored. */
export async function readStoredJournal(file: string): Promise<StoredJournal | undefined> {
  let bytes: Buffer;
  try {
    bytes = await readFile(file);
  } catch (error: unknown) {
    if (isFileMissingError(error)) return undefined;
    throw error;
  }
  const end = bytes.indexOf(SNAPSHOT_END);
  const snapshotBytes = end === -1 ? bytes : bytes.subarray(0, end + SNAPSHOT_END.length);
  let snapshot: unknown;
  try {
    snapshot = JSON.parse(snapshotBytes.toString("utf8")) as unknown;
  } catch {
    return { damage: "invalid JSON" };
  }
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) return { damage: "expected an object" };
  const rest = bytes.subarray(snapshotBytes.length);
  // What JSON allows after a value is no record; an editor can leave it, and it never mattered.
  const records = /^[\t\n\r ]*$/u.test(rest.toString("latin1")) ? [] : readRecords(rest, digestOf(snapshotBytes));
  if (records === undefined) return { damage: "a step record does not follow what is stored before it" };
  return { journal: { ...(records.length === 0 ? snapshot : replaySteps(snapshot as WorkspaceTransactionJournal, records)) } };
}

/**
 * Every record, or undefined when one is damaged. A record counts once its line break is stored: until then its append had
 * not succeeded, so its step had not gone on. An interrupted append only shortens the last line, so a line without a break
 * is ignored when it is shorter than it says; anything else must have the length and the digest it says.
 */
function readRecords(bytes: Buffer, snapshotDigest: string): StoredStepRecord[] | undefined {
  const records: StoredStepRecord[] = [];
  let digest = snapshotDigest;
  for (let start = 0; start < bytes.length; ) {
    const lineBreak = bytes.indexOf(LINE_FEED, start);
    const line = bytes.subarray(start, lineBreak === -1 ? bytes.length : lineBreak);
    const header = line.toString("latin1", 0, HEADER_LENGTH);
    // A header that is itself cut short counts when the rest of an empty one completes it.
    const says = Number(RECORD_HEADER.exec(header + EMPTY_HEADER.slice(header.length))?.[1]);
    if (lineBreak === -1 && line.length < HEADER_LENGTH + says) break;
    const text = line.subarray(HEADER_LENGTH);
    digest = digestOf(text, digest);
    if (header !== recordHeader(digest, text.length)) return undefined;
    if (lineBreak === -1) break;
    records.push(JSON.parse(text.toString("utf8")) as StoredStepRecord);
    start += line.length + 1;
  }
  return records;
}

/** The journal after its records. Their chain proves the snapshot and every record are as the coordinator wrote them. */
function replaySteps(journal: WorkspaceTransactionJournal, records: readonly StoredStepRecord[]): WorkspaceTransactionJournal {
  const started = new Set(journal.startedStepIds);
  const completed = new Set(journal.completedStepIds);
  const results = stepMap(journal.results);
  const compensationData = stepMap(journal.compensationData);
  let { updatedAt } = journal;
  for (const { step, state, value, at } of records) {
    updatedAt = at;
    if (state === "started") {
      started.add(step);
      setOrDelete(compensationData, step, value);
    } else if (state === "completed") {
      completed.add(step);
      setOrDelete(results, step, value);
    } else {
      started.delete(step);
      completed.delete(step);
      delete results[step];
      delete compensationData[step];
    }
  }
  const inPlanOrder = (steps: ReadonlySet<string>) => journal.stepIds.filter((step) => steps.has(step));
  return { ...journal, updatedAt, startedStepIds: inPlanOrder(started), completedStepIds: inPlanOrder(completed), results, compensationData };
}

/** A copy without a prototype, so a step id such as `__proto__` is an ordinary key. */
function stepMap(source: Record<string, WorkspaceTransactionJsonValue>): Record<string, WorkspaceTransactionJsonValue> {
  return Object.assign(Object.create(null) as Record<string, WorkspaceTransactionJsonValue>, source);
}

function setOrDelete(target: Record<string, WorkspaceTransactionJsonValue>, step: string, value: WorkspaceTransactionJsonValue | undefined): void {
  if (value === undefined) delete target[step];
  else target[step] = value;
}
